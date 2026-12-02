"""xAI (Grok) via its OpenAI-compatible HTTP API.

The native XaiProvider in this Pydantic AI version imports xai-sdk, which is not one
of the pinned extras. OpenAICompatibleProvider is already installed with the OpenAI
extra, so chat uses that and lists models with GET /v1/models. The API key is stored
only in the encrypted vault. It is never logged or returned.
"""
import logging
from contextlib import contextmanager

from steve_desktop.service import AppError, ModelChoice


class _Redact(logging.Filter):
    def __init__(self, secret: str):
        super().__init__()
        self.secret = secret

    def filter(self, record: logging.LogRecord) -> bool:
        if self.secret and self.secret in record.getMessage():
            record.msg = record.getMessage().replace(self.secret, '[redacted]')
            record.args = ()
        return True


@contextmanager
def hide_secret(secret: str):
    """Drop the exact key from log records for the duration of one request."""
    if not secret:
        yield
        return
    filt = _Redact(secret)
    root = logging.getLogger()
    root.addFilter(filt)
    try:
        yield
    finally:
        root.removeFilter(filt)

BASE_URL = 'https://api.x.ai/v1'
KEY_FIELD = 'xai_api_key'
EFFORTS = {'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'}
# Image, video and embedding entries are not chat models. A text completion price
# marks a chat model even when it also accepts images.
_NON_CHAT = ('image', 'imagine', 'video', 'embed', 'tts', 'whisper', 'moderation')


def load_key(vault) -> str:
    value = vault.load().get(KEY_FIELD)
    return value if isinstance(value, str) else ''


def configured(vault) -> bool:
    return bool(load_key(vault))


def save_key(vault, key: str) -> None:
    data = vault.load()
    data[KEY_FIELD] = key
    vault.save(data)


def delete_key(vault) -> None:
    data = vault.load()
    data.pop(KEY_FIELD, None)
    vault.save(data)


def clean_key(value) -> str:
    if not isinstance(value, str):
        raise ValueError('Enter an xAI API key.')
    key = value.strip()
    if not key or any(character.isspace() for character in key) or len(key) > 300:
        raise ValueError('Enter an xAI API key.')
    return key


def failure_message(action: str, status: int) -> str:
    if status == 401:
        return 'xAI rejected the API key. Check the key and try again.'
    if status == 403:
        return 'xAI refused this key for that request. Check the key’s permissions.'
    if status == 429:
        return 'xAI returned a rate limit. Wait and try again.'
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


async def list_models(api_key: str, *, base_url: str | None = None, client=None) -> list[ModelChoice]:
    from httpx2 import AsyncClient
    owns = client is None
    client = client or AsyncClient(timeout=30, follow_redirects=False)
    try:
        with hide_secret(api_key):
            response = await client.get(
                f'{(base_url or BASE_URL).rstrip("/")}/models',
                headers={'Authorization': f'Bearer {api_key}'})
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


def make_model(model_id: str, api_key: str, http_client, base_url: str | None = None):
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.profiles.grok import grok_model_profile
    from pydantic_ai.providers.openai_compatible import OpenAICompatibleProvider
    root = (base_url or BASE_URL).rstrip('/') + '/'
    provider = OpenAICompatibleProvider(
        'xai', base_url=root, api_key=api_key, http_client=http_client, profile=grok_model_profile)
    return OpenAIChatModel(model_id, provider=provider)
