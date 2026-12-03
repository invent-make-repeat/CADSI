"""Document-level class for 3D models (doc_class.py): models with no class (pending or from before the gate) count as
confidential until the person chooses, and Grok's CAD tools obey the class. Synthetic data only."""
import asyncio
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from steve_desktop import cad_live, doc_class
from steve_desktop.cad_server import LocalCadServer
from steve_desktop.cad_service import CadProject, cad_tools

REPO = Path(__file__).resolve().parents[1]
SAMPLE = REPO / 'tools' / 'steve-docs' / 'sample' / 'plate-project'
CODE = 'from steve import Model\nmodel = Model()\nmodel.box("plate", 80, 50, 6)\nresult = model.result()\n'
GROK_TOOLS = ('cad_read', 'cad_inspect', 'cad_build', 'cad_set_parameters', 'cad_export', 'cad_revisions', 'cad_restore',
              'cad_source_package', 'blender_render')
ARGS = {'cad_inspect': {}, 'cad_build': {'document': {}}, 'cad_set_parameters': {'values': {}, 'expected_revision': 'x'},
        'cad_export': {'expected_revision': 'x'}, 'cad_restore': {'revision': '1'}}


def call(toolset, name, **kwargs):
    function = toolset.tools[name].function
    result = function(**{**ARGS.get(name, {}), **kwargs})
    return asyncio.run(result) if asyncio.iscoroutine(result) else result


def refused(result):
    return isinstance(result, dict) and 'not available to Grok' in result.get('error', '') or 'has not been given a class' in (result or {}).get('error', '')


