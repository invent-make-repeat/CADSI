"""0027 staleness upgrades: links.about is hashed like anchors, doc: anchors reach another document, stale_because says why."""
import json
import shutil
import unittest

from helpers import SAMPLE, TempProject, fake_revision, hole_diameter
from test_records import write_record

from steve_docs import build as docs
from steve_docs.errors import DocsError, DocsErrors
from steve_docs.nodes import load_node
from steve_docs.pinning import node_hash


def other_document(t, name='plate-b'):
    """A second document beside the first, as STEVE keeps them (documents/<id>/)."""
    dest = t.project.parent / name
    shutil.copytree(SAMPLE, dest, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
    state = json.loads((dest / 'project.steve').read_text())
    return dest, state['revisions'][state['cursor']]['id']


def record(t, about, ident='DR-190'):
    write_record(t.project, ident, classification='public', links={'about': about},
                 title='Pilot record about a part', body='## Decision\nKeep the hole size as drawn here.\n')


def pinned_status(t, ident='DR-190'):
    docs.pin(t.project)
    return docs.status(t.project)['pins'][ident]


class AboutLinkTests(unittest.TestCase):
    def test_about_is_hashed_and_goes_stale_when_that_geometry_changes(self):
        with TempProject() as t:
            record(t, ['feature:holes'])
            self.assertEqual(pinned_status(t)['status'], 'current')
            fake_revision(t.project, hole_diameter(8))
            pin = docs.status(t.project)['pins']['DR-190']
        self.assertEqual(pin['status'], 'stale')
        self.assertEqual([r['anchor'] for r in pin['stale_because']], ['feature:holes'])
        self.assertIn('feature:holes changed', pin['stale_because'][0]['reason'])

    def test_about_changes_the_hash_only_when_it_is_there(self):
        with TempProject() as t:
            record(t, ['feature:holes'])
            ctx = docs.load(t.project, profile='box-only')
            with_about = node_hash(ctx.nodes['DR-190'], ctx.facts, ctx.datasets, ctx.project)
            record(t, [])
            ctx = docs.load(t.project, profile='box-only')
            without = node_hash(ctx.nodes['DR-190'], ctx.facts, ctx.datasets, ctx.project)
        self.assertNotEqual(with_about, without)

    def test_an_unaffected_part_leaves_the_record_moved_not_stale(self):
        with TempProject() as t:
            record(t, ['feature:round_corners'])
            pinned_status(t)
            fake_revision(t.project, hole_diameter(8))
            pin = docs.status(t.project)['pins']['DR-190']
        self.assertEqual((pin['status'], pin['stale_because']), ('moved', []))

    def test_about_without_a_pin_stays_unpinned_and_nodes_without_about_are_unchanged(self):
        with TempProject() as t:
            record(t, ['feature:holes'])
            report = docs.status(t.project)
        self.assertEqual(report['pins']['DR-190']['status'], 'unpinned')
        self.assertEqual({v['status'] for k, v in report['pins'].items() if k != 'DR-190'}, {'current'})
        self.assertTrue(all(v['stale_because'] == [] for v in report['pins'].values()))

    def test_an_about_anchor_that_does_not_exist_is_a_hard_error(self):
        with TempProject() as t:
            record(t, ['feature:no_such'])
            with self.assertRaisesRegex((DocsErrors, DocsError), "anchor 'feature:no_such' is not in revision"):
                docs.status(t.project)

    def test_a_plain_stale_node_says_which_anchor(self):
        with TempProject() as t:
            fake_revision(t.project, hole_diameter(8))
            pin = docs.status(t.project)['pins']['feat-holes']
        self.assertEqual(pin['status'], 'stale')
        self.assertIn('feature:holes', [r['anchor'] for r in pin['stale_because']])


class CrossDocumentTests(unittest.TestCase):
    def ref(self, rev, anchor='feature:holes', doc='plate-b'):
        return f'doc:{doc}@{rev}/{anchor}'

    def test_goes_stale_when_the_other_documents_geometry_changes(self):
        with TempProject() as t:
            other, rev = other_document(t)
            ref = self.ref(rev)
            record(t, [ref])
            self.assertEqual(pinned_status(t)['status'], 'current')
            fake_revision(other, hole_diameter(8))
            pin = docs.status(t.project)['pins']['DR-190']
            page = docs.build(t.project, t.out, profile='box-only')
            html = (t.out / 'DR-190.html').read_text(encoding='utf-8')
        self.assertEqual(pin['status'], 'stale')
        self.assertEqual([r['anchor'] for r in pin['stale_because']], [ref])
        self.assertIn('feature:holes in document plate-b changed', pin['stale_because'][0]['reason'])
        self.assertIn('Stale because', html)
        self.assertIn('plate-b', html)

    def test_a_new_revision_with_the_same_geometry_is_moved_not_stale(self):
        with TempProject() as t:
            other, rev = other_document(t)
            record(t, [self.ref(rev)])
            pinned_status(t)
            fake_revision(other, lambda g, d: None, 'Message only')
            pin = docs.status(t.project)['pins']['DR-190']
        self.assertEqual((pin['status'], pin['stale_because']), ('moved', []))

    def test_this_documents_own_changes_do_not_matter_to_a_cross_document_only_record(self):
        with TempProject() as t:
            other, rev = other_document(t)
            record(t, [self.ref(rev, 'design')])
            pinned_status(t)
            fake_revision(t.project, hole_diameter(8))
            pin = docs.status(t.project)['pins']['DR-190']
        self.assertEqual(pin['status'], 'moved')

    def test_bad_refs_fail_closed_and_name_the_file(self):
        with TempProject() as t:
            other, rev = other_document(t)
            cases = [
                ('doc:nowhere@%s/feature:holes' % rev, 'not found beside this project'),
                ('doc:plate-b@%s/feature:holes' % ('0' * 12), 'is not in document'),
                ('doc:plate-b@%s/feature:nope' % rev, "anchor 'feature:nope' is not in revision"),
                ('doc:plate-b@xyz/feature:holes', 'is not a doc:<document_id>'),
                ('doc:plate-b/feature:holes', 'is not a doc:<document_id>'),
                ('doc:../plate-b@%s/design' % rev, 'is not a doc:<document_id>'),
                ('doc:plate-project@%s/design' % rev, 'not another document beside this one'),
            ]
            for ref, expected in cases:
                with self.subTest(ref=ref):
                    record(t, [ref])
                    with self.assertRaises((DocsErrors, DocsError)) as caught:
                        docs.status(t.project)
                    self.assertIn(expected, str(caught.exception))
                    self.assertIn('DR-190.md', str(caught.exception))

    def test_an_anchor_may_be_a_doc_reference_too(self):
        with TempProject() as t:
            other, rev = other_document(t)
            write_record(t.project, 'DR-190', classification='public', title='Pilot record on another part',
                         body='## Decision\nKeep this one as drawn here.\n')
            path = t.project / 'docs' / 'nodes' / 'DR-190.md'
            path.write_text(path.read_text().replace('parent: docs-sample-plate\n', f'parent: docs-sample-plate\nanchors: [{self.ref(rev)}]\n'), encoding='utf-8')
            self.assertEqual(load_node(path).anchors, [self.ref(rev)])
            self.assertEqual(pinned_status(t)['status'], 'current')
            fake_revision(other, hole_diameter(8))
            self.assertEqual(docs.status(t.project)['pins']['DR-190']['status'], 'stale')


if __name__ == '__main__':
    unittest.main()
