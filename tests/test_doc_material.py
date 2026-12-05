"""Materials through the document API: read from and written into the source (`model.material`), never stored beside it."""
import tempfile
import unittest
from fastapi.testclient import TestClient
from steve_desktop import doc_material
from steve_desktop.cad_document import bracket
from steve_desktop.cad_server import LocalCadServer

COMPONENT = 'from steve import Component\nfrom params import *  # noqa: F403\n\n{id} = Component("{id}", name="{id}")\n{id}.box("b1", 10, 10, 10)\n\nresult = {id}.result()\n'
LINKS = {}


class FileTests(unittest.TestCase):
    def test_set_replace_and_clear_a_part_level_material(self):
        code = COMPONENT.format(id='f001')
        self.assertEqual(doc_material.read_file(code), {'material': None, 'bodies': {}, 'editable': True})
        added, previous = doc_material.write_file(code, 'steel-a36')
        self.assertIsNone(previous)
        self.assertIn('f001.material("steel-a36")\n\nresult = f001.result()', added)
        self.assertEqual(doc_material.read_file(added)['material'], 'steel-a36')
        again, same = doc_material.write_file(added, 'steel-a36')
        self.assertEqual((again, same), (added, 'steel-a36'))
        swapped, was = doc_material.write_file(added, 'stainless-304')
        self.assertEqual(was, 'steel-a36')
        self.assertEqual(swapped.count('.material('), 1)
        cleared, was = doc_material.write_file(swapped, None)
        self.assertEqual((was, doc_material.read_file(cleared)['material']), ('stainless-304', None))
        self.assertNotIn('.material(', cleared)

    def test_body_overrides_stay_and_computed_or_foreign_source_is_refused(self):
        code = bracket()['code'].replace('result = model.result()', 'model.material("abs")\nmodel.material("pla", bodies=["upright"])\nresult = model.result()')
        info = doc_material.read_file(code)
        self.assertEqual((info['material'], info['bodies']), ('abs', {'upright': 'pla'}))
        changed, _ = doc_material.write_file(code, 'pc')
        self.assertEqual(doc_material.read_file(changed), {'material': 'pc', 'bodies': {'upright': 'pla'}, 'editable': True})
        computed = code.replace('model.material("abs")', 'model.material(pick)')
        self.assertFalse(doc_material.read_file(computed)['editable'])
        with self.assertRaisesRegex(ValueError, '^computed_material:'):
            doc_material.write_file(computed, 'pc')
        with self.assertRaisesRegex(ValueError, '^not_modeling_format:'):
            doc_material.write_file('x = 1\n', 'pc')
        self.assertEqual(doc_material.read_file('x = 1\n')['material'], None)

    def test_ids_are_quoted_safely(self):
        code, _ = doc_material.write_file(COMPONENT.format(id='f001'), 'my:abc-1')
        self.assertIn('f001.material("my:abc-1")', code)


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(self.temp.name)
        self.client = TestClient(self.server.app, headers={'x-steve-session': self.server.token})
        self.part = self.client.post('/v1/documents', json={**bracket(), 'message': 'First'}).json()
        files = {'params.py': '# p\n', 'components/f001.py': COMPONENT.format(id='f001'), 'components/f002.py': COMPONENT.format(id='f002')}
        self.design = self.client.post('/v1/documents', json={'name': 'D', 'kind': 'design', 'code': 'x = 1\n', 'files': files,
                                                              'links': {'signage': {'document_id': self.part['id'], 'revision': 1}}}).json()

    def tearDown(self):
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def edit(self, doc, body, expect=200):
        response = self.client.post(f"/v1/documents/{doc['id']}/material/edit", json=body)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def test_part_material_plan_then_save_makes_a_revision(self):
        planned = self.edit(self.part, {'material': 'aluminum-6061-t6', 'revision': 1})
        self.assertTrue(planned['changed'])
        self.assertEqual(planned['changes'], [{'target': 'document', 'from': None, 'to': 'aluminum-6061-t6', 'changed': True}])
        self.assertEqual(planned['message'], 'Changed material')
        # Nothing was saved by planning.
        self.assertEqual(self.client.get(f"/v1/documents/{self.part['id']}/material").json()['document']['material'], None)
        saved = self.client.put(f"/v1/documents/{self.part['id']}", json={**self.part, 'code': planned['code'], 'files': planned['files'], 'revision': 1}).json()
        self.assertEqual(saved['revision'], 2)
        view = self.client.get(f"/v1/documents/{self.part['id']}/material").json()
        self.assertEqual((view['revision'], view['document']['material'], view['document']['applies']), (2, 'aluminum-6061-t6', True))
        same = self.edit(self.part, {'material': 'aluminum-6061-t6'})
        self.assertFalse(same['changed'])
        self.assertIsNone(same['message'])
        cleared = self.edit(self.part, {'material': None})
        self.assertEqual(cleared['changes'][0]['from'], 'aluminum-6061-t6')

    def test_refusals(self):
        self.assertEqual(self.client.post('/v1/documents/' + self.part['id'] + '/material/edit', json={'material': 'steel-a36', 'revision': 9}).status_code, 409)
        for body in ({}, {'material': 5}, {'material': '  '}, {'components': {'f001': 'steel-a36'}}, {'components': []}):
            self.assertIn(self.client.post(f"/v1/documents/{self.part['id']}/material/edit", json=body).status_code, (422,), body)
        unknown = self.client.post(f"/v1/documents/{self.part['id']}/material/edit", json={'material': 'steel-a37'})
        self.assertEqual(unknown.status_code, 422)
        self.assertTrue(unknown.json()['detail'].startswith('unknown_material:'))
        self.assertIn('steel-a36', unknown.json()['detail'])
        self.assertTrue(self.client.post(f"/v1/documents/{self.design['id']}/material/edit", json={'material': 'steel-a36'}).json()['detail'].startswith('design_has_no_material:'))
        self.assertEqual(self.client.post('/v1/documents/nope/material/edit', json={'material': 'abs'}).status_code, 404)
        self.client.post('/v1/trash', json={'ids': [self.part['id']]})
        self.assertEqual(self.client.post(f"/v1/documents/{self.part['id']}/material/edit", json={'material': 'abs'}).status_code, 409)

    def test_design_components_linked_instances_and_custom_materials(self):
        custom = self.client.post('/v1/materials', json={'name': 'Mixed wall package', 'category': 'other', 'properties': {'density': 0.5}, 'library': 'acct_one'}).json()
        self.assertEqual(custom['library'], 'acct_one')
        self.assertTrue(custom['id'].startswith('my:'))
        # An update keeps the library it was made in.
        kept = self.client.put('/v1/materials/' + custom['id'], json={'name': 'Mixed wall package', 'category': 'other', 'properties': {'density': 0.6}}).json()
        self.assertEqual(kept['library'], 'acct_one')
        planned = self.edit(self.design, {'components': {'f001': 'steel-a36', 'f002': custom['id']}})
        self.assertEqual([(c['target'], c['to']) for c in planned['changes']], [('f001', 'steel-a36'), ('f002', custom['id'])])
        self.assertIn('f001.material("steel-a36")', planned['files']['components/f001.py'])
        self.assertEqual(planned['code'], 'x = 1\n')
        self.assertEqual(planned['message'], 'Changed material of 2 items')
        self.client.put(f"/v1/documents/{self.design['id']}", json={**self.design, 'code': planned['code'], 'files': planned['files'], 'revision': 1})
        # A custom material id that does not exist is refused; so is a component that is not the design's own, and a linked instance.
        self.assertTrue(self.edit(self.design, {'components': {'f001': 'my:nope'}}, 422)['detail'].startswith('unknown_material:'))
        self.assertTrue(self.edit(self.design, {'components': {'f009': 'abs'}}, 422)['detail'].startswith('no_such_component:'))
        linked = self.edit(self.design, {'components': {'signage': 'abs'}}, 422)['detail']
        self.assertTrue(linked.startswith('linked_instance:'), linked)
        self.assertIn(self.part['id'], linked)
        # A request is all or nothing: one refused target changes nothing.
        self.edit(self.design, {'components': {'f001': 'abs', 'signage': 'abs'}}, 422)
        view = self.client.get(f"/v1/documents/{self.design['id']}/material").json()
        self.assertEqual({k: v['material'] for k, v in view['components'].items()}, {'f001': 'steel-a36', 'f002': custom['id']})
        self.assertFalse(view['document']['applies'])
        # The linked instance shows its origin's CURRENT material (its latest revision), pinned revision beside it.
        planned = self.edit(self.part, {'material': 'abs'})
        self.client.put(f"/v1/documents/{self.part['id']}", json={**self.part, 'code': planned['code'], 'revision': 1})
        row = self.client.get(f"/v1/documents/{self.design['id']}/material").json()['linked_instances'][0]
        self.assertEqual((row['instance'], row['document_id'], row['pinned_revision'], row['latest_revision']), ('signage', self.part['id'], 1, 2))
        self.assertEqual((row['latest']['material'], row['pinned']['material']), ('abs', None))

    def test_material_density_is_the_one_the_build_uses(self):
        from steve.materials import Assignments, register
        register({'my:test-mix': {'name': 'Mix', 'category': 'other', 'properties': {'density': 0.5}}})
        assigned = Assignments()
        assigned.add('my:test-mix')
        self.assertEqual(assigned.body('', 2000)['mass'], 1.0)


if __name__ == '__main__':
    unittest.main()
