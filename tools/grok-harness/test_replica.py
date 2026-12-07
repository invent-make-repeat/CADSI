"""Offline tests for the replica cases (cases/replica_*.yaml) and their exact-replica check. No model, no network:

    python -m unittest test_replica.py
"""
import hashlib
import unittest
from pathlib import Path

import registry
import replica_check as rc

HERE = Path(__file__).resolve().parent


class ReplicaCases(unittest.TestCase):
    def test_cases_are_registered_and_well_formed(self):
        cases = registry.load_cases()
        ids = [c for c in cases if c.startswith('replica_')]
        self.assertGreaterEqual(len(ids), 5)
        raws = rc.replica_cases()
        self.assertEqual(sorted(ids), sorted(raws))
        for cid, raw in raws.items():
            self.assertIn('replica', cases[cid].tags)
            self.assertEqual(cases[cid].fixture, 'replica_starter')
            self.assertTrue(raw['steps'] and all(s['prompt'].strip() for s in raw['steps']), cid)
            self.assertEqual(raw['steps'][0]['prompt'], cases[cid].prompt)
            m = raw['step_model']
            path = rc.REPLICA_DIR / m['path']
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), m['sha256'], cid)
            self.assertTrue(m['license'] and m['source_url'] and m['author'], cid)
            self.assertIn(m['path'], (rc.REPLICA_DIR / 'LICENSES.md').read_text(encoding='utf-8'))
            self.assertTrue((HERE / raw['reference']).is_file(), cid)

    def test_suite_registers_replica_cases(self):
        import suite
        for cid in rc.replica_cases():
            self.assertEqual(suite.T[cid]['group'], 'replica')
            self.assertTrue(suite.T[cid]['replica_steps'])

    def test_reference_sources_pass_and_starter_fails(self):
        starter = rc.STARTER.read_text(encoding='utf-8')
        for cid, raw in rc.replica_cases().items():
            res = rc.check_code((HERE / raw['reference']).read_text(encoding='utf-8'), raw)
            self.assertTrue(res['replica'], f"{cid}: {[k for k, v in res['checks'].items() if not v]}")
            self.assertFalse(rc.check_code(starter, raw)['replica'], cid)

    def test_small_changes_fail(self):
        raw = rc.replica_cases()['replica_din125_m8_washer']
        good = (HERE / raw['reference']).read_text(encoding='utf-8')
        for bad in (good.replace('diameter=8.4', 'diameter=8.5'), good.replace('height=1.8', 'height=1.81'),
                    good.replace('at=(0, 0, 0)', 'at=(0.01, 0, 0)')):
            self.assertNotEqual(bad, good)
            self.assertFalse(rc.check_code(bad, raw)['replica'])


if __name__ == '__main__':
    unittest.main()
