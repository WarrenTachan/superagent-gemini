import unittest, tempfile, os
from concurrent.futures import ThreadPoolExecutor
from budget import Ledger, Denied, prepare, reserve_prepared

class Tests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path=os.path.join(self.temp.name,'central.sqlite'); self.db=Ledger(self.path); self.db.init('pilot',100000)
        self.p={'model':'fixture','input':'test','max_output_tokens':2000,'store':False}
    def reserve(self,i,n=8000,o=2000): self.db.reserve('pilot',str(i),'team'+str(i%2),'agent'+str(i),self.p,n,o)
    def test_11_agents_two_projects(self):
        def task(i):
            try: Ledger(self.path).reserve('pilot',str(i),'team'+str(i%2),'a'+str(i),self.p,8000,2000); return 1
            except Denied:return 0
        with ThreadPoolExecutor(max_workers=11) as e: self.assertEqual(sum(e.map(task,range(11))),10)
        self.assertEqual(self.db.status('pilot')['held'],100000)
        self.assertEqual(self.db.status('pilot')['remaining'],0)
    def test_output_included(self):
        with self.assertRaises(Denied): self.reserve(1,99000,2000)
    def test_duplicate_reserve(self):
        self.reserve(1)
        with self.assertRaises(Denied):self.reserve(1)
    def test_duplicate_claim(self):
        self.reserve(1)
        def claim(_):
            try: Ledger(self.path).claim('pilot','1',self.p);return 1
            except Denied:return 0
        with ThreadPoolExecutor(max_workers=11) as e:self.assertEqual(sum(e.map(claim,range(11))),1)
    def test_mutated_payload(self):
        self.reserve(1)
        with self.assertRaises(Denied):self.db.claim('pilot','1',dict(self.p,max_output_tokens=3000))
    def test_unknown_holds_and_freezes(self):
        self.reserve(1);self.db.claim('pilot','1',self.p);self.db.mark_unknown('pilot','1')
        s=self.db.status('pilot');self.assertTrue(s['frozen']);self.assertEqual(s['held'],10000)
        with self.assertRaises(Denied):self.reserve(2)
        with self.assertRaises(Denied):self.db.release_unsent('pilot','1')
    def test_release_only_unsent(self):
        self.reserve(1);self.db.release_unsent('pilot','1');self.assertEqual(self.db.status('pilot')['remaining'],100000)
        self.reserve(2);self.db.claim('pilot','2',self.p)
        with self.assertRaises(Denied):self.db.release_unsent('pilot','2')
    def test_settle_idempotent(self):
        self.reserve(1);self.db.claim('pilot','1',self.p)
        for _ in range(2):self.assertEqual(self.db.settle('pilot','1',5000,1000)['spent'],6000)
        self.assertEqual(self.db.status('pilot')['remaining'],94000)
        with self.assertRaises(Denied):self.db.settle('pilot','1',5000,1001)
    def test_overrun_freezes(self):
        self.reserve(1);self.db.claim('pilot','1',self.p);s=self.db.settle('pilot','1',8000,2001)
        self.assertTrue(s['frozen']);self.assertEqual(s['spent'],10001)
        with self.assertRaises(Denied):self.reserve(2)
    def test_invalid_and_immutable(self):
        for val in [None,True,-1,1.5,float('inf')]:
            with self.assertRaises(Denied):self.reserve(1,val)
        with self.assertRaises(Denied):self.db.init('pilot',200000)
    def test_output_fields_and_limits(self):
        for provider,field in [('openai','max_output_tokens'),('anthropic','max_tokens')]:
            policy={(provider,'fixture'):{'max_output':4000}}
            count,payload=prepare(provider,'fixture','test',2000,policy)
            self.assertEqual(payload[field],2000);self.assertNotIn(field,count)
            with self.assertRaises(Denied):prepare(provider,'fixture','test',4001,policy)
            with self.assertRaises(Denied):prepare(provider,'unknown','test',1,policy)
    def test_count_payload_binding(self):
        c,p=prepare('openai','fixture','test',2000,{('openai','fixture'):{'max_output':4000}})
        with self.assertRaises(Denied):reserve_prepared(self.db,'pilot','1','A','a','openai',c,dict(p,input='changed'),8000)
        reserve_prepared(self.db,'pilot','1','A','a','openai',c,p,8000)
        self.assertEqual(self.db.status('pilot')['held'],10000)
    def test_claude_estimate_fails_closed(self):
        c,p=prepare('anthropic','fixture','test',2000,{('anthropic','fixture'):{'max_output':4000}})
        with self.assertRaises(Denied):reserve_prepared(self.db,'pilot','1','A','a','anthropic',c,p,8000)
        self.assertEqual(self.db.status('pilot')['held'],0)
    def test_crash_reopen_retains_reservations(self):
        self.reserve(1);self.db.claim('pilot','1',self.p);self.assertEqual(Ledger(self.path).status('pilot')['held'],10000)
        with self.assertRaises(Denied):Ledger(self.path).claim('pilot','1',self.p)

if __name__=='__main__':unittest.main(verbosity=2)
