"""The classification gate (policy.py): default confidential, fails closed, internal for Grok but never public,
cost refused. Synthetic data only."""
import json
import re
import unittest
import zipfile
from pathlib import Path

from helpers import TempProject, node_path

from steve_docs import build as docs
from steve_docs import policy
from steve_docs.archive import DOCS_MANIFEST, export_archive
from steve_docs.errors import DocsError, DocsErrors
from steve_docs.nodes import load_node

LEAF = 'study-hole-size'      # no children
ALL = ['docs-sample-plate', 'comp-plate', 'feat-holes', 'feat-round-corners', 'ana-edge-distance', LEAF]


def classify(project, slug, level):
    path = node_path(project, slug)
    text = path.read_text(encoding='utf-8')
    text = re.sub(r'^classification:.*\n', '', text, flags=re.M)
    path.write_text(text.replace('\ntype:', f'\nclassification: {level}\ntype:', 1) if level else text, encoding='utf-8')


def classify_data(project, ident, level):
    path = project / 'docs' / 'data' / f'{ident}.yaml'
    text = re.sub(r'^classification:.*\n', '', path.read_text(encoding='utf-8'), flags=re.M)
    path.write_text(text.replace(f'id: {ident}\n', f'id: {ident}\nclassification: {level}\n', 1), encoding='utf-8')


def unlink_leaf(project):
    """A visible node may not link to a hidden one (the build refuses), so cut the sample's link to the leaf."""
    path = node_path(project, 'feat-holes')
    path.write_text(path.read_text(encoding='utf-8').replace(f'[[{LEAF}]]', 'the hole size study'), encoding='utf-8')


def write_policy(project, body):
    (project / 'docs' / 'policy.yaml').write_text(body, encoding='utf-8')


def classified(project, levels=None, default='confidential'):
    """Every node public except those named in `levels`; the policy default is confidential unless said."""
    write_policy(project, f'version: 1\ndefault_classification: {default}\ncost_key_patterns: []\n')
    for slug in ALL:
        classify(project, slug, (levels or {}).get(slug, 'public'))
    unlink_leaf(project)
    for ident in ('plate-specs', 'hole-size-study'):
        classify_data(project, ident, 'public')


