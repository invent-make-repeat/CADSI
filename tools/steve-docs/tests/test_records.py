"""Relaxed IDs (D1), the record node type (D4 prose), and classification/meta/tags validation."""
from pathlib import Path
import unittest

from helpers import TempProject, node_path
from test_policy import ALL, classify, classify_data, unlink_leaf, write_policy

from steve_docs import build as docs
from steve_docs import policy
from steve_docs.errors import DocsError, DocsErrors
from steve_docs.nodes import SLUG, load_node


def write_record(project, ident='DR-190', *, classification=None, meta=None, tags=None, links=None,
                 parent='docs-sample-plate', body=None, title='Hole edge distance'):
    lines = ['---', f'id: {ident}', 'type: record', f'title: {title}', f'parent: {parent}']
    if classification is not None:
        lines.append(f'classification: {classification}')
    if meta is not None:
        lines.append('meta:')
        for key, value in meta.items():
            if isinstance(value, list):
                lines.append(f'  {key}: [{", ".join(str(v) for v in value)}]')
            else:
                lines.append(f'  {key}: {value}')
    if tags is not None:
        lines.append('tags: [' + ', '.join(tags) + ']')
    if links is not None:
        lines.append('links:')
        for kind, targets in links.items():
            lines.append(f'  {kind}: [{", ".join(targets)}]')
    lines.append('---')
    lines.append(body if body is not None else '## Decision\nKeep the six millimetre holes.\n')
    path = project / 'docs' / 'nodes' / f'{ident}.md'
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    return path


def public_sample(project, default='confidential'):
    write_policy(project, f'version: 1\ndefault_classification: {default}\ncost_key_patterns: []\n')
    for slug in ALL:
        classify(project, slug, 'public')
    unlink_leaf(project)
    for ident in ('plate-specs', 'hole-size-study'):
        classify_data(project, ident, 'public')


class IdRuleTests(unittest.TestCase):
    def test_old_and_new_ids_match(self):
        for ident in ('feat-holes', 'docs-sample-plate', 'DR-190', 'Q-RING-DR038', 'Q-SHIP-TRACK',
                      'Q-TECHBEAM-STUBS', 'RPT-2026-11-12-acc-rail', 'a' + 'b' * 79):
            self.assertTrue(SLUG.match(ident), ident)
        for ident in ('1DR-190', 'D', 'DR 190', 'DR/190', 'a' + 'b' * 80, '', 'feat holes',
                      'feat/holes'):
            self.assertFalse(SLUG.match(ident), ident)
        self.assertFalse(SLUG.match('feat holes'))
        self.assertFalse(SLUG.match('-DR-190'))

    def test_file_stem_must_equal_id(self):
        with TempProject() as t:
            path = write_record(t.project, 'DR-190')
            path.rename(path.with_name('DR-191.md'))
            with self.assertRaisesRegex(DocsError, 'must match the file name'):
                load_node(t.project / 'docs' / 'nodes' / 'DR-191.md')

    def test_existing_lowercase_nodes_still_load(self):
        with TempProject() as t:
            node = load_node(node_path(t.project, 'feat-holes'))
            self.assertEqual(node.id, 'feat-holes')
            self.assertEqual(node.type, 'feature')


class RecordTypeTests(unittest.TestCase):
    def test_record_with_plain_prose_builds(self):
        with TempProject() as t:
            public_sample(t.project, default='public')
            write_record(t.project, 'DR-190', classification='internal',
                         meta={'status': 'active', 'dr_ids': ['DR-188']},
                         tags=['trim', 'holes'],
                         links={'relates': ['feat-holes']},
                         body=('## Decision\nKeep the existing hole size.\n\n'
                               '## Rationale\nThe edge distance still holds.\n\n'
                               '## Consequences\nStock stays as specified.\n'))
            write_record(t.project, 'Q-RING-DR038', classification='internal', parent='DR-190',
                         title='Ring clearance',
                         body='## Decision\nKeep Q-RING-DR038 as written.\n')
            report = docs.build(t.project, t.out, profile='box-only')
            self.assertIn('DR-190', report['summaries'])
            self.assertIn('Q-RING-DR038', report['summaries'])
            html = (t.out / 'DR-190.html').read_text(encoding='utf-8')
            self.assertIn('Keep the existing hole size', html)
            self.assertIn('class="prose"', html)
            self.assertIn('Record', html)
            q = load_node(t.project / 'docs' / 'nodes' / 'Q-RING-DR038.md')
            self.assertEqual(q.id, 'Q-RING-DR038')
            self.assertEqual(q.parent, 'DR-190')
            self.assertEqual(q.sections[0].blocks[0].kind, 'prose')

    def test_other_types_still_reject_loose_prose(self):
        with TempProject() as t:
            text = node_path(t.project, 'feat-holes').read_text(encoding='utf-8')
            node_path(t.project, 'feat-holes').write_text(
                text.replace('## Requirements\n', '## Requirements\nA loose sentence.\n'), encoding='utf-8')
            with self.assertRaisesRegex(DocsErrors, 'text outside a generated, human or steve-embed block'):
                docs.build(t.project, t.out, profile='box-only')

    def test_record_still_allows_human_and_generated(self):
        with TempProject() as t:
            public_sample(t.project, default='public')
            write_record(
                t.project, 'DR-190', classification='public',
                body=('## Decision\n'
                      '::: human id="HS-rec-1" author="Darrin"\n'
                      'Keep the clearance as specified.\n'
                      ':::\n'))
            report = docs.build(t.project, t.out, profile='box-only')
            self.assertIn('DR-190', report['summaries'])
            self.assertIn('HS-rec-1', (t.out / 'DR-190.html').read_text(encoding='utf-8'))


