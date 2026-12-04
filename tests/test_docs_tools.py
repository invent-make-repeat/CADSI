"""Read-only docs tools (roadmap 0023): docs_list, docs_get, docs_query, docs_status under connector-grok. Synthetic sample only."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from steve_desktop.docs_tools import docs_tools

REPO = Path(__file__).resolve().parents[1]
SAMPLE = REPO / 'tools' / 'steve-docs' / 'sample' / 'plate-project'


def record(folder, ident, cls, title, extra=''):
    (folder / 'docs' / 'nodes' / f'{ident}.md').write_text(
        f'---\nid: {ident}\ntype: record\ntitle: {title}\nparent: docs-sample-plate\nclassification: {cls}\n{extra}---\n'
        f'## Decision\n{title} decision text for the tools test.\n', encoding='utf-8')


class DocsToolTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        self.doc = self.data / 'documents' / 'plate'
        shutil.copytree(SAMPLE, self.doc, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
        from steve_desktop import doc_class
        doc_class.write_class(self.doc / 'project.steve', 'internal')   # the sample has no class key; Grok may not see it until one is set
        record(self.doc, 'DR-170', 'internal', 'Old rule', 'tags: [trim]\nmeta:\n  size: S5\n')
        record(self.doc, 'DR-190', 'internal', 'Newer rule', 'links:\n  supersedes: [DR-170]\n  relates: [DR-191]\n')
        record(self.doc, 'DR-191', 'confidential', 'Hidden sibling')
        self.tools = {f.__name__: f for f in docs_tools(self.data)}

    def tearDown(self):
        self.tmp.cleanup()

    def test_only_read_tools_exist(self):
        self.assertEqual(sorted(self.tools), ['docs_export_plan', 'docs_export_tree', 'docs_get', 'docs_list', 'docs_query', 'docs_status'])

    def test_list_shows_internal_and_never_confidential(self):
        out = self.tools['docs_list']('plate')
        ids = [n['id'] for n in out['nodes']]
        self.assertIn('DR-190', ids)
        self.assertNotIn('DR-191', ids)
        self.assertNotIn('DR-191', json.dumps(out))
        self.assertNotIn('Hidden sibling', json.dumps(out))
        self.assertEqual([n['id'] for n in self.tools['docs_list']('plate', tag='trim')['nodes']], ['DR-170'])
        self.assertEqual([n['id'] for n in self.tools['docs_list']('plate', meta={'size': 'S5'})['nodes']], ['DR-170'])

    def test_get_returns_markdown_links_backlinks_and_pin(self):
        out = self.tools['docs_get']('plate', 'DR-170')
        self.assertIn('Old rule decision text', out['markdown'])
        self.assertEqual(out['superseded_by'], ['DR-190'])
        self.assertEqual(out['derived_status'], 'superseded')
        self.assertIn(out['pin']['status'], ('current', 'moved', 'stale', 'unpinned'))
        newer = self.tools['docs_get']('plate', 'DR-190')
        self.assertEqual(newer['links']['relates'], [])
        self.assertNotIn('DR-191', json.dumps(newer))

    def test_hidden_reads_like_missing(self):
        hidden = self.tools['docs_get']('plate', 'DR-191')
        missing = self.tools['docs_get']('plate', 'DR-999')
        self.assertEqual(set(hidden), set(missing))
        self.assertIn('error', hidden)
        self.assertEqual(hidden['error'].replace('DR-191', 'X'), missing['error'].replace('DR-999', 'X'))

    def test_query_and_all_documents(self):
        out = self.tools['docs_query']('plate', where={'type': 'record'}, text='newer')
        self.assertEqual([m['id'] for m in out['matches']], ['DR-190'])
        self.assertEqual(self.tools['docs_query']('plate', text='hidden sibling')['matches'], [])
        every = self.tools['docs_query']('all', where={'type': 'record'})
        self.assertEqual(sorted(m['id'] for m in every['matches']), ['DR-170', 'DR-190'])

    def test_status_counts(self):
        out = self.tools['docs_status']('plate')
        self.assertGreater(sum(out['counts'].values()), 0)
        self.assertIn('stale', out)
        self.assertNotIn('DR-191', json.dumps(out))

    def test_model_class_and_bad_ids_fail_closed(self):
        state = json.loads((self.doc / 'project.steve').read_text())
        state['classification'] = 'confidential'
        (self.doc / 'project.steve').write_text(json.dumps(state))
        self.assertIn('not available to Grok', self.tools['docs_list']('plate')['error'])
        state['classification'] = 'pending'
        (self.doc / 'project.steve').write_text(json.dumps(state))
        self.assertIn('has not been given a class', self.tools['docs_list']('plate')['error'])
        state.pop('classification')                                    # a pre-gate model: no key, still closed
        (self.doc / 'project.steve').write_text(json.dumps(state))
        self.assertIn('has not been given a class', self.tools['docs_list']('plate')['error'])
        for bad in ('../plate', 'documents/plate', '', '.hidden'):
            self.assertIn('error', self.tools['docs_list'](bad), bad)

    def test_broken_docs_do_not_echo_build_messages(self):
        record(self.doc, 'DR-192', 'internal', 'Broken', 'links:\n  relates: [DR-191-secret-name]\n')
        out = self.tools['docs_list']('plate')
        self.assertIn('do not build', out['error'])
        self.assertNotIn('DR-191', out['error'])

    def test_export_plan_and_tree_stay_internal_and_inside_the_library(self):
        plan = self.tools['docs_export_plan']('plate')['manifest']
        self.assertEqual(plan['profile'], 'connector-grok')
        self.assertNotIn('DR-191', json.dumps(plan))
        self.assertEqual(plan['excluded']['by_reason'].get('class'), 1)
        self.assertIn('error', self.tools['docs_export_plan']('plate', 'box-only'))
        for bad in ('../x', '/tmp/x', 'a/b', ''):
            self.assertIn('error', self.tools['docs_export_tree']('plate', 'mac', bad), bad)
        self.assertIn('configured root', self.tools['docs_export_tree']('plate', 'mac', 'pilot')['error'])
        home = self.data / 'Documents' / 'Project'
        home.mkdir(parents=True)
        (self.data / 'docs-roots.json').write_text(json.dumps({'mac': str(home)}))
        self.assertIn('configured root', self.tools['docs_export_tree']('plate', '/tmp', 'pilot')['error'])
        out = self.tools['docs_export_tree']('plate', 'mac', 'pilot')
        folder = home / 'docs-tree' / 'plate' / 'pilot'
        self.assertTrue((folder / 'manifest.json').is_file())
        self.assertFalse((folder / 'nodes' / 'DR-191.md').exists())
        self.assertNotIn('DR-191', (folder / 'nodes' / 'DR-190.md').read_text())
        self.assertFalse(self.tools['docs_export_tree']('plate', 'mac', 'pilot')['written'])   # idempotent

    def test_registered_in_the_cad_toolset(self):
        try:
            from steve_desktop.cad_service import cad_tools
        except ImportError as exc:      # pragma: no cover
            self.skipTest(str(exc))
        names = set(cad_tools(self.data, None, lambda text: None).tools)
        self.assertTrue({'docs_list', 'docs_get', 'docs_query', 'docs_status'} <= names)
        self.assertFalse({n for n in names if n.startswith('docs_') and n not in ('docs_list', 'docs_get', 'docs_query', 'docs_status',
                                                                                   'docs_export_plan', 'docs_export_tree')})


if __name__ == '__main__':
    unittest.main()
