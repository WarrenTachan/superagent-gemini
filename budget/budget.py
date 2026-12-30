"""Offline reference: one trusted backend, one local SQLite database. No network.
All agents must call this backend; never expose ledger methods to untrusted clients.
"""
import sqlite3, json, hashlib
from contextlib import contextmanager

class Denied(Exception): pass

def integer(n, minimum=0):
    if type(n) is not int or not minimum <= n <= 10**9:
        raise Denied('invalid token count')
    return n

def canonical(payload):
    return json.dumps(payload, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)

def fingerprint(payload):
    return hashlib.sha256(canonical(payload).encode()).hexdigest()

class Ledger:
    def __init__(self, path): self.path = str(path)
    @contextmanager
    def tx(self):
        c = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        c.row_factory = sqlite3.Row
        try:
            c.execute('PRAGMA foreign_keys=ON')
            c.execute('BEGIN IMMEDIATE')
            yield c
            c.commit()
        except BaseException:
            c.rollback(); raise
        finally: c.close()
    def init(self, run_id, cap=100000):
        integer(cap,1)
        with self.tx() as c:
            c.execute('CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, cap INTEGER NOT NULL CHECK(cap>0), spent INTEGER NOT NULL DEFAULT 0 CHECK(spent>=0), frozen INTEGER NOT NULL DEFAULT 0 CHECK(frozen IN (0,1)))')
            c.execute('''CREATE TABLE IF NOT EXISTS reservations(run_id TEXT NOT NULL REFERENCES runs(id), request_id TEXT NOT NULL, digest TEXT NOT NULL, project TEXT NOT NULL, agent TEXT NOT NULL, input_bound INTEGER NOT NULL CHECK(input_bound>=0), output_cap INTEGER NOT NULL CHECK(output_cap>0), state TEXT NOT NULL CHECK(state IN ('held','sent','unknown','settled','released')), actual_input INTEGER, actual_output INTEGER, PRIMARY KEY(run_id,request_id))''')
            c.execute('INSERT OR IGNORE INTO runs(id,cap) VALUES(?,?)',(run_id,cap))
            if c.execute('SELECT cap FROM runs WHERE id=?',(run_id,)).fetchone()[0]!=cap: raise Denied('approval cap immutable')
    def _status(self,c,run):
        r=c.execute('SELECT * FROM runs WHERE id=?',(run,)).fetchone()
        if r is None: raise Denied('approval missing')
        held=c.execute("SELECT COALESCE(SUM(input_bound+output_cap),0) FROM reservations WHERE run_id=? AND state IN ('held','sent','unknown')",(run,)).fetchone()[0]
        return dict(cap=r['cap'],spent=r['spent'],held=held,remaining=max(0,r['cap']-r['spent']-held),frozen=bool(r['frozen']))
    def status(self,run):
        with self.tx() as c: return self._status(c,run)
    def reserve(self,run,request,project,agent,payload,input_bound,output_cap):
        integer(input_bound); integer(output_cap,1)
        digest=fingerprint(payload)
        with self.tx() as c:
            st=self._status(c,run)
            if st['frozen']: raise Denied('run frozen')
            if c.execute('SELECT 1 FROM reservations WHERE run_id=? AND request_id=?',(run,request)).fetchone(): raise Denied('duplicate request; do not send')
            if input_bound+output_cap>st['remaining']: raise Denied('budget insufficient')
            c.execute("INSERT INTO reservations VALUES(?,?,?,?,?,?,?,'held',NULL,NULL)",(run,request,digest,project,agent,input_bound,output_cap))
    def claim(self,run,request,payload):
        # Committed BEFORE any external request; only one caller can claim.
        with self.tx() as c:
            if self._status(c,run)['frozen']: raise Denied('run frozen')
            r=c.execute("UPDATE reservations SET state='sent' WHERE run_id=? AND request_id=? AND digest=? AND state='held'",(run,request,fingerprint(payload)))
            if r.rowcount!=1: raise Denied('claim denied')
    def release_unsent(self,run,request):
        with self.tx() as c:
            r=c.execute("UPDATE reservations SET state='released' WHERE run_id=? AND request_id=? AND state='held'",(run,request))
            if r.rowcount!=1: raise Denied('cannot release possibly sent request')
    def mark_unknown(self,run,request):
        with self.tx() as c:
            r=c.execute("UPDATE reservations SET state='unknown' WHERE run_id=? AND request_id=? AND state='sent'",(run,request))
            if r.rowcount!=1: raise Denied('invalid transition')
            c.execute('UPDATE runs SET frozen=1 WHERE id=?',(run,))
    def settle(self,run,request,actual_input,actual_output):
        integer(actual_input); integer(actual_output)
        with self.tx() as c:
            r=c.execute('SELECT * FROM reservations WHERE run_id=? AND request_id=?',(run,request)).fetchone()
            if r is None: raise Denied('unknown request')
            if r['state']=='settled':
                if (r['actual_input'],r['actual_output'])!=(actual_input,actual_output): raise Denied('conflicting usage')
                return self._status(c,run)
            if r['state'] not in ('sent','unknown'): raise Denied('not dispatched')
            breach=actual_input>r['input_bound'] or actual_output>r['output_cap']
            c.execute("UPDATE reservations SET state='settled',actual_input=?,actual_output=? WHERE run_id=? AND request_id=?",(actual_input,actual_output,run,request))
            c.execute('UPDATE runs SET spent=spent+?,frozen=MAX(frozen,?) WHERE id=?',(actual_input+actual_output,int(breach),run))
            st=self._status(c,run)
            if st['spent']+st['held']>st['cap']:
                c.execute('UPDATE runs SET frozen=1 WHERE id=?',(run,)); st=self._status(c,run)
            return st

