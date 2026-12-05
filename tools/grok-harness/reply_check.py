"""Offline checks that Grok's chat reply after a CAD edit is brief and leaves out internals.

    python reply_check.py                     # self-test: prompt rules + known good/bad replies
    python reply_check.py --reply "Done."     # check one reply (for example a live one), exit 1 on failure

Runs without a model, a vault or the CAD app. Never prints credentials.
"""
from __future__ import annotations

import argparse
import re
import sys

MAX_SENTENCES = 2
MAX_CHARS = 220

# Things an edit reply must not contain: revision ids or hashes, volume/area, Z spans, bounding boxes, counts of internals.
BANNED = {
    'hash': re.compile(r'\b(?=[0-9a-f]{7,64}\b)(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]+\b|\b(sha-?\d*|hash|revision|rev\.?\s*\d|build[ _]id|commit)\b', re.I),
    'volume_area': re.compile(r'\b(volume|surface area|\barea\b)\b|mm\s*(3|\^3|³|\u00b3)|mm3|cm3|mm\s*(2|\^2|²)\b', re.I),
    'z_span': re.compile(r'\bz\s*(span|range|=|from|-?\d)|\bz\s*[-\u2013]?\s*\d', re.I),
    'bounds': re.compile(r'\b(bounding[ -]box|bounds?|bbox|extents?)\b', re.I),
    'internals': re.compile(r'\b\d+\s+(faces?|edges?|solids?)\b|\b(topology|cad_inspect|cad_build|CYLINDER|TORUS)\b|^\s*([-*\u2022]|\d+\.)\s', re.I | re.M),
}


def sentences(text: str) -> list[str]:
    return [s for s in re.split(r'(?<=[.!?])\s+', text.strip()) if s]


def check_reply(text: str) -> list[str]:
    """Return the list of problems; empty means the reply passes."""
    problems = []
    for name, pattern in BANNED.items():
        if pattern.search(text):
            problems.append(f'contains {name}')
    if len(sentences(text)) > MAX_SENTENCES:
        problems.append(f'more than {MAX_SENTENCES} sentences')
    if len(text.strip()) > MAX_CHARS:
        problems.append(f'longer than {MAX_CHARS} characters')
    if not text.strip():
        problems.append('empty')
    return problems


GOOD = [
    'Done. The plate is now 11 mm thick.',
    'Done. The four corner holes are now 8 mm.',
    'That did not work: the selection matched no edges. Which edges should I fillet?',
]
BAD = [
    # The reply the owner flagged: thickness 6 -> 11 mm with the new revision hash and volume change.
    'Done. The plate is now 11 mm thick (z -5.5 to 5.5). New revision 3f9a1c7e2b40, volume changed from 21600 mm3 to 39600 mm3.',
    'I changed the thickness to 11 mm. Revision 8d41c0aa77e1 built. The bounding box is now 80 x 50 x 11 mm.',
    'Updated the plate.\n- 14 faces\n- 4 CYLINDER faces\n- volume +18000 mm\u00b3',
]


def self_test() -> list[str]:
    failures = []
    for text in GOOD:
        issues = check_reply(text)
        if issues:
            failures.append(f'good reply rejected ({", ".join(issues)}): {text}')
    for text in BAD:
        if not check_reply(text):
            failures.append(f'bad reply accepted: {text}')
    sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parents[2] / 'src'))
    try:
        from steve_desktop import runtime
    except Exception as exc:  # the app's deps may be missing on a bare box
        print('prompt check skipped (steve_desktop not importable):', type(exc).__name__)
    else:
        for word in ('REPLY STYLE', 'one or two short plain sentences', 'revision ids, hashes', 'only if the user asks'):
            if word not in runtime.XAI_CAD_NOTE:
                failures.append(f'xAI CAD prompt is missing: {word}')
    pack = (__import__('pathlib').Path(__file__).resolve().parents[2] / 'context-pack' / 'bot.md').read_text(encoding='utf-8')
    for word in ('## Reply style after an edit', 'one or two short plain sentences', 'revision ids or hashes'):
        if word not in pack:
            failures.append(f'bot.md is missing: {word}')
    return failures


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reply', default=None, help='Check this one reply text')
    args = parser.parse_args(argv)
    if args.reply is not None:
        issues = check_reply(args.reply)
        print('PASS' if not issues else 'FAIL: ' + '; '.join(issues))
        return 1 if issues else 0
    failures = self_test()
    for line in failures:
        print('FAIL', line)
    print('reply_check', 'ok' if not failures else f'{len(failures)} failures')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
