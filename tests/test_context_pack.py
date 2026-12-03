"""Context packs: loading, fetching, malformed and oversized packs, the file watcher, refresh and injection (xAI only)."""
import asyncio
import json
import logging
import os
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import httpx
import httpx2
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel

from steve_desktop import context_pack, xai_auth
from steve_desktop.app import Window
from steve_desktop.context_pack import ContextPacks, FetchError, PackError, PackWatcher, is_newer, parse, version_key
from steve_desktop.runtime import chat
from steve_desktop.service import ModelChoice, Service
from steve_desktop.vault import Vault

APP = QApplication.instance() or QApplication([])
MARKER = 'ZEBRA-PACK-BODY-MARKER'
URL = 'https://packs.example.test/bot.md'


def pack_text(version='0.1', body=f'Use millimetres. {MARKER}', bot='bot', name='Bot', extra=''):
    return f'---\nid: {bot}\nname: {name}\nversion: {version}\nupdated: 2026-12-02\n{extra}---\n\n# Pack\n{body}\n'


def wait(predicate, seconds=15):
    end = time.monotonic() + seconds
    while not predicate():
        if time.monotonic() > end:
            raise AssertionError('timed out')
        APP.processEvents()
        time.sleep(0.02)


class Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


class PackBase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.logs = Capture()
        logging.getLogger().addHandler(self.logs)
        logging.getLogger().setLevel(logging.DEBUG)
        self.addCleanup(logging.getLogger().removeHandler, self.logs)

    def assert_quiet(self):
        self.assertFalse([line for line in self.logs.lines if MARKER in line], 'pack contents were logged')


