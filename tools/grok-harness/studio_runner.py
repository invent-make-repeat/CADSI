"""Run Grok harness cases live against CAD SI Studio (cadsi.studio) with a test-only agent token.

    CADSI_TEST_BOT_TOKEN=... python studio_runner.py --id edit_slot --times 1 --batch studio-r1
    python studio_runner.py --tag tutorial --times 1
    python studio_runner.py --tag step-edit --times 1 --dry-run

The token needs the assistant:test scope (agent tokens page on cadsi.studio, "Allow Grok test runs"), and the server
needs its xAI key (Worker secret XAI_API_KEY_TESTS); without it every run reports not_configured. The token is read
from the environment and is never printed, logged or written to results.

Each attempt makes its own document named zz-harness-<case>-<random>, sets it to Internal (only documents this runner
made, only with that prefix), sends the prompt(s) to POST documents/<id>/assistant, and scores the result:
  plate/edit cases and tutorials: from the geometry summary (documents/<id>/geometry), the same summarize() + rules as suite.py;
  STEP edit cases: the source is read back and rebuilt locally from the corpus STEP (step_edit.features).
Afterwards it moves only the documents it made to Trash and deletes only the library files it uploaded (zz-harness/...).
It never empties or restores Trash, and never reads or writes cost.
"""
import argparse, hashlib, json, os, secrets, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import registry  # noqa: E402

BASE = os.environ.get('CADSI_STUDIO_URL', 'https://cadsi.studio') + '/api/v1/agent/library'
PREFIX = 'zz-harness-'


class Studio:
    def call(self, method, path, body=None, raw=None, ctype='application/json', timeout=600):
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        req = urllib.request.Request(BASE + path, method=method, data=data,
                                     headers={'authorization': 'Bearer ' + self.token, 'content-type': ctype, 'user-agent': 'cadsi-grok-harness'})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                text = r.read()
                return r.status, (json.loads(text) if text else {})
        except urllib.error.HTTPError as e:
            text = e.read()
            try:
                return e.code, json.loads(text)
            except ValueError:
                return e.code, {}

    def create(self, name, code, files=None):
        assert name.startswith(PREFIX)
        s, b = self.call('POST', '/documents', {'name': name, 'kind': 'part', 'source': {'code': code, 'files': files or {}}, 'message': 'harness start'})
        if s >= 300:
            raise RuntimeError(f'create failed {s} {(b.get("detail") or {}).get("code")}')
        doc = b.get('document') or b
        self.made_docs.append(doc['id'])
        return doc['id']

    def internal(self, doc_id):
        # The owner's rule (2026-12-06): the harness may mark ITS OWN zz-harness- test documents Internal, nothing else.
        assert doc_id in self.made_docs
        s, b = self.call('GET', f'/documents/{doc_id}')
        assert (b.get('document') or {}).get('name', '').startswith(PREFIX)
        s, b = self.call('POST', f'/documents/{doc_id}/class', {'classification': 'internal'})
        if s >= 300:
            raise RuntimeError(f'class failed {s}')

    def import_step(self, doc_id, step_path: Path):
        lib = f'zz-harness/{PREFIX}{doc_id[:8]}-{step_path.name}'
        data = step_path.read_bytes()
        s, b = self.call('PUT', '/files/' + urllib.request.quote(lib), raw=data, ctype='application/step')
        if s >= 300:
            raise RuntimeError(f'upload failed {s}')
        self.made_files.append(lib)
        src = self.source(doc_id) or {}
        s, b = self.call('POST', f'/documents/{doc_id}/revisions', {'from_file': lib, 'expected_revision': src.get('revision'), 'message': 'harness STEP import'})
        if s >= 300:
            raise RuntimeError(f'STEP revision failed {s} {(b.get("detail") or {}).get("code")}')
        return hashlib.sha256(data).hexdigest()

    def __init__(self, token):
        self.token = token
        self.made_docs, self.made_files = [], []
        self.ask_times = []   # unix times of assistant POSTs, for the 60/hour cap
        self._pace_path = ROOT / 'results' / '.studio-pace.json'
        try:
            import json as _j
            prev = _j.loads(self._pace_path.read_text())
            if isinstance(prev, list):
                self.ask_times = [t for t in prev if time.time() - t < 3600]
        except Exception:
            pass

    def _pace(self, limit=55, window=3600):
        """Stay under the server's 60 assistant runs per token per hour."""
        while True:
            now = time.time()
            self.ask_times = [t for t in self.ask_times if now - t < window]
            if len(self.ask_times) < limit:
                return
            wait = window - (now - self.ask_times[0]) + 2
            print(f'pacing: {len(self.ask_times)} runs in the last hour, waiting {int(wait)}s', flush=True)
            time.sleep(min(wait, 120))

    model = None      # optional xAI model override (the route's default otherwise)
    guidance = None   # extra guidance text sent with every prompt (server appends it to Grok's instructions)

    def ask(self, doc_id, prompt, conversation_id=None):
        body = {'prompt': prompt, **({'conversation_id': conversation_id} if conversation_id else {}), **({'guidance': self.guidance} if self.guidance else {}), **({'model': self.model} if self.model else {})}
        for _ in range(40):
            self._pace()
            s, b = self.call('POST', f'/documents/{doc_id}/assistant', body, timeout=1000)  # route cap is 8 min of model time plus builds
            if s in (409, 429) and (b.get('detail') or {}).get('code') in ('busy', 'rate_limited'):
                print('server asked us to wait (' + (b.get('detail') or {}).get('code') + '); sleeping 75s', flush=True)
                time.sleep(75)
                continue
            self.ask_times.append(time.time())
            try:
                self._pace_path.parent.mkdir(parents=True, exist_ok=True)
                self._pace_path.write_text(json.dumps(self.ask_times[-80:]))
            except Exception:
                pass
            return s, b
        return s, b

    def geometry(self, doc_id):
        s, b = self.call('GET', f'/documents/{doc_id}/geometry')
        return b if s == 200 else None

    def source(self, doc_id):
        s, b = self.call('GET', f'/documents/{doc_id}/source')
        return b if s == 200 else None

    def cleanup(self):
        for d in self.made_docs:
            self.call('DELETE', f'/documents/{d}', {})        # moves to Trash only
        for f in self.made_files:
            self.call('DELETE', '/files/' + urllib.request.quote(f))
        self.made_docs, self.made_files = [], []


