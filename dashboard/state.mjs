// Source-neutral telemetry: no prompts, API keys or model calls.
export const STATES = new Set(['queued','running','waiting','completed','failed','paused','stopped']);
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(x);
const integer = x => Number.isSafeInteger(x) && x >= 0;
const fields = new Set(['run','agent','seq','status','elapsedMs','used','reserved','queueMs']);
export function validEvent(e) {
  return !!e && typeof e === 'object' && !Array.isArray(e) && Object.keys(e).every(k=>fields.has(k)) &&
    id(e.run) && id(e.agent) && integer(e.seq) && STATES.has(e.status) &&
    ['elapsedMs','used','reserved','queueMs'].every(k=>integer(e[k]));
}
export class State {
  constructor(run,{maxAgents=128}={}) { if(!id(run)||!integer(maxAgents)||maxAgents<1)throw Error('invalid config');this.run=run;this.maxAgents=maxAgents;this.agents=new Map();this.version=0; }
  apply(e) {
    if(!validEvent(e)||e.run!==this.run)return false;
    const previous=this.agents.get(e.agent);
    if(previous&&e.seq<=previous.seq)return false;
    if(!previous&&this.agents.size>=this.maxAgents)return false;
    // Entire event is a cumulative snapshot, not a delta; stale messages cannot roll it back.
    this.agents.set(e.agent,{...e});this.version++;return true;
  }
  snapshot(){return {run:this.run,version:this.version,agents:[...this.agents.values()].sort((a,b)=>a.agent.localeCompare(b.agent))};}
}
export function fixture(n=100,agents=11){const all=[];for(let seq=1;seq<=n;seq++)for(let i=1;i<=agents;i++)all.push({run:'offline-demo',agent:`agent-${String(i).padStart(2,'0')}`,seq,status:seq===n?'completed':'running',elapsedMs:seq*20,used:seq*3,reserved:seq===n?0:100,queueMs:i*2});return all;}