class RuleTests(unittest.TestCase):
    def test_a_model_from_before_the_gate_has_no_key_and_is_confidential(self):
        state = json.loads((SAMPLE / 'project.steve').read_text())
        self.assertNotIn('classification', state)                          # absence itself; nothing writes a class for it
        self.assertEqual(doc_class.document_class(state), 'confidential')
        self.assertEqual(doc_class.folder_class(SAMPLE), 'confidential')
        self.assertEqual(doc_class.describe(state), {'classification': 'confidential', 'pending': False, 'legacy': True})
        self.assertTrue(doc_class.unchosen(state))
        for profile in ('connector-grok', 'access-site', 'share-coworker'):
            self.assertFalse(doc_class.visible_folder(SAMPLE, profile), profile)
        self.assertTrue(doc_class.visible_folder(SAMPLE, 'box-only'))      # the owner's own machine

    def test_a_new_model_is_pending_and_pending_is_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = CadProject.create(Path(tmp) / 'new', 'New')
            state = project.state()
            self.assertEqual(state['classification'], 'pending')
            self.assertTrue(doc_class.is_pending(state))
            self.assertEqual(doc_class.document_class(state), 'confidential')
            self.assertEqual(project.classification(), {'classification': 'confidential', 'pending': True, 'legacy': False})
            for profile in ('connector-grok', 'access-site', 'share-coworker'):
                self.assertFalse(doc_class.visible_folder(project.folder, profile), profile)
            self.assertTrue(doc_class.visible_folder(project.folder, 'box-only'))    # the owner's own machine

    def test_fails_closed_on_anything_odd(self):
        for value in ('secret', 'PUBLIC', None, 3, [], 'Public '):
            self.assertEqual(doc_class.document_class({'classification': value}), 'confidential', repr(value))
        self.assertEqual(doc_class.document_class(None), 'confidential')
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(doc_class.folder_class(tmp), 'confidential')                 # no project.steve
            (Path(tmp) / 'project.steve').write_text('{not json')
            self.assertEqual(doc_class.folder_class(tmp), 'confidential')                 # unreadable

    def test_levels_and_profiles(self):
        self.assertTrue(doc_class.allows('internal', 'connector-grok'))
        self.assertTrue(doc_class.allows('internal', 'access-site'))
        self.assertFalse(doc_class.allows('internal', 'share-coworker'))
        self.assertFalse(doc_class.allows('confidential', 'connector-grok'))
        self.assertFalse(doc_class.allows('confidential', 'access-site'))
        self.assertTrue(doc_class.allows('confidential', 'box-only'))
        with self.assertRaises(ValueError):
            doc_class.allows('public', 'nope')

    def test_only_a_real_level_can_be_written_and_other_keys_survive(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = CadProject.create(Path(tmp) / 'p', 'Keep me')
            for bad in ('pending', 'secret', None, ''):
                with self.assertRaises(ValueError):
                    project.set_classification(bad)
            self.assertTrue(project.classification()['pending'])
            self.assertEqual(project.set_classification('internal'), {'classification': 'internal', 'pending': False, 'legacy': False})
            state = project.state()
            self.assertEqual((state['name'], state['schema'], state['cursor']), ('Keep me', 1, -1))


class GrokToolTests(unittest.TestCase):
    """Grok's CAD tools, on a folder-based project (no app running)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name) / 'p'
        self.project = CadProject.create(self.folder, 'Plate')
        self.tools = cad_tools(self.folder, None, lambda text: None)

    def tearDown(self):
        self.tmp.cleanup()

    def test_pending_blocks_every_tool_that_reads_edits_or_exports_the_model(self):
        for name in GROK_TOOLS:
            result = call(self.tools, name)
            self.assertTrue(refused(result), name)
            self.assertIn('choose public, internal or confidential', result['error'], name)

    def test_confidential_is_closed_to_grok(self):
        self.project.set_classification('confidential')
        for name in GROK_TOOLS:
            result = call(self.tools, name)
            self.assertTrue(refused(result), name)
            self.assertNotIn('choose public', result['error'])

    def test_internal_and_public_are_open_to_grok_and_the_choice_applies_to_the_next_call(self):
        for level in ('internal', 'public'):
            self.project.set_classification(level)
            self.assertFalse(refused(call(self.tools, 'cad_read')), level)
            self.assertEqual(call(self.tools, 'cad_revisions')['cursor'], -1)
        self.project.set_classification('confidential')
        self.assertTrue(refused(call(self.tools, 'cad_read')))

    def test_a_model_from_before_the_gate_is_closed_until_the_person_sets_a_class(self):
        old = Path(self.tmp.name) / 'old'
        shutil.copytree(SAMPLE, old, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
        tools = cad_tools(old, None, lambda text: None)
        for name in ('cad_read', 'cad_revisions', 'cad_export'):
            result = call(tools, name)
            self.assertTrue(refused(result), name)
            self.assertIn('has not been given a class', result['error'], name)
        self.assertNotIn('classification', json.loads((old / 'project.steve').read_text()))  # still no key written
        doc_class.write_class(old / 'project.steve', 'internal')
        self.assertFalse(refused(call(tools, 'cad_read')))

    def test_tools_that_do_not_touch_the_model_still_work(self):
        self.assertIn('methods', call(self.tools, 'cad_api_reference', class_name='Model', method=None))


class LiveTests(unittest.TestCase):
    """The running app: the HTTP routes the prompt uses, and Grok's tools through the live project."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})
        self.patch = patch.dict(cad_live.SERVERS, {str(self.server.folder.resolve()): self.server})
        self.patch.start()
        self.tools = cad_tools(self.server.folder, None, lambda text: None)

    def tearDown(self):
        self.patch.stop()
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def new_model(self):
        doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})
        self.server.context['document_id'] = doc['id']
        return doc['id']

    def test_prompt_path_a_new_saved_model_is_pending_until_chosen(self):
        identifier = self.new_model()
        info = self.client.get(f'/v1/documents/{identifier}/classification').json()
        self.assertEqual(info, {'classification': 'confidential', 'pending': True, 'legacy': False})   # the dialog opens on pending
        self.assertTrue(refused(call(self.tools, 'cad_read')))                       # closed until he answers
        for bad in ({'classification': 'pending'}, {'classification': 'secret'}, {}):
            self.assertEqual(self.client.put(f'/v1/documents/{identifier}/classification', json=bad).status_code, 422)
        self.assertTrue(self.client.get(f'/v1/documents/{identifier}/classification').json()['pending'])
        self.assertTrue(refused(call(self.tools, 'cad_read')))
        done = self.client.put(f'/v1/documents/{identifier}/classification', json={'classification': 'internal'})
        self.assertEqual(done.json(), {'classification': 'internal', 'pending': False, 'legacy': False})
        self.assertFalse(refused(call(self.tools, 'cad_read')))                      # the dialog no longer opens

    def test_each_choice_through_the_route(self):
        identifier = self.new_model()
        for level, grok in (('confidential', False), ('internal', True), ('public', True)):
            self.client.put(f'/v1/documents/{identifier}/classification', json={'classification': level})
            self.assertEqual(refused(call(self.tools, 'cad_read')), not grok, level)

    def test_an_unsaved_new_model_is_closed_to_grok(self):
        self.server.context.pop('document_id', None)
        self.server.context.pop('classification', None)
        self.assertTrue(refused(call(self.tools, 'cad_read')))
        self.assertTrue(refused(call(self.tools, 'cad_export')))

    def test_class_chosen_at_new_is_available_to_grok_before_save(self):
        self.server.context.pop('document_id', None)
        self.server.context['document'] = {'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}}
        for level in ('internal', 'public'):
            info = self.client.put('/v1/local/classification', json={'classification': level, 'unsaved_key': 'new:test'}).json()
            self.assertEqual(info, {'classification': level, 'pending': False, 'legacy': False}, level)
            self.assertFalse(refused(call(self.tools, 'cad_read')), level)
            self.assertFalse(refused(call(self.tools, 'cad_revisions')), level)
            self.assertFalse(refused(call(self.tools, 'cad_inspect')), level)  # may error on no build, but not the class gate

    def test_ask_me_later_keeps_the_unsaved_model_closed(self):
        self.server.context.pop('document_id', None)
        self.client.put('/v1/local/classification', json={'classification': 'public'})
        self.assertFalse(refused(call(self.tools, 'cad_read')))
        self.client.put('/v1/local/classification', json={'classification': 'pending'})
        self.assertTrue(refused(call(self.tools, 'cad_read')))
        self.assertIn('has not been given a class', call(self.tools, 'cad_read')['error'])

    def test_class_persists_to_project_steve_on_first_save(self):
        self.server.context.pop('document_id', None)
        self.client.put('/v1/local/classification', json={'classification': 'internal'})
        created = self.client.post('/v1/documents', json={'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}}).json()
        self.assertEqual(self.client.get(f"/v1/documents/{created['id']}/classification").json(),
                         {'classification': 'internal', 'pending': False, 'legacy': False})
        state = json.loads((self.server.project_for(created['id']).folder / 'project.steve').read_text())
        self.assertEqual(state['classification'], 'internal')

    def test_a_copy_does_not_take_the_open_models_class_and_starts_pending(self):
        identifier = self.new_model()
        self.client.put(f'/v1/documents/{identifier}/classification', json={'classification': 'public'})
        self.server.context['classification'] = 'public'   # leftover from an unsaved session must not apply
        copy = self.server.create_document({'name': 'Plate copy', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})
        self.assertEqual(self.server.project_for(copy['id']).classification(),
                         {'classification': 'confidential', 'pending': True, 'legacy': False})

    def test_grok_cannot_set_or_guess_the_class(self):
        self.assertFalse(any('class' in name for name in self.tools.tools), self.tools.tools.keys())
        self.server.context.pop('document_id', None)
        self.client.put('/v1/local/classification', json={'classification': 'pending'})
        # A create body and a context sync must not be able to raise the class.
        created = self.client.post('/v1/documents', json={'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {},
                                                         'classification': 'public'}).json()
        self.assertTrue(self.client.get(f"/v1/documents/{created['id']}/classification").json()['pending'])
        self.server.context.pop('document_id', None)
        self.client.put('/v1/local/classification', json={'classification': 'pending', 'unsaved_key': 'new:a'})
        self.client.post('/v1/local/context', json={'document': {'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}},
                                                   'document_id': None, 'build_id': None, 'selection': [],
                                                   'classification': 'public', 'unsaved_key': 'new:a'})
        self.assertTrue(self.client.get('/v1/local/classification').json()['pending'])
        self.assertTrue(refused(call(self.tools, 'cad_read')))
        # cad_read must not reveal the class once one is chosen
        self.client.put('/v1/local/classification', json={'classification': 'internal', 'unsaved_key': 'new:a'})
        result = call(self.tools, 'cad_read')
        self.assertFalse(refused(result))
        self.assertNotIn('classification', json.dumps(result))
        self.assertNotIn('internal', json.dumps(result))

    def test_a_model_from_before_the_gate_is_confidential_through_the_route_until_chosen(self):
        identifier = self.new_model()
        folder = self.server.project_for(identifier).folder
        state = json.loads((folder / 'project.steve').read_text())
        state.pop('classification')                                                   # how a pre-gate model looks
        (folder / 'project.steve').write_text(json.dumps(state))
        self.assertEqual(self.client.get(f'/v1/documents/{identifier}/classification').json(),
                         {'classification': 'confidential', 'pending': False, 'legacy': True})
        self.assertTrue(refused(call(self.tools, 'cad_read')))
        self.assertIn('has not been given a class', call(self.tools, 'cad_read')['error'])
        self.assertNotIn('classification', json.loads((folder / 'project.steve').read_text()))  # still absent
        # A person can still set any of the three classes themselves; nothing auto-sets one.
        for level in ('public', 'internal', 'confidential'):
            state = json.loads((folder / 'project.steve').read_text())
            state.pop('classification', None)
            (folder / 'project.steve').write_text(json.dumps(state))
            done = self.client.put(f'/v1/documents/{identifier}/classification', json={'classification': level})
            self.assertEqual(done.status_code, 200, done.text)
            self.assertEqual(done.json(), {'classification': level, 'pending': False, 'legacy': False}, level)

    def test_a_linked_model_that_grok_may_not_read_stops_the_source_package(self):
        child = self.new_model()
        parent = self.server.create_document({'name': 'Parent', 'kind': 'design', 'code': CODE, 'files': {}, 'links': {
            'part': {'document_id': child, 'revision': 1}}})
        self.server.context.update(document_id=parent['id'], document=parent)
        self.server.project_for(parent['id']).set_classification('public')
        self.server.project_for(child).set_classification('confidential')
        self.assertIn('linked', call(self.tools, 'cad_source_package').get('error', ''))
        self.server.project_for(child).set_classification('internal')
        self.assertNotIn('error', call(self.tools, 'cad_source_package'))


if __name__ == '__main__':
    unittest.main()
