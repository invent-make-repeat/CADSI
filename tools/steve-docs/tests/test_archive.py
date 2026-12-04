"""Export into CADSI's archive format and prove CADSI's unmodified import accepts it."""
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from helpers import REDACTED_STRINGS, SAMPLE, TempProject, copy_sample

try:
    from fastapi.testclient import TestClient
    from steve_desktop.cad_archive import MANIFEST, create_archive, read_archive, restore_archive
    from steve_desktop.cad_server import LocalCadServer
    CADSI = True
except ImportError as exc:  # pragma: no cover
    CADSI = False
    WHY = str(exc)

from steve_docs import build as docs
from steve_docs.archive import DOCS_MANIFEST, export_archive, import_archive, read_docs
from steve_docs.errors import DocsError


def docs_tree(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in sorted(Path(folder).rglob('*'))
            if p.is_file() and '__pycache__' not in p.parts}


def rewrite(raw, mutate):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        files = {n: z.read(n) for n in z.namelist()}
    mutate(files)
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for n, v in files.items():
            z.writestr(n, v)
    return out.getvalue()


@unittest.skipUnless(CADSI, 'CADSI runtime deps are not installed')
class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='steve-docs-archive-')
        self.root = Path(self.tmp.name)
        self.project = copy_sample(self.root)
        self.archive = self.root / 'plate.zip'
        export_archive(self.project, self.archive, profile='box-only')   # a full backup is the owner's own
        self.raw = self.archive.read_bytes()
        self.servers = []

    def tearDown(self):
        for s in self.servers:
            s.close()
        self.tmp.cleanup()

    def server(self, name):
        s = LocalCadServer(self.root / name)
        self.servers.append(s)
        return s

    def test_steve_read_archive_accepts_the_docs_archive_unchanged(self):
        docs_, assets = read_archive(self.raw)
        self.assertEqual(len(docs_), 1)
        rev = json.loads((SAMPLE / 'project.steve').read_text())['revisions'][0]['id']
        original = json.loads((SAMPLE / 'revisions' / rev / 'document.json').read_text())
        self.assertEqual(docs_[0]['code'], original['code'])
        self.assertEqual(docs_[0]['kind'], 'part')
        self.assertEqual(assets, [])

    def test_steve_manifest_is_exactly_what_steve_writes(self):
        server = self.server('plain')
        rev = json.loads((self.project / 'project.steve').read_text())['revisions'][0]['id']
        document = json.loads((self.project / 'revisions' / rev / 'document.json').read_text())
        plain = create_archive(server, {**document, 'links': {}})
        with zipfile.ZipFile(io.BytesIO(plain)) as a, zipfile.ZipFile(io.BytesIO(self.raw)) as b:
            self.assertEqual(a.read(MANIFEST), b.read(MANIFEST))
            self.assertEqual(set(a.namelist()), {n for n in b.namelist() if not n.startswith('docs/')})
            for name in a.namelist():
                self.assertEqual(a.read(name), b.read(name))

    def test_steve_restore_and_http_import_accept_it(self):
        result = restore_archive(self.server('restored'), self.raw)
        self.assertEqual(result['root']['name'], 'Docs sample plate')
        other = self.server('http')
        with TestClient(other.app, headers={'X-Steve-Session': other.token}) as client:
            response = client.post('/v1/local/import-project', content=self.raw)
        self.assertEqual(response.status_code, 201, response.text)

    def test_docs_aware_import_round_trips_losslessly(self):
        server = self.server('docs-aware')
        info = import_archive(self.raw, server)
        dest = Path(info['docs_folder'])
        self.assertEqual(dest, server.folder / 'documents' / info['root']['id'] / 'docs')
        self.assertEqual(docs_tree(self.project / 'docs'), docs_tree(dest))
        # The restored docs build to the same site as the original.
        rebuilt = self.root / 'rebuilt'
        rebuilt.mkdir()
        for name in ('project.steve', 'revisions'):
            src = self.project / name
            if src.is_dir():
                import shutil
                shutil.copytree(src, rebuilt / name)
            else:
                (rebuilt / name).write_bytes(src.read_bytes())
        import shutil
        shutil.copytree(dest, rebuilt / 'docs')
        docs.build(self.project, self.root / 'site-a')
        docs.build(rebuilt, self.root / 'site-b')
        self.assertEqual(docs_tree(self.root / 'site-a'), docs_tree(self.root / 'site-b'))

    def test_docs_manifest_is_verified(self):
        tampered = rewrite(self.raw, lambda f: f.__setitem__('docs/nodes/feat-holes.md', f['docs/nodes/feat-holes.md'] + b'\n'))
        with self.assertRaisesRegex(DocsError, 'docs checksum failed: docs/nodes/feat-holes.md'):
            read_docs(tampered)
        read_archive(tampered)  # CADSI still accepts it; it never reads docs/
        extra = rewrite(self.raw, lambda f: f.__setitem__('docs/nodes/sneaky.md', b'x'))
        with self.assertRaisesRegex(DocsError, 'does not list'):
            read_docs(extra)
        server = self.server('tampered')
        before = json.dumps(server.state, sort_keys=True)
        with self.assertRaises(DocsError):
            import_archive(tampered, server)
        self.assertEqual(before, json.dumps(server.state, sort_keys=True), 'catalog changed after a rejected import')

    def test_archive_without_docs_imports_as_plain_steve(self):
        plain = rewrite(self.raw, lambda f: [f.pop(k) for k in list(f) if k.startswith('docs/')])
        info = import_archive(plain, self.server('plain-import'))
        self.assertIsNone(info['docs_manifest'])
        self.assertEqual(info['docs_written'], [])

    def test_exclude_redacted_export(self):
        from helpers import set_class
        set_class(self.project, 'public')
        out = self.root / 'public.zip'
        info = export_archive(self.project, out, exclude_redacted=True)
        self.assertEqual(sorted(info['excluded']), ['data/internal-cost.yaml', 'nodes/internal-cost-basis.md'])
        self.assertEqual(info['scrubbed'], ['data/plate-specs.yaml'])
        with zipfile.ZipFile(out) as z:
            blob = b''.join(z.read(n) for n in z.namelist())
            manifest = json.loads(z.read(DOCS_MANIFEST))
        self.assertTrue(manifest['excluded_redacted'])
        for needle in REDACTED_STRINGS[:3]:
            self.assertNotIn(needle.encode(), blob)
        read_archive(out.read_bytes())
        # The public copy still builds on its own.
        info = import_archive(out.read_bytes(), self.server('public'))
        public = self.root / 'public-project'
        import shutil
        shutil.copytree(self.project, public, ignore=shutil.ignore_patterns('docs'))
        shutil.copytree(info['docs_folder'], public / 'docs')
        report = docs.build(public, self.root / 'public-site')
        self.assertNotIn('internal-cost-basis', report['pages'])
        self.assertIn('6061-T6 aluminium', (self.root / 'public-site' / 'comp-plate.html').read_text())


