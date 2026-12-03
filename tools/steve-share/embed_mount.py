"""Live viewer embeds in the share site only (0030).

A docs page names a viewer by reference (`view: illumination-v1` in an illumination-view embed). If the owner has put that
viewer in <project>/docs/embeds/<view>/ with an embed.yaml (`classification: ..`, `entry: index.js`), and the share's profile may
see its class (the 0022 visible() gate), publish copies its files into public/embeds/<view>/ and adds the mount script to the
pages that use it. Otherwise the page keeps its static table. Only .js .css .json .glb .png .svg .woff2 files, at most 5 MB in all,
no symlinks. Nothing is fetched from the network and nothing is copied for a view no page uses.
"""
from __future__ import annotations

import re
import shutil
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ALLOWED = ('.js', '.css', '.json', '.glb', '.png', '.svg', '.woff2')
CAP = 5 * 1024 * 1024
USED = re.compile(r'data-steve-embed="illumination-view"[^>]*?data-view="([a-z][a-z0-9-]{0,40})"')
TAG = '<script type="module" src="embed-mount.js"></script>'


class _Item:
    redacted = False

    def __init__(self, classification):
        self.meta = {'classification': classification} if isinstance(classification, str) else {}


def mount(project, public: Path, policy_ctx) -> dict:
    """Returns {'views': [...], 'pages': [...]}. policy_ctx is a steve_docs build Context (profile and policy)."""
    from steve_docs.policy import visible
    docs_out = public / 'docs'
    pages = {p: USED.findall(p.read_text(encoding='utf-8')) for p in sorted(docs_out.glob('*.html'))}
    wanted = sorted({v for views in pages.values() for v in views})
    done, total = [], 0
    for view in wanted:
        src = Path(project) / 'docs' / 'embeds' / view
        meta_file = src / 'embed.yaml'
        if not meta_file.is_file() or src.is_symlink():
            continue
        try:
            meta = yaml.safe_load(meta_file.read_text(encoding='utf-8')) or {}
        except yaml.YAMLError:
            continue
        entry = meta.get('entry', 'index.js') if isinstance(meta, dict) else None
        if not isinstance(entry, str) or entry != 'index.js' or not visible(_Item(meta.get('classification')), policy_ctx.profile, policy_ctx.policy):
            continue
        files = [f for f in sorted(src.rglob('*')) if f.is_file() and not f.is_symlink() and f.suffix in ALLOWED]
        size = sum(f.stat().st_size for f in files)
        if not (src / entry).is_file() or total + size > CAP:
            continue
        total += size
        for f in files:
            target = public / 'embeds' / view / f.relative_to(src)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(f, target)
        done.append(view)
    used_pages = []
    if done:
        shutil.copyfile(HERE / 'viewer' / 'embed-mount.js', docs_out / 'embed-mount.js')
        for page, views in pages.items():
            if any(v in done for v in views):
                text = page.read_text(encoding='utf-8')
                page.write_text(text.replace('</body>', TAG + '</body>', 1), encoding='utf-8')
                used_pages.append(page.name)
    return {'views': done, 'pages': used_pages}
