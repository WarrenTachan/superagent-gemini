import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {State,fixture} from './state.mjs';
const trials=20, cadence=100, period=20;
const quantile=(a,p)=>{const b=[...a].sort((x,y)=>x-y);return b[Math.ceil(b.length*p)-1]};
const median=a=>{const b=[...a].sort((x,y)=>x-y);return (b[(b.length-1)>>1]+b[b.length>>1])/2};
function telemetry(agents){
 const events=fixture(100,agents).map((e,i)=>({e,t:(e.seq-1)*period+Math.floor((i%agents)*period/agents)}));
 function run(interval){const state=new State('offline-demo');let frames=0,bytes=0,waits=[],pending=[],boundary=interval;const start=performance.now();
 function flush(t){if(!pending.length)return;const payload=JSON.stringify(state.snapshot());bytes+=Buffer.byteLength(payload);frames++;for(const a of pending)waits.push(t-a);pending=[];}
 for(const {e,t} of events){if(interval){while(t>=boundary){flush(boundary);boundary+=interval;}}assert.ok(state.apply(e));pending.push(t);if(!interval)flush(t);}
 if(interval)flush(boundary);
 return {ms:performance.now()-start,frames,bytes,waitP95:quantile(waits,.95),maxWait:Math.max(...waits),final:JSON.stringify(state.snapshot())};}
 for(let i=0;i<3;i++){run(0);run(cadence)}
 const a=[],b=[];for(let i=0;i<trials;i++){if(i%2){b.push(run(cadence));a.push(run(0));}else{a.push(run(0));b.push(run(cadence));}}
 assert.ok(a.every(r=>r.final===b[0].final)&&b.every(r=>r.final===a[0].final));
 const sum=r=>({frames:r[0].frames,bytes:r[0].bytes,medianMs:median(r.map(x=>x.ms)),p95Ms:quantile(r.map(x=>x.ms),.95),virtualPublishWaitP95Ms:r[0].waitP95,virtualPublishWaitMaxMs:r[0].maxWait});
 return {agents,events:events.length,baseline:sum(a),coalesced:sum(b),sameFinalState:true};
}
function queue(n,slots,dedup){
 // All requests become runnable at t=0; no dependencies, provider calls or retry behavior.
 // Every fifth task exactly repeats its preceding task within the same authorized run.
 const ends=Array(slots).fill(0),seen=new Map(),requests=[];let jobs=0;
 for(let i=0;i<n;i++){
 const key=i%5===4?i-1:i;
 if(dedup&&seen.has(key)){requests.push(seen.get(key));continue;}
 let s=0;for(let j=1;j<slots;j++)if(ends[j]<ends[s])s=j;
 const start=ends[s],duration=80+(key*37%41),end=start+duration;ends[s]=end;
 const result={key,start,end};seen.set(key,result);requests.push(result);jobs++;
 }
 assert.equal(requests.length,n);
 return {slots,dedup,executions:jobs,makespanMs:Math.max(...ends),p95CompletionMs:quantile(requests.map(r=>r.end),.95),p95WaitMs:quantile(requests.map(r=>r.start),.95),logicalResults:requests.length};
}
const output={scope:'Offline local state application + snapshot JSON; no HTTP/browser rendering. Queue is deterministic virtual-time model, not measured provider latency.',trials,simulatedEventPeriodMs:period,simulatedPublishPeriodMs:cadence,node:process.version,telemetry:[11,50,100].map(telemetry),queue:[11,50,100].map(n=>({requests:n,serial:queue(n,1,false),bounded:queue(n,8,false),boundedDedup:queue(n,8,true)})),apiCalls:0};
writeFileSync(new URL('./results.json',import.meta.url),JSON.stringify(output,null,2)+'\n');console.log(JSON.stringify(output,null,2));
