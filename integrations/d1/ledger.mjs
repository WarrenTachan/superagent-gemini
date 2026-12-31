// D1 binding contract candidate. Trusted server only. No provider calls, no migration on startup.
export class Denied extends Error {}
const id=x=>{if(typeof x!=='string'||!/^[A-Za-z0-9_.:-]{1,120}$/.test(x))throw new Denied('invalid identifier');return x};
const n=(x,min=0)=>{if(!Number.isSafeInteger(x)||x<min||x>1e9)throw new Denied('invalid token bound');return x};
const digest=x=>{if(typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x))throw new Denied('invalid payload digest');return x};
const safe=`NOT EXISTS (SELECT 1 FROM sa_pilot_requests q WHERE q.run_id=r.run_id AND
 (q.state IN ('sent','unknown') OR (q.state='settled' AND (q.actual_input>q.input_bound OR q.actual_output>q.output_bound))))`;
const charged=`COALESCE((SELECT SUM(CASE WHEN q.state='settled' THEN q.actual_input+q.actual_output
 WHEN q.state IN ('held','sent','unknown') THEN q.input_bound+q.output_bound ELSE 0 END)
 FROM sa_pilot_requests q WHERE q.run_id=r.run_id),0)`;
export class PilotLedger {
 constructor(db){this.db=db}
 async row(sql,...params){return await this.db.prepare(sql).bind(...params).first()}
 async create(run,cap){
   if (cap > 100_000) throw new Denied('cap exceeds 100000');
   // Only trusted operator may create a NEW isolated test run, never reset existing quota.
   const a=await this.row("INSERT INTO sa_pilot_runs(run_id,cap) VALUES(?,?) ON CONFLICT DO NOTHING RETURNING run_id",id(run),n(cap,1));
   if(!a)throw new Denied('run already exists');
 }
 async reserve({run,request,provider,model,hash,input,output}){
   id(run);id(request);id(model);digest(hash);n(input);n(output,1);
   if(!['openai','gemini'].includes(provider))throw new Denied('provider not allowed');
   // Single atomic guarded INSERT. No read-then-write race.
   const a=await this.row(`INSERT INTO sa_pilot_requests(run_id,request_id,provider,model,digest,input_bound,output_bound,state)
     SELECT r.run_id,?,?,?,?,?,?,'held' FROM sa_pilot_runs r WHERE r.run_id=?
     AND r.cap <= 100000 AND ${safe} AND ${charged}+?+?<=r.cap
     ON CONFLICT DO NOTHING RETURNING request_id`,request,provider,model,hash,input,output,run,input,output);
   if(!a)throw new Denied('duplicate, pending dispatch, freeze, missing run or budget');
 }
 async reserveForDispatch({run,request,provider,model,hash,input,output}){
   id(run);id(request);id(model);digest(hash);n(input);n(output,1);
   if(!['openai','gemini'].includes(provider))throw new Denied('provider not allowed');
   // Atomically reserve AND claim. No orphan held row when another sender wins.
   // A lost response must leave the sent row blocked, never allow a replay.
   const a=await this.row(`INSERT INTO sa_pilot_requests(run_id,request_id,provider,model,digest,input_bound,output_bound,state)
     SELECT r.run_id,?,?,?,?,?,?,'sent' FROM sa_pilot_runs r WHERE r.run_id=?
     AND r.cap <= 100000 AND ${safe} AND ${charged}+?+?<=r.cap
     ON CONFLICT DO NOTHING RETURNING request_id`,request,provider,model,hash,input,output,run,input,output);
   if(!a)throw new Denied('duplicate, active dispatch, freeze, missing run or budget');
 }
 async claim(run,request,hash){
   // Only positive RETURNING grants send permission. Lost DB response never grants it.
   const a=await this.row(`UPDATE sa_pilot_requests SET state='sent'
     WHERE run_id=? AND request_id=? AND digest=? AND state='held'
     AND EXISTS (SELECT 1 FROM sa_pilot_runs r WHERE r.run_id=sa_pilot_requests.run_id AND r.cap <= 100000 AND ${safe} AND ${charged}<=r.cap)
     RETURNING request_id`,id(run),id(request),digest(hash));
   if(!a)throw new Denied('claim denied');
 }
 async release(run,request){
   const a=await this.row("UPDATE sa_pilot_requests SET state='released' WHERE run_id=? AND request_id=? AND state='held' RETURNING request_id",id(run),id(request));
   if(!a)throw new Denied('not provably unsent');
 }
 async unknown(run,request){
   const a=await this.row("UPDATE sa_pilot_requests SET state='unknown' WHERE run_id=? AND request_id=? AND state='sent' RETURNING request_id",id(run),id(request));
   if(!a)throw new Denied('unknown transition denied');
 }
 async settle(run,request,input,output){
   // Same actual values can be reconciled repeatedly without double charging.
   const a=await this.row(`UPDATE sa_pilot_requests SET state='settled', actual_input=?, actual_output=?
     WHERE run_id=? AND request_id=? AND (state IN ('sent','unknown') OR (state='settled' AND actual_input=? AND actual_output=?))
     RETURNING request_id`,n(input),n(output),id(run),id(request),input,output);
   if(!a)throw new Denied('settlement denied or conflicting usage');
 }
 async status(run){
   const a=await this.row(`SELECT r.cap,
     COALESCE((SELECT SUM(actual_input+actual_output) FROM sa_pilot_requests WHERE run_id=r.run_id AND state='settled'),0) spent,
     COALESCE((SELECT SUM(input_bound+output_bound) FROM sa_pilot_requests WHERE run_id=r.run_id AND state IN ('held','sent','unknown')),0) held,
     CASE WHEN r.cap <= 100000 AND ${safe} AND ${charged}<=r.cap THEN 0 ELSE 1 END blocked
     FROM sa_pilot_runs r WHERE r.run_id=?`,id(run));
   if(!a)throw new Denied('missing run');
   return {...a,blocked:!!a.blocked,remaining:Math.max(0,a.cap-a.spent-a.held)};
 }
}
