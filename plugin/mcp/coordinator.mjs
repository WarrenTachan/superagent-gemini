// SQLite serializes processes. Queue async statements in this isolate as well:
// a synchronous busy wait on a second connection can starve the first COMMIT.
import { randomBytes, createHash } from 'node:crypto';
import { posix } from 'node:path';
import { Denied } from '../../integrations/d1/ledger.mjs';

const queueKey = Symbol.for('SuperAgent.local.transaction.queue.v2');
export async function serialize(fn) {
  const last = globalThis[queueKey] ?? Promise.resolve();
  const result = last.then(fn);
  globalThis[queueKey] = result.then(() => {}, () => {});
  return result;
}

const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const assert = (ok, why) => { if (!ok) throw new Denied(why); };
export const coordinationSchema = `
CREATE TABLE IF NOT EXISTS sa_job_context_v2 (
 run_id TEXT NOT NULL, task_id TEXT NOT NULL, locks TEXT NOT NULL,
 context_key TEXT, PRIMARY KEY(run_id,task_id)
);
CREATE TABLE IF NOT EXISTS sa_job_owner_v2 (
 run_id TEXT NOT NULL, task_id TEXT NOT NULL, host TEXT NOT NULL,
 worker TEXT NOT NULL, proof TEXT NOT NULL, cache_key TEXT,
 PRIMARY KEY(run_id,task_id)
);
CREATE TABLE IF NOT EXISTS sa_job_handoff_v2 (
 run_id TEXT NOT NULL, task_id TEXT NOT NULL, old_host TEXT NOT NULL,
 old_worker TEXT NOT NULL, new_host TEXT NOT NULL, new_worker TEXT NOT NULL, stamp INTEGER NOT NULL
);`;

