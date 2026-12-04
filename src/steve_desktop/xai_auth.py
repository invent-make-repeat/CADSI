"""Sign in with xAI: OAuth 2.0 device authorization grant (RFC 8628).

This mirrors the ChatGPT sign-in: CADSI asks xAI for a code, opens the browser, the user approves
there, CADSI polls until the tokens arrive and then proves access with a models call. The access
token is used as the Bearer for the xAI API. xAI rotates the refresh token on every refresh, so
every refresh is serialised and the new refresh token is written to the encrypted vault before
the new access token is used. Tokens are only ever stored in the vault; they are never logged,
returned to the web UI or put in an error message (xai.remember_secret feeds the log redaction).
Sign-in is the only way to use Grok: an API key left in an older vault is ignored and removed on the next sign-in or sign-out.
"""
import asyncio
import base64
import json
import threading
import time
import webbrowser

from steve_desktop.service import AppError

ISSUER = 'https://auth.x.ai'
CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'  # the public client shared by xAI's own command-line tools
SCOPE = 'openid profile email offline_access grok-cli:access api:access'
DEVICE_PATH = '/oauth2/device/code'
TOKEN_PATH = '/oauth2/token'
REVOKE_PATH = '/oauth2/revoke'
DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
FIELD = 'xai_oauth'
LEGACY_KEY_FIELD = 'xai_api_key'  # an older build stored an API key here; it is never read, only removed
SKEW = 90  # renew this many seconds before the access token expires
_lock = threading.RLock()  # one refresh or vault write at a time in this process
_cache: dict[str, dict] = {}

NOT_ELIGIBLE = ('xAI did not approve this sign-in. Signing in needs an eligible Grok subscription (for example SuperGrok or X Premium+). '
                'If the request was cancelled in the browser, try again.')
PLAN_BLOCKED = ('You are signed in, but your xAI plan is not allowed to use Grok through CAD SI. Sign out, then sign in with another account '
                'or upgrade your Grok plan.')
LIMIT_REACHED = 'xAI says your Grok usage limit is reached (for subscriptions this can be the weekly limit). Try again later.'
NOT_SIGNED_IN = 'You are not signed in to xAI. Open Settings → CAD SI and click Sign in with xAI to use Grok.'
RELOGIN = 'Your xAI sign-in has expired or was revoked. Click Sign in with xAI to sign in again.'


class OAuthError(AppError):
    """A safe message with a short code the UI can act on."""

    def __init__(self, message, code, status=None):
        super().__init__(message, status)
        self.code = code


def _remember(*values):
    from steve_desktop.xai import remember_secret
    for value in values:
        remember_secret(value)


def tokens(vault) -> dict | None:
    value = vault.load().get(FIELD)
    if isinstance(value, dict) and value:
        _remember(value.get('access_token'), value.get('refresh_token'), value.get('id_token'))
        return value
    return None


def signed_in(vault) -> bool:
    value = tokens(vault)
    return bool(value and value.get('refresh_token') and not value.get('needs_login'))


def email(vault) -> str:
    value = tokens(vault) or {}
    return value.get('email') or ''


def claims(id_token) -> dict:
    """Display-only claims from the id token the token endpoint just returned over TLS."""
    try:
        part = id_token.split('.')[1]
        return json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
    except Exception:
        return {}


def store(vault, response: dict, previous: dict | None = None) -> dict:
    """Persist a token response. The rotated refresh token is saved atomically before anything else uses it."""
    previous = previous or {}
    identity = claims(response.get('id_token') or previous.get('id_token') or '')
    record = {
        'access_token': response['access_token'],
        'refresh_token': response.get('refresh_token') or previous.get('refresh_token') or '',
        'id_token': response.get('id_token') or previous.get('id_token') or '',
        'expires_at': time.time() + float(response.get('expires_in') or 3600),
        'scope': response.get('scope') or previous.get('scope') or SCOPE,
        'email': identity.get('email') or previous.get('email') or '',
    }
    _remember(record['access_token'], record['refresh_token'], record['id_token'])
    with _lock:
        data = vault.load()
        data[FIELD] = record
        data.pop(LEGACY_KEY_FIELD, None)
        vault.save(data)
        _cache[str(vault.path)] = record
    return record