class FrontMatterTests(unittest.TestCase):
    def test_valid_meta_tags_classification(self):
        with TempProject() as t:
            path = write_record(t.project, 'DR-190', classification='internal',
                                meta={'status': 'active', 'size': 'S5', 'dr_ids': ['DR-188']},
                                tags=['everwall', 'trim'],
                                links={'supersedes': ['DR-170'], 'about': ['feature:holes']})
            node = load_node(path)
            self.assertEqual(node.meta['classification'], 'internal')
            self.assertEqual(node.meta['meta']['status'], 'active')
            self.assertEqual(node.meta['tags'], ['everwall', 'trim'])
            self.assertEqual(node.meta['links']['supersedes'], ['DR-170'])

    def test_reject_bad_classification_meta_and_tags(self):
        extras = [
            ('classification: [internal]\n', 'classification must be a string'),
            ('meta:\n  BadKey: 1\n', 'meta key'),
            ('meta:\n  "1abc": 1\n', 'meta key'),
            ('meta:\n  nested:\n    a: 1\n', 'must be a scalar or a list of scalars'),
            ('meta:\n  items:\n    - {a: 1}\n', 'must be a scalar or a list of scalars'),
            ('tags: [Trim]\n', 'short lowercase labels'),
            ('tags: ["ever wall"]\n', 'short lowercase labels'),
        ]
        header = ('---\nid: DR-190\ntype: record\ntitle: X\nparent: docs-sample-plate\n')
        for extra, err in extras:
            with self.subTest(err=err), TempProject() as t:
                path = t.project / 'docs' / 'nodes' / 'DR-190.md'
                path.write_text(header + extra + '---\n## Decision\nOk.\n', encoding='utf-8')
                with self.assertRaisesRegex(DocsError, err):
                    load_node(path)

    def test_reject_bad_meta_mapping_and_links(self):
        with TempProject() as t:
            path = t.project / 'docs' / 'nodes' / 'DR-190.md'
            path.write_text('---\nid: DR-190\ntype: record\ntitle: X\nparent: docs-sample-plate\nmeta: not-a-map\n---\n## Decision\nOk.\n', encoding='utf-8')
            with self.assertRaisesRegex(DocsError, 'meta must be a mapping'):
                load_node(path)
            path.write_text('---\nid: DR-190\ntype: record\ntitle: X\nparent: docs-sample-plate\nlinks: [feat-holes]\n---\n## Decision\nOk.\n', encoding='utf-8')
            with self.assertRaisesRegex(DocsError, 'links must be a mapping'):
                load_node(path)


class GateTests(unittest.TestCase):
    def test_unknown_classification_fails_closed(self):
        with TempProject() as t:
            public_sample(t.project, default='public')
            path = write_record(t.project, 'DR-190', classification='secret',
                                title='Pilot record with a bad class',
                                body='## Decision\nKeep this unique unpublished wording.\n')
            node = load_node(path)
            pol = policy.load_policy(t.project / 'docs')
            self.assertEqual(policy.classification_of(node, pol), 'confidential')
            self.assertFalse(policy.visible(node, 'share-coworker', pol))
            self.assertFalse(policy.visible(node, 'connector-grok', pol))
            self.assertTrue(policy.visible(node, 'box-only', pol))

    def test_unclassified_record_stays_closed(self):

        with TempProject() as t:
            public_sample(t.project, default='confidential')
            path = write_record(t.project, 'DR-190', title='Pilot record DR-190 unpublished', body='## Decision\nKeep the recorded clearance for this unique pilot node.\n')  # no classification
            node = load_node(path)
            pol = policy.load_policy(t.project / 'docs')
            self.assertIsNone(node.meta.get('classification'))
            self.assertEqual(policy.classification_of(node, pol), 'confidential')
            self.assertFalse(policy.visible(node, 'share-coworker', pol))
            self.assertFalse(policy.visible(node, 'connector-grok', pol))
            self.assertTrue(policy.visible(node, 'box-only', pol))
            docs.build(t.project, t.out, profile='share-coworker')
            self.assertFalse((t.out / 'DR-190.html').exists())
            docs.build(t.project, t.out, profile='box-only')
            self.assertTrue((t.out / 'DR-190.html').exists())

    def test_project_without_new_fields_builds_as_today(self):
        with TempProject() as t:
            report = docs.build(t.project, t.out, profile='box-only')
            self.assertEqual(set(report['summaries']), set(ALL))
            self.assertTrue((t.out / 'feat-holes.html').is_file())


if __name__ == '__main__':
    unittest.main()
