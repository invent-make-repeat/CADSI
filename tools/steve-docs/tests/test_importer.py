"""0026: bulk Markdown importer. Fixtures are synthetic; no real pod file is read."""
import unittest
from pathlib import Path

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs.errors import DocsError
from steve_docs.importer import import_md, parse_queue, parse_rules

RULES = """# Synthetic design rules

### DR-013 — Worksurface placement (2026-11-09 11:02 AM ET)
Place the worksurface per DR-018 and the plate rule.
### DN — Unnumbered note (2026-11-09 11:14 AM ET)
No id here, so it is only listed.
### DR-014 — Old beam (2026-11-09 11:23 AM ET) · **[AUDIT 2026-11-30] SUPERSEDED by DR-190 (2026-11-17): beam deleted**
Beam text that mentions DR-190.
### DR-018 — Workstation opposite the door (2026-11-09 1:14 PM ET)
Always opposite the door.
## Heading inside
more
### DR-018 addendum (2026-11-10)
Added later.
### DR-190 — Beam deleted (2026-11-17)
Replaces the old beam. See DR-999 which is not imported.
"""
QUEUE = """## Queued 2026-11-09 9:13 AM ET
q Free text request with no id.

- Q-RING-DR038 (9:25 AM): keep the ring exception; see DR-190.
  CLOSED 10:50 (engineer): done.
- Q-SHIP-TRACK: ship tracking.
- Q-RING-DR038 (11:00): reopened.
"""


def fixture(t, name, text):
    path = t.project.parent / name
    path.write_text(text, encoding='utf-8')
    return path


class RulesTests(unittest.TestCase):
    def test_parse_keeps_ids_merges_addenda_and_lists_unnumbered(self):
        recs, un = parse_rules(RULES)
        self.assertEqual(list(recs), ['DR-013', 'DR-014', 'DR-018', 'DR-190'])
        self.assertEqual(recs['DR-014']['superseded_by'], 'DR-190')
        self.assertEqual(recs['DR-014']['status'], 'superseded')
        self.assertEqual(len(recs['DR-018']['extra']), 1)
        self.assertEqual([u['line'] for u in un], [5])

    def test_dry_run_writes_nothing_and_apply_builds_a_valid_tree(self):
        with TempProject() as t:
            src = fixture(t, 'rules.md', RULES)
            before = sorted(p.name for p in (t.project / 'docs' / 'nodes').iterdir())
            report = import_md('rules', src, t.project, parent='docs-sample-plate')
            self.assertEqual(sorted(p.name for p in (t.project / 'docs' / 'nodes').iterdir()), before)
            self.assertEqual(report['records'], ['DR-013', 'DR-014', 'DR-018', 'DR-190'])
            self.assertEqual(report['round_trip_problems'], [])
            self.assertEqual(len(report['unnumbered']), 1)
            done = import_md('rules', src, t.project, parent='docs-sample-plate', classification='public', apply=True)
            self.assertEqual(done['written'], report['records'])
            idx = docs.status(t.project)['index']
            self.assertEqual(idx['nodes']['DR-014']['superseded_by'], ['DR-190'])
            text = (t.project / 'docs' / 'nodes' / 'DR-013.md').read_text()
            self.assertIn('[[DR-018]]', text)
            self.assertNotIn('[[DR-999]]', (t.project / 'docs' / 'nodes' / 'DR-190.md').read_text())
            self.assertNotIn('# Heading inside', (t.project / 'docs' / 'nodes' / 'DR-018.md').read_text())
            again = import_md('rules', src, t.project, parent='docs-sample-plate', classification='public', apply=True)
            self.assertEqual(again['written'], [])

    def test_default_class_is_confidential_so_nothing_shows_publicly(self):
        with TempProject() as t:
            src = fixture(t, 'rules.md', RULES)
            import_md('rules', src, t.project, parent='docs-sample-plate', apply=True)
            self.assertIn('classification: confidential', (t.project / 'docs' / 'nodes' / 'DR-013.md').read_text())

    def test_existing_nodes_are_never_overwritten_and_bad_arguments_fail(self):
        with TempProject() as t:
            write_record(t.project, 'DR-013', classification='public', title='Mine')
            src = fixture(t, 'rules.md', RULES)
            r = import_md('rules', src, t.project, parent='docs-sample-plate', apply=True)
            self.assertNotIn('DR-013', r['written'])
            self.assertIn('Mine', (t.project / 'docs' / 'nodes' / 'DR-013.md').read_text())
            with self.assertRaises(DocsError):
                import_md('rules', src, t.project, parent='nope')
            with self.assertRaises(DocsError):
                import_md('rules', src, t.project, parent='docs-sample-plate', classification='secret')


class QueueTests(unittest.TestCase):
    def test_q_ids_are_kept_and_repeats_merge(self):
        recs, _ = parse_queue(QUEUE)
        self.assertEqual(list(recs), ['Q-RING-DR038', 'Q-SHIP-TRACK'])
        self.assertTrue(any('reopened' in b for _, b in recs['Q-RING-DR038']['extra']))

    def test_apply_links_to_rules_and_never_invents_dated_ids(self):
        with TempProject() as t:
            rules = fixture(t, 'rules.md', RULES)
            queue = fixture(t, 'q.md', QUEUE)
            import_md('rules', rules, t.project, parent='docs-sample-plate', classification='public', apply=True)
            rep = import_md('queue', queue, t.project, parent='docs-sample-plate', classification='public', apply=True)
            self.assertEqual(rep['written'], ['Q-RING-DR038', 'Q-SHIP-TRACK'])
            self.assertEqual(len(rep['unnumbered']), 1)
            names = [p.stem for p in (t.project / 'docs' / 'nodes').glob('Q-*.md')]
            self.assertEqual(sorted(names), ['Q-RING-DR038', 'Q-SHIP-TRACK'])
            self.assertIn('[[DR-190]]', (t.project / 'docs' / 'nodes' / 'Q-RING-DR038.md').read_text())
            back = docs.status(t.project)['index']['nodes']['DR-190']['backlinks']
            self.assertIn('Q-RING-DR038', {b['from'] for b in back})


if __name__ == '__main__':
    unittest.main()
