"""xAI provider against a local OpenAI-compatible server. No real API key."""
import asyncio
import json
import logging
import re
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import httpx
import httpx2
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTProvider

from steve_desktop.app import Window
from steve_desktop.chat_ui import safe_error
from steve_desktop.diagnostics import Diagnostics, report_error
from steve_desktop.runtime import chat
from steve_desktop.service import AppError, ModelChoice, Service
from steve_desktop.vault import Vault
from steve_desktop import xai, xai_auth

APP = QApplication.instance() or QApplication([])
TOKEN = 'xai-unit-test-token'
LEGACY = 'xai-legacy-key-unit-test'


def sign_in(vault, token=TOKEN):
    xai_auth.store(vault, {'access_token': token, 'refresh_token': 'xai-refresh-unit-test', 'id_token': '', 'expires_in': 3600})
CATALOG = {
    'object': 'list',
    'data': [
        {'id': 'grok-imagine-image', 'object': 'model', 'image_price': 10, 'owned_by': 'xai'},
        {'id': 'embed-1', 'object': 'model', 'owned_by': 'xai'},
        {'id': 'grok-test', 'object': 'model', 'owned_by': 'xai', 'completion_text_token_price': 25,
         'prompt_text_token_price': 10, 'capabilities': {'reasoning_effort': ['low', 'high'], 'default_reasoning_effort': 'low'}},
        {'id': 'grok-vision', 'object': 'model', 'owned_by': 'xai', 'completion_text_token_price': 5,
         'prompt_image_token_price': 5},
    ],
}
PLATE = {'kind': 'part', 'name': 'plate', 'code': 'result = 1'}


def classified_folder(base, level='internal'):
    """A saved model folder whose project.steve has a class Grok may use, for fake projects (the class gate reads it)."""
    folder = Path(base) / ('classified-' + level)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'project.steve').write_text(json.dumps({'schema': 1, 'name': 'plate', 'revisions': [], 'cursor': -1, 'classification': level}), encoding='utf-8')
    return folder


