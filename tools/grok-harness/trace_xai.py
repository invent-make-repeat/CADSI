"""One-shot request-by-request trace of the xAI chat path. Never prints the access token.

usage: python trace_xai.py "<prompt>" [effort|default|none] [model-prefix]
Works on a throwaway copy of the CAD folder; the real document is not modified.
"""
import asyncio, json, os, shutil, sys, tempfile
from pathlib import Path

prompt = sys.argv[1]
effort_arg = sys.argv[2] if len(sys.argv) > 2 else 'default'
prefix = sys.argv[3] if len(sys.argv) > 3 else 'grok-4.20-0309-no'
support = Path.home() / 'Library' / 'Application Support' / 'CADSI'
tmp = Path(tempfile.mkdtemp(prefix='steve-trace-'))
shutil.copytree(support / 'cad', tmp / 'cad')
(tmp / 'workspace').mkdir()
(tmp / 'data').mkdir()

from steve_desktop.vault import Vault
from steve_desktop.service import Service
from steve_desktop import xai, runtime

vault = Vault(support / 'credentials.dpapi')
service = Service(vault)
import asyncio as _asyncio
try:
    KEY = _asyncio.run(xai.bearer(service.vault))  # the OAuth access token; may rotate the stored refresh token, so do not run while CADSI is open
except Exception as exc:
    sys.exit('not signed in to xAI: ' + str(exc))


def scrub(text):
    text = str(text)
    for secret in (KEY, *xai.SECRETS):
        text = text.replace(secret, '[redacted]')
    return text


def out(*a):
    print(scrub(' '.join(str(x) for x in a)), flush=True)


def short(v, n=200):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, default=str)
    return s if len(s) <= n else s[:n] + f'…(+{len(s) - n})'


async def pick_model():
    models = await xai.list_models(KEY)
    match = [m for m in models if m.slug.startswith(prefix)] or models[:1]
    m = match[0]
    return m


counter = {'n': 0}


async def on_request(request):
    counter['n'] += 1
    try:
        body = json.loads(request.content or b'{}')
    except Exception:
        body = {}
    msgs = body.get('messages', [])
    last = msgs[-1] if msgs else {}
    extra = {k: v for k, v in body.items() if k not in ('messages', 'tools')}
    out(f'--> REQ {counter["n"]}: url={request.url.path} nmsgs={len(msgs)} ntools={len(body.get("tools") or [])} '
        f'params={short(extra, 300)} last_role={last.get("role")} last={short(last.get("content") or last.get("tool_calls") or "", 200)}')
    if counter['n'] == 1:
        names = [t.get('function', {}).get('name') for t in body.get('tools') or []]
        out('    tools:', names)
        strict = [t['function'].get('strict') for t in body.get('tools') or []]
        out('    strict flags:', sorted(set(map(str, strict))))


def make_client_class():
    base = runtime.AsyncClient

    class Hooked(base):
        def __init__(self, *a, **k):
            k['event_hooks'] = {'request': [on_request]}
            super().__init__(*a, **k)
    return Hooked


def describe_messages(messages):
    from pydantic_ai.messages import ModelRequest, ModelResponse
    n = 0
    for m in messages:
        if isinstance(m, ModelResponse):
            n += 1
            out(f'<-- RESPONSE #{n} finish={getattr(m, "finish_reason", None)} usage={m.usage}')
            for p in m.parts:
                kind = type(p).__name__
                if kind == 'ToolCallPart':
                    out(f'    tool_call {p.tool_name} args={short(p.args_as_json_str(), 1500 if p.tool_name == "cad_build" else 200)}')
                elif kind == 'TextPart':
                    out('    text:', short(p.content, 200))
                else:
                    out(f'    {kind}:', short(getattr(p, 'content', ''), 120))
        elif isinstance(m, ModelRequest):
            for p in m.parts:
                kind = type(p).__name__
                if kind == 'RetryPromptPart':
                    out(f'    RETRY ({p.tool_name}): {short(p.content if isinstance(p.content, str) else [dict(e) if isinstance(e, dict) else e for e in p.content], 400)}')
                elif kind == 'ToolReturnPart':
                    out(f'    tool_return {p.tool_name}: {short(p.content, 600 if "error" in str(p.content)[:40] or p.tool_name == "cad_build" else 160)}')


async def main():
    from pydantic_ai import capture_run_messages
    choice = await pick_model()
    out('model:', choice.slug, 'levels:', [x['effort'] for x in choice.supported_reasoning_levels], 'default:', choice.default_reasoning_level)
    effort = choice.default_reasoning_level if effort_arg == 'default' else (None if effort_arg == 'none' else effort_arg)
    out('effort sent:', effort)
    settings = {}
    try:
        settings = json.loads(json.dumps(Vault(support / 'mcp-settings.dpapi').load()))
    except Exception as exc:
        out('settings load failed', type(exc).__name__)
    settings.pop('servers', None)
    out('settings keys:', sorted(settings))
    settings.update({'_cad_project': str(tmp / 'cad'), '_data_dir': str(tmp / 'data'),
                     'workspace': str(tmp / 'workspace'), 'reasoning_effort': effort})
    runtime.AsyncClient = make_client_class()
    from steve_desktop.cad_server import LocalCadServer
    server = LocalCadServer(tmp / 'cad')
    out('cad context doc:', (server.context.get('document') or {}).get('name'), 'build_id:', server.context.get('build_id'))

    # The real viewport acknowledges each agent edit; headless there is no viewport, so ack here.
    import threading, time
    stop = threading.Event()
    def ack():
        while not stop.is_set():
            with server.lock:
                server.pending = None
            time.sleep(.1)
    threading.Thread(target=ack, daemon=True).start()

    def face_counts():
        try:
            geo = server.project.inspect()
        except Exception as exc:
            return {'error': str(exc)[:80]}
        counts = {}
        for f in geo.get('faces', []):
            counts[f['type']] = counts.get(f['type'], 0) + 1
        return counts
    baseline = face_counts()
    out('BASELINE faces:', baseline)

    async def approve(*a):
        return True
    chars = {'n': 0}
    with capture_run_messages() as messages:
        try:
            text, _ = await runtime.chat(service.source, choice.slug, prompt, [], settings, approve,
                                         lambda line: out('   ACT', line), lambda d: chars.__setitem__('n', chars['n'] + len(d)),
                                         provider='xai')
            out('FINAL ok; streamed chars:', chars['n'], 'text:', short(text, 300))
        except BaseException as exc:
            out('FAILED:', type(exc).__name__, short(str(exc), 300))
        describe_messages(messages)
    final = face_counts()
    out('FINAL faces:', final)
    code = ((server.context.get('document') or {}).get('code') or '')
    out('FINAL code:', code.replace('\n', ' | ')[:900])
    cone = final.get('CONE', 0)
    cyl_gain = final.get('CYLINDER', 0) - baseline.get('CYLINDER', 0)
    plane_gain = final.get('PLANE', 0) - baseline.get('PLANE', 0)
    out(f'SCORE cone_faces={cone} cylinder_gain={cyl_gain} plane_gain={plane_gain} '
        f'COUNTERSINK_PASS={cone >= 4} COUNTERBORE_PASS={cyl_gain >= 4 and plane_gain >= 4}')
    stop.set()
    out('TOTAL HTTP requests:', counter['n'])

try:
    asyncio.run(main())
finally:
    shutil.rmtree(tmp, ignore_errors=True)