class ParsingAndLoading(PackBase):
    def setUp(self):
        super().setUp()
        self.packs = ContextPacks(self.temp.name)
        self.file = self.packs.directory / 'bot.md'

    def test_only_the_bots_folder_is_created_and_a_pack_loads_with_its_label(self):
        self.assertEqual(sorted(item.name for item in Path(self.temp.name).iterdir()), ['bots'])
        self.file.write_text(pack_text('1.2'), encoding='utf-8')
        state = self.packs.state('bot')
        self.assertEqual((state['status'], state['name'], state['version'], state['updated']), ('loaded', 'Bot', '1.2', '2026-12-02'))
        text = self.packs.injection('bot')
        self.assertIn('Context pack: Bot (version 1.2)', text)
        self.assertIn(MARKER, text)
        self.assertEqual(self.packs.overview('bot')['selected'], 'bot')
        self.assert_quiet()

    def test_missing_file_says_no_context_pack(self):
        state = self.packs.state('bot')
        self.assertEqual((state['status'], state['note'], state['version']), ('missing', 'No context pack', ''))
        self.assertEqual(self.packs.injection('bot'), '')
        self.assertEqual(self.packs.overview()['bots'][0]['id'], 'bot')  # the default bot is always offered

    def test_malformed_packs_fall_back_to_no_pack_with_a_visible_note(self):
        cases = {
            'no front matter': 'Just text',
            'unclosed': '---\nid: bot\nname: Bot\nversion: 1\nBody',
            'missing version': '---\nid: bot\nname: Bot\n---\nBody',
            'bad line': '---\nid bot\nname: Bot\nversion: 1\n---\nBody',
            'id mismatch': pack_text(bot='other'),
            'bad id': '---\nid: Bad Id\nname: Bot\nversion: 1\n---\nBody',
            'empty body': '---\nid: bot\nname: Bot\nversion: 1\n---\n\n',
        }
        for label, text in cases.items():
            self.file.write_text(text, encoding='utf-8')
            self.packs.refresh('bot', fetch=False)
            state = self.packs.state('bot')
            self.assertEqual(state['status'], 'malformed', label)
            self.assertTrue(state['note'].startswith('Context pack not used:'), label)
            self.assertEqual(self.packs.injection('bot'), '', label)
        self.file.write_bytes(b'---\nid: bot\nname: \xff\xfe\nversion: 1\n---\nBody')
        self.assertEqual(self.packs.refresh('bot', fetch=False)['status'], 'malformed')
        self.file.write_bytes(b'---\nid: bot\nname: B\nversion: 1\n---\nBo\x00dy')
        self.assertEqual(self.packs.refresh('bot', fetch=False)['status'], 'malformed')
        self.file.write_text(pack_text(), encoding='utf-8')  # fixing the file brings it back
        self.assertEqual(self.packs.refresh('bot', fetch=False)['status'], 'loaded')

    def test_crlf_bom_quotes_and_an_unsafe_source_are_handled(self):
        raw = '\ufeff---\r\nid: "bot"\r\nname: \'Bot\'\r\nversion: 2\r\nsource: http://insecure.example.test/x.md\r\n---\r\nBody\r\n'
        pack, note = parse(raw.encode('utf-8'), 'bot')
        self.assertEqual((pack.id, pack.name, pack.version, pack.source, pack.body), ('bot', 'Bot', '2', '', 'Body'))
        self.assertIn('source link is ignored', note)

    def test_size_cap_blocks_an_oversized_pack_with_a_clear_warning_but_accepts_one_at_the_cap(self):
        head = pack_text(body='')
        pad = context_pack.MAX_BYTES - len(head.encode()) - 1
        self.file.write_text(head.rstrip('\n') + '\n' + 'x' * pad, encoding='utf-8')
        self.assertLessEqual(self.file.stat().st_size, context_pack.MAX_BYTES)
        self.assertEqual(self.packs.refresh('bot', fetch=False)['status'], 'loaded')
        self.file.write_text(pack_text(body='x' * (context_pack.MAX_BYTES + 10)), encoding='utf-8')
        state = self.packs.refresh('bot', fetch=False)
        self.assertEqual(state['status'], 'too_large')
        self.assertIn('over the 32 KB limit', state['note'])
        self.assertIn('not used', state['note'])
        self.assertEqual(self.packs.injection('bot'), '')

    def test_ids_are_validated_and_listed(self):
        for bad in ('../x', 'a/b', '', 'A', None):
            with self.assertRaises(ValueError):
                self.packs.path(bad)
        (self.packs.directory / 'steve.md').write_text(pack_text(bot='steve', name='CADSI'), encoding='utf-8')
        (self.packs.directory / '.hidden.md').write_text('x', encoding='utf-8')
        (self.packs.directory / 'notes.txt').write_text('x', encoding='utf-8')
        self.assertEqual(self.packs.known(), ['bot', 'steve'])
        names = {item['id']: item['name'] for item in self.packs.overview('steve')['bots']}
        self.assertEqual(names, {'bot': 'Bot', 'steve': 'CADSI'})

    def test_versions_compare_sensibly(self):
        self.assertTrue(is_newer('1.10', '1.2'))
        self.assertTrue(is_newer('0.2', '0.1-draft'))
        self.assertTrue(is_newer('0.1', '0.1-draft'))
        self.assertFalse(is_newer('0.1-draft', '0.1'))
        self.assertFalse(is_newer('1.0', '1'))
        self.assertTrue(is_newer('b', 'a'))  # no numbers: any difference counts
        self.assertIsNone(version_key('draft'))

    def test_a_change_on_disk_is_seen_on_the_next_read_even_without_a_watcher(self):
        self.file.write_text(pack_text('1'), encoding='utf-8')
        self.assertEqual(self.packs.state('bot')['version'], '1')
        time.sleep(0.01)
        self.file.write_text(pack_text('22'), encoding='utf-8')  # new size, so the signature differs
        self.assertEqual(self.packs.state('bot')['version'], '22')
        self.file.unlink()
        self.assertEqual(self.packs.state('bot')['status'], 'missing')


