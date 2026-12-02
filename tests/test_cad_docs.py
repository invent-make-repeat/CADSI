import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from steve_desktop import cad_docs
from steve_desktop.cad_server import LocalCadServer

REPO = Path(__file__).resolve().parents[1]
SAMPLE = REPO / 'tools' / 'steve-docs' / 'sample' / 'plate-project'
CODE = 'from steve import Model\nmodel = Model()\nmodel.box("plate", 80, 50, 6)\nresult = model.result()\n'


class DocsRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})

    def tearDown(self):
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def document(self, docs):
        """A saved part; with docs=True its folder is replaced by the committed sample plate project and its docs/."""
        doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})
        folder = self.server.project_for(doc['id']).folder
        if docs:
            shutil.rmtree(folder)
            shutil.copytree(SAMPLE, folder, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
        return doc['id']

    def test_project_without_docs_reports_nothing(self):
        identifier = self.document(False)
        self.assertEqual(self.client.get(f'/v1/documents/{identifier}/docs').json(), {'present': False})
        self.assertEqual(self.client.post(f'/v1/documents/{identifier}/docs/build').status_code, 404)
        self.assertEqual(self.client.post(f'/v1/documents/{identifier}/docs/open', json={}).status_code, 404)
        self.assertFalse((self.server.folder / 'cache' / 'docs').exists())
        self.assertTrue(self.server.desktop_actions.empty())

    def test_unknown_document_is_404(self):
        self.assertEqual(self.client.get('/v1/documents/nope/docs').status_code, 404)

    def test_tree_lists_nodes_with_status_and_hides_redacted(self):
        data = self.client.get(f'/v1/documents/{self.document(True)}/docs').json()
        self.assertTrue(data['present'] and data['available'])
        nodes = {node['id']: node for node in data['nodes']}
        self.assertEqual(data['redacted'], 1)
        self.assertNotIn('internal-cost-basis', nodes)
        self.assertEqual(nodes['docs-sample-plate']['parent'], None)
        self.assertEqual(nodes['feat-holes']['parent'], 'comp-plate')
        self.assertEqual({n['type'] for n in nodes.values()}, {'design', 'component', 'feature', 'analysis', 'study'})
        self.assertEqual(nodes['feat-holes']['status'], 'current')
        self.assertEqual(nodes['comp-plate']['status'], 'unchecked')  # one statement has no check
        self.assertIn('Diameter', [f['label'] for f in nodes['feat-holes']['fields']])
        self.assertEqual(nodes['feat-round-corners']['anchors'], ['feature:round_corners'])
        self.assertEqual(nodes['feat-holes']['pin'], 'current')
        self.assertTrue(nodes['feat-holes']['pinned_revision'])
        self.assertEqual(nodes['feat-holes']['note'], 'Apply threadlocker (Loctite) before assembly')
        self.assertEqual(nodes['feat-round-corners']['note'], '')
        self.assertNotIn('7.4319', str(data))

    def test_status_is_the_worst_of_pin_statements_and_prose(self):
        self.assertEqual(cad_docs.node_status('current', [], {}), 'current')
        self.assertEqual(cad_docs.node_status('moved', [{'status': 'holds'}], {'a': 'current'}), 'moved')
        self.assertEqual(cad_docs.node_status('unpinned', [], {}), 'unchecked')
        self.assertEqual(cad_docs.node_status('moved', [{'status': 'unchecked'}], {}), 'unchecked')
        self.assertEqual(cad_docs.node_status('current', [], {'Purpose': 'out-of-date'}), 'stale')
        self.assertEqual(cad_docs.node_status('stale', [{'status': 'contradicted'}], {}), 'contradicted')

    def test_geometry_change_marks_stale(self):
        identifier = self.document(True)
        folder = self.server.project_for(identifier).folder
        node = folder / 'docs' / 'nodes' / 'feat-holes.md'
        node.write_text(node.read_text(encoding='utf-8').replace('geometry_hash: g', 'geometry_hash: gdeadbeef', 1), encoding='utf-8')
        nodes = {n['id']: n for n in self.client.get(f'/v1/documents/{identifier}/docs').json()['nodes']}
        self.assertEqual(nodes['feat-holes']['status'], 'stale')

    def test_broken_docs_report_an_error_not_a_crash(self):
        identifier = self.document(True)
        folder = self.server.project_for(identifier).folder
        (folder / 'docs' / 'nodes' / 'feat-holes.md').write_text('not a node', encoding='utf-8')
        data = self.client.get(f'/v1/documents/{identifier}/docs').json()
        self.assertTrue(data['present'] and data['error'] and data['nodes'] == [])
        self.assertEqual(self.client.post(f'/v1/documents/{identifier}/docs/build').status_code, 422)

    def test_build_writes_the_site_under_the_cache_folder(self):
        identifier = self.document(True)
        data = self.client.post(f'/v1/documents/{identifier}/docs/build').json()
        site = self.server.folder / 'cache' / 'docs' / identifier
        self.assertEqual(data['pages'], 6)
        self.assertTrue((site / 'feat-holes.html').is_file() and (site / 'index.html').is_file())
        self.assertFalse((self.server.project_for(identifier).folder / 'docs' / 'feat-holes.html').exists())
        self.assertFalse((site / 'internal-cost-basis.html').exists())

    def test_open_queues_the_built_page_for_the_desktop(self):
        identifier = self.document(True)
        result = self.client.post(f'/v1/documents/{identifier}/docs/open', json={'node': 'feat-holes'}).json()
        self.assertEqual(result['opened'], 'feat-holes.html')
        action, path = self.server.desktop_actions.get_nowait()
        self.assertEqual(action, 'open-file')
        self.assertEqual(Path(path), self.server.folder / 'cache' / 'docs' / identifier / 'feat-holes.html')
        self.assertTrue(Path(path).is_file())
        self.client.post(f'/v1/documents/{identifier}/docs/open', json={})
        self.assertTrue(self.server.desktop_actions.get_nowait()[1].endswith('index.html'))

    def test_open_refuses_a_page_that_is_not_built_or_is_redacted(self):
        identifier = self.document(True)
        for node in ('internal-cost-basis', '../project', 'nope'):
            self.assertEqual(self.client.post(f'/v1/documents/{identifier}/docs/open', json={'node': node}).status_code, 404)
        self.assertTrue(self.server.desktop_actions.empty())

    def test_site_is_served_from_the_cache_folder_only(self):
        identifier = self.document(True)
        site = f'/v1/documents/{identifier}/docs/site'
        self.assertEqual(self.client.get(f'{site}/feat-holes.html').status_code, 404)  # not built yet
        self.client.post(f'/v1/documents/{identifier}/docs/build')
        page = self.client.get(f'{site}/feat-holes.html')
        self.assertEqual(page.status_code, 200)
        self.assertIn('text/html', page.headers['content-type'])
        self.assertIn('Mounting holes', page.text)
        self.assertIn("default-src 'none'", page.headers['content-security-policy'])
        self.assertNotIn('<script', page.text)
        self.assertIn('text/css', self.client.get(f'{site}/style.css').headers['content-type'])
        self.assertIn('docs-sample-plate.html', self.client.get(f'{site}/').text)
        (self.server.folder / 'cache' / 'docs' / identifier / 'notes.txt').write_text('x', encoding='utf-8')
        for path in ('internal-cost-basis.html', 'notes.txt', '../../../documents/%s/project.steve' % identifier, '%2e%2e/%2e%2e/catalog.json',
                     '..%2f..%2fcatalog.json', 'sub/../../x.html'):
            self.assertEqual(self.client.get(f'{site}/{path}').status_code, 404, path)
        self.assertEqual(self.client.get(f'/v1/documents/nope/docs/site/index.html').status_code, 404)

    def test_site_needs_the_desktop_session(self):
        identifier = self.document(True)
        self.client.post(f'/v1/documents/{identifier}/docs/build')
        with TestClient(self.server.app) as bare:
            self.assertEqual(bare.get(f'/v1/documents/{identifier}/docs/site/index.html').status_code, 403)

    def test_missing_tools_are_explained_not_fatal(self):
        identifier = self.document(True)
        with patch.object(cad_docs, 'library', return_value=None):
            data = self.client.get(f'/v1/documents/{identifier}/docs').json()
            self.assertEqual((data['present'], data['available']), (True, False))
            self.assertEqual(self.client.post(f'/v1/documents/{identifier}/docs/build').status_code, 501)


if __name__ == '__main__':
    unittest.main()
