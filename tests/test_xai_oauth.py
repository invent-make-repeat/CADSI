"""Sign in with xAI: device-code flow, refresh rotation, eligibility messages and secret hygiene, against a mock auth server."""
import asyncio
import base64
import json
import logging
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from steve_desktop import xai, xai_auth
from steve_desktop.chat_ui import safe_error
from steve_desktop.diagnostics import Diagnostics, report_error
from steve_desktop.runtime import chat
from steve_desktop.service import AppError, Service
from steve_desktop.vault import Vault


def jwt(email):
    part = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip('=')
    return f"{part({'alg': 'none'})}.{part({'email': email, 'sub': 'u1'})}.sig"


MODELS = {'object': 'list', 'data': [{'id': 'grok-test', 'completion_text_token_price': 25}]}


class _Server(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(('127.0.0.1', 0), _Handler)
        self.polls = []            # scripted answers for the device_code grant, consumed in order
        self.polled = 0
        self.refreshes = 0
        self.refresh_delay = 0.0
        self.refresh_status = 200
        self.valid_refresh = set()
        self.serial = 0
        self.models_status = 200
        self.chat_status = 200
        self.revoked = []
        self.device_status = 200
        self.authorizations = []
        self.lock = threading.Lock()

    def token_payload(self):
        with self.lock:
            self.serial += 1
            n = self.serial
        self.valid_refresh.add(f'refresh-secret-{n}')
        return {'access_token': f'access-secret-{n}', 'refresh_token': f'refresh-secret-{n}', 'id_token': jwt('darrin@example.test'),
                'expires_in': 3600, 'token_type': 'Bearer', 'scope': xai_auth.SCOPE}


class _Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _send(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.server.authorizations.append(self.headers.get('Authorization', ''))
        if urlsplit(self.path).path != '/v1/models':
            return self._send(404, {})
        if self.server.models_status != 200:
            return self._send(self.server.models_status, {'error': 'nope'})
        self._send(200, MODELS)

    def do_POST(self):
        path = urlsplit(self.path).path
        body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        form = {key: values[0] for key, values in parse_qs(body.decode()).items()}
        srv = self.server
        if path == '/oauth2/device/code':
            if srv.device_status != 200:
                return self._send(srv.device_status, {'error': 'invalid_client'})
            assert form['client_id'] == xai_auth.CLIENT_ID and form['scope'] == xai_auth.SCOPE
            return self._send(200, {'device_code': 'device-secret-1', 'user_code': 'ABCD-EFGH', 'verification_uri': 'https://accounts.example.test/device',
                                    'verification_uri_complete': 'https://accounts.example.test/device?user_code=ABCD-EFGH', 'expires_in': 1800, 'interval': 1})
        if path == '/oauth2/token' and form.get('grant_type') == xai_auth.DEVICE_GRANT:
            assert form['device_code'] == 'device-secret-1'
            srv.polled += 1
            status, payload = srv.polls.pop(0) if srv.polls else (400, {'error': 'authorization_pending'})
            return self._send(status, srv.token_payload() if payload == 'tokens' else payload)
        if path == '/oauth2/token' and form.get('grant_type') == 'refresh_token':
            time.sleep(srv.refresh_delay)
            with srv.lock:
                srv.refreshes += 1
                ok = form['refresh_token'] in srv.valid_refresh and srv.refresh_status == 200
                srv.valid_refresh.discard(form['refresh_token'])  # rotation: a refresh token works once
            if srv.refresh_status >= 500:
                return self._send(srv.refresh_status, {'error': 'server_error'})
            if not ok:
                return self._send(400, {'error': 'invalid_grant'})
            return self._send(200, srv.token_payload())
        if path == '/oauth2/revoke':
            srv.revoked.append(form.get('token'))
            return self._send(200, {})
        if path == '/v1/chat/completions':
            srv.authorizations.append(self.headers.get('Authorization', ''))
            if srv.chat_status != 200:
                return self._send(srv.chat_status, {'error': {'message': 'denied', 'code': srv.chat_status}})
            return self._send(200, {'id': 'c', 'object': 'chat.completion', 'created': 0, 'model': 'grok-test', 'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2},
                                    'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'Done.'}, 'finish_reason': 'stop'}]})
        self._send(404, {})

    def log_message(self, *_):
        return


class Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        self.lines.append(self.format(record))


async def no_wait(seconds):
    no_wait.calls.append(seconds)


class OAuthTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'auth.dpapi'
        self.vault = Vault(self.path)
        self.service = Service(self.vault)
        self.server = _Server()
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.root = f'http://127.0.0.1:{self.server.server_address[1]}'
        patcher = patch.multiple(xai_auth, ISSUER=self.root)
        patcher.start()
        self.addCleanup(patcher.stop)
        base = patch.object(xai, 'BASE_URL', self.root + '/v1')
        base.start()
        self.addCleanup(base.stop)
        xai_auth._cache.clear()
        no_wait.calls = []
        self.logs = Capture()
        logging.getLogger().addHandler(self.logs)
        logging.getLogger().setLevel(logging.DEBUG)
        self.addCleanup(logging.getLogger().removeHandler, self.logs)

    def login(self, **kwargs):
        opened, models = [], []
        flow = xai_auth.DeviceLogin(self.vault, issuer=self.root, api_base=self.root + '/v1', opener=lambda url: opened.append(url) or True,
                                    on_models=models.extend, sleep=no_wait, **kwargs)
        flow.opened, flow.models = opened, models
        return flow

    def finish(self, flow, timeout=20):
        flow.thread.join(timeout)
        self.assertFalse(flow.busy())
        return flow.snapshot()

    def assert_no_tokens(self, *chunks):
        secrets = ('access-secret', 'refresh-secret', 'device-secret')
        for chunk in chunks:
            text = chunk if isinstance(chunk, str) else json.dumps(chunk, default=str)
            for secret in secrets:
                self.assertNotIn(secret, text)
        for line in self.logs.lines:
            for secret in secrets:
                self.assertNotIn(secret, line)

    def seed(self, expires_in=3600, refresh='refresh-secret-0', access='access-secret-0'):
        self.server.valid_refresh.add(refresh)
        xai_auth.store(self.vault, {'access_token': access, 'refresh_token': refresh, 'id_token': jwt('darrin@example.test'), 'expires_in': expires_in})
        xai_auth._cache.clear()

    # ----- device flow -----
    def test_device_flow_waits_slows_down_then_signs_in_and_checks_models(self):
        self.server.polls = [(400, {'error': 'authorization_pending'}), (400, {'error': 'slow_down'}), (400, {'error': 'authorization_pending'}), (200, 'tokens')]
        flow = self.login()
        started = flow.start()
        self.assertEqual((started['state'], started['user_code']), ('pending', 'ABCD-EFGH'))
        self.assertEqual(flow.opened, ['https://accounts.example.test/device?user_code=ABCD-EFGH'])
        done = self.finish(flow)
        self.assertEqual((done['state'], done['signed_in'], done['email']), ('signed_in', True, 'darrin@example.test'))
        self.assertIn('Signed in', done['message'])
        self.assertEqual(no_wait.calls, [1, 1, 6, 6])  # slow_down adds 5 seconds to the interval, and it stays raised (RFC 8628)
        self.assertEqual([m.slug for m in flow.models], ['grok-test'])
        self.assertIn('Bearer access-secret-1', self.server.authorizations)  # the models call used the OAuth access token
        self.assertTrue(xai.configured(self.vault))
        raw = self.path.read_bytes()
        self.assertNotIn(b'access-secret', raw)
        self.assertNotIn(b'refresh-secret', raw)
        self.assert_no_tokens(started, done)

    def test_denied_expired_and_cancelled_sign_ins(self):
        self.server.polls = [(400, {'error': 'access_denied'})]
        denied = self.finish_after_start(self.login())
        self.assertEqual(denied['state'], 'denied')
        self.assertIn('eligible Grok subscription', denied['message'])
        self.assertFalse(denied['signed_in'])
        self.assertIsNone(xai_auth.tokens(self.vault))
        self.server.polls = [(400, {'error': 'expired_token'})]
        expired = self.finish_after_start(self.login())
        self.assertEqual(expired['state'], 'expired')
        self.assertIn('expired', expired['message'])
        flow = self.login()
        flow.sleep = None
        flow.start()
        flow.cancel()
        cancelled = self.finish(flow)
        self.assertEqual(cancelled['state'], 'cancelled')
        self.assertFalse(xai.configured(self.vault))

    def finish_after_start(self, flow):
        flow.start()
        return self.finish(flow)

    def test_local_deadline_and_start_errors(self):
        async def run():
            import httpx2
            async with httpx2.AsyncClient() as client:
                device = await xai_auth.request_device_code(client, self.root)
                device['expires_in'] = 0
                with self.assertRaises(xai_auth.OAuthError) as caught:
                    await xai_auth.poll_device_token(client, device, self.root, threading.Event(), no_wait)
                return caught.exception
        error = asyncio.run(run())
        self.assertEqual(error.code, 'expired')
        self.server.device_status = 400
        refused = self.finish_after_start(self.login())
        self.assertEqual(refused['state'], 'error')
        self.assertIn('Try again later', refused['message'])
        self.assertNotIn('API key', refused['message'])

    def test_a_second_sign_in_cannot_start_while_one_is_waiting(self):
        flow = self.login()
        flow.sleep = None
        flow.start()
        with self.assertRaises(AppError) as caught:
            flow.start()
        self.assertEqual(caught.exception.status, 409)
        flow.cancel()
        self.finish(flow)

    # ----- eligibility after sign-in -----
    def test_plan_not_allowed_403_signs_out_and_says_so(self):
        self.server.polls = [(200, 'tokens')]
        self.server.models_status = 403
        done = self.finish_after_start(self.login())
        self.assertEqual(done['state'], 'not_eligible')
        self.assertIn('not allowed to use Grok', done['message'])
        self.assertFalse(done['signed_in'])
        self.assertIsNone(xai_auth.tokens(self.vault))
        self.assertEqual(self.server.revoked, ['refresh-secret-1'])
        self.assert_no_tokens(done)

    def test_usage_limit_429_keeps_the_sign_in_and_explains(self):
        self.server.polls = [(200, 'tokens')]
        self.server.models_status = 429
        done = self.finish_after_start(self.login())
        self.assertEqual((done['state'], done['signed_in']), ('limit', True))
        self.assertIn('weekly limit', done['message'])

    # ----- refresh -----
    def test_expired_access_token_is_refreshed_once_even_with_parallel_callers_and_the_rotation_is_saved(self):
        self.seed(expires_in=1)
        self.server.refresh_delay = 0.3

        async def run():
            return await asyncio.gather(*[xai_auth.access_token(self.vault, self.root) for _ in range(6)])
        results = asyncio.run(run())
        self.assertEqual(self.server.refreshes, 1)
        self.assertEqual(set(results), {'access-secret-1'})
        self.assertEqual(xai_auth.tokens(self.vault)['refresh_token'], 'refresh-secret-1')  # the rotated token is what the vault holds
        self.assertEqual(xai_auth.tokens(self.vault)['email'], 'darrin@example.test')  # identity survives a refresh that returns no id token change
        # a later expiry refreshes again with the NEW refresh token, and the old one is dead
        stored = xai_auth.tokens(self.vault)
        xai_auth.store(self.vault, {'access_token': stored['access_token'], 'expires_in': -5}, stored)
        xai_auth._cache.clear()
        self.assertEqual(asyncio.run(xai_auth.access_token(self.vault, self.root)), 'access-secret-2')
        self.assertEqual(self.server.refreshes, 2)
        self.assertNotIn('refresh-secret-0', self.server.valid_refresh)
        self.assert_no_tokens(xai_auth.DeviceLogin(self.vault).snapshot())

    def test_refresh_failure_asks_for_a_new_sign_in_but_a_network_error_does_not(self):
        self.seed(expires_in=-5)
        self.server.refresh_status = 500
        with self.assertRaises(AppError) as caught:
            asyncio.run(xai_auth.access_token(self.vault, self.root))
        self.assertIn('HTTP 500', str(caught.exception))
        self.assertTrue(xai_auth.signed_in(self.vault))  # transient: nothing was thrown away
        self.server.refresh_status = 200
        self.server.valid_refresh.clear()  # the refresh token is no longer accepted: revoked or rotated elsewhere
        with self.assertRaises(xai_auth.OAuthError) as caught:
            asyncio.run(xai_auth.access_token(self.vault, self.root))
        self.assertEqual(caught.exception.code, 'relogin')
        self.assertFalse(xai_auth.signed_in(self.vault))
        snap = xai_auth.DeviceLogin(self.vault).snapshot()
        self.assertEqual((snap['state'], snap['email']), ('needs_login', 'darrin@example.test'))
        self.assertIn('Sign in with xAI', snap['message'])
        self.assertFalse(xai.configured(self.vault))
        with self.assertRaises(xai_auth.OAuthError):
            asyncio.run(xai.bearer(self.vault))
        self.vault.save({**self.vault.load(), xai_auth.LEGACY_KEY_FIELD: 'xai-legacy-key-unit-test'})  # an old API key is no fallback
        with self.assertRaises(xai_auth.OAuthError) as caught:
            asyncio.run(xai.bearer(self.vault))
        self.assertEqual(caught.exception.code, 'relogin')

    # ----- chat uses the sign-in -----
    def test_chat_uses_the_oauth_token_renews_it_per_request_and_hides_every_token(self):
        self.seed(expires_in=3600)
        self.service.xai_catalog = []
        output, _ = asyncio.run(chat(self.service.source, 'grok-test', 'hello', [], {'_data_dir': self.temp.name}, lambda *a: True, lambda *_: None, provider='xai'))
        self.assertEqual(output, 'Done.')
        self.assertEqual(self.server.authorizations[-1], 'Bearer access-secret-0')
        # the token expires between requests: the next chat renews it and sends the rotated token
        stored = xai_auth.tokens(self.vault)
        xai_auth.store(self.vault, {'access_token': stored['access_token'], 'expires_in': -5}, stored)
        xai_auth._cache.clear()
        with xai.hide_secret():
            logging.getLogger().warning('inside the request %s', 'refresh-secret-0')
        asyncio.run(chat(self.service.source, 'grok-test', 'again', [], {}, lambda *a: True, lambda *_: None, provider='xai'))
        self.assertEqual(self.server.authorizations[-1], 'Bearer access-secret-1')
        self.assertEqual(xai_auth.tokens(self.vault)['refresh_token'], 'refresh-secret-1')
        with xai.hide_secret():
            logging.getLogger().error('stack with %s', 'access-secret-1')
        self.assertFalse([line for line in self.logs.lines if 'inside the request' in line and 'refresh-secret-0' in line])
        self.assertFalse([line for line in self.logs.lines if 'stack with' in line and 'access-secret-1' in line])
        # eligibility errors at chat time use sign-in wording
        for status, snippet in ((401, 'sign in with xAI again'), (403, 'not allowed to use Grok through CAD SI'), (429, 'weekly limit')):
            self.server.chat_status = status
            with self.assertRaises(Exception) as caught:
                asyncio.run(chat(self.service.source, 'grok-test', 'again', [], {}, lambda *a: True, lambda *_: None, provider='xai'))
            message = safe_error(caught.exception, 'xai')
            logged = report_error(caught.exception, self.temp.name, 'Assistant request', source=self.service.source, provider='xai')
            self.assertIn(snippet, message.replace('Sign in with xAI again', 'sign in with xAI again'))
            self.assert_no_tokens(message, logged, json.dumps(Diagnostics(self.temp.name).read()))
        for name in ('logs',):
            file = Path(self.temp.name) / name / 'steve_desktop.diagnostics.dpapi'
            if file.exists():
                for secret in (b'access-secret', b'refresh-secret'):
                    self.assertNotIn(secret, file.read_bytes())

    def test_chatgpt_sign_out_keeps_the_xai_sign_in_and_xai_sign_out_revokes_it(self):
        self.seed()
        self.vault.save({**self.vault.load(), 'credentials': {'x': 1}, 'host_id': 'urn:uuid:1'})
        self.service.logout()
        self.assertTrue(xai_auth.signed_in(self.vault))
        xai_auth.sign_out(self.vault)
        self.assertEqual(self.server.revoked, ['refresh-secret-0'])
        self.assertIsNone(xai_auth.tokens(self.vault))
        self.assertFalse(xai.configured(self.vault))

    def test_sign_in_wording_never_mentions_an_api_key(self):
        for status in (401, 403, 429):
            self.assertNotIn('key', xai.failure_message('chat', status).lower())
        self.assertIn('Sign in with xAI', xai_auth.NOT_SIGNED_IN)


if __name__ == '__main__':
    unittest.main()
