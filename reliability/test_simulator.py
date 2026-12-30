import unittest, tempfile, sqlite3
from pathlib import Path
from simulator import suite, simulate, PROVIDERS, Denied
class ReliabilityTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls): cls.r=suite()
 def test_normal(self):
  r=self.r['normal'];self.assertEqual((r['completed'],r['steps'],r['requests'],r['migrations']), (12,36,36,0))
 def test_two_down(self):
  r=self.r['two_down'];self.assertEqual(r['completed'],12);self.assertGreater(r['migrations'],0)
 def test_failover_vs_pinned(self):
  a,b=self.r['two_down'],self.r['two_down_pinned'];self.assertLess(a['ticks'],b['ticks']);self.assertEqual(a['requests'],b['requests']);self.assertEqual(a['steps'],b['steps'])
 def test_five_down(self):self.assertEqual(self.r['five_down']['completed'],12)
 def test_all_down_recovery(self):
  r=self.r['all_down_recover'];self.assertEqual(r['completed'],12);self.assertTrue(all(f['requests']==0 for f in r['frames'][:4]));self.assertTrue(all(p['circuit']=='HALF_OPEN' for p in r['frames'][4]['providers']))
 def test_no_provider_no_dispatch(self):
  r=self.r['all_down'];self.assertEqual(r['requests'],0);self.assertEqual(r['steps'],0)
 def test_ambiguous_freezes(self):
  r=self.r['ambiguous_dispatch'];self.assertTrue(r['ledger']['frozen']);self.assertEqual(r['ledger']['held'],1000);self.assertEqual(r['requests'],13);self.assertEqual(r['steps'],12)
 def test_budget_limit(self):
  r=self.r['budget_cap'];self.assertEqual(r['requests'],10);self.assertEqual(r['ledger']['remaining'],0)
 def test_incompatible_stays_queued(self):
  r=self.r['incompatible'];self.assertEqual(r['completed'],10);self.assertEqual(r['steps'],30);self.assertTrue(all(a['completed']==0 for a in r['frames'][-1]['agents'][:2]))
 def test_provider_capacity(self):
  for r in self.r.values():
   for f in r['frames']:
    for p in f['providers']:self.assertLessEqual(p['dispatched'],p['capacity'])
 def test_global_cap(self):
  for r in self.r.values():
   for f in r['frames']:self.assertLessEqual(f['budget']['spent']+f['budget']['held'],f['budget']['cap']);self.assertEqual(f['apiCalls'],0)
 def test_checkpoint_nonrollback(self):
  for r in self.r.values():
   for f,g in zip(r['frames'],r['frames'][1:]):self.assertTrue(all(a['completed']<=b['completed'] for a,b in zip(f['agents'],g['agents'])))
 def test_duplicate_resume_denied(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)/'a.sqlite';simulate(p)
   with self.assertRaises(Denied):simulate(p)
if __name__=='__main__':unittest.main()
