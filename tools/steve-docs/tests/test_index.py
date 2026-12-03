"""0021: .index.json, link graph, backlinks and supersedes/superseded_by, computed at build and never stored in Markdown."""
import json
import unittest

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs.archive import _docs_files
from steve_docs.errors import DocsErrors


def two_records(t, **extra):
    write_record(t.project, 'DR-170', classification='public', title='Old hole rule')
    write_record(t.project, 'DR-190', classification='public', title='New hole rule',
                 links={'supersedes': ['DR-170'], **extra},
                 body='## Decision\nReplaces [[DR-170]] for the plate.\n')


class IndexTests(unittest.TestCase):
    def test_supersedes_backlinks_and_mentions(self):
        with TempProject() as t:
            two_records(t)
            idx = docs.status(t.project)['index']
        old = idx['nodes']['DR-170']
        self.assertEqual(old['superseded_by'], ['DR-190'])
        self.assertEqual(old['derived_status'], 'superseded')
        self.assertEqual(sorted(b['kind'] for b in old['backlinks']), ['mention', 'supersedes'])
        self.assertNotIn('derived_status', idx['nodes']['DR-190'])
        self.assertIn({'from': 'DR-190', 'to': 'DR-170', 'kind': 'supersedes'}, idx['links'])
        self.assertEqual(idx['hidden_links'], 0)

    def test_broken_link_is_a_hard_error_naming_the_file_and_line(self):
        with TempProject() as t:
            write_record(t.project, 'DR-190', classification='public', links={'relates': ['DR-999']})
            with self.assertRaises(DocsErrors) as caught:
                docs.status(t.project)
        text = str(caught.exception)
        self.assertIn('DR-190.md', text)
        self.assertIn("'DR-999'", text)
        self.assertRegex(text, r'DR-190\.md:\d+')

    def test_supersedes_cycle_and_self_link_are_errors(self):
        with TempProject() as t:
            write_record(t.project, 'DR-170', classification='public', links={'supersedes': ['DR-190']})
            write_record(t.project, 'DR-190', classification='public', links={'supersedes': ['DR-170'], 'relates': ['DR-190']})
            with self.assertRaises(DocsErrors) as caught:
                docs.status(t.project)
        self.assertIn('cycle', str(caught.exception))
        self.assertIn('itself', str(caught.exception))

    def test_hidden_node_ids_stay_out_of_the_index(self):
        with TempProject() as t:
            write_record(t.project, 'DR-171', classification='confidential', title='Secret sibling rule',
                         body='## Decision\nA confidential sibling decision text.\n')
            two_records(t, relates=['DR-171'])
            report = docs.build(t.project, t.out)          # public profile
            text = (t.out / '.index.json').read_text()
            box = docs.status(t.project, profile='box-only')['index']
        self.assertNotIn('DR-171', text)
        self.assertNotIn('Secret sibling', text)
        self.assertEqual(json.loads(text)['hidden_links'], 1)
        self.assertEqual(json.loads(text)['nodes']['DR-190']['links']['relates'], [])
        self.assertIn('DR-171', box['nodes'])
        self.assertEqual(box['hidden_links'], 0)
        self.assertIn('DR-190', report['pages'])

    def test_page_shows_backlinks_and_superseded_and_markdown_is_untouched(self):
        with TempProject() as t:
            two_records(t)
            before = (t.project / 'docs' / 'nodes' / 'DR-170.md').read_bytes()
            docs.build(t.project, t.out)
            page = (t.out / 'DR-170.html').read_text()
            after = (t.project / 'docs' / 'nodes' / 'DR-170.md').read_bytes()
        self.assertIn('Linked from', page)
        self.assertIn('data-status="superseded"', page)
        self.assertIn('href="DR-190.html"', page)
        self.assertEqual(before, after)

    def test_index_command_writes_docs_index_and_archives_skip_it(self):
        with TempProject() as t:
            two_records(t)
            docs.index(t.project)
            path = t.project / 'docs' / '.index.json'
            self.assertEqual(json.loads(path.read_text())['format'], 'steve.docs.index')
            files, _, _ = _docs_files(t.project / 'docs', False, 'box-only')
        self.assertNotIn('.index.json', files)

    def test_project_without_links_builds_as_before(self):
        with TempProject() as t:
            idx = docs.status(t.project)['index']
        self.assertEqual(idx['superseded_by'], {})
        self.assertTrue(all(e['kind'] == 'mention' for e in idx['links']))


if __name__ == '__main__':
    unittest.main()