class GateTests(unittest.TestCase):
    def test_default_is_confidential_when_there_is_no_policy_file(self):
        with TempProject() as t:
            (t.project / 'docs' / 'policy.yaml').unlink()
            p = policy.load_policy(t.project / 'docs')
            self.assertEqual(p.default, 'confidential')
            node = load_node(node_path(t.project, LEAF))
            self.assertEqual(policy.classification_of(node, p), 'confidential')
            for profile in ('connector-grok', 'access-site', 'share-coworker'):
                self.assertFalse(policy.visible(node, profile, p), profile)
            self.assertTrue(policy.visible(node, 'box-only', p))

    def test_an_unclassified_node_is_hidden_from_grok_build_and_export(self):
        with TempProject() as t:
            classified(t.project, {LEAF: None})            # LEAF has no classification: confidential by default
            p = policy.load_policy(t.project / 'docs')
            ctx = docs.load(t.project, profile='connector-grok')
            self.assertEqual(sorted(policy.grok_nodes(load_node_map(t.project), p)), sorted(ALL[:-1]))
            report = docs.build(t.project, t.out)
            self.assertNotIn(LEAF, report['pages'])
            self.assertFalse((t.out / f'{LEAF}.html').exists())
            out = t.project.parent / 'x.zip'
            export_archive(t.project, out)
            with zipfile.ZipFile(out) as z:
                self.assertNotIn(f'docs/nodes/{LEAF}.md', z.namelist())
                self.assertIn('docs/nodes/comp-plate.md', z.namelist())

    def test_unclassified_everything_builds_nothing_and_says_why(self):
        with TempProject() as t:
            (t.project / 'docs' / 'policy.yaml').unlink()
            with self.assertRaises(DocsErrors) as ctx:
                docs.build(t.project, t.out)
            self.assertIn('design node is not visible', str(ctx.exception))
            self.assertFalse(t.out.exists())

    def test_internal_is_readable_by_grok_but_not_public(self):
        with TempProject() as t:
            classified(t.project, {LEAF: 'internal'})
            p = policy.load_policy(t.project / 'docs')
            ctx = docs.load(t.project, profile='box-only')
            self.assertIn(LEAF, policy.grok_nodes(ctx.nodes, p))
            self.assertNotIn(LEAF, docs.build(t.project, t.out)['pages'])                    # public destination
            self.assertIn(LEAF, docs.build(t.project, t.out, profile='access-site')['pages'])  # a private one
            out = t.project.parent / 'public.zip'
            export_archive(t.project, out)
            with zipfile.ZipFile(out) as z:
                self.assertNotIn(f'docs/nodes/{LEAF}.md', z.namelist())

    def test_public_is_allowed_everywhere(self):
        with TempProject() as t:
            classified(t.project)
            p = policy.load_policy(t.project / 'docs')
            ctx = docs.load(t.project, profile='box-only')
            self.assertEqual(sorted(policy.grok_nodes(ctx.nodes, p)), sorted(ALL))
            self.assertEqual(sorted(docs.build(t.project, t.out)['pages']), sorted(ALL))

    def test_confidential_never_reaches_grok(self):
        with TempProject() as t:
            classified(t.project, {LEAF: 'confidential'})
            p = policy.load_policy(t.project / 'docs')
            ctx = docs.load(t.project, profile='box-only')
            self.assertNotIn(LEAF, policy.grok_nodes(ctx.nodes, p))
            self.assertNotIn(LEAF, docs.build(t.project, t.out, profile='access-site')['pages'])

    def test_fails_closed_on_bad_classification_and_bad_policy(self):
        with TempProject() as t:
            classified(t.project, {LEAF: 'secret-ish'})
            p = policy.load_policy(t.project / 'docs')
            node = load_node(node_path(t.project, LEAF))
            self.assertEqual(policy.classification_of(node, p), 'confidential')       # unknown value
            self.assertFalse(policy.visible(node, 'access-site', p))
            self.assertEqual(policy.rank(None), 2)
            self.assertEqual(policy.rank('PUBLIC'), 2)
            with self.assertRaises(policy.PolicyError):                                  # unknown profile
                policy.visible(node, 'nope', p)
            for body in ('default_classification: open\n', 'profiles: {access-site: {max: confidential}}\n',
                         'profiles: {x: {max: huge}}\n', ': : not yaml [', 'cost_key_patterns: ["("]\n', '- a list\n'):
                write_policy(t.project, body)
                with self.assertRaises(policy.PolicyError, msg=body):
                    policy.load_policy(t.project / 'docs')

    def test_a_profile_can_only_be_lowered_by_the_project(self):
        with TempProject() as t:
            write_policy(t.project, 'profiles: {connector-grok: {max: public}, share-coworker: {max: internal}}\n')
            with self.assertRaises(policy.PolicyError):
                policy.load_policy(t.project / 'docs')
            write_policy(t.project, 'profiles: {connector-grok: {max: public}}\n')
            self.assertEqual(policy.load_policy(t.project / 'docs').profile_max('connector-grok'), 'public')

    def test_dataset_classification_and_field_rules(self):
        with TempProject() as t:
            classified(t.project)
            write_policy(t.project, 'default_classification: public\ncost_key_patterns: []\n'
                                    'field_rules:\n  - {dataset: "plate-*", path: clearance.max, class: internal}\n')
            ctx = docs.load(t.project, profile='share-coworker')
            self.assertIn('clearance.max', ctx.datasets['plate-specs'].redacted_fields)
            self.assertTrue(ctx.hidden['fields'] >= 1)
            write_policy(t.project, 'default_classification: public\ncost_key_patterns: []\n')
            classify_data(t.project, 'plate-specs', 'internal')
            self.assertTrue(docs.load(t.project, profile='share-coworker').datasets['plate-specs'].redacted)
            self.assertFalse(docs.load(t.project, profile='access-site').datasets['plate-specs'].redacted)

    def test_hidden_banned_literal_stops_build_and_export_without_printing_it(self):
        with TempProject() as t:
            classified(t.project)
            banned = t.project.parent / 'banned.txt'
            banned.write_text('# local list\nSYNTH-SUPPLIER-ZX81\nMounting holes\n', encoding='utf-8')
            write_policy(t.project, f'default_classification: public\ncost_key_patterns: []\nbanned_literals_file: {banned}\n')
            with self.assertRaises(DocsError) as ctx:
                docs.build(t.project, t.out)
            self.assertNotIn('Mounting holes', str(ctx.exception))
            self.assertFalse(t.out.exists())
            with self.assertRaises(DocsError) as ctx:
                export_archive(t.project, t.project.parent / 'b.zip')
            self.assertNotIn('Mounting holes', str(ctx.exception))
            banned.unlink()                                                   # configured but unreadable: fail closed
            with self.assertRaises(policy.PolicyError):
                docs.build(t.project, t.out)