class Fetching(PackBase):
    def setUp(self):
        super().setUp()
        self.requests = []
        self.reply = lambda request: httpx2.Response(200, content=pack_text('0.5').encode())
        self.packs = ContextPacks(self.temp.name, transport=httpx2.MockTransport(self._handle))
        self.file = self.packs.directory / 'bot.md'

    def _handle(self, request):
        self.requests.append(request)
        return self.reply(request)

    def configure(self, url=URL):
        (self.packs.directory / 'sources.json').write_text(json.dumps({'bot': url}), encoding='utf-8')

    def test_a_missing_file_is_fetched_from_the_configured_source_without_credentials(self):
        self.configure()
        state = self.packs.refresh('bot')
        self.assertEqual((state['status'], state['version'], state['source']), ('loaded', '0.5', True))
        self.assertTrue(self.file.exists())
        self.assertEqual(len(self.requests), 1)
        names = {name.lower() for name in self.requests[0].headers.keys()}
        self.assertFalse(names & {'authorization', 'cookie', 'proxy-authorization', 'x-api-key'})
        self.assertEqual(str(self.requests[0].url), URL)
        self.assertEqual(sorted(item.name for item in self.packs.directory.iterdir()), ['bot.md', 'sources.json'])  # no temp file left
        self.assert_quiet()

    def test_the_source_in_the_front_matter_is_used_and_only_a_newer_version_replaces_the_file(self):
        self.file.write_text(pack_text('1.0', extra=f'source: {URL}\n'), encoding='utf-8')
        self.reply = lambda request: httpx2.Response(200, content=pack_text('0.9').encode())
        self.assertEqual(self.packs.refresh('bot')['version'], '1.0')  # older source: nothing changes
        self.reply = lambda request: httpx2.Response(200, content=pack_text('1.0').encode())
        self.assertEqual(self.packs.refresh('bot')['version'], '1.0')
        self.reply = lambda request: httpx2.Response(200, content=pack_text('1.1', extra=f'source: {URL}\n').encode())
        state = self.packs.refresh('bot')
        self.assertEqual(state['version'], '1.1')
        self.assertIn('version: 1.1', self.file.read_text(encoding='utf-8'))
        self.assertEqual(len(self.requests), 3)

    def test_unsafe_urls_redirects_big_and_bad_answers_are_refused_and_keep_the_current_pack(self):
        self.file.write_text(pack_text('1.0', extra=f'source: {URL}\n'), encoding='utf-8')
        for url in ('http://packs.example.test/bot.md', 'https://user:pw@packs.example.test/bot.md', 'https://localhost/bot.md',
                    'https://127.0.0.1/bot.md', 'https://192.168.1.5/bot.md', 'ftp://packs.example.test/bot.md', 'file:///etc/passwd'):
            with self.assertRaises(FetchError):
                self.packs.fetch(url)
        self.assertEqual(self.requests, [])
        self.reply = lambda request: httpx2.Response(302, headers={'location': 'http://evil.example.test/x.md'})
        state = self.packs.refresh('bot')
        self.assertIn('https://', state['fetch_note'])
        self.assertEqual(state['version'], '1.0')
        self.reply = lambda request: httpx2.Response(200, content=b'x' * (context_pack.MAX_BYTES + 5))
        self.assertIn('32 KB', self.packs.refresh('bot')['fetch_note'])
        self.reply = lambda request: httpx2.Response(404)
        self.assertIn('HTTP 404', self.packs.refresh('bot')['fetch_note'])
        self.reply = lambda request: httpx2.Response(200, content=b'not a pack')
        self.assertIn('not used', self.packs.refresh('bot')['fetch_note'])
        self.reply = lambda request: httpx2.Response(200, content=pack_text('9', bot='other').encode())
        self.assertIn('does not match', self.packs.refresh('bot')['fetch_note'])
        def broken(request):
            raise httpx2.ConnectError('down')
        self.reply = broken
        self.assertIn('Could not reach', self.packs.refresh('bot')['fetch_note'])
        self.assertEqual(self.packs.state('bot')['version'], '1.0')
        self.assertEqual(self.packs.state('bot')['status'], 'loaded')

    def test_a_safe_redirect_is_followed_and_nothing_is_fetched_without_a_source(self):
        self.configure()
        def reply(request):
            if request.url.path == '/bot.md':
                return httpx2.Response(301, headers={'location': '/v2/bot.md'})
            return httpx2.Response(200, content=pack_text('2').encode())
        self.reply = reply
        self.assertEqual(self.packs.refresh('bot')['version'], '2')
        (self.packs.directory / 'sources.json').unlink()
        self.file.unlink()
        self.requests.clear()
        state = self.packs.refresh('bot')
        self.assertEqual((state['status'], state['note'], state['source']), ('missing', 'No context pack', False))
        self.assertEqual(self.requests, [])

    def test_the_periodic_check_runs_only_for_bots_with_a_source(self):
        calls = []
        packs = ContextPacks(self.temp.name, transport=httpx2.MockTransport(self._handle))
        packs.check_source = calls.append
        packs.check_sources()
        self.assertEqual(calls, [])
        self.configure()
        packs.check_sources()
        self.assertEqual(calls, ['bot'])
        watcher = PackWatcher(packs, interval_ms=60000)
        self.assertEqual(watcher.periodic.interval(), 60000)
        self.addCleanup(watcher.owner.deleteLater)
        self.assertTrue(watcher.periodic.isActive())


