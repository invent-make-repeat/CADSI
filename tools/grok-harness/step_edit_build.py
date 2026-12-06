"""Build the step-edit cases from the STEP corpus (offline; no model calls, no tokens).

    python step_edit_build.py [--seeds 2] [--models id,id] [--write]

For each model in <corpus>/models.json: upload it through CAD SI's import logic on a throwaway local
CAD server, build the import document, inspect it (<corpus>/inspections/<id>.json), plan seeded random
edit sequences, validate every step (correct result passes, no-op and wrong edit fail) and, with
--write, write cases/step_<id>_<k>.yaml plus <corpus>/validation/<case>.json.
Needs CAD SI's src/ and vendor/ on sys.path (the box docs venv has them).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import step_edit as se  # noqa: E402
import step_edit_plan as plan  # noqa: E402


def inspection(feats, record, geometry):
    planes = sorted(feats['planes'], key=lambda p: -p['area'])[:12]
    return {
        'import': {k: record.get(k) for k in ('status', 'solids', 'faces', 'bounds_mm', 'volume_mm3', 'solid_names')},
        'cadsi_geometry': {'volume': geometry.get('volume'), 'solids': geometry.get('solids'), 'bounds': geometry.get('bounds'),
                           'faces': len(geometry.get('faces', [])), 'edges': len(geometry.get('edges', []))},
        'face_types': feats['types'], 'bounds': feats['bounds'], 'volume': feats['vol'], 'area': feats['area'],
        'holes': feats['holes'], 'bosses': feats['bosses'], 'fillets': feats['rounds'],
        'largest_planar_faces': planes,
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--seeds', type=int, default=2, help='sequences per model')
    ap.add_argument('--models', default='', help='comma-separated model ids (default all)')
    ap.add_argument('--write', action='store_true', help='write case files and validation reports')
    args = ap.parse_args(argv)
    corpus = se.corpus_root()
    manifest = corpus / 'models.json'
    if not manifest.exists():
        print('step-edit corpus not found:', corpus)
        return 0
    models = json.loads(manifest.read_text(encoding='utf-8'))
    if args.models:
        want = set(args.models.split(','))
        models = [m for m in models if m['id'] in want]
    from steve_desktop.cad_server import LocalCadServer
    (corpus / 'inspections').mkdir(exist_ok=True)
    (corpus / 'validation').mkdir(exist_ok=True)
    summary = []
    for m in models:
        tmp = Path(tempfile.mkdtemp(prefix='step-edit-'))
        try:
            t0 = time.time()
            server = LocalCadServer(tmp / 'cad')
            record, _ = se.import_into(server, se.model_file(m), m['title'])
            geometry = server.project.inspect()
            shape = se.server_shape(server)
            feats = se.features(shape)
            (corpus / 'inspections' / f"{m['id']}.json").write_text(json.dumps(inspection(feats, record, geometry), indent=1, default=list), encoding='utf-8')
            print(f"{m['id']}: imported in {time.time() - t0:.1f}s, {feats['nfaces']} faces, {len(feats['holes'])} holes, vol {feats['vol']:.0f}", flush=True)
            for k in range(1, args.seeds + 1):
                seed = int(hashlib.sha256(f"{m['id']}:{k}".encode()).hexdigest()[:8], 16)
                t1 = time.time()
                steps, final, rejected = plan.plan_sequence(shape, seed, log=print)
                cid = f"step_{m['id']}_{k}"
                summary.append({'case': cid, 'model': m['id'], 'steps': [s['type'] for s in steps], 'rejected': rejected})
                print(f'  {cid}: {len(steps)} steps in {time.time() - t1:.0f}s; rejected {[r["type"] + ":" + r["reason"][:40] for r in rejected]}', flush=True)
                if not args.write or len(steps) < 4:
                    continue
                checks = []
                for i, s in enumerate(steps):
                    for c in s['checks']:
                        checks.append({**c, 'step': i + 1})
                case = {
                    'id': cid,
                    'title': f"STEP edits: {m['title']} (seed {k})",
                    'prompt': 'Multi-step edit of an imported STEP part; the prompts are in `steps` (sent one at a time).',
                    'fixture': 'plate_model',
                    'origin': f"step-edit, {m['source_url']}, {m['license'].split(' (')[0]}",
                    'tags': ['step-edit', 'step-edit-' + m['id'].split('_')[0]],
                    'runner': 'grok',
                    'step_model': {'id': m['id'], 'path': m['path'], 'sha256': m['sha256']},
                    'seed': seed,
                    'steps': [{'type': s['type'], 'prompt': s['prompt'], 'params': s['params']} for s in steps],
                    'checks': checks,
                }
                (ROOT / 'cases' / f'{cid}.yaml').write_text(yaml.safe_dump(case, sort_keys=False, width=120, allow_unicode=True), encoding='utf-8')
                (corpus / 'validation' / f'{cid}.json').write_text(json.dumps({'case': cid, 'seed': seed, 'steps': steps, 'rejected': rejected}, indent=1, default=list), encoding='utf-8')
                try:
                    import cadquery as cq
                    cq.exporters.export(final, str(corpus / 'validation' / f'{cid}_final.step'))
                except Exception:
                    pass
        except se.CorpusMissing as exc:
            print('skip', m['id'], exc)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    if args.write:
        (corpus / 'validation' / 'summary.json').write_text(json.dumps(summary, indent=1), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