def load_node_map(project):
    return {p.stem: load_node(p) for p in (project / 'docs' / 'nodes').glob('*.md')}


class CostTests(unittest.TestCase):
    def test_cost_keys_are_refused_in_every_profile(self):
        for profile in ('connector-grok', 'access-site', 'share-coworker', 'box-only'):
            with TempProject() as t:
                (t.project / 'docs' / 'policy.yaml').unlink()
                (t.project / 'docs' / 'data' / 'internal-cost.yaml').unlink()
                nodes = t.project / 'docs' / 'nodes'
                (nodes / 'internal-cost-basis.md').unlink()
                (t.project / 'docs' / 'data' / 'dr-1.yaml').write_text('id: dr-1\nvalues:\n  size: S5\n  unit_cost: 12\n', encoding='utf-8')
                with self.assertRaises(DocsErrors) as ctx:
                    docs.load(t.project, profile=profile).errors and docs.build(t.project, t.out, profile=profile)
                text = str(ctx.exception)
                self.assertIn('cost data is not allowed in CAD SI', text)
                self.assertIn('unit_cost', text)
                self.assertNotIn('12', text.replace('dr-1', ''))     # the key is named, the value never is

    def test_cost_in_node_meta_or_tags_is_refused_and_export_stops(self):
        with TempProject() as t:
            classified(t.project)
            write_policy(t.project, 'default_classification: public\n')      # built-in baseline list applies
            (t.project / 'docs' / 'data' / 'internal-cost.yaml').unlink()
            (node_path(t.project, 'internal-cost-basis')).unlink()
            path = node_path(t.project, LEAF)
            path.write_text(path.read_text(encoding='utf-8').replace('\ntype:', '\ntags: [pricing]\nmeta: {unit_price: 3}\ntype:', 1), encoding='utf-8')
            errors = policy.cost_violations(load_node_map(t.project), {}, policy.load_policy(t.project / 'docs'))
            self.assertEqual(len(errors), 2)
            with self.assertRaises(DocsError):
                export_archive(t.project, t.project.parent / 'c.zip', profile='box-only')

    def test_the_pods_own_pattern_list_replaces_the_baseline(self):
        with TempProject() as t:
            write_policy(t.project, 'default_classification: public\ncost_key_patterns: ["^zz$"]\n')
            p = policy.load_policy(t.project / 'docs')
            self.assertEqual(policy.cost_violations({}, docs.load(t.project).datasets, p), [])


class DestinationTests(unittest.TestCase):
    def test_public_destination_is_the_public_profile_and_grok_cannot_publish_there(self):
        self.assertEqual(policy.resolve_destination('user', 'public'), 'share-coworker')
        with self.assertRaises(policy.PolicyError):
            policy.resolve_destination('grok', 'public')
        with self.assertRaises(policy.PolicyError):
            policy.resolve_destination('grok', 'public', 'box-only')

    def test_private_destination_needs_a_named_private_profile(self):
        with self.assertRaises(policy.PolicyError):
            policy.resolve_destination('user', 'private')
        with self.assertRaises(policy.PolicyError):
            policy.resolve_destination('user', 'private', 'connector-grok')
        self.assertEqual(policy.resolve_destination('user', 'private', 'access-site'), 'access-site')
        self.assertEqual(policy.resolve_destination('grok', 'private', 'box-only'), 'connector-grok')   # never above internal
        with self.assertRaises(policy.PolicyError):
            policy.resolve_destination('user', 'elsewhere')


if __name__ == '__main__':
    unittest.main()