class Watching(PackBase):
    def test_the_watcher_picks_up_creation_atomic_replace_rename_and_removal(self):
        packs = ContextPacks(self.temp.name)
        watcher = PackWatcher(packs, debounce_ms=50)
        self.addCleanup(watcher.owner.deleteLater)
        target = packs.directory / 'bot.md'
        self.assertEqual(packs.state('bot')['status'], 'missing')
        target.write_text(pack_text('1'), encoding='utf-8')
        wait(lambda: packs.cache.get('bot', {}).get('status') == 'loaded')
        # atomic replace: write a temp file and rename it over the pack, the way a sync tool does
        for version in ('2', '3'):
            temp = packs.directory / '.bot.md.upload'
            temp.write_text(pack_text(version), encoding='utf-8')
            os.replace(temp, target)
            wait(lambda: packs.cache['bot']['pack'] is not None and packs.cache['bot']['pack'].version == version)
            self.assertIn(str(target), watcher.watcher.files())  # the watch was re-attached to the new file
        target.unlink()
        wait(lambda: packs.cache['bot']['status'] == 'missing')
        target.write_text(pack_text('4'), encoding='utf-8')
        wait(lambda: packs.cache['bot']['status'] == 'loaded' and packs.cache['bot']['pack'].version == '4')
        self.assert_quiet()


