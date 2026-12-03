"""0025: external file references, verify, external-change staleness, export as reference. Synthetic files only."""
import json
import os
import unittest
from pathlib import Path

import yaml

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs import external as ext
from steve_docs.archive import _docs_files
from steve_docs.errors import DocsError, DocsErrors
from steve_docs.export_tree import plan


def make_file(t, content=b'synthetic result v1'):
    root = t.project.parent / 'nasroot'
    f = root / 'fea' / 'run12' / 'result.bin'
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(content)
    os.environ['STEVE_DOCS_ROOTS_FILE'] = str(t.project.parent / 'roots.json')
    (t.project.parent / 'roots.json').write_text(json.dumps({'nas-pod': str(root)}))
    return f


def write_ext(t, f, ident='EXT-fea-run12', cls='public', **over):
    sha, size = ext.measure(f)
    body = {'id': ident, 'kind': 'fea-result', 'root': 'nas-pod', 'path': 'fea/run12/result.bin', 'sha256': sha,
            'size': size, 'classification': cls, 'recorded_at': '2026-12-02T20:00:00-05:00', **over}
    d = t.project / 'docs' / 'external'
    d.mkdir(exist_ok=True)
    (d / f'{ident}.yaml').write_text(yaml.safe_dump(body))


class ExternalTests(unittest.TestCase):
    def tearDown(self):
        os.environ.pop('STEVE_DOCS_ROOTS_FILE', None)

    def setup_cite(self, t, **over):
        f = make_file(t)
        write_ext(t, f, **over)
        write_record(t.project, 'DR-190', classification='public', links={'external': ['EXT-fea-run12']})
        return f

    def test_verify_ok_changed_missing_unreachable(self):
        with TempProject() as t:
            f = make_file(t)
            write_ext(t, f)
            e = ext.load_externals(t.project / 'docs')['EXT-fea-run12']
            roots = ext.roots_map()
            self.assertEqual(ext.verify(e, roots)['status'], 'ok')
            f.write_bytes(b'changed')
            self.assertEqual(ext.verify(e, roots)['status'], 'changed')
            f.unlink()
            self.assertEqual(ext.verify(e, roots)['status'], 'missing')
            self.assertEqual(ext.verify(e, {})['status'], 'unreachable')

    def test_folder_hash_is_a_sorted_listing(self):
        with TempProject() as t:
            f = make_file(t)
            (f.parent / 'b.txt').write_text('b')
            a = ext.measure(f.parent)
            (f.parent / 'b.txt').write_text('c')
            self.assertNotEqual(a[0], ext.measure(f.parent)[0])

    def test_bad_references_fail_closed(self):
        cases = [('path', '/etc/passwd'), ('path', '../x'), ('path', 'C:/x'), ('path', '~/x'), ('path', 'nas://x/y'),
                 ('root', '/mnt/nas'), ('sha256', 'abc'), ('size', -1), ('kind', 'secret'), ('uri', 'file:/abs/x')]
        for key, value in cases:
            with TempProject() as t:
                f = make_file(t)
                write_ext(t, f, **{key: value})
                with self.assertRaises(DocsError, msg=key):
                    ext.load_externals(t.project / 'docs')

    def test_changed_file_makes_the_citing_node_stale_and_says_why(self):
        with TempProject() as t:
            f = self.setup_cite(t)
            docs.pin(t.project)
            self.assertEqual(docs.status(t.project, profile='box-only')['pins']['DR-190']['status'], 'current')
            f.write_bytes(b'new result')
            pin = docs.status(t.project, profile='box-only')['pins']['DR-190']
            self.assertEqual(pin['status'], 'stale')
            self.assertEqual(pin['stale_because'][0]['anchor'], 'external:EXT-fea-run12')
            self.assertEqual(docs.status(t.project, profile='box-only')['external'][0]['status'], 'changed')
            # re-recording the hash and re-pinning clears it
            write_ext(t, f)
            self.assertEqual(docs.status(t.project, profile='box-only')['pins']['DR-190']['status'], 'stale')
            docs.pin(t.project)
            self.assertEqual(docs.status(t.project, profile='box-only')['pins']['DR-190']['status'], 'current')

    def test_missing_or_unmapped_does_not_make_it_stale(self):
        with TempProject() as t:
            f = self.setup_cite(t)
            docs.pin(t.project)
            f.unlink()
            st = docs.status(t.project, profile='box-only')
            self.assertEqual(st['pins']['DR-190']['status'], 'current')
            self.assertEqual(st['external'][0]['status'], 'missing')

    def test_broken_external_link_is_an_error(self):
        with TempProject() as t:
            write_record(t.project, 'DR-190', classification='public', links={'external': ['EXT-nope']})
            with self.assertRaises(DocsErrors):
                docs.status(t.project)

    def test_hidden_reference_stays_out_of_report_index_tree_and_archive(self):
        with TempProject() as t:
            self.setup_cite(t, cls='confidential')
            report = docs.status(t.project, profile='access-site')
            idx = json.dumps(report['index'])
            manifest, files, _ = plan(t.project, 'access-site')
            files_d, skipped, _ = _docs_files(t.project / 'docs', False, 'access-site')
        self.assertEqual(report['external'], [])
        for blob in (idx, json.dumps(manifest), json.dumps(sorted(files)), json.dumps(sorted(files_d))):
            self.assertNotIn('EXT-fea-run12', blob)
        self.assertIn('external/EXT-fea-run12.yaml', skipped)

    def test_export_carries_the_reference_only(self):
        with TempProject() as t:
            self.setup_cite(t, note='run twelve')
            manifest, files, _ = plan(t.project, 'access-site')
        self.assertEqual(manifest['external'][0]['path_allowed'], False)
        text = files['external/EXT-fea-run12.yaml'].decode()
        for secret in ('nas-pod', 'fea/run12', 'run twelve', str(t.project.parent)):
            self.assertNotIn(secret, text)
            self.assertNotIn(secret, json.dumps(manifest))
        self.assertIn('sha256', text)


if __name__ == '__main__':
    unittest.main()
