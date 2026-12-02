"""xAI provider against a local OpenAI-compatible server. No real API key."""
import asyncio
import json
import logging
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
from steve_desktop import xai

APP = QApplication.instance() or QApplication([])
KEY = 'xai-unit-test-key'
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


class _Api(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(('127.0.0.1', 0), _Handler)
        self.key = KEY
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
        self.logs = Capture()
        logging.getLogger().addHandler(self.logs)
        logging.getLogger().setLevel(logging.DEBUG)
        self.addCleanup(logging.getLogger().removeHandler, self.logs)

    def assert_secret_hidden(self, *chunks):
        for chunk in chunks:
            self.assertNotIn(KEY, chunk if isinstance(chunk, str) else chunk.decode())
        self.assertFalse(any(KEY in line for line in self.logs.lines))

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
            return await xai.list_models(KEY, base_url=self.base)
        models = asyncio.run(once(200))
        self.assertEqual(models[0].slug, 'grok-test')
        self.assertEqual(self.api.authorizations[-1], f'Bearer {KEY}')
        self.assert_secret_hidden(json.dumps([item.model_dump() for item in models]))
        for status, snippet in ((401, 'rejected the API key'), (403, 'refused this key'),
                                (429, 'rate limit'), (500, 'HTTP 500')):
            with self.assertRaises(AppError) as caught:
                asyncio.run(once(status))
            self.assertIn(snippet, str(caught.exception))
            self.assert_secret_hidden(str(caught.exception))
            self.assertEqual(caught.exception.status, status)

    def test_key_roundtrip_logout_and_ciphertext(self):
        xai.save_key(self.vault, KEY)
        self.assertNotIn(KEY.encode(), self.vault.path.read_bytes())
        self.assertEqual(xai.load_key(self.vault), KEY)
        from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTCredentials
        credentials = OpenAIChatGPTCredentials(client_id='test-client', access_token='secret-access',
                                               refresh_token='secret-refresh', scope='chatgpt.tokens.use.direct')
        asyncio.run(self.service.source.save(credentials))
        self.assertEqual(xai.load_key(self.vault), KEY)
        self.service.logout()
        stored = self.vault.load()
        self.assertNotIn('credentials', stored)
        self.assertEqual(stored[xai.KEY_FIELD], KEY)
        xai.delete_key(self.vault)
        self.assertEqual(self.vault.load().get(xai.KEY_FIELD), None)
        self.assertFalse(xai.configured(self.vault))

    def test_tool_call_builds_and_errors_hide_the_key(self):
        project = type('Project', (), {'calls': []})()
        def build(document, expected_revision=None, message='Model updated', cancel=None):
            project.calls.append((document, expected_revision, message))
            return {'revision': 'rev-8', 'status': 'built'}
        project.build = build
        xai.save_key(self.vault, KEY)
        activity = []
        with patch('steve_desktop.xai.BASE_URL', self.base), patch('steve_desktop.cad_live.project_for_tools', return_value=project), \
             patch('steve_desktop.runtime.OpenAIChatGPTProvider') as chatgpt:
            output, _ = asyncio.run(chat(
                self.service.source, 'grok-test', 'Build a plate', [],
                {'_cad_project': self.temp.name, '_data_dir': self.temp.name},
                lambda *args: True, activity.append, provider='xai'))
        chatgpt.assert_not_called()
        self.assertEqual(output, 'Built the plate.')
        self.assertEqual(project.calls, [(PLATE, 'rev-7', 'Steve updated the model')])
        self.assertTrue(any('Completed · CAD / cad_build' in line for line in activity))
        self.assertIn(f'Bearer {KEY}', self.api.authorizations)
        self.assert_secret_hidden(output, json.dumps(activity))
        self.api.chat_status = 401
        with patch('steve_desktop.xai.BASE_URL', self.base):
            with self.assertRaises(Exception) as caught:
                asyncio.run(chat(self.service.source, 'grok-test', 'Again', [],
                                 {'_data_dir': self.temp.name}, lambda *args: True, activity.append, provider='xai'))
        message = safe_error(caught.exception, 'xai')
        logged = report_error(caught.exception, self.temp.name, 'Assistant request', source=self.service.source, provider='xai')
        self.assertIn('rejected the API key', message)
        self.assert_secret_hidden(message, logged, json.dumps(Diagnostics(self.temp.name).read()))
        self.assertNotIn(KEY.encode(), (Path(self.temp.name) / 'logs' / 'steve_desktop.diagnostics.dpapi').read_bytes())
        for status, snippet in ((403, 'refused this key'), (429, 'rate limit'), (500, 'HTTP 500')):
            self.api.chat_status = status
            with patch('steve_desktop.xai.BASE_URL', self.base):
                with self.assertRaises(Exception) as caught:
                    asyncio.run(chat(self.service.source, 'grok-test', 'Again', [], {}, lambda *args: True, lambda *_: None, provider='xai'))
            self.assertIn(snippet, safe_error(caught.exception, 'xai'))
            self.assert_secret_hidden(safe_error(caught.exception, 'xai'))

    def test_chatgpt_path_is_unchanged(self):
        async def model(messages, info):
            return ModelResponse(parts=[TextPart('ok')])
        with patch('steve_desktop.runtime.OpenAIChatGPTProvider', wraps=OpenAIChatGPTProvider) as made:
            output, _ = asyncio.run(chat(self.service.source, 'test', 'Hi', [], {}, lambda *args: True, lambda *_: None,
                                         model_override=FunctionModel(model)))
        self.assertEqual(output, 'ok')
        made.assert_called()
        self.assertFalse(any('/chat/completions' in path for path in self.api.paths))
        xai.save_key(self.vault, KEY)

        def respond(request):
            self.assertEqual(str(request.url), 'https://api.openai.com/v1/models')
            self.assertNotIn(KEY, request.headers.get('authorization', ''))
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

    def tearDown(self):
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

    def test_settings_api_hides_the_key_and_runs_use_xai(self):
        server = self.window.cad_panel.server
        seen = []

        def requests():
            with httpx.Client(base_url=server.url, timeout=20) as client:
                client.headers['X-Steve-Session'] = server.token
                self.api.models_status = 401
                denied = client.put('/v1/assistant/xai/key', json={'api_key': KEY})
                seen.append(denied)
                self.api.models_status = 200
                saved = client.put('/v1/assistant/xai/key', json={'api_key': KEY})
                seen.append(saved)
                seen.append(self.window.service.vault.path.read_bytes())
                config = client.get('/v1/assistant/config')
                seen.append(config)
                refreshed = client.post('/v1/assistant/xai/models')
                seen.append(refreshed)
                removed = client.delete('/v1/assistant/xai/key')
                seen.append(removed)
        with patch('steve_desktop.xai.BASE_URL', self.base):
            with ThreadPoolExecutor(1) as pool:
                future = pool.submit(requests)
                self.wait(future.done)
                future.result()
        denied, saved, ciphertext, config, refreshed, removed = seen
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json(), {'configured': True})
        self.assertEqual(config.json()['providers'][1]['id'], 'xai')
        self.assertTrue(config.json()['providers'][1]['configured'])
        self.assertEqual(config.json()['providers'][1]['models'][0]['id'], 'grok-test')
        self.assertEqual(config.json()['providers'][0]['id'], 'openai')
        self.assertEqual(refreshed.json(), {'configured': True})
        self.assertEqual(removed.json(), {'configured': False})
        blob = json.dumps([item.text for item in (denied, saved, config, refreshed, removed)])
        self.assertNotIn(KEY, blob)
        self.assertNotIn(KEY.encode(), ciphertext)
        xai.save_key(self.window.service.vault, KEY)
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
