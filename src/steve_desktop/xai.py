"""xAI (Grok) via its OpenAI-compatible HTTP API.

The native XaiProvider in this Pydantic AI version imports xai-sdk, which is not one
of the pinned extras. OpenAICompatibleProvider is already installed with the OpenAI
extra, so chat uses that and lists models with GET /v1/models. Sign in with xAI is the only
credential (xai_auth); its tokens live only in the encrypted vault and are never logged or returned.
"""
import logging
from contextlib import contextmanager

from steve_desktop.service import AppError, ModelChoice


SECRETS: set[str] = set()  # OAuth tokens seen in this process; they rotate, so the log filter looks them up on every record


def remember_secret(value) -> None:
    if isinstance(value, str) and len(value) >= 8:
        SECRETS.add(value)


class _Redact(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        pool = [item for item in SECRETS if item]
        message = record.getMessage()
        if any(item in message for item in pool):
            for item in sorted(pool, key=len, reverse=True):
                message = message.replace(item, '[redacted]')
            record.msg, record.args = message, ()
        return True


@contextmanager
def hide_secret():
    """Drop every known OAuth token from log records for the duration of one request."""
    filt = _Redact()
    root = logging.getLogger()
    root.addFilter(filt)
    try:
        yield
    finally:
        root.removeFilter(filt)

BASE_URL = 'https://api.x.ai/v1'
EFFORTS = {'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'}
# Image, video and embedding entries are not chat models. A text completion price
# marks a chat model even when it also accepts images.
_NON_CHAT = ('image', 'imagine', 'video', 'embed', 'tts', 'whisper', 'moderation')


def configured(vault) -> bool:
    from steve_desktop import xai_auth
    return xai_auth.signed_in(vault)


async def bearer(vault) -> str:
    """The xAI access token for the next request. Sign-in is the only credential: any API key left in an old vault is ignored."""
    from steve_desktop import xai_auth
    if xai_auth.signed_in(vault):
        return await xai_auth.access_token(vault)
    if xai_auth.tokens(vault):
        raise xai_auth.OAuthError(xai_auth.RELOGIN, 'relogin', 401)
    raise xai_auth.OAuthError(xai_auth.NOT_SIGNED_IN, 'signed_out', 401)


def failure_message(action: str, status: int) -> str:
    if status == 401:
        return 'xAI rejected your sign-in. Open Settings → CAD SI and sign in with xAI again.'
    if status == 403:
        return 'xAI refused this request: your Grok plan is probably not allowed to use Grok through CAD SI. Upgrade your Grok plan or sign in with another account.'
    if status == 429:
        return 'xAI says your Grok usage limit is reached (for subscriptions this can be the weekly limit). Try again later.'
    return f'xAI {action} failed (HTTP {status}). Try again later.'


def failure(action: str, status: int) -> AppError:
    error = AppError(failure_message(action, status))
    error.status = status if status in (401, 403, 429, 500) else 502
    return error


def is_chat_model(item: dict) -> bool:
    model_id = item.get('id')
    if not isinstance(model_id, str) or not model_id.strip():
        return False
    if item.get('completion_text_token_price') is not None:
        return True
    if any(item.get(name) is not None for name in ('image_price', 'video_price')):
        return False
    lowered = model_id.casefold()
    return not any(word in lowered for word in _NON_CHAT)


def chat_models(payload: dict) -> list[ModelChoice]:
    rows = payload.get('data') if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise AppError('xAI returned an unexpected model list. Try again later.')
    models = []
    for item in rows:
        if not isinstance(item, dict) or not is_chat_model(item):
            continue
        caps = item.get('capabilities') if isinstance(item.get('capabilities'), dict) else {}
        levels = [level for level in caps.get('reasoning_effort') or [] if level in EFFORTS]
        default = caps.get('default_reasoning_effort')
        models.append(ModelChoice(
            slug=item['id'], display_name=item['id'], visibility='list',
            supported_reasoning_levels=[{'effort': level} for level in levels],
            default_reasoning_level=default if default in EFFORTS else None))
    return models


async def list_models(token: str, *, base_url: str | None = None, client=None) -> list[ModelChoice]:
    from httpx2 import AsyncClient
    owns = client is None
    client = client or AsyncClient(timeout=30, follow_redirects=False)
    try:
        with hide_secret():
            response = await client.get(
                f'{(base_url or BASE_URL).rstrip("/")}/models',
                headers={'Authorization': f'Bearer {token}'})
        if response.status_code != 200:
            raise failure('model listing', response.status_code)
        try:
            payload = response.json()
        except Exception as exc:
            raise AppError('xAI returned an unexpected model list. Try again later.') from exc
        return chat_models(payload)
    finally:
        if owns:
            await client.aclose()


def make_model(model_id: str, token: str, http_client, base_url: str | None = None):
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.profiles.grok import grok_model_profile
    from pydantic_ai.providers.openai_compatible import OpenAICompatibleProvider
    root = (base_url or BASE_URL).rstrip('/') + '/'
    provider = OpenAICompatibleProvider(
        'xai', base_url=root, api_key=token, http_client=http_client, profile=grok_model_profile)
    return OpenAIChatModel(model_id, provider=provider)