class _Api(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(('127.0.0.1', 0), _Handler)
        self.key = TOKEN
        self.models_status = 200
        self.chat_status = 200
        self.paths = []
        self.authorizations = []
        self.bodies = []


class _Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def do_GET(self):
        path = urlsplit(self.path).path.rstrip('/')
        self.server.paths.append(path)
        self.server.authorizations.append(self.headers.get('Authorization', ''))
        if path != '/v1/models':
            return self._send(404, {'error': 'missing'})
        if self.server.models_status != 200:
            return self._send(self.server.models_status, {'error': {'message': self.server.key}})
        self._send(200, CATALOG)

    def do_POST(self):
        path = urlsplit(self.path).path.rstrip('/')
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        self.server.paths.append(path)
        self.server.authorizations.append(self.headers.get('Authorization', ''))
        self.server.bodies.append(raw)
        if not path.endswith('/chat/completions'):
            return self._send(404, {'error': 'missing'})
        if self.server.chat_status != 200:
            return self._send(self.server.chat_status, {'error': {'message': self.server.key, 'code': self.server.chat_status}})
        request = json.loads(raw)
        messages = request.get('messages') or []
        if any(item.get('role') == 'tool' for item in messages):
            message = {'role': 'assistant', 'content': 'Built the plate.'}
            finish = 'stop'
        else:
            message = {'role': 'assistant', 'content': None, 'tool_calls': [{
                'id': 'call_build', 'type': 'function',
                'function': {'name': 'cad_build', 'arguments': json.dumps({
                    'document': PLATE, 'expected_revision': 'rev-7'})}}]}
            finish = 'tool_calls'
        self._send(200, {
            'id': 'chatcmpl-test', 'object': 'chat.completion', 'created': 0,
            'model': request.get('model') or 'grok-test',
            'choices': [{'index': 0, 'message': message, 'finish_reason': finish}],
            'usage': {'prompt_tokens': 3, 'completion_tokens': 2, 'total_tokens': 5}})

    def _send(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        return


class Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        self.lines.append(self.format(record))


def _listen():
    server = _Api()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


class XaiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.vault = Vault(Path(self.temp.name) / 'auth.dpapi')
        self.service = Service(self.vault)
        self.api = _listen()
        self.addCleanup(self.api.shutdown)
        self.addCleanup(self.api.server_close)
        self.base = f'http://127.0.0.1:{self.api.server_address[1]}/v1'
        issuer = patch.object(xai_auth, 'ISSUER', f'http://127.0.0.1:{self.api.server_address[1]}')  # sign-out must never reach the real xAI
        issuer.start()
        self.addCleanup(issuer.stop)
        xai_auth._cache.clear()
        self.logs = Capture()
        logging.getLogger().addHandler(self.logs)
        logging.getLogger().setLevel(logging.DEBUG)
        self.addCleanup(logging.getLogger().removeHandler, self.logs)

    def assert_secret_hidden(self, *chunks):
        for chunk in chunks:
            self.assertNotIn(TOKEN, chunk if isinstance(chunk, str) else chunk.decode())
        self.assertFalse(any(TOKEN in line for line in self.logs.lines))

    def test_chat_models_drop_image_and_embedding_entries(self):
        models = xai.chat_models(CATALOG)
        self.assertEqual([item.slug for item in models], ['grok-test', 'grok-vision'])
        self.assertEqual([item['effort'] for item in models[0].supported_reasoning_levels], ['low', 'high'])
        self.assertEqual(models[0].default_reasoning_level, 'low')
        with self.assertRaises(AppError):
            xai.chat_models({'models': []})

    def test_model_listing_statuses_and_header(self):
        async def once(status):
            self.api.models_status = status
            return await xai.list_models(TOKEN, base_url=self.base)
        models = asyncio.run(once(200))
        self.assertEqual(models[0].slug, 'grok-test')
        self.assertEqual(self.api.authorizations[-1], f'Bearer {TOKEN}')
        self.assert_secret_hidden(json.dumps([item.model_dump() for item in models]))
        for status, snippet in ((401, 'rejected your sign-in'), (403, 'not allowed to use Grok'),
                                (429, 'usage limit'), (500, 'HTTP 500')):
            with self.assertRaises(AppError) as caught:
                asyncio.run(once(status))
            self.assertIn(snippet, str(caught.exception))
            self.assert_secret_hidden(str(caught.exception))
            self.assertEqual(caught.exception.status, status)

    def test_sign_in_roundtrip_chatgpt_logout_and_ciphertext(self):
        sign_in(self.vault)
        self.assertNotIn(TOKEN.encode(), self.vault.path.read_bytes())
        self.assertTrue(xai.configured(self.vault))
        self.assertEqual(asyncio.run(xai.bearer(self.vault)), TOKEN)
        from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTCredentials
        credentials = OpenAIChatGPTCredentials(client_id='test-client', access_token='secret-access',
                                               refresh_token='secret-refresh', scope='chatgpt.tokens.use.direct')
        asyncio.run(self.service.source.save(credentials))
        self.assertTrue(xai.configured(self.vault))
        self.service.logout()
        stored = self.vault.load()
        self.assertNotIn('credentials', stored)
        self.assertIn(xai_auth.FIELD, stored)  # the xAI sign-in is a separate account
        xai_auth.sign_out(self.vault)
        self.assertIsNone(self.vault.load().get(xai_auth.FIELD))
        self.assertFalse(xai.configured(self.vault))

    def test_no_api_key_path_remains_and_a_legacy_key_is_ignored(self):
        for name in ('save_key', 'load_key', 'delete_key', 'clean_key', 'KEY_FIELD', 'KIND'):
            self.assertFalse(hasattr(xai, name), name)
        root = Path(xai.__file__).parent
        for module in ('xai.py', 'xai_auth.py', 'service.py', 'runtime.py', 'app.py', 'chat_ui.py'):
            text = (root / module).read_text(encoding='utf-8')
            for word in ('load_key', 'save_key', 'delete_key', 'clean_key', 'KIND['):
                self.assertNotIn(word, text, f'{module}: {word}')
            self.assertIsNone(re.search(r'(?<!LEGACY_)KEY_FIELD', text), module)
        text = (root / 'cad_assistant.py').read_text(encoding='utf-8')
        self.assertNotIn('/xai/key', text)
        self.assertNotIn('save_xai', text)
        for message in (xai_auth.NOT_ELIGIBLE, xai_auth.PLAN_BLOCKED, xai_auth.NOT_SIGNED_IN, xai_auth.RELOGIN, xai_auth.LIMIT_REACHED,
                        *(xai.failure_message('chat', status) for status in (401, 403, 429, 500))):
            self.assertNotIn('api key', message.lower())
            self.assertNotIn('console.x.ai', message)
        # an old build left a key in the vault: it is not a credential any more
        self.vault.save({'host_id': 'urn:uuid:1', xai_auth.LEGACY_KEY_FIELD: LEGACY})
        self.assertFalse(xai.configured(self.vault))
        with self.assertRaises(xai_auth.OAuthError) as caught:
            asyncio.run(xai.bearer(self.vault))
        self.assertEqual(caught.exception.code, 'signed_out')
        self.assertIn('Sign in with xAI', str(caught.exception))
        self.assertNotIn(LEGACY, str(caught.exception))
        snapshot = xai_auth.DeviceLogin(self.vault).snapshot()
        self.assertEqual((snapshot['state'], snapshot['signed_in']), ('idle', False))
        self.assertIn('Sign in with xAI', snapshot['message'])
        self.assertNotIn(LEGACY, json.dumps(snapshot))
        with patch('steve_desktop.xai.BASE_URL', self.base):
            with self.assertRaises(Exception) as chat_error:
                asyncio.run(chat(self.service.source, 'grok-test', 'Hi', [], {}, lambda *args: True, lambda *_: None, provider='xai'))
        message = safe_error(chat_error.exception, 'xai')
        logged = report_error(chat_error.exception, self.temp.name, 'Assistant request', source=self.service.source, provider='xai')
        self.assertIn('Sign in with xAI', message)
        self.assertEqual(self.api.paths, [])  # nothing was sent to xAI with the old key
        for chunk in (message, logged):
            self.assertNotIn(LEGACY, chunk)
        self.assertFalse(any(LEGACY in line for line in self.logs.lines))
        self.assertEqual(self.api.authorizations, [])
        # it is removed from the vault on the next sign-in, and on sign-out
        sign_in(self.vault)
        self.assertNotIn(xai_auth.LEGACY_KEY_FIELD, self.vault.load())
        self.vault.save({**self.vault.load(), xai_auth.LEGACY_KEY_FIELD: LEGACY})
        xai_auth.sign_out(self.vault)
        self.assertNotIn(xai_auth.LEGACY_KEY_FIELD, self.vault.load())
        self.vault.save({'host_id': 'urn:uuid:1', xai_auth.LEGACY_KEY_FIELD: LEGACY})
        self.service.logout()
        self.assertNotIn(xai_auth.LEGACY_KEY_FIELD, self.vault.load())

    def test_tool_call_builds_and_errors_hide_the_token(self):
        project = type('Project', (), {'calls': [], 'folder': classified_folder(self.temp.name)})()
        def build(document, expected_revision=None, message='Model updated', cancel=None):
            project.calls.append((document, expected_revision, message))
            return {'revision': 'rev-8', 'status': 'built'}
        project.build = build
        sign_in(self.vault)
        activity = []
        with patch('steve_desktop.xai.BASE_URL', self.base), patch('steve_desktop.cad_live.project_for_tools', return_value=project), \
             patch('steve_desktop.runtime.OpenAIChatGPTProvider') as chatgpt:
            output, _ = asyncio.run(chat(
                self.service.source, 'grok-test', 'Build a plate', [],
                {'_cad_project': self.temp.name, '_data_dir': self.temp.name},
                lambda *args: True, activity.append, provider='xai'))
        chatgpt.assert_not_called()
        self.assertEqual(output, 'Built the plate.')
        self.assertEqual(project.calls, [(PLATE, 'rev-7', 'CAD SI updated the model')])
        self.assertTrue(any('Completed · CAD / cad_build' in line for line in activity))
        self.assertIn(f'Bearer {TOKEN}', self.api.authorizations)
        self.assert_secret_hidden(output, json.dumps(activity))
        self.api.chat_status = 401
        with patch('steve_desktop.xai.BASE_URL', self.base):
            with self.assertRaises(Exception) as caught:
                asyncio.run(chat(self.service.source, 'grok-test', 'Again', [],
                                 {'_data_dir': self.temp.name}, lambda *args: True, activity.append, provider='xai'))
        message = safe_error(caught.exception, 'xai')
        logged = report_error(caught.exception, self.temp.name, 'Assistant request', source=self.service.source, provider='xai')
        self.assertIn('rejected your sign-in', message)
        self.assert_secret_hidden(message, logged, json.dumps(Diagnostics(self.temp.name).read()))
        self.assertNotIn(TOKEN.encode(), (Path(self.temp.name) / 'logs' / 'steve_desktop.diagnostics.dpapi').read_bytes())
        for status, snippet in ((403, 'not allowed to use Grok'), (429, 'usage limit'), (500, 'HTTP 500')):
            self.api.chat_status = status
            with patch('steve_desktop.xai.BASE_URL', self.base):
                with self.assertRaises(Exception) as caught:
                    asyncio.run(chat(self.service.source, 'grok-test', 'Again', [], {}, lambda *args: True, lambda *_: None, provider='xai'))
            self.assertIn(snippet, safe_error(caught.exception, 'xai'))
            self.assert_secret_hidden(safe_error(caught.exception, 'xai'))

    def test_grok_gets_a_larger_step_budget_and_cad_errors_say_how_to_recover(self):
        from steve_desktop import runtime
        from steve_desktop.cad_service import cad_tools
        self.assertEqual((runtime.usage_limits('xai').request_limit, runtime.usage_limits('xai').tool_calls_limit), (32, 40))
        self.assertEqual((runtime.usage_limits('openai').request_limit, runtime.usage_limits('openai').tool_calls_limit), (16, 20))
        project = type('Project', (), {'folder': classified_folder(self.temp.name)})()
        def build(document, expected_revision=None, message='', cancel=None):
            raise ValueError("Sketch.rect() got an unexpected keyword argument 'centered'")
        project.build = build
        with patch('steve_desktop.cad_live.project_for_tools', return_value=project):
            tools = cad_tools(self.temp.name, lambda *args: True, lambda *_: None).tools
            failed = asyncio.run(tools['cad_build'].function(document=PLATE, expected_revision='rev-7'))
            missing = tools['cad_api_reference'].function('Model', 'countersink')
            found = tools['cad_api_reference'].function('Model', 'hole')
        self.assertIn('unexpected keyword', failed['error'])
        self.assertIn('cad_api_reference', failed['hint'])
        self.assertIn("no method 'countersink'", missing['error'])
        self.assertIn('hole', missing['error'])
        self.assertEqual([item['name'] for item in found['methods']], ['hole'])

    def test_hole_kinds_are_documented_and_grok_must_verify_the_cone(self):
        from steve_desktop.cad_service import cad_tools
        with patch('steve_desktop.cad_live.project_for_tools', return_value=object()):
            tools = cad_tools(self.temp.name, lambda *args: True, lambda *_: None).tools
        for notes in (tools['cad_api_reference'].function('Model', 'hole')['notes'],
                      tools['cad_api_reference'].function('Model')['notes']):
            for word in ("kind='countersink'", 'csk_diameter', 'csk_angle', 'cbore_diameter', 'CONE', '{id}.csk(i)', 'cskHole', 'cboreHole', "thread='M6'", 'tap-drill'):
                self.assertIn(word, notes)
        reference = tools['cad_api_reference'].function
        for method, words in (('fillet', ("select(edges", "'#Z'", 'edge(plate.top|plate.front)', 'not Python')), ('chamfer', ('%LINE', 'DIRECTLY', 'wall(0)')),
                              ('box', ('centred', 'z=+3', "op='cut'", 'keep_tools', 'never assume', 'Center()', 'tapers to a sharp edge')), ('circular_pattern', ('ONE feature', 'unique')),
                              ('point_pattern', ('absolute=True',)), ('split', ('move',)), ('sweep', ("path sketch on 'XZ'", 'NEGATIVE'))):
            notes = reference('Model', method)['notes']
            for word in words:
                self.assertIn(word.replace('not Python', 'not a Python'), notes)
        for word in ('HALF the width', 'centre-to-FLAT', 'closed=True|False'):
            self.assertIn(word, reference('Sketch')['notes'])
        self.assertNotIn('notes', reference('Component'))
        self.assertNotIn('notes', reference('Model', 'feature'))
        stale = type('Project', (), {'read': lambda self: {'revision': 'rev-9'}, 'folder': classified_folder(self.temp.name)})()
        def build_stale(document, expected_revision=None, message='', cancel=None):
            raise ValueError('The open document changed or is still updating. Read it again before editing.')
        stale.build = build_stale
        with patch('steve_desktop.cad_live.project_for_tools', return_value=stale):
            changed = asyncio.run(cad_tools(self.temp.name, lambda *args: True, lambda *_: None).tools['cad_build'].function(
                document=PLATE, expected_revision='rev-7'))
        self.assertEqual(changed['current_revision'], 'rev-9')
        seen = {}
        def capture(provider):
            def reply(messages, info):
                seen[provider] = info.instructions
                return ModelResponse(parts=[TextPart('ok')])
            return FunctionModel(reply)
        sign_in(self.vault)
        for provider in ('xai', 'openai'):
            with patch('steve_desktop.runtime.OpenAIChatGPTProvider'):
                asyncio.run(chat(self.service.source, 'm', 'Countersink the holes', [], {'_cad_project': self.temp.name,
                                 '_data_dir': self.temp.name}, lambda *args: True, lambda *_: None,
                                 model_override=capture(provider), provider=provider))
        self.assertIn('CONE faces', seen['xai'])
        self.assertIn('never just enlarge the diameter', seen['xai'])
        self.assertIn('plain strings', seen['xai'])
        self.assertIn('keep every existing feature', seen['xai'])
        self.assertNotIn('plain strings', seen['openai'])
        self.assertNotIn('CONE faces', seen['openai'])
        self.assertNotIn('Seat the underside of the head', seen['openai'])
        self.assertNotIn('makeCompound', seen['openai'])

    def test_edit_guard_warns_when_existing_holes_vanish_and_grok_knows_front_is_minus_y(self):
        from steve_desktop import runtime
        from steve_desktop.cad_service import cad_tools, edit_warning, vanished_features
        wall = lambda x, y: {'type': 'CYLINDER', 'center': [x, y, 0.0]}
        before = {'faces': [{'type': 'PLANE', 'center': [0, 0, 3]}] + [wall(x, y) for x in (-30, 30) for y in (-15, 15)] + [wall(38.5, 23.5)]}
        kept = {'faces': before['faces'] + [{'type': 'CONE', 'center': [0, -3, 2]}, wall(0, -3)]}
        lost = {'faces': [f for f in before['faces'] if f['center'][:2] not in ([-30, -15], [30, 15], [-30, 15], [30, -15])] + [{'type': 'CONE', 'center': [0, -3, 2]}, wall(0, -3)]}
        self.assertEqual(vanished_features(before, kept), [])
        self.assertIsNone(edit_warning(before, kept))
        self.assertEqual(len(vanished_features(before, lost)), 4)
        self.assertIn('EDIT CHECK: 4', edit_warning(before, lost))
        self.assertIn('x=-30', edit_warning(before, lost))

        self.assertTrue(all(runtime.wants_change(t) for t in ('Remove the four corner holes.', 'move the holes inward 2 mm', 'Replace the holes with X', 'Change the holes to 8 mm diameter',
                                                              'resize them', 'delete the boss')))
        self.assertFalse(any(runtime.wants_change(t) for t in ('Place a 12mm countersunk hole in the center of the top, offset 3 mm toward the front',
                                                               'Add a boss on the top', 'Cut a pocket 20 x 10 x 2 mm')))
        footprint = lambda w: {'bounds': [-w / 2, w / 2, -25, 25, -3, 3]}
        old_part = {**before, **footprint(80)}
        self.assertIsNotNone(edit_warning(old_part, {**lost, **footprint(80)}))
        self.assertIsNone(edit_warning(old_part, {**lost, **footprint(60)}))  # different footprint: a replacement
        self.assertIsNone(edit_warning(before, {'faces': [wall(0, 0)]}))  # nothing survived: a replacement
        folder = classified_folder(self.temp.name)
        class Project:
            def __init__(self, after):
                self.geometry, self.after, self.folder = before, after, folder
            def inspect(self, entity=None, expected_revision=None, cancel=None):
                return self.geometry
            def build(self, document, expected_revision=None, message='', cancel=None):
                self.geometry = self.after
                return {'revision': 'r2'}
        for after, guard, expect_warning in ((kept, True, False), (lost, True, True), (lost, False, False)):
            with patch('steve_desktop.cad_live.project_for_tools', return_value=Project(after)):
                tools = cad_tools(self.temp.name, lambda *args: True, lambda *_: None, guard=guard).tools
                built = asyncio.run(tools['cad_build'].function(document=PLATE))
            self.assertEqual('edit_warning' in built, expect_warning, (guard, built))
            if expect_warning:
                self.assertIn('EDIT CHECK', built['edit_warning'])
                self.assertIn('advisory', built['edit_warning'])
        for word in ('front=-Y', 'y=-3', 'toward the back\" means y=+5', 'ONE new hole', 'keep ALL existing code lines', 'edit_warning', 'null topology_ref', 'cskHole(diameter, cskDiameter, cskAngle)', 'OVERRIDES the keep-everything rule', 'do not refuse', '.vertices("<Y")', 'pushPoints', 'buried', 'adds holes and removes nothing', 'nothing was removed', 'Seat the underside of the head', 'makeCompound', 'vertices(">X")', 'STEP File could not be loaded', 'shank UNDER the head'):
            self.assertIn(word, runtime.XAI_CAD_NOTE)
        for word in ('REPLY STYLE', 'one or two short plain sentences', 'Done. The plate is now 11 mm thick.', 'revision ids, hashes', 'only if the user asks'):
            self.assertIn(word, runtime.XAI_CAD_NOTE)
        with patch('steve_desktop.cad_live.project_for_tools', return_value=object()):
            notes = cad_tools(self.temp.name, lambda *args: True, lambda *_: None).tools['cad_api_reference'].function('Model')['notes']
        self.assertIn('front=-Y', notes)

    def test_chatgpt_path_is_unchanged(self):
        async def model(messages, info):
            return ModelResponse(parts=[TextPart('ok')])
        with patch('steve_desktop.runtime.OpenAIChatGPTProvider', wraps=OpenAIChatGPTProvider) as made:
            output, _ = asyncio.run(chat(self.service.source, 'test', 'Hi', [], {}, lambda *args: True, lambda *_: None,
                                         model_override=FunctionModel(model)))
        self.assertEqual(output, 'ok')
        made.assert_called()
        self.assertFalse(any('/chat/completions' in path for path in self.api.paths))
        sign_in(self.vault)

        def respond(request):
            self.assertEqual(str(request.url), 'https://api.openai.com/v1/models')
            self.assertNotIn(TOKEN, request.headers.get('authorization', ''))
            return httpx2.Response(200, json={'models': [{'slug': 'gpt', 'display_name': 'GPT', 'visibility': 'list'}]})
        client = httpx2.AsyncClient(transport=httpx2.MockTransport(respond))
        from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTCredentials
        asyncio.run(self.service.source.save(OpenAIChatGPTCredentials(
            client_id='test-client', access_token='secret-access', refresh_token='secret-refresh',
            scope='chatgpt.tokens.use.direct')))
        with patch('steve_desktop.service.AsyncClient', return_value=client):
            self.assertEqual(asyncio.run(self.service.models())[0].slug, 'gpt')


class XaiWindowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.window = Window(Service(Vault(Path(self.temp.name) / 'auth.dpapi')))
        self.window.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        self.bridge = self.window.local_assistant
        self.api = _listen()
        self.base = f'http://127.0.0.1:{self.api.server_address[1]}/v1'
        self.issuer = patch.object(xai_auth, 'ISSUER', f'http://127.0.0.1:{self.api.server_address[1]}')  # sign-out must never reach the real xAI
        self.issuer.start()
        xai_auth._cache.clear()

    def tearDown(self):
        self.issuer.stop()
        if self.window.chat_panel.busy:
            self.window.chat_panel.stop_run()
            self.wait(lambda: not self.window.chat_panel.busy)
        self.api.shutdown()
        self.api.server_close()
        self.window.close()
        APP.processEvents()
        self.temp.cleanup()

    def wait(self, predicate):
        end = time.monotonic() + 20
        while not predicate():
            self.assertLess(time.monotonic(), end)
            APP.processEvents()
            time.sleep(0.01)

    def test_settings_api_has_no_key_routes_and_runs_use_xai(self):
        server = self.window.cad_panel.server
        seen = []
        sign_in(self.window.service.vault)

        def requests():
            with httpx.Client(base_url=server.url, timeout=20) as client:
                client.headers['X-Steve-Session'] = server.token
                self.api.models_status = 200
                refreshed = client.post('/v1/assistant/xai/models')
                seen.append(client.get('/v1/assistant/config'))
                seen.append(refreshed)
                seen.append(client.get('/v1/assistant/xai/oauth'))
                seen.append(client.put('/v1/assistant/xai/key', json={'api_key': LEGACY}))
                seen.append(client.delete('/v1/assistant/xai/key'))
                seen.append(self.window.service.vault.path.read_bytes())
                self.api.models_status = 403
                seen.append(client.post('/v1/assistant/xai/models'))
                seen.append(client.delete('/v1/assistant/xai/oauth'))
                seen.append(client.get('/v1/assistant/config'))
                seen.append(client.post('/v1/assistant/xai/models'))
        with patch('steve_desktop.xai.BASE_URL', self.base):
            with ThreadPoolExecutor(1) as pool:
                future = pool.submit(requests)
                self.wait(future.done)
                future.result()
        config, refreshed, status, put, delete, ciphertext, plan_blocked, signed_out, config_after, not_signed_in = seen
        provider = config.json()['providers'][1]
        self.assertEqual(provider['id'], 'xai')
        self.assertTrue(provider['configured'])
        self.assertNotIn('api_key', provider)
        self.assertEqual(provider['models'][0]['id'], 'grok-test')
        self.assertEqual(config.json()['providers'][0]['id'], 'openai')
        self.assertEqual(refreshed.json(), {'configured': True})
        self.assertTrue(status.json()['signed_in'])
        self.assertIn(put.status_code, (404, 405))   # the key routes are gone
        self.assertIn(delete.status_code, (404, 405))
        self.assertEqual(plan_blocked.status_code, 403)
        self.assertIn('not allowed to use Grok', plan_blocked.json()['detail'])
        self.assertFalse(signed_out.json()['signed_in'])
        self.assertEqual(signed_out.json()['state'], 'idle')
        self.assertFalse(config_after.json()['providers'][1]['configured'])
        self.assertEqual(config_after.json()['providers'][1]['models'], [])
        self.assertEqual(not_signed_in.status_code, 401)
        self.assertIn('Sign in with xAI', not_signed_in.json()['detail'])
        blob = json.dumps([item.text for item in (config, refreshed, status, put, delete, plan_blocked, signed_out, config_after, not_signed_in)])
        for secret in (TOKEN, LEGACY, 'xai-refresh-unit-test'):
            self.assertNotIn(secret, blob)
        self.assertNotIn(TOKEN.encode(), ciphertext)
        sign_in(self.window.service.vault)
        self.window.service.xai_catalog = [ModelChoice(
            slug='grok-test', display_name='grok-test', visibility='list',
            supported_reasoning_levels=[{'effort': 'low'}])]
        received = []

        async def fake(source, model, prompt, history, settings, approve, activity, delta=None, model_override=None, provider='openai'):
            received.append((provider, model, settings.get('reasoning_effort')))
            return 'ok', []
        conversation = self.bridge.create()
        with patch('steve_desktop.chat_ui.chat', fake):
            self.bridge.start({'request_id': 'grok', 'conversation_id': conversation['conversation_id'],
                               'message': 'Build a plate', 'provider': 'xai', 'model': 'grok-test', 'effort': 'low'})
            self.wait(lambda: not self.window.chat_panel.busy)
        self.assertEqual(received, [('xai', 'grok-test', 'low')])
        self.assertEqual(self.bridge.get_run('grok')['provider'], 'xai')
        self.assertEqual(self.bridge.preferences({'default_model': {'provider': 'xai', 'model': 'grok-test'}})['default_model']['model'], 'grok-test')


if __name__ == '__main__':
    unittest.main()