def forget(vault, keep_identity: bool = False) -> None:
    with _lock:
        data = vault.load()
        old = data.pop(FIELD, None) or {}
        if keep_identity and old.get('email'):
            data[FIELD] = {'email': old['email'], 'needs_login': True}
        data.pop(LEGACY_KEY_FIELD, None)
        vault.save(data)
        _cache.pop(str(vault.path), None)


def _error_code(response) -> str:
    try:
        value = response.json().get('error')
        return value if isinstance(value, str) else ''
    except Exception:
        return ''


def _reach_error():
    return AppError('Could not reach xAI. Check your internet connection and try again.', 502)


async def request_device_code(client, issuer: str | None = None) -> dict:
    import httpx2
    try:
        response = await client.post((issuer or ISSUER).rstrip('/') + DEVICE_PATH, data={'client_id': CLIENT_ID, 'scope': SCOPE},
                                     headers={'Accept': 'application/json'})
    except httpx2.HTTPError:
        raise _reach_error() from None
    if response.status_code != 200:
        if response.status_code in (400, 401, 403):
            raise OAuthError('xAI did not start the sign-in. Sign in with xAI is not available for this app right now. Try again later.', 'unavailable', 502)
        raise AppError(f'xAI could not start sign-in (HTTP {response.status_code}). Try again later.', 502)
    try:
        value = response.json()
        if not all(isinstance(value.get(name), str) and value[name] for name in ('device_code', 'user_code', 'verification_uri')):
            raise ValueError
    except Exception:
        raise AppError('xAI returned an unexpected sign-in response. Try again later.', 502) from None
    _remember(value['device_code'])
    return value


async def poll_device_token(client, device: dict, issuer: str, cancel: threading.Event, sleep=None, clock=time.monotonic) -> dict:
    import httpx2
    interval = max(1, int(device.get('interval') or 5))
    expires = device.get('expires_in')
    deadline = clock() + float(900 if expires is None else expires)

    async def wait(seconds):
        if sleep is not None:
            await sleep(seconds)
            return
        end = clock() + seconds
        while clock() < end and not cancel.is_set():
            await asyncio.sleep(0.25)
    while True:
        if cancel.is_set():
            raise OAuthError('Sign-in cancelled.', 'cancelled')
        if clock() >= deadline:
            raise OAuthError('The sign-in code expired. Click Sign in with xAI to get a new code.', 'expired')
        await wait(interval)
        if cancel.is_set():
            raise OAuthError('Sign-in cancelled.', 'cancelled')
        try:
            response = await client.post((issuer or ISSUER).rstrip('/') + TOKEN_PATH, headers={'Accept': 'application/json'},
                                         data={'grant_type': DEVICE_GRANT, 'device_code': device['device_code'], 'client_id': CLIENT_ID})
        except httpx2.HTTPError:
            continue  # a dropped request while waiting is not a failed sign-in
        if response.status_code == 200:
            try:
                value = response.json()
                if not isinstance(value.get('access_token'), str) or not value['access_token']:
                    raise ValueError
            except Exception:
                raise AppError('xAI returned an unexpected sign-in response. Try again later.', 502) from None
            return value
        code = _error_code(response)
        if code == 'authorization_pending':
            continue
        if code == 'slow_down':
            interval += 5
            continue
        if code == 'access_denied':
            raise OAuthError(NOT_ELIGIBLE, 'denied', 403)
        if code == 'expired_token':
            raise OAuthError('The sign-in code expired. Click Sign in with xAI to get a new code.', 'expired')
        if response.status_code in (401, 403):
            raise OAuthError(NOT_ELIGIBLE, 'denied', 403)
        raise AppError(f'xAI sign-in failed (HTTP {response.status_code}). Try again later.', 502)


