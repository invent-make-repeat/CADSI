"""Build the sample STEVE project with STEVE's own CadProject (real kernel, real on-disk format).

    python make_sample.py sample/plate-project            # create revision 1 if the folder has none
    python make_sample.py DEST --diameter 8 --message ... # add a revision with a new hole diameter

Needs a Python with CadQuery and STEVE's runtime deps, and the fork's src/ and vendor/
on sys.path (see README: the box venv at /workspace/steve-docs/venv has both).
It only calls STEVE's public CadProject API; it never edits STEVE code. Docs are untouched.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
for extra in (REPO / 'src', REPO / 'vendor'):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

NAME = 'Docs sample plate'
CODE = '''"""Docs sample plate: an 80 x 50 x 6 mm plate with four M5 clearance holes."""
from steve import Model

# Dimensions are in millimeters.
model = Model()
model.box("plate", 80, 50, 6)
model.fillet("round_corners", "select(edges, '|Z')", 4)
model.hole("holes", on="plate.top", points=[(-30, -15), (30, -15), (-30, 15), (30, 15)], diameter={diameter})
result = model.result()
'''


def code(diameter):
    return CODE.format(diameter=repr(diameter) if isinstance(diameter, float) and not diameter.is_integer() else int(diameter))


def build(folder, diameter=6, message='Initial plate'):
    from steve_desktop.cad_service import CadProject
    folder = Path(folder)
    if (folder / 'project.steve').exists():
        project = CadProject(folder)
    else:
        project = CadProject.create(folder, NAME)
    current = project.current()
    project.build({'name': NAME, 'kind': 'part', 'code': code(diameter), 'files': {}},
                  current['id'] if current else None, message)
    return project.current()['id']


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('folder')
    parser.add_argument('--diameter', type=float, default=6)
    parser.add_argument('--message', default=None)
    args = parser.parse_args(argv)
    message = args.message or ('Initial plate' if not (Path(args.folder) / 'project.steve').exists()
                               else f'Holes to {args.diameter:g} mm')
    print(build(args.folder, args.diameter, message))
    return 0


if __name__ == '__main__':
    sys.exit(main())
