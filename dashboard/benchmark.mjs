import {performance} from 'node:perf_hooks';
import {State,fixture} from './state.mjs';
import assert from 'node:assert/strict';
const events=fixture(100,11),batchSize=16;
function run(batch){const s=new State('offline-demo');let bytes=0,frames=0;const start=performance.now();for(let i=0;i<events.length;i++){assert.ok(s.apply(events[i]));if((i+1)%batch===0||i===events.length-1){bytes+=Buffer.byteLength(JSON.stringify(s.snapshot()));frames++;}}return {ms:performance.now()-start,bytes,frames,final:JSON.stringify(s.snapshot())};}
for(let i=0;i<5;i++){run(1);run(batchSize)}
const a=[],b=[];for(let i=0;i<30;i++){if(i%2){b.push(run(batchSize));a.push(run(1))}else{a.push(run(1));b.push(run(batchSize))}}
assert.ok(a.every(x=>x.final===b[0].final)&&b.every(x=>x.final===a[0].final));
function summary(rows){const times=rows.map(x=>x.ms).sort((a,b)=>a-b);return {frames:rows[0].frames,bytes:rows[0].bytes,medianMs:+((times[14]+times[15])/2).toFixed(3),p95Ms:+times[28].toFixed(3)};}
console.log(JSON.stringify({scope:'Synthetic local state application + JSON serialization; no network, model, provider or browser rendering',agents:11,events:events.length,pairedTrials:30,baseline:summary(a),batched:summary(b),sameFinalState:true,apiCalls:0},null,2));