// Paths represent a shared logical checkout. Normalize Windows spelling on every OS.
// Globs and free-form scopes take the whole workspace, never an empty lock.
function pathKey(value) {
  assert(typeof value === 'string' && value.trim() && value.length <= 500, 'invalid write path');
  const input = value.normalize('NFKC').trim().replaceAll('\\', '/').toLowerCase();
  assert(!input.startsWith('/') && !input.includes(':') && !/[\x00-\x1f]/.test(input), 'relative path required');
  const path = posix.normalize(input).replace(/\/$/, '');
  assert(path !== '..' && !path.startsWith('../'), 'outside workspace');
  if (path === '.' || /[*?\[\]{};,|<>~]/.test(input) || path.split('/').some(p => /[. ]$/.test(p))) return '*';
  return path;
}
function locksFor(task) {
  if (task.writePaths !== undefined) {
    assert(Array.isArray(task.writePaths) && task.writePaths.length > 0 && task.writePaths.length <= 64, 'writePaths must contain 1..64 paths');
    return [...new Set(task.writePaths.map(pathKey))].sort();
  }
  if (/\s/.test(task.scope)) return ['*'];
  return [pathKey(task.scope)];
}
const covers = (a,b) => a === '*' || a === b || b.startsWith(a + '/');
const overlaps = (a,b) => a.some(x=>b.some(y=>covers(x,y)||covers(y,x)));
export function contextKey(t) {
  return digest(['sa-cache-v2',t.projectId,t.dataVersion,t.sourceCommit,t.goal,t.brief,
    t.dependencyFacts,t.policyVersion,t.compressionPreset,t.role,t.title,t.scope,
    t.writePaths,t.doneWhen,t.modelTier,t.inputBound,t.outputBound]);
}
export function registerContext(db, args, task, policyVersion, tier) {
  const locks = locksFor(task);
  const { projectId, dataVersion, sourceCommit, dependencyFacts = [] } = args;
  for (const field of [projectId,dataVersion,sourceCommit]) {
    if (field !== undefined) assert(typeof field === 'string' && field.trim() && field.length <= 200,'invalid context field');
  }
  assert(Array.isArray(dependencyFacts) && dependencyFacts.length <= 64 &&
    dependencyFacts.every(x=>typeof x === 'string' && x.length <= 1200),'invalid dependency facts');
  // No legacy or speculative cache hits when provenance is absent.
  const key = projectId && dataVersion && sourceCommit ? contextKey({
    projectId,dataVersion,sourceCommit,dependencyFacts,policyVersion,goal:args.goal,brief:args.brief,
    compressionPreset:args.compressionPreset ?? 'turbo',role:task.role,title:task.title,scope:task.scope,
    doneWhen:task.doneWhen,writePaths:locks,modelTier:tier,
    inputBound:task.inputBound ?? 1500, outputBound:task.outputBound ?? 1000
  }) : null;
  db.prepare('INSERT INTO sa_job_context_v2 VALUES(?,?,?,?)').run(args.runId,task.taskId,JSON.stringify(locks),key);
}
function context(db,t) {
  const row=db.prepare('SELECT * FROM sa_job_context_v2 WHERE run_id=? AND task_id=?').get(t.run_id,t.task_id);
  return row ? {locks:JSON.parse(row.locks), key:row.context_key} : {locks:['*'],key:null};
}
export function cacheKey(db,t,tasks,provider='offline',model='host-agent') {
  const {key} = context(db,t);
  if (!key) return null;
  const deps = JSON.parse(t.depends_on_json).map(id=>{
    const row=tasks.find(x=>x.task_id===id);
    const cp=JSON.parse(row.checkpoint_json || '{}');
    return [id,context(db,row).key,cp.summary,cp.keyFacts,cp.changedFiles];
  });
  return digest([key,deps,provider,model]);
}
export function available(db,run,tasks,candidates) {
  const active = db.prepare("SELECT * FROM sa_team_tasks WHERE status IN ('in_progress','ambiguous')").all();
  let slots = run.max_parallel - tasks.filter(t=>t.status==='in_progress').length;
  if (slots<=0 || active.some(t=>t.status==='ambiguous')) return [];
  const used=active.map(t=>context(db,t).locks);
  const chosen=[];
  for (const t of candidates) {
    const paths=context(db,t).locks;
    if (used.some(other=>overlaps(paths,other))) continue;
    used.push(paths);
    chosen.push(t);
    if (chosen.length===slots) break;
  }
  return chosen;
}
export function acquire(db,t,host,worker,key) {
  const ticket=randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sa_job_owner_v2 VALUES(?,?,?,?,?,?)')
    .run(t.run_id,t.task_id,host,worker,digest(ticket),key);
  return ticket;
}
export function validateOwner(db,t,host,args) {
  const owner=db.prepare('SELECT * FROM sa_job_owner_v2 WHERE run_id=? AND task_id=?').get(t.run_id,t.task_id);
  assert(owner && owner.host===host && owner.worker===args.workerId && t.worker_id===args.workerId &&
    typeof args.claimToken==='string' && digest(args.claimToken)===owner.proof,'owner proof required');
  const paths=context(db,t).locks;
  for (const file of args.changedFiles ?? []) {
    const normalized=pathKey(file);
    assert(paths.some(p=>covers(p,normalized)),'change outside locked scope');
  }
  return owner;
}
export function transfer(db,t,owner,args) {
  const {toHost,toWorkerId}=args;
  assert(t.status==='in_progress' && ['chatgpt','gemini','antigravity'].includes(toHost) &&
    typeof toWorkerId==='string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(toWorkerId),'invalid handoff');
  assert(toHost!==owner.host || toWorkerId!==owner.worker,'same owner');
  const token=randomBytes(32).toString('hex');
  const id=[t.run_id,t.task_id];
  db.prepare('INSERT INTO sa_job_handoff_v2 VALUES(?,?,?,?,?,?,?)')
    .run(...id,owner.host,owner.worker,toHost,toWorkerId,Date.now());
  db.prepare('UPDATE sa_job_owner_v2 SET host=?,worker=?,proof=?,cache_key=NULL WHERE run_id=? AND task_id=?')
    .run(toHost,toWorkerId,digest(token),...id);
  db.prepare('UPDATE sa_team_tasks SET worker_id=?,seq=seq+1 WHERE run_id=? AND task_id=?').run(toWorkerId,...id);
  return {runId:t.run_id,taskId:t.task_id,status:'transferred',toHost,workerId:toWorkerId,claimToken:token};
}