# Trusted server configuration only. Limits must be verified for exact model + API
# before enabling a live adapter; this module deliberately supplies NO live limits.
def prepare(provider,model,text,requested_output,verified_limits):
    cap=integer(requested_output,1)
    policy=verified_limits.get((provider,model))
    if not policy: raise Denied('model limits not verified')
    max_out=integer(policy['max_output'],1)
    if cap>max_out: raise Denied('exceeds model output ceiling')
    if not isinstance(text,str) or not text.strip(): raise Denied('invalid text')
    if provider=='openai':
        # No tools, stored context, background or auto-continuation.
        count={'model':model,'input':text}
        return count,dict(count,max_output_tokens=cap,store=False)
    if provider=='anthropic':
        count={'model':model,'messages':[{'role':'user','content':text}]}
        return count,dict(count,max_tokens=cap)
    raise Denied('unsupported provider')

def reserve_prepared(ledger,run,request,project,agent,provider,count_payload,payload,reported_count,verified_upper_bound=None):
    n=integer(reported_count)
    field={'openai':'max_output_tokens','anthropic':'max_tokens'}.get(provider)
    if field is None: raise Denied('unsupported provider')
    expected=dict(count_payload); expected[field]=payload.get(field)
    if provider=='openai': expected['store']=False
    if payload!=expected: raise Denied('payload differs from counted request')
    # Reject tool loops, stateful history and arbitrary settings. Only text.
    if provider=='openai':
        if set(count_payload)!={'model','input'} or not isinstance(count_payload['input'],str): raise Denied('unsupported input')
        bound=n
    else:
        if set(count_payload)!={'model','messages'} or not isinstance(count_payload['messages'],list) or len(count_payload['messages'])!=1: raise Denied('unsupported input')
        msg=count_payload['messages'][0]
        if not isinstance(msg,dict) or set(msg)!={'role','content'} or msg['role']!='user' or not isinstance(msg['content'],str): raise Denied('unsupported input')
        # Claude count is an estimate, not a guaranteed upper bound. Fail closed
        # unless an independently verified conservative bound is available.
        if verified_upper_bound is None: raise Denied('Claude input upper bound unverified')
        bound=integer(verified_upper_bound)
        if bound<n: raise Denied('invalid upper bound')
    ledger.reserve(run,request,project,agent,payload,bound,integer(payload[field],1))