def refresh_now(vault, issuer: str | None = None, force: bool = False) -> str:
    """Return a usable access token, renewing it first when needed. Serialised: the refresh token rotates."""
    import httpx2
    with _lock:
        current = tokens(vault)
        if not current or current.get('needs_login') or not current.get('refresh_token'):
            raise OAuthError(RELOGIN, 'relogin', 401)
        if not force and current.get('expires_at', 0) - SKEW > time.time():  # another caller renewed it while we waited
            _cache[str(vault.path)] = current
            return current['access_token']
        try:
            with httpx2.Client(timeout=30, follow_redirects=False) as client:
                response = client.post((issuer or ISSUER).rstrip('/') + TOKEN_PATH, headers={'Accept': 'application/json'},
                                       data={'grant_type': 'refresh_token', 'refresh_token': current['refresh_token'], 'client_id': CLIENT_ID})
        except httpx2.HTTPError:
            raise _reach_error() from None
        if response.status_code in (400, 401, 403):
            # The refresh token was rotated away, revoked or expired. It cannot work again: ask for a new sign-in.
            forget(vault, keep_identity=True)
            raise OAuthError(RELOGIN, 'relogin', 401)
        if response.status_code != 200:
            raise AppError(f'xAI could not renew your sign-in (HTTP {response.status_code}). Try again later.', 502)
        try:
            value = response.json()
            if not isinstance(value.get('access_token'), str) or not value['access_token']:
                raise ValueError
        except Exception:
            raise AppError('xAI returned an unexpected sign-in response. Try again later.', 502) from None
        return store(vault, value, current)['access_token']


async def access_token(vault, issuer: str | None = None) -> str:
    cached = _cache.get(str(vault.path))
    if cached and cached.get('expires_at', 0) - SKEW > time.time():
        return cached['access_token']
    return await asyncio.to_thread(refresh_now, vault, issuer)


def revoke(vault, issuer: str | None = None) -> None:
    """Best effort: tell xAI to drop the refresh token. A failure never blocks signing out."""
    import httpx2
    current = tokens(vault)
    if not current or not current.get('refresh_token'):
        return
    try:
        with httpx2.Client(timeout=10, follow_redirects=False) as client:
            client.post((issuer or ISSUER).rstrip('/') + REVOKE_PATH, data={'token': current['refresh_token'], 'token_type_hint': 'refresh_token', 'client_id': CLIENT_ID})
    except Exception:
        return


def sign_out(vault, issuer: str | None = None) -> None:
    revoke(vault, issuer)
    forget(vault)