class ModelClassArchiveTests(unittest.TestCase):
    """The model's own class gates the CAD part of an archive (steve_desktop/doc_class.py)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        from helpers import copy_sample
        self.project = copy_sample(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def set_class(self, level):
        from steve_desktop import doc_class
        doc_class.write_class(self.project / 'project.steve', level)

    def test_a_model_from_before_the_gate_is_refused_except_on_the_owners_box(self):
        with self.assertRaises(DocsError) as ctx:
            export_archive(self.project, self.root / 'old.zip')
        self.assertIn('has not been given a class', str(ctx.exception))
        self.assertFalse((self.root / 'old.zip').exists())
        export_archive(self.project, self.root / 'box.zip', profile='box-only')
        self.assertTrue((self.root / 'box.zip').is_file())
        self.assertNotIn('classification', json.loads((self.project / 'project.steve').read_text()))

    def test_public_and_internal_by_profile(self):
        self.set_class('public')
        export_archive(self.project, self.root / 'a.zip')
        self.set_class('internal')
        with self.assertRaises(DocsError):
            export_archive(self.project, self.root / 'b.zip')                       # the public default
        export_archive(self.project, self.root / 'c.zip', profile='access-site')
        self.assertFalse((self.root / 'b.zip').exists())
        self.assertTrue((self.root / 'c.zip').is_file())

    def test_confidential_and_unclassified_are_refused_everywhere_but_the_owners_own_box(self):
        for level in ('confidential', 'pending', None):                 # None = no key, a pre-gate model
            path = self.project / 'project.steve'
            state = json.loads(path.read_text())
            if level is None:
                state.pop('classification', None)
            else:
                state['classification'] = level
            path.write_text(json.dumps(state))
            for profile in ('share-coworker', 'access-site'):
                with self.assertRaises(DocsError, msg=f'{level} {profile}'):
                    export_archive(self.project, self.root / f'{level}-{profile}.zip', profile=profile)
                self.assertFalse((self.root / f'{level}-{profile}.zip').exists())
            export_archive(self.project, self.root / f'{level}-box.zip', profile='box-only')
            self.assertTrue((self.root / f'{level}-box.zip').is_file())


if __name__ == '__main__':
    unittest.main()
