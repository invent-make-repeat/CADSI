"""Comments pinned to a document's geometry: add, list, reply, resolve and reopen, delete, For AI, who wrote it."""
import json
import tempfile
import unittest
from fastapi.testclient import TestClient
from steve_desktop.cad_document import bracket
from steve_desktop.cad_server import LocalCadServer

PICK = {'kind': 'face', 'description': 'Face 3 of Plate (planar, 40 × 20 mm)', 'component': 'plate', 'part_document_id': None,
        'topology_ref': 'F3', 'point': [1.5, 2, 3]}
AGENT = {'x-cadsi-who': json.dumps({'name': 'Casey', 'via': 'Claude (MCP)'})}
WEB = {'x-cadsi-who': json.dumps({'name': 'Casey', 'via': 'web'})}
ALICE = {'x-cadsi-who': json.dumps({'name': 'Alice', 'via': 'web', 'email': 'Alice@Example.INVALID'})}
BOB = {'x-cadsi-who': json.dumps({'name': 'Bob', 'via': 'web', 'email': 'bob@example.invalid'})}
OWN = {'x-cadsi-comment-scope': 'own'}


class CommentRoutes(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(self.temp.name)
        self.client = TestClient(self.server.app, headers={'x-steve-session': self.server.token})
        self.doc = self.client.post('/v1/documents', json={**bracket(), 'message': 'First'}).json()
        self.url = '/v1/documents/' + self.doc['id'] + '/comments'

    def tearDown(self):
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def add(self, body='Make this hole bigger', **extra):
        headers = extra.pop('headers', WEB)
        return self.client.post(self.url, json={'body': body, 'anchor': [PICK], 'branch': 'main', 'revision': 1, 'build_id': None, **extra}, headers=headers)

    def test_the_whole_cycle_the_panel_uses(self):
        self.assertEqual(self.client.get(self.url).json(), {'comments': []})
        made = self.add(for_agents=True)
        self.assertEqual(made.status_code, 201)
        thread = made.json()
        self.assertEqual((thread['body'], thread['author'], thread['status'], thread['for_agents'], thread['revision']),
                         ('Make this hole bigger', 'person', 'open', True, 1))
        self.assertEqual(thread['anchor'], [PICK])
        self.assertEqual(thread['who'], {'name': 'Casey', 'via': 'web'})
        reply = self.client.post(self.url, json={'body': 'Done, 6 mm now', 'parent_id': thread['id']}, headers=AGENT)
        self.assertEqual(reply.status_code, 201)
        self.assertEqual((reply.json()['author'], reply.json()['parent_id'], reply.json()['who']['via']), ('agent', thread['id'], 'Claude (MCP)'))
        listed = self.client.get(self.url + '?branch=main').json()['comments']
        self.assertEqual([(t['number'], len(t['replies'])) for t in listed], [(1, 1)])
        self.assertEqual(listed[0]['replies'][0]['body'], 'Done, 6 mm now')
        resolved = self.client.patch(f"{self.url}/{thread['id']}", json={'status': 'resolved'}, headers=WEB).json()
        self.assertEqual((resolved['status'], resolved['resolved_by'], resolved['resolution']['by']['name'], resolved['resolution']['revision']),
                         ('resolved', 'person', 'Casey', 1))
        self.assertEqual(self.client.get(self.url + '?status=open').json()['comments'], [])
        self.assertEqual(len(self.client.get(self.url + '?status=resolved').json()['comments']), 1)
        reopened = self.client.patch(f"{self.url}/{thread['id']}", json={'status': 'open'}).json()
        self.assertEqual((reopened['status'], reopened['resolved_by'], reopened['resolution']), ('open', None, None))
        self.assertEqual(self.client.delete(f"{self.url}/{reply.json()['id']}").status_code, 204)
        self.assertEqual(self.client.get(self.url).json()['comments'][0]['replies'], [])
        self.assertEqual(self.client.delete(f"{self.url}/{thread['id']}").status_code, 204)
        self.assertEqual(self.client.get(self.url).json(), {'comments': []})

    def test_numbers_branches_for_ai_and_mentions(self):
        first, second = self.add('One').json(), self.add('Two @ai please').json()
        self.assertEqual((first['number'], second['number'], first['for_agents'], second['for_agents']), (1, 2, False, True))
        self.client.delete(f"{self.url}/{first['id']}")
        self.assertEqual(self.add('Three').json()['number'], 3)          # the next number keeps counting after a delete
        self.add('On a branch', branch='wider')
        self.assertEqual(len(self.client.get(self.url).json()['comments']), 2)
        self.assertEqual(len(self.client.get(self.url + '?branch=wider').json()['comments']), 1)
        self.assertEqual([t['body'] for t in self.client.get(self.url + '?for_agents=true').json()['comments']], ['Two @ai please'])

    def test_resolving_on_a_branch_names_the_branch_and_an_agent_is_recorded(self):
        thread = self.add('Check', branch='wider').json()
        out = self.client.patch(f"{self.url}/{thread['id']}", json={'status': 'resolved'}, headers=AGENT).json()
        self.assertEqual((out['resolved_by'], out['resolution']['branch'], out['resolution']['by']['via']), ('agent', 'wider', 'Claude (MCP)'))

    def test_a_reply_to_a_reply_joins_the_thread_and_cannot_be_resolved_alone(self):
        thread = self.add().json()
        reply = self.client.post(self.url, json={'body': 'a', 'parent_id': thread['id']}).json()
        nested = self.client.post(self.url, json={'body': 'b', 'parent_id': reply['id']}).json()
        self.assertEqual(nested['parent_id'], thread['id'])
        self.assertEqual(self.client.patch(f"{self.url}/{reply['id']}", json={'status': 'resolved'}).status_code, 422)

    def test_bad_input_is_refused_and_missing_things_are_404(self):
        for body in ({'body': ''}, {'body': '   '}, {'body': 5}, {'body': 'x' * 4001}, {'body': 'a\x00b'}, {'body': 'ok', 'anchor': 'face'}, {'body': 'ok', 'anchor': [5]}):
            self.assertEqual(self.client.post(self.url, json=body).status_code, 422, body)
        self.assertEqual(self.client.post(self.url, json={'body': 'ok', 'parent_id': 'nope'}).status_code, 404)
        self.assertEqual(self.client.patch(self.url + '/nope', json={'status': 'resolved'}).status_code, 404)
        self.assertEqual(self.client.patch(self.url + '/nope', json={'status': 'done'}).status_code, 422)
        self.assertEqual(self.client.delete(self.url + '/nope').status_code, 404)
        self.assertEqual(self.client.get('/v1/documents/nope/comments').status_code, 404)
        self.assertEqual(self.client.post('/v1/documents/nope/comments', json={'body': 'ok'}).status_code, 404)
        self.assertEqual(self.client.get(self.url + '?status=bogus').status_code, 422)

    def test_anchor_is_cleaned_and_a_bad_point_is_dropped(self):
        made = self.add(anchor=[{'kind': 'edge', 'description': 'd' * 900, 'point': [1, 'x', 3]}] * 15).json()
        self.assertEqual(len(made['anchor']), 12)
        self.assertEqual((len(made['anchor'][0]['description']), made['anchor'][0]['point']), (600, None))

    def test_comments_are_kept_with_the_document_and_survive_a_restart(self):
        thread = self.add().json()
        other = self.client.post('/v1/documents', json={**bracket(), 'name': 'Other', 'message': 'First'}).json()
        self.assertEqual(self.client.get(f"/v1/documents/{other['id']}/comments").json(), {'comments': []})
        self.server.close()
        again = LocalCadServer(self.temp.name)
        with TestClient(again.app, headers={'x-steve-session': again.token}) as client:
            self.assertEqual([t['id'] for t in client.get(self.url).json()['comments']], [thread['id']])
        again.close()
        self.server = LocalCadServer(self.temp.name)
        self.client = TestClient(self.server.app, headers={'x-steve-session': self.server.token})

    def test_the_document_is_untouched(self):
        before = self.client.get('/v1/documents/' + self.doc['id']).json()
        self.add()
        after = self.client.get('/v1/documents/' + self.doc['id']).json()
        self.assertEqual((before['revision'], before['code']), (after['revision'], after['code']))

    def test_email_is_kept_for_ownership_and_never_returned(self):
        thread = self.add(headers=ALICE).json()
        self.assertEqual(thread['who'], {'name': 'Alice', 'via': 'web'})
        self.assertNotIn('email', thread['who'])
        self.assertTrue(thread['mine'] and thread['can_edit'] and thread['can_delete'])
        as_bob = self.client.get(self.url, headers=BOB).json()['comments'][0]
        self.assertFalse(as_bob['mine'] or as_bob['can_edit'])
        as_alice = self.client.get(self.url, headers=ALICE).json()['comments'][0]
        self.assertTrue(as_alice['mine'] and as_alice['can_edit'])

    def test_you_may_edit_your_own_comment_and_an_edited_marker_is_shown(self):
        thread = self.add('First wording', headers=ALICE).json()
        out = self.client.patch(f"{self.url}/{thread['id']}", json={'body': 'Better wording'}, headers=ALICE).json()
        self.assertEqual(out['body'], 'Better wording')
        self.assertTrue(out.get('edited_at'))
        self.assertEqual(out['who'], {'name': 'Alice', 'via': 'web'})
        self.assertNotIn('email', json.dumps(out))
        listed = self.client.get(self.url, headers=ALICE).json()['comments'][0]
        self.assertEqual((listed['body'], bool(listed.get('edited_at')), listed['can_edit']), ('Better wording', True, True))

    def test_you_cannot_edit_someone_elses_comment(self):
        thread = self.add('Alice only', headers=ALICE).json()
        refused = self.client.patch(f"{self.url}/{thread['id']}", json={'body': 'Hijack'}, headers=BOB)
        self.assertEqual(refused.status_code, 403)
        self.assertIn('own comments', refused.json()['detail'])
        self.assertEqual(self.client.get(self.url, headers=ALICE).json()['comments'][0]['body'], 'Alice only')

    def test_edit_and_delete_of_your_own_root_are_refused_once_someone_else_replies(self):
        thread = self.add('Please look', headers=ALICE).json()
        self.client.post(self.url, json={'body': "Looks good", 'parent_id': thread['id']}, headers=BOB)
        flags = self.client.get(self.url, headers={**ALICE, **OWN}).json()['comments'][0]
        self.assertTrue(flags['mine'])
        self.assertFalse(flags['can_edit'] or flags['can_delete'])
        edit = self.client.patch(f"{self.url}/{thread['id']}", json={'body': 'Changed my mind'}, headers=ALICE)
        self.assertEqual(edit.status_code, 403)
        self.assertIn('someone has replied', edit.json()['detail'])
        delete = self.client.delete(f"{self.url}/{thread['id']}", headers={**ALICE, **OWN})
        self.assertEqual(delete.status_code, 403)
        self.assertIn('someone has replied', delete.json()['detail'])
        self.assertEqual(self.client.get(self.url, headers=ALICE).json()['comments'][0]['body'], 'Please look')
        # a reply of your own stays yours to edit or delete
        mine = self.client.post(self.url, json={'body': 'Thanks', 'parent_id': thread['id']}, headers=ALICE).json()
        edited = self.client.patch(f"{self.url}/{mine['id']}", json={'body': 'Thanks!'}, headers=ALICE)
        self.assertEqual(edited.status_code, 200)
        self.assertEqual(edited.json()['body'], 'Thanks!')
        self.assertEqual(self.client.delete(f"{self.url}/{mine['id']}", headers={**ALICE, **OWN}).status_code, 204)

    def test_your_own_reply_to_yourself_does_not_lock_the_root(self):
        thread = self.add('Draft', headers=ALICE).json()
        self.client.post(self.url, json={'body': 'Adding context', 'parent_id': thread['id']}, headers=ALICE)
        flags = self.client.get(self.url, headers={**ALICE, **OWN}).json()['comments'][0]
        self.assertTrue(flags['can_edit'] and flags['can_delete'])
        out = self.client.patch(f"{self.url}/{thread['id']}", json={'body': 'Draft, clearer'}, headers=ALICE)
        self.assertEqual(out.status_code, 200)
        self.assertEqual(out.json()['body'], 'Draft, clearer')

    def test_own_scope_cannot_delete_someone_elses_comment(self):
        thread = self.add('Alice only', headers=ALICE).json()
        refused = self.client.delete(f"{self.url}/{thread['id']}", headers={**BOB, **OWN})
        self.assertEqual(refused.status_code, 403)
        self.assertIn('own comments', refused.json()['detail'])
        # without the own scope (Edit, an owner or Editor) they may still delete another person's comment
        self.assertEqual(self.client.delete(f"{self.url}/{thread['id']}", headers=BOB).status_code, 204)


if __name__ == '__main__':
    unittest.main()
