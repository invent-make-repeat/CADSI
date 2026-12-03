"""0024: export-tree, manifest and --check."""
import json
import unittest

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs.errors import DocsError
from steve_docs.export_tree import export_tree, plan
from steve_docs.params import parse_params


def seed(t):
    write_record(t.project, 'DR-170', classification='public', title='Old rule')
    write_record(t.project, 'DR-190', classification='public', title='New rule', links={'supersedes': ['DR-170'], 'relates': ['DR-191']})
    write_record(t.project, 'DR-191', classification='confidential', title='Hidden rule', body='## Decision\nA confidential decision text here.\n')


class TreeTests(unittest.TestCase):
    def test_manifest_shape_counts_only_and_no_hidden_ids(self):
        with TempProject() as t:
            seed(t)
            out = t.out / 'tree'
            res = export_tree(t.project, out, 'access-site')
            m = json.loads((out / 'manifest.json').read_text())
            text = '\n'.join(p.read_text(errors='ignore') for p in out.rglob('*') if p.is_file() and p.suffix != '.glb')
        self.assertTrue(res['written'])
        self.assertEqual((m['format'], m['version'], m['profile']), ('steve.docs.tree', 1, 'access-site'))
        self.assertNotIn('DR-191', text)
        self.assertNotIn('Hidden rule', text)
        self.assertGreaterEqual(m['excluded']['count'], 1)
        self.assertEqual(set(m['excluded']), {'count', 'by_reason'})
        ids = [n['id'] for n in m['nodes']]
        self.assertEqual(ids, sorted(ids))
        self.assertIn('DR-190', ids)

    def test_idempotent_and_check_reports_changes(self):
        with TempProject() as t:
            seed(t)
            out = t.out / 'tree'
            export_tree(t.project, out, 'access-site')
            self.assertTrue(export_tree(t.project, out, 'access-site', check=True)['check']['same'])
            self.assertFalse(export_tree(t.project, out, 'access-site')['written'])
            write_record(t.project, 'DR-170', classification='public', title='Old rule', body='## Decision\nChanged words.\n')
            chk = export_tree(t.project, out, 'access-site', check=True)['check']
            self.assertEqual(chk['changed'], ['node:DR-170'])
            self.assertTrue(export_tree(t.project, out, 'access-site')['written'])
            self.assertTrue(export_tree(t.project, t.out / 'fresh', 'access-site', check=True)['check']['first_export'])

    def test_refuses_to_replace_a_folder_that_is_not_an_export(self):
        with TempProject() as t:
            seed(t)
            t.out.mkdir()
            (t.out / 'mine.txt').write_text('keep')
            with self.assertRaisesRegex(DocsError, 'not an earlier export'):
                export_tree(t.project, t.out, 'access-site')
            self.assertTrue((t.out / 'mine.txt').exists())

    def test_profiles_differ_and_unknown_fails(self):
        with TempProject() as t:
            seed(t)
            write_record(t.project, 'DR-195', classification='internal', title='Internal rule')
            pub = {n['id'] for n in plan(t.project, 'share-coworker')[0]['nodes']}
            internal = {n['id'] for n in plan(t.project, 'access-site')[0]['nodes']}
            self.assertNotIn('DR-195', pub)
            self.assertIn('DR-195', internal)
            with self.assertRaises(DocsError):
                plan(t.project, 'nope')

    def test_params_parse(self):
        got = parse_params('width = 80  # mm plate width\nname = "x"\nh = -2.5\n')
        self.assertEqual(sorted(got), ['h', 'width'])
        self.assertEqual((got['width']['unit'], got['width']['description']), ('mm', 'plate width'))


if __name__ == '__main__':
    unittest.main()