def run_case(st: Studio, spec: dict, cid: str, suite):
    rec = {'case': cid, 'passed': False, 'checks': {}}
    name = f'{PREFIX}{cid[:60]}-{secrets.token_hex(3)}'
    t0 = time.time()
    if spec.get('group') == 'replica':            # replica: timeline prompts on a new part, each in a fresh chat
        import replica_check as rc
        doc = st.create(name, spec['base'])
        st.internal(doc)
        for i, prompt in enumerate(spec['replica_steps']):
            s, b = st.ask(doc, prompt, None)
            if s != 200:
                rec['error'] = (b.get('detail') or {}).get('code') or f'http {s}'
                rec['failed_step'] = i + 1
                break
            rec.setdefault('step_replies', []).append((b.get('reply') or '')[:300])
            u = rec.setdefault('usage', {'requests': 0, 'prompt_tokens': 0, 'completion_tokens': 0})
            for k in u: u[k] += (b.get('usage') or {}).get(k, 0)
            if b.get('status') not in (None, 'done') or b.get('error'):
                rec['model_error'] = b.get('error') or b.get('status')
        src = st.source(doc) or {}
        code = (src.get('source') or {}).get('code') or ''
        rec['final_code'] = code[:4000]
        res = rc.check_code(code, spec['raw'])
        rec['checks'] = res.get('checks') or {}
        rec['replica'] = {k: res.get(k) for k in ('got', 'ref', 'symdiff', 'hausdorff', 'rebuild_error') if k in res}
        rec['passed'] = bool(res.get('replica')) and 'error' not in rec
        rec['secs'] = round(time.time() - t0, 1)
        return rec
    if spec.get('steps'):                        # STEP edit sequence
        import step_edit as sx
        doc = st.create(name, 'import cadquery as cq\nresult = cq.Workplane("XY").box(1, 1, 1)\n')
        st.internal(doc)
        sha = st.import_step(doc, Path(spec['step_file']))
        imports = Path(tempfile.mkdtemp())
        (imports / f'{sha}.step').write_bytes(Path(spec['step_file']).read_bytes())
        def feats():
            src = st.source(doc) or {}
            code = (src.get('source') or {}).get('code') or ''
            rec.setdefault('step_codes', []).append(code[:3000])
            return sx.features(sx.shape_from_code(code, imports, {sha: sha}))
        before, conv, ok_all = feats(), None, True
        for i, step in enumerate(spec['steps']):
            s, b = st.ask(doc, step['prompt'], conv)
            if s != 200:
                rec['error'] = (b.get('detail') or {}).get('code') or f'http {s}'
                rec['failed_step'] = i + 1
                ok_all = False
                break
            rec['status'] = b.get('status')
            rec['reply'] = (b.get('reply') or '')[:400]
            rec.setdefault('step_replies', []).append(rec['reply'][:300])
            rec['tools_used'] = (rec.get('tools_used') or []) + (b.get('tools_used') or [])
            u = rec.setdefault('usage', {'requests': 0, 'prompt_tokens': 0, 'completion_tokens': 0})
            for k in u: u[k] += (b.get('usage') or {}).get(k, 0)
            if b.get('build_errors'): rec['build_errors'] = b['build_errors']
            rec['build'] = b.get('build')
            if b.get('status') not in (None, 'done') or b.get('error'):
                rec['model_error'] = b.get('error') or b.get('status')
            conv = b.get('conversation_id')
            try:
                after = feats()
                res = sx.evaluate([c for c in spec['checks'] if c.get('step', i + 1) == i + 1], before, after)
            except Exception as exc:
                res, after = {'rebuild': False}, before
                rec['rebuild_error'] = repr(exc)[:200]
            rec['checks'].update(res)
            ok_all = ok_all and all(res.values())
            before = after
        rec['passed'] = ok_all and 'error' not in rec
    else:
        base = spec.get('base') or suite.BASE_CODE
        if spec.get('group') == 'tutorial' and not spec.get('checks'):
            raw = __import__('yaml').safe_load((ROOT / 'cases' / f'{cid}.yaml').read_text())
            spec['checks'] = raw.get('checks') or []
        doc = st.create(name, base)
        st.internal(doc)
        b0 = st.geometry(doc)
        s, b = st.ask(doc, spec['prompt'])
        if s != 200:
            rec['error'] = (b.get('detail') or {}).get('code') or f'http {s}'
            rec['error_message'] = str((b.get('detail') or {}).get('message') or b)[:300]
        else:
            rec['status'] = b.get('status')
            rec['reply'] = (b.get('reply') or '')[:400]
            rec['tools_used'] = b.get('tools_used') or []
            rec['usage'] = b.get('usage') or {}
            rec['build_errors'] = b.get('build_errors') or []
            rec['build'] = b.get('build')
            rec['model_error'] = b.get('error')
            g1 = st.geometry(doc)
            if g1:
                rec['geometry'] = {k: g1.get(k) for k in ('built', 'solids', 'volume', 'area', 'size', 'face_types', 'face_count', 'revision')}
            if b0 and g1 and g1.get('built'):
                bs, gs = suite.summarize(b0), suite.summarize(g1)
                src = st.source(doc) or {}
                gs['_code'] = (src.get('source') or {}).get('code') or ''
                rec['final_code'] = gs['_code'][:4000]
                try:
                    import tutorial_corpus as tc
                    if spec.get('group') == 'tutorial' and spec.get('checks'):
                        rec['checks'] = tc.evaluate(spec['checks'], gs)
                    rec['passed'] = bool(spec['rule'](bs, gs, []))
                except Exception as exc:
                    rec['rule_error'] = repr(exc)[:160]
    rec['secs'] = round(time.time() - t0, 1)
    return rec


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--id'); ap.add_argument('--tag'); ap.add_argument('--times', type=int, default=1)
    ap.add_argument('--batch', default=''); ap.add_argument('--app-update', default='studio'); ap.add_argument('--commit', default='')
    ap.add_argument('--dry-run', action='store_true'); ap.add_argument('--guidance-file'); ap.add_argument('--model'); ap.add_argument('--blind', action='store_true', help='print only PASS/FAIL per case (held-out sets)'); ap.add_argument('--keep', action='store_true', help='leave the test documents (still zz-harness-)')
    a = ap.parse_args(argv)
    import suite
    ids = a.id.split(',') if a.id else None
    cases = registry.cases_matching(registry.load_cases(), ids=ids, tag=a.tag)
    chosen = [(c.id, suite.T[c.id]) for c in cases if c.id in suite.T]
    print('cases', ','.join(c for c, _ in chosen) or '(none)')
    if a.dry_run:
        return 0
    token = os.environ.get('CADSI_TEST_BOT_TOKEN')
    if not token:
        sys.exit('set CADSI_TEST_BOT_TOKEN (a test-only agent token with assistant:test)')
    st = Studio(token)
    st.model = a.model
    if a.guidance_file:
        st.guidance = Path(a.guidance_file).read_text(encoding='utf-8')
    records = []
    try:
        for cid, spec in chosen:
            for n in range(a.times):
                try:
                    rec = run_case(st, spec, cid, suite)
                except Exception as exc:
                    rec = {'case': cid, 'passed': False, 'checks': {}, 'error': repr(exc)[:200]}
                finally:
                    if not a.keep:
                        st.cleanup()
                note = rec.get('error') or rec.get('model_error') or rec.get('status') or ''
                failed = [k for k, v in (rec.get('checks') or {}).items() if not v]
                if failed:
                    note = (note + ' ').strip() + 'failed:' + ','.join(failed[:8])
                print(cid, n, 'PASS' if rec['passed'] else 'FAIL', *([] if a.blind else [rec.get('secs'), note]), flush=True)
                row = registry.result_record(cid, passed=rec['passed'], checks=rec.get('checks') or {}, app_update=a.app_update,
                    commit=a.commit, model=(a.model or 'studio-default'), provider='xai-studio', batch=a.batch, run=n, secs=rec.get('secs'),
                    extra={**({'error_message': rec['error_message']} if 'error_message' in rec else {}), **({'guidance_sha_len': len(st.guidance)} if st.guidance else {}), **{k: rec[k] for k in ('error', 'status', 'build', 'rule_error', 'rebuild_error', 'reply', 'tools_used', 'geometry', 'model_error', 'failed_step', 'usage', 'build_errors', 'final_code', 'step_codes', 'step_replies', 'replica') if k in rec}})
                records.append(row)
                registry.append_results([row])
                stop = rec.get('error') in ('not_configured', 'missing_scope', 'invalid_token')
                if stop:
                    print('stopping: server/config error', rec.get('error'), flush=True)
                    break
            if rec.get('error') in ('not_configured', 'missing_scope', 'invalid_token'):
                break
    finally:
        st.cleanup()
    print(f'{sum(r["passed"] for r in records)}/{len(records)} passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