class DeviceLogin:
    """One sign-in at a time. start() returns once the user code is known; the rest runs in a thread."""

    def __init__(self, vault, *, issuer: str | None = None, api_base: str | None = None, opener=None, on_models=None, sleep=None):
        self.vault, self.issuer, self.api_base = vault, issuer or ISSUER, api_base
        self.opener = opener or webbrowser.open
        self.on_models, self.sleep = on_models, sleep
        self.lock = threading.Lock()
        self.cancel_event = threading.Event()
        self.thread = None
        self.ready = threading.Event()
        self.flow: dict = {'state': 'idle'}

    def busy(self) -> bool:
        return bool(self.thread and self.thread.is_alive())

    def _set(self, **values):
        with self.lock:
            self.flow.update(values)

    def start(self) -> dict:
        if self.busy():
            raise AppError('A sign-in is already in progress. Finish it in your browser or cancel it.', 409)
        self.cancel_event = threading.Event()
        self.ready = threading.Event()
        self.flow = {'state': 'starting', 'message': 'Contacting xAI…'}
        self.thread = threading.Thread(target=lambda: asyncio.run(self._run()), daemon=True)
        self.thread.start()
        self.ready.wait(30)
        return self.snapshot()

    def cancel(self) -> dict:
        self.cancel_event.set()
        return self.snapshot()

    async def _run(self):
        from httpx2 import AsyncClient
        try:
            async with AsyncClient(timeout=30, follow_redirects=False) as client:
                device = await request_device_code(client, self.issuer)
                link = device.get('verification_uri_complete') or device['verification_uri']
                self._set(state='pending', user_code=device['user_code'], verification_uri=device['verification_uri'],
                          verification_uri_complete=link, expires_at=time.time() + float(device.get('expires_in') or 900), opened=False,
                          message='Approve the sign-in in your browser. Check that the code shown there matches.')
                self.ready.set()
                try:
                    self._set(opened=bool(self.opener(link)))
                except Exception:
                    pass
                response = await poll_device_token(client, device, self.issuer, self.cancel_event, self.sleep)
            store(self.vault, response)
            await self._verify()
        except OAuthError as exc:
            self._set(state={'denied': 'denied', 'expired': 'expired', 'cancelled': 'cancelled'}.get(exc.code, 'error'), message=str(exc))
        except AppError as exc:
            self._set(state='error', message=str(exc))
        except Exception:
            self._set(state='error', message='Sign-in failed unexpectedly. Try again.')
        finally:
            self.ready.set()

    async def _verify(self):
        """Prove access with a models call, like the ChatGPT sign-in does after the browser step."""
        from steve_desktop import xai
        try:
            token = await access_token(self.vault, self.issuer)
            models = await xai.list_models(token, base_url=self.api_base)
        except AppError as exc:
            status = getattr(exc, 'status', None)
            if status == 403:
                sign_out(self.vault, self.issuer)
                self._set(state='not_eligible', message=PLAN_BLOCKED)
            elif status == 429:
                self._set(state='limit', message='Signed in. ' + LIMIT_REACHED)
            elif status == 401:
                forget(self.vault)
                self._set(state='error', message='xAI did not accept the new sign-in. Try again.')
            else:
                self._set(state='error', message='Signed in, but the model list could not be loaded: ' + str(exc))
            return
        if self.on_models:
            self.on_models(models)
        self._set(state='done', message=f'Signed in. {len(models)} Grok models are available.')

    def snapshot(self) -> dict:
        """What the settings page shows. Never contains a token."""
        with self.lock:
            flow = dict(self.flow)
        busy = self.busy()
        try:
            stored = tokens(self.vault)
        except Exception:
            stored = None
        usable = bool(stored and stored.get('refresh_token') and not stored.get('needs_login'))
        who = (stored or {}).get('email') or ''
        state, message = flow.get('state', 'idle'), flow.get('message', '')
        if busy or state in ('denied', 'expired', 'cancelled', 'error', 'not_eligible'):
            pass
        elif state == 'limit' and usable:
            pass
        elif usable:
            state, message = 'signed_in', (message if state == 'done' else '')
        elif stored and stored.get('needs_login'):
            state, message = 'needs_login', RELOGIN
        else:
            state, message = 'idle', NOT_SIGNED_IN
        out = {'state': state, 'busy': busy, 'signed_in': usable, 'email': who, 'message': message,
               'user_code': None, 'verification_uri': None, 'verification_uri_complete': None, 'expires_in': None, 'opened': False}
        if state == 'pending':
            out.update(user_code=flow.get('user_code'), verification_uri=flow.get('verification_uri'),
                       verification_uri_complete=flow.get('verification_uri_complete'), opened=flow.get('opened', False),
                       expires_in=max(0, int(flow.get('expires_at', 0) - time.time())))
        if usable and not out['message']:
            out['message'] = f'Signed in as {who}.' if who else 'Signed in with xAI.'
        return out


def manager(service) -> DeviceLogin:
    """The sign-in manager for this app (created on first use)."""
    if getattr(service, 'xai_login', None) is None:
        def models(items):
            service.xai_catalog = list(items)
        service.xai_login = DeviceLogin(service.vault, on_models=models)
    return service.xai_login
