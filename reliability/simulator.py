"""Deterministic offline fault-injection harness, NOT a live provider adapter.
The SQLite budget reference is used for every mock dispatch. No network imports.
"""
import argparse, json, sys, tempfile, sqlite3
from pathlib import Path
from collections import Counter
from contextlib import closing, contextmanager

@contextmanager
def checkpoint_db(path):
    with closing(sqlite3.connect(path)) as c:
        with c:
            yield c
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'budget'))
from budget import Ledger, Denied

PROVIDERS = ('GPT', 'Antigravity', 'Gemini', 'Claude', 'DeepSeek', 'Qwen')
# All six are synthetic providers, not evidence of connected vendor APIs.
CAP = 100000
INPUT, OUTPUT = 600, 400
RUN = 'offline-reliability'

def simulate(path, outages=None, ambiguous=None, cap=CAP, max_ticks=40, allowed=None):
    """outages: provider -> list of half-open tick intervals; ambiguous: (agent, step).
    Each agent has 3 independent sequential mock steps. Every step is committed once.
    A provider has capacity 2/tick. Failed providers do not accept dispatches.
    """
    outages = outages or {}
    ledger = Ledger(path); ledger.init(RUN,cap)
    with checkpoint_db(path) as c:
        c.execute('CREATE TABLE IF NOT EXISTS checkpoints(agent INTEGER PRIMARY KEY, completed INTEGER NOT NULL, provider TEXT NOT NULL)')
        c.executemany('INSERT OR IGNORE INTO checkpoints VALUES(?,0,?)', [(i,PROVIDERS[(i-1)//2]) for i in range(1,13)])
    with checkpoint_db(path) as c:
        rows=c.execute('SELECT agent,completed,provider FROM checkpoints ORDER BY agent').fetchall()
        dispatched=c.execute('SELECT COUNT(*) FROM reservations').fetchone()[0]
    # The harness uses a fresh run. Never implicitly replay a partially dispatched run.
    if dispatched or any(r[1] for r in rows): raise Denied('existing run: reconciliation required before resume')
    agents=[dict(id=i,home=p,provider=p,completed=n,status='queued',moves=0) for i,n,p in rows]
    frames=[]; requests=0; moves=0; skipped=0; unknown=False
    # Fixed mock circuit policy: immediately block known outage, one tick half-open
    # after recovery, then restore capacity. Health checks here are deterministic.
    was_down={p:False for p in PROVIDERS}; half_open={p:False for p in PROVIDERS}
    def checkpoint(a):
        with checkpoint_db(path) as c:
            c.execute('UPDATE checkpoints SET completed=?,provider=? WHERE agent=?',(a['completed'],a['provider'],a['id']))
    for tick in range(max_ticks):
        down={p:any(lo<=tick<hi for lo,hi in outages.get(p,[])) for p in PROVIDERS}
        half_open={p:was_down[p] and not down[p] for p in PROVIDERS}
        states={p:'OPEN' if down[p] else 'HALF_OPEN' if half_open[p] else 'CLOSED' for p in PROVIDERS}
        available={p:0 if down[p] else 1 if half_open[p] else 2 for p in PROVIDERS}
        # Stable preference for current provider, then least loaded eligible provider.
        used=Counter(); was_down=down.copy()
        for a in agents:
            if a['completed']==3: a['status']='completed'; continue
            if ledger.status(RUN)['frozen']:
                a['status']='unknown' if a['status']=='unknown' else 'paused'; continue
            eligible = set(allowed.get(a['id'],PROVIDERS)) if allowed is not None else set(PROVIDERS)
            choices=[p for p in PROVIDERS if p in eligible and used[p]<available[p]]
            if not choices: a['status']='waiting'; skipped+=1; continue
            preferred=a['provider']; p=preferred if preferred in choices else min(choices,key=lambda k:(used[k],PROVIDERS.index(k)))
            step=a['completed']+1; req=f"agent-{a['id']}-step-{step}"
            payload={'mock':True,'agent':a['id'],'step':step,'provider':p,'max_output':OUTPUT}
            try: ledger.reserve(RUN,req,'mock-project',str(a['id']),payload,INPUT,OUTPUT)
            except Denied: a['status']='budget_wait'; continue
            ledger.claim(RUN,req,payload); requests+=1; used[p]+=1
            if p!=preferred: a['provider']=p;a['moves']+=1;moves+=1
            if ambiguous==(a['id'],step):
                ledger.mark_unknown(RUN,req); a['status']='unknown'; unknown=True; checkpoint(a); continue
            ledger.settle(RUN,req,INPUT,OUTPUT); a['completed']+=1
            a['status']='completed' if a['completed']==3 else 'running'; checkpoint(a)
        st=ledger.status(RUN)
        frames.append(dict(tick=tick,source='SIMULATION_ONLY',providers=[dict(name=p,circuit=states[p],capacity=available[p],dispatched=used[p]) for p in PROVIDERS],agents=[dict(a) for a in agents],budget=st,requests=requests,migrations=moves,waitEvents=skipped,apiCalls=0))
        if all(a['completed']==3 for a in agents) or st['frozen']:break
    return dict(completed=sum(a['completed']==3 for a in agents),steps=sum(a['completed'] for a in agents),ticks=len(frames),requests=requests,migrations=moves,waitEvents=skipped,unknown=unknown,ledger=ledger.status(RUN),apiCalls=0,frames=frames)

SCENARIOS={
 'normal':{},
 'two_down':{'outages':{'GPT':[(1,5)],'Claude':[(1,5)]}},
 'two_down_pinned':{'outages':{'GPT':[(1,5)],'Claude':[(1,5)]},'allowed':{i:[PROVIDERS[(i-1)//2]] for i in range(1,13)}},
 'five_down':{'outages':{p:[(0,5)] for p in PROVIDERS[:-1]}},
 'all_down_recover':{'outages':{p:[(0,4)] for p in PROVIDERS}},
 'all_down':{'outages':{p:[(0,40)] for p in PROVIDERS}},
 'ambiguous_dispatch':{'ambiguous':(1,2)},
 'budget_cap':{'cap':10000},
 'incompatible':{'outages':{'GPT':[(0,40)]},'allowed':{1:['GPT'],2:['GPT']}},
}

def suite():
    with tempfile.TemporaryDirectory() as d:
        return {k:simulate(Path(d)/(k+'.sqlite'),**v) for k,v in SCENARIOS.items()}
if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--output',default='reliability/trace.json');args=ap.parse_args()
    data=suite();Path(args.output).write_text(json.dumps(data,indent=2),encoding='utf-8')
    print(json.dumps({k:{a:b for a,b in v.items() if a!='frames'} for k,v in data.items()},indent=2))
