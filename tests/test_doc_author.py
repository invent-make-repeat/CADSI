"""Who made each saved version (a person or a Bot), and undoing a Bot's change without deleting anything."""
import json
import tempfile
import unittest
from fastapi.testclient import TestClient
from steve_desktop import doc_author
from steve_desktop.cad_document import bracket
from steve_desktop.cad_server import LocalCadServer

PERSON = {'x-cadsi-author': json.dumps({'kind': 'person', 'name': 'casey'})}
OTHER = {'x-cadsi-author': json.dumps({'kind': 'person', 'name': 'robin'})}
BOT = {'x-cadsi-author': json.dumps({'kind': 'bot', 'name': 'Agent01'})}


class AuthorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(self.temp.name)
        self.client = TestClient(self.server.app, headers={'x-steve-session': self.server.token})
        self.doc = self.client.post('/v1/documents', json={**bracket(), 'message': 'First'}, headers=PERSON).json()
        self.url = '/v1/documents/' + self.doc['id']

    def tearDown(self):
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def save(self, width, headers, revision):
        body = {**self.doc, 'code': self.doc['code'].replace('width = 80', f'width = {width}'), 'revision': revision}
        response = self.client.put(self.url, json=body, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def history(self):
        return self.client.get(self.url + '/history').json()['revisions']

    def test_parse_accepts_only_a_name_and_a_kind(self):
        self.assertEqual(doc_author.parse(json.dumps({'kind': 'bot', 'name': '  Agent  01 '})), {'kind': 'bot', 'name': 'Agent 01'})
        self.assertEqual(doc_author.parse(json.dumps({'kind': 'person', 'name': 'casey@example.invalid'})), {'kind': 'person', 'name': 'casey'})
        for raw in (None, '', 'nope', json.dumps({'kind': 'admin', 'name': 'x'}), json.dumps({'kind': 'bot', 'name': ''}), json.dumps(['bot'])):
            self.assertIsNone(doc_author.parse(raw), raw)
        self.assertEqual(len(doc_author.parse(json.dumps({'kind': 'bot', 'name': 'x' * 500}))['name']), 120)

    def test_person_and_bot_saves_are_attributed(self):
        self.save(90, BOT, 1)
        self.save(95, PERSON, 2)
        by = [r.get('by') for r in self.history()]
        self.assertEqual(by, [{'name': 'casey', 'via': 'web', 'bot': False}, {'name': 'Agent01', 'via': 'Bot', 'bot': True},
                              {'name': 'casey', 'via': 'web', 'bot': False}])
        # A body can't claim an author; without the header nothing is recorded (older versions show nothing).
        body = {**self.doc, 'revision': 3, 'author': {'kind': 'bot', 'name': 'Forged'}}
        plain = self.client.put(self.url, json=body).json()
        self.assertNotIn('author', plain)
        self.assertNotIn('by', self.history()[0])
        made = self.client.post('/v1/documents', json={**bracket(), 'author': {'kind': 'person', 'name': 'Forged'}}).json()
        self.assertNotIn('author', made)

    def test_properties_change_is_attributed(self):
        response = self.client.put(self.url + '/properties', json={'part_number': 'P-1'}, headers=BOT)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.history()[0]['by']['name'], 'Agent01')

    def test_undo_creates_a_new_version_and_deletes_nothing(self):
        before = self.client.get(self.url).json()['code']
        bot = self.save(120, BOT, 1)
        undone = self.client.post(self.url + '/history/undo', json={'commit_id': '2', 'revision': 2}, headers=OTHER)
        self.assertEqual(undone.status_code, 200, undone.text)
        reply = undone.json()
        self.assertEqual((reply['undone'], reply['restored_from'], reply['rolled_back']), (2, 1, 0))
        self.assertEqual(reply['document']['revision'], 3)
        self.assertEqual(reply['document']['code'], before)
        self.assertEqual(reply['document']['author'], {'kind': 'person', 'name': 'robin'})
        revisions = self.history()
        self.assertEqual([r['revision'] for r in revisions], [3, 2, 1])
        self.assertEqual(revisions[0]['by'], {'name': 'robin', 'via': 'web', 'bot': False})
        self.assertIn('Agent01', revisions[0]['message'])
        self.assertEqual(self.client.get(self.url + '/history/2').json()['document']['code'], bot['code'])

    def test_undo_with_later_changes_needs_confirmation(self):
        original = self.client.get(self.url).json()['code']
        self.save(120, BOT, 1)
        self.save(130, PERSON, 2)
        self.save(140, PERSON, 3)
        refused = self.client.post(self.url + '/history/undo', json={'commit_id': 2, 'revision': 4}, headers=PERSON)
        self.assertEqual(refused.status_code, 409)
        self.assertEqual(refused.json()['detail']['later'], 2)
        self.assertEqual(self.client.get(self.url).json()['revision'], 4)
        done = self.client.post(self.url + '/history/undo', json={'commit_id': 2, 'revision': 4, 'later': 2}, headers=PERSON).json()
        self.assertEqual((done['document']['revision'], done['document']['code'], done['rolled_back']), (5, original, 2))
        self.assertEqual(len(self.history()), 5)

    def test_undo_refusals(self):
        self.save(120, PERSON, 1)
        self.assertEqual(self.client.post(self.url + '/history/undo', json={'commit_id': 2, 'revision': 2}, headers=PERSON).status_code, 422, 'a person change')
        self.save(125, BOT, 2)
        self.assertEqual(self.client.post(self.url + '/history/undo', json={'commit_id': 3, 'revision': 2}, headers=PERSON).status_code, 409, 'stale revision')
        self.assertEqual(self.client.post(self.url + '/history/undo', json={'commit_id': 3, 'revision': 3}, headers=BOT).status_code, 403, 'a Bot may not undo')
        self.assertEqual(self.client.post(self.url + '/history/undo', json={'commit_id': 9, 'revision': 3}, headers=PERSON).status_code, 404)
        made = self.client.post('/v1/documents', json=bracket(), headers=BOT).json()
        self.assertEqual(self.client.post(f"/v1/documents/{made['id']}/history/undo", json={'commit_id': 1, 'revision': 1}, headers=PERSON).status_code, 422, 'nothing before a Bot-created document')
        self.client.post('/v1/trash', json={'ids': [self.doc['id']]})
        self.assertEqual(self.client.post(self.url + '/history/undo', json={'commit_id': 3, 'revision': 3}, headers=PERSON).status_code, 409, 'in the Trash')
        self.assertEqual(self.client.get(self.url).json()['revision'], 3)


if __name__ == '__main__':
    unittest.main()
