import json
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
REPO = ROOT.parents[1]
SAMPLE = ROOT / 'sample' / 'plate-project'
for extra in (ROOT, REPO / 'src', REPO / 'vendor'):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

REDACTED_STRINGS = ['7.4319', 'SYNTHETIC-COST-METHOD-QX', 'SYNTH-SUPPLIER-ZX81', 'internal-cost-basis', 'Internal costing basis']


def copy_sample(tmp):
    dest = Path(tmp) / 'plate-project'
    shutil.copytree(SAMPLE, dest, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
    return dest


def set_class(project, level='public'):
    """Write a chosen class onto a copy. The sample fixture itself is left with no key."""
    from steve_desktop import doc_class
    doc_class.write_class(Path(project) / 'project.steve', level)
    return project


def copy_public_sample(tmp):
    """A copy of the sample plate already set Public, for tests that share or export it."""
    return set_class(copy_sample(tmp), 'public')


def node_path(project, slug):
    return project / 'docs' / 'nodes' / f'{slug}.md'


def edit(path, old, new, count=1):
    text = path.read_text(encoding='utf-8')
    assert old in text, f'{old!r} not in {path.name}'
    path.write_text(text.replace(old, new, count), encoding='utf-8')


def fake_revision(project, mutate, message='Synthetic revision'):
    """Add a revision without the CAD kernel: copy the current one and mutate geometry/document."""
    state = json.loads((project / 'project.steve').read_text())
    cur = state['revisions'][state['cursor']]
    new_id = 'abcdef' + cur['id'][6:] if not cur['id'].startswith('abcdef') else '123456' + cur['id'][6:]
    src = project / 'revisions' / cur['id']
    dst = project / 'revisions' / new_id
    shutil.copytree(src, dst)
    geometry = json.loads((dst / 'geometry.json').read_text())
    document = json.loads((dst / 'document.json').read_text())
    mutate(geometry, document)
    (dst / 'geometry.json').write_text(json.dumps(geometry))
    (dst / 'document.json').write_text(json.dumps(document))
    state['revisions'].append({**cur, 'id': new_id, 'parent': cur['id'], 'message': message})
    state['cursor'] = len(state['revisions']) - 1
    (project / 'project.steve').write_text(json.dumps(state))
    return new_id


def hole_diameter(new):
    def mutate(geometry, document):
        for e in geometry['edges']:
            if 'holes.wall(' in (e.get('reference') or '') and e['type'] == 'CIRCLE':
                e['radius'] = new / 2
        document['code'] = document['code'].replace('diameter=6)', f'diameter={new:g})')
    return mutate


class TempProject:
    def __enter__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='steve-docs-test-')
        self.project = copy_public_sample(self.tmp.name)
        self.out = Path(self.tmp.name) / 'site'
        return self

    def __exit__(self, *exc):
        self.tmp.cleanup()
