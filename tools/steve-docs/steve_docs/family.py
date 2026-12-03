"""Parameter families from a table (0029): S1-S7 x LH/RH -> one generated params.py of overrides per variant.

    docs/data/<id>.yaml
        id: pod-family
        classification: internal          # the gate decides; unclassified = the policy default (hidden from most profiles)
        units: {width: mm, depth: mm}
        values:
          common: {height: 90}                                  # every variant
          sizes:  {S1: {width: 84, depth: 50, label: S1 84x50}, S2: {...}}
          hands:  {LH: {hand: 0}, RH: {hand: 1}}               # hand is a numeric flag the design can branch on

    python -m steve_docs family PROJECT DATASET OUT [--base params.py] [--profile NAME]
        OUT/<size>-<hand>/params.py    numeric top-level overrides only (`name = value  # unit`), what STEVE's params.py takes
        OUT/family.json                every variant with its numeric params and its string/enum data (data-side only)

Strings and enums (labels, glazing names, ...) never go into params.py: STEVE reads only numeric scalars there, so they stay
in family.json for docs and exports. Every size must define the same numeric names and every hand the same, or the table is
an error (a missing cell is never guessed). Nothing here writes into a STEVE document: the files are for the owner to apply.
"""
from __future__ import annotations

import hashlib
import json
import keyword
import os
import re
import shutil
import tempfile
from pathlib import Path

from .data import load_datasets
from .errors import DocsError
from .params import parse_params
from .policy import SAFE_DEFAULT_PROFILE, load_policy, visible

NAME = re.compile(r'^[A-Za-z_][A-Za-z0-9_]{0,63}$')
KEY = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$')


def _number(v):
    return type(v) in (int, float)


def _split(table: dict, where: str, path):
    nums, rest = {}, {}
    for k, v in table.items():
        if _number(v):
            if not NAME.match(str(k)) or keyword.iskeyword(str(k)):
                raise DocsError(f'{where}: {k!r} is not a valid parameter name', path)
            nums[k] = v
        else:
            rest[k] = v
    return nums, rest


def plan(project_folder, dataset_id, base=None, profile='box-only') -> dict:
    docs = Path(project_folder) / 'docs'
    policy = load_policy(docs)
    policy.profile_max(profile)
    ds = load_datasets(docs / 'data').get(dataset_id)
    if ds is None:
        raise DocsError(f'no dataset {dataset_id!r} in docs/data', docs / 'data')
    if not visible(ds, profile, policy):
        raise DocsError(f'dataset {dataset_id!r} is not visible to profile {profile!r}; nothing was generated', ds.path)
    v = ds.values
    sizes, hands, common = v.get('sizes'), v.get('hands') or {'': {}}, v.get('common') or {}
    if not isinstance(sizes, dict) or not sizes or not all(isinstance(x, dict) for x in sizes.values()):
        raise DocsError('values.sizes must map each size to its parameters', ds.path)
    if not isinstance(hands, dict) or not all(isinstance(x, dict) for x in hands.values()):
        raise DocsError('values.hands must map each hand to its parameters', ds.path)
    for key in [*sizes, *(h for h in hands if h)]:
        if not KEY.match(str(key)):
            raise DocsError(f'{key!r} is not a usable size or hand name', ds.path)
    c_nums, c_rest = _split(common, 'common', ds.path)
    size_nums = {s: _split(t, f'size {s}', ds.path) for s, t in sizes.items()}
    hand_nums = {h: _split(t, f'hand {h}', ds.path) for h, t in hands.items()}
    for label, groups in (('size', size_nums), ('hand', hand_nums)):
        names = {s: set(n) for s, (n, _) in groups.items()}
        union = set().union(*names.values())
        for s, have in names.items():
            if have != union:
                raise DocsError(f'{label} {s!r} is missing {", ".join(sorted(union - have))}; every {label} needs the same parameters', ds.path)
    clash = (set(c_nums) & set().union(*[set(n) for n, _ in size_nums.values()])) | \
            (set(c_nums) & set().union(*[set(n) for n, _ in hand_nums.values()])) | \
            (set().union(*[set(n) for n, _ in size_nums.values()]) & set().union(*[set(n) for n, _ in hand_nums.values()]))
    if clash:
        raise DocsError(f'parameter(s) {", ".join(sorted(clash))} are set in more than one place', ds.path)
    base_names = set(parse_params(Path(base).read_text(encoding='utf-8'))) if base else None
    variants = {}
    for s, (sn, sr) in size_nums.items():
        for h, (hn, hr) in hand_nums.items():
            name = f'{s}-{h}' if h else s
            nums = {**c_nums, **sn, **hn}
            if base_names is not None and (extra := sorted(set(nums) - base_names)):
                raise DocsError(f'variant {name} overrides {", ".join(extra)}, which the base params.py does not define', Path(base))
            variants[name] = {'size': s, 'hand': h or None, 'params': nums, 'data': {**c_rest, **sr, **hr}}
    return {'dataset': dataset_id, 'variants': variants, 'units': dict(ds.units)}


def params_text(name: str, variant: dict, units: dict, dataset_id: str) -> str:
    lines = [f'# Generated by steve_docs family from dataset {dataset_id} for variant {name}. Overrides only; do not hand-edit.']
    for k, val in sorted(variant['params'].items()):
        unit = units.get(k)
        lines.append(f'{k} = {val!r}' + (f'  # {unit}' if unit else ''))
    return '\n'.join(lines) + '\n'


def generate(project_folder, dataset_id, out, base=None, profile='box-only') -> dict:
    p = plan(project_folder, dataset_id, base, profile)
    out = Path(out)
    if out.exists() and not (out / 'family.json').is_file():
        raise DocsError('refusing to replace a folder that is not an earlier family output (no family.json)', out)
    out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix='.steve-family-', dir=out.parent))
    try:
        listing = {}
        for name, variant in sorted(p['variants'].items()):
            text = params_text(name, variant, p['units'], dataset_id)
            (staging / name).mkdir()
            (staging / name / 'params.py').write_text(text, encoding='utf-8')
            listing[name] = {'size': variant['size'], 'hand': variant['hand'], 'params': variant['params'],
                             'data': variant['data'], 'params_sha256': hashlib.sha256(text.encode('utf-8')).hexdigest()}
        (staging / 'family.json').write_text(json.dumps({'format': 'steve.docs.family', 'version': 1, 'dataset': dataset_id,
                                                         'variants': listing}, indent=2, sort_keys=True) + '\n', encoding='utf-8')
        if out.exists():
            shutil.rmtree(out)
        os.replace(staging, out)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return {'variants': sorted(p['variants']), 'out': str(out)}