class WindowTests(PackBase):
    def setUp(self):
        super().setUp()
        self.window = Window(Service(Vault(Path(self.temp.name) / 'auth.dpapi')))
        self.window.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        self.addCleanup(self.close)
        self.bridge = self.window.local_assistant
        self.packs = self.window.context_packs
        self.file = self.packs.directory / 'bot.md'
        patcher = patch('steve_desktop.chat_ui.chat', self.fake_chat)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.window.service.xai_catalog = [ModelChoice(slug='grok-test', display_name='grok-test', visibility='list', supported_reasoning_levels=[{'effort': 'low'}])]

    def close(self):
        if self.window.chat_panel.busy:
            self.window.chat_panel.stop_run()
            wait(lambda: not self.window.chat_panel.busy)
        self.window.close()
        APP.processEvents()

    async def fake_chat(self, source, model, prompt, history, settings, approve, activity, delta=None, model_override=None, provider='openai'):
        self.received.append((provider, settings.get('_context_pack')))
        self.started.set()
        while self.gate is not None and not self.gate.is_set():
            await asyncio.sleep(0.01)
        return 'ok', []

    def run_message(self, provider, text, gate=None):
        """Send one message with a stand-in for the model call; with a gate the response stays running until the gate opens."""
        self.received, self.gate = [], gate
        self.started = threading.Event()
        if provider == 'xai':
            conversation = self.bridge.create()
            self.bridge.start({'request_id': f'r{time.monotonic_ns()}', 'conversation_id': conversation['conversation_id'], 'message': text,
                               'provider': 'xai', 'model': 'grok-test', 'effort': 'low'})
        else:  # the ChatGPT path of the same panel
            panel = self.window.chat_panel
            panel.models.addItem('gpt', 'gpt')
            panel.composer.setPlainText(text)
            panel.send_message()
        if gate is None:
            wait(lambda: not self.window.chat_panel.busy)
        return self.received

    def test_the_selected_pack_is_sent_to_grok_only_and_an_update_waits_for_the_next_message(self):
        self.file.write_text(pack_text('1', body=f'First {MARKER}'), encoding='utf-8')
        release = threading.Event()
        first = self.run_message('xai', 'Build a plate', gate=release)
        wait(self.started.is_set)
        self.assertIn('First', first[0][1])
        self.assertIn('version 1', first[0][1])
        # an update lands while the first response is still running: it does not change that response, only the next message
        self.file.write_text(pack_text('2', body=f'Second {MARKER}'), encoding='utf-8')
        self.assertEqual(self.packs.state('bot')['version'], '2')
        release.set()
        wait(lambda: not self.window.chat_panel.busy)
        self.assertEqual(len(first), 1)
        self.assertIn('First', first[0][1])
        second = self.run_message('xai', 'Again')
        self.assertIn('Second', second[0][1])
        self.assertIn('version 2', second[0][1])
        self.assert_quiet()

    def test_chatgpt_requests_never_carry_a_pack_and_a_missing_or_broken_pack_sends_nothing(self):
        self.file.write_text(pack_text('1'), encoding='utf-8')
        self.assertIsNone(self.run_message('openai', 'Hello')[0][1])
        self.file.write_text('broken', encoding='utf-8')
        self.assertIsNone(self.run_message('xai', 'Hello')[0][1])
        self.file.unlink()
        self.assertIsNone(self.run_message('xai', 'Hello')[0][1])

    def test_the_picker_selection_chooses_the_pack(self):
        self.file.write_text(pack_text('1', body=f'Bot notes {MARKER}'), encoding='utf-8')
        (self.packs.directory / 'steve.md').write_text(pack_text('3', bot='steve', name='CADSI', body='CADSI notes'), encoding='utf-8')
        server = self.window.cad_panel.server
        seen = []

        def requests():
            with httpx.Client(base_url=server.url, timeout=20) as client:
                client.headers['X-Steve-Session'] = server.token
                seen.append(client.get('/v1/assistant/context-packs'))
                seen.append(client.put('/v1/assistant/context-packs/selected', json={'bot': 'steve'}))
                seen.append(client.put('/v1/assistant/context-packs/selected', json={'bot': '../etc'}))
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(requests)
            wait(future.done)
            future.result()
        listing, chosen, refused = seen
        self.assertEqual(listing.json()['selected'], 'bot')
        self.assertEqual([item['id'] for item in listing.json()['bots']], ['bot', 'steve'])
        self.assertEqual(chosen.json()['selected'], 'steve')
        self.assertEqual(refused.status_code, 422)
        self.assertIn('CADSI notes', self.run_message('xai', 'Hi')[0][1])
        self.assertNotIn('Bot notes', self.run_message('xai', 'Hi')[0][1])

    def api(self, *calls):
        """Run HTTP calls against the local assistant server (the real routes) while the window event loop keeps running."""
        server = self.window.cad_panel.server
        seen = []

        def requests():
            with httpx.Client(base_url=server.url, timeout=20) as client:
                client.headers['X-Steve-Session'] = server.token
                for method, path, body in calls:
                    seen.append(client.request(method, '/v1/assistant/context-packs' + path, json=body))
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(requests)
            wait(future.done)
            future.result()
        return seen

    def seed_catalog(self):
        (self.packs.directory / 'available').mkdir(exist_ok=True)
        (self.packs.directory / 'available' / 'steve.md').write_text(pack_text('3', body='CADSI notes', bot='steve', name='CADSI'), encoding='utf-8')
        (self.packs.directory / 'catalog.json').write_text(json.dumps({'bots': [{'id': 'steve', 'name': 'CADSI', 'description': 'Test.', 'version': '3', 'pack': 'steve.md'}]}), encoding='utf-8')

    def test_add_and_remove_a_bot_through_the_panel_routes_with_bot_as_the_fallback(self):
        self.file.write_text(pack_text('1', body=f'Bot notes {MARKER}'), encoding='utf-8')
        self.seed_catalog()
        listing, added, again, unknown, as_bot = self.api(('GET', '', None), ('POST', '/add', {'bot': 'steve'}), ('POST', '/add', {'bot': 'steve'}),
                                                           ('POST', '/add', {'bot': 'nope'}), ('POST', '/add', {'bot': 'bot'}))
        self.assertEqual([item['id'] for item in listing.json()['catalog']], ['steve'])
        self.assertEqual(added.json()['selected'], 'steve')  # picking installs the pack and selects it
        self.assertEqual(added.json()['catalog'], [])
        self.assertEqual([item['id'] for item in added.json()['bots']], ['bot', 'steve'])
        self.assertEqual(again.status_code, 200)
        self.assertEqual((unknown.status_code, as_bot.status_code), (422, 422))
        sent = self.run_message('xai', 'Hi')[0][1]
        self.assertIn('CADSI notes', sent)
        self.assertNotIn('Bot notes', sent)
        refused, removed, gone = self.api(('POST', '/remove', {'bot': 'bot'}), ('POST', '/remove', {'bot': 'steve'}), ('POST', '/remove', {'bot': '../x'}))
        self.assertEqual(refused.status_code, 422)
        self.assertEqual((removed.json()['selected'], removed.json()['effective']), ('bot', 'bot'))  # the removed bot was selected: back to Bot
        self.assertEqual([item['id'] for item in removed.json()['bots']], ['bot'])
        self.assertEqual(gone.status_code, 422)
        self.assertIn('Bot notes', self.run_message('xai', 'Hi')[0][1])
        self.assertTrue(self.file.exists())

    def test_a_selected_pack_that_goes_missing_or_broken_sends_the_bot_pack_and_the_panel_says_so(self):
        self.file.write_text(pack_text('1', body=f'Bot notes {MARKER}'), encoding='utf-8')
        self.seed_catalog()
        self.api(('POST', '/add', {'bot': 'steve'}))
        (self.packs.directory / 'steve.md').write_text('broken', encoding='utf-8')
        view = self.api(('GET', '', None))[0].json()
        self.assertEqual((view['selected'], view['effective']), ('steve', 'bot'))
        self.assertIn('Bot pack is used', view['fallback'])
        self.assertIn('Bot notes', self.run_message('xai', 'Hi')[0][1])
        (self.packs.directory / 'steve.md').unlink()
        self.assertIn('Bot notes', self.run_message('xai', 'Hi')[0][1])
        self.assertEqual(self.api(('GET', '', None))[0].json()['effective'], 'bot')
        self.assertEqual(self.run_message('openai', 'Hi')[0][1], None)  # ChatGPT never gets a pack

    def test_refresh_on_open_and_the_manual_refresh_reread_the_file_and_check_the_source(self):
        self.file.write_text(pack_text('1', extra=f'source: {URL}\n'), encoding='utf-8')
        self.packs.transport = httpx2.MockTransport(lambda request: httpx2.Response(200, content=pack_text('1.5', extra=f'source: {URL}\n').encode()))
        server = self.window.cad_panel.server
        seen = []

        def requests():
            with httpx.Client(base_url=server.url, timeout=20) as client:
                client.headers['X-Steve-Session'] = server.token
                seen.append(client.post('/v1/assistant/context-packs/refresh', json={}))
                seen.append(client.get('/v1/assistant/context-packs'))
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(requests)
            wait(future.done)
            future.result()
        refreshed, listing = seen
        row = refreshed.json()['bots'][0]
        self.assertEqual((row['status'], row['version'], row['name'], row['source']), ('loaded', '1.5', 'Bot', True))
        self.assertEqual(listing.json()['bots'][0]['version'], '1.5')
        self.assertNotIn(MARKER, json.dumps(refreshed.json()))  # the panel gets labels and notes, never the pack text


