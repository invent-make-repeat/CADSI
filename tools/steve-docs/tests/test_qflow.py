"""0031: q-workflow states, hold while running, run log records."""
import unittest

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs import qflow
from steve_docs.errors import DocsError


def queue(t, *ids, status='queued', cls='public'):
    for i in ids:
        write_record(t.project, i, classification=cls, meta={'status': status}, title=f'Item {i}')


class QFlowTests(unittest.TestCase):
    def test_full_cycle_logs_a_run_and_keeps_the_text(self):
        with TempProject() as t:
            queue(t, 'Q-RING-DR038')
            before = (t.project / 'docs' / 'nodes' / 'Q-RING-DR038.md').read_text()
            self.assertEqual(qflow.move(t.project, 'start', 'Q-RING-DR038', 'full run', now='2026-12-03T14:00:00-05:00')['run_log'], 'RUN-Q-RING-DR038-1')
            self.assertEqual(qflow.listing(t.project)['running'], ['Q-RING-DR038'])
            qflow.move(t.project, 'review', 'Q-RING-DR038', now='2026-12-03T14:30:00-05:00')
            qflow.move(t.project, 'done', 'Q-RING-DR038', 'looks right', now='2026-12-03T15:00:00-05:00')
            after = (t.project / 'docs' / 'nodes' / 'Q-RING-DR038.md').read_text()
            log = (t.project / 'docs' / 'nodes' / 'RUN-Q-RING-DR038-1.md').read_text()
            report = docs.status(t.project)
        self.assertEqual(qflow.listing.__name__, 'listing')
        self.assertIn('status: done', after)
        self.assertEqual(after.split('---\n', 2)[2], before.split('---\n', 2)[2])      # the body is untouched
        self.assertEqual(log.count('\n- 2026-12-03'), 3)
        self.assertIn('classification: public', log)
        self.assertIn('kind: run-log', log)
        self.assertEqual(report['index']['nodes']['RUN-Q-RING-DR038-1']['meta']['q_id'], 'Q-RING-DR038')
        self.assertIn({'from': 'RUN-Q-RING-DR038-1', 'kind': 'relates'}, report['index']['nodes']['Q-RING-DR038']['backlinks'])

    def test_hold_while_one_runs_and_adding_items_is_never_held(self):
        with TempProject() as t:
            queue(t, 'Q-A', 'Q-B')
            qflow.move(t.project, 'start', 'Q-A')
            with self.assertRaisesRegex(DocsError, 'on hold: Q-A is running'):
                qflow.move(t.project, 'start', 'Q-B')
            self.assertTrue(qflow.listing(t.project)['hold'])
            queue(t, 'Q-C')                                  # a new item can still be added
            qflow.move(t.project, 'requeue', 'Q-A')
            qflow.move(t.project, 'start', 'Q-B')
            self.assertEqual(qflow.listing(t.project)['running'], ['Q-B'])

    def test_run_numbers_count_up_and_bad_moves_are_refused(self):
        with TempProject() as t:
            queue(t, 'Q-A')
            qflow.move(t.project, 'start', 'Q-A')
            qflow.move(t.project, 'requeue', 'Q-A', 'stopped')
            self.assertEqual(qflow.move(t.project, 'start', 'Q-A')['run_log'], 'RUN-Q-A-2')
            for action in ('start', 'done'):
                with self.assertRaises(DocsError):
                    qflow.move(t.project, action, 'Q-A')
            qflow.move(t.project, 'review', 'Q-A')
            qflow.move(t.project, 'done', 'Q-A')
            with self.assertRaises(DocsError):
                qflow.move(t.project, 'requeue', 'Q-A')       # done is final
            with self.assertRaises(DocsError):
                qflow.move(t.project, 'start', 'Q-NOPE')
            with self.assertRaises(DocsError):
                qflow.move(t.project, 'explode', 'Q-A')
            with self.assertRaises(DocsError):
                qflow.move(t.project, 'start', 'comp-plate')

    def test_a_lock_file_refuses_a_second_change(self):
        with TempProject() as t:
            queue(t, 'Q-A')
            (t.project / 'docs' / '.q.lock').write_text('')
            with self.assertRaisesRegex(DocsError, 'in progress'):
                qflow.move(t.project, 'start', 'Q-A')
            self.assertIn('status: queued', (t.project / 'docs' / 'nodes' / 'Q-A.md').read_text())

    def test_the_log_is_never_more_visible_than_its_item_and_pins_survive(self):
        with TempProject() as t:
            queue(t, 'Q-A', cls='internal')
            docs.pin(t.project, ['Q-A'])
            pin_before = [l for l in (t.project / 'docs' / 'nodes' / 'Q-A.md').read_text().splitlines() if l.startswith('pin:')]
            qflow.move(t.project, 'start', 'Q-A')
            pin_after = [l for l in (t.project / 'docs' / 'nodes' / 'Q-A.md').read_text().splitlines() if l.startswith('pin:')]
            public = docs.status(t.project, profile='share-coworker')
            internal = docs.status(t.project, profile='access-site')
        self.assertEqual(pin_before, pin_after)
        self.assertNotIn('RUN-Q-A-1', public['index']['nodes'])
        self.assertIn('RUN-Q-A-1', internal['index']['nodes'])

    def test_status_tool_reports_the_queue(self):
        from steve_docs import connector
        with TempProject() as t:
            queue(t, 'Q-A', 'Q-B')
            qflow.move(t.project, 'start', 'Q-A')
            (t.project / 'docs' / 'nodes' / 'Q-B.md').write_text((t.project / 'docs' / 'nodes' / 'Q-B.md').read_text().replace('classification: public', 'classification: confidential'))
            out = connector.docs_status(t.project)
        self.assertTrue(out['queue']['hold'])
        self.assertEqual(out['queue']['by_state'], {'run': ['Q-A']})      # the confidential item is not listed at all


if __name__ == '__main__':
    unittest.main()