class Injection(PackBase):
    def test_only_the_xai_instructions_carry_the_pack(self):
        vault = Vault(Path(self.temp.name) / 'auth.dpapi')
        service = Service(vault)
        xai_auth.store(vault, {'access_token': 'xai-token-for-context-test', 'refresh_token': 'xai-refresh-for-context-test', 'expires_in': 3600})
        pack = ContextPacks(self.temp.name)
        (pack.directory / 'bot.md').write_text(pack_text('7'), encoding='utf-8')
        text = pack.injection('bot')
        seen = {}

        def capture(provider):
            def reply(messages, info):
                seen[provider] = info.instructions
                return ModelResponse(parts=[TextPart('ok')])
            return FunctionModel(reply)
        for provider in ('xai', 'openai'):
            with patch('steve_desktop.runtime.OpenAIChatGPTProvider'):
                asyncio.run(chat(service.source, 'm', 'Hello', [], {'_cad_project': self.temp.name, '_data_dir': self.temp.name, '_context_pack': text},
                                 lambda *args: True, lambda *_: None, model_override=capture(provider), provider=provider))
        self.assertIn('Context pack: Bot (version 7)', seen['xai'])
        self.assertIn(MARKER, seen['xai'])
        self.assertNotIn('Context pack', seen['openai'])
        self.assertNotIn(MARKER, seen['openai'])
        self.assertIn('CAD editing rules', seen['xai'])  # the pack is added to, not instead of, the existing rules
        self.assert_quiet()


if __name__ == '__main__':
    unittest.main()
