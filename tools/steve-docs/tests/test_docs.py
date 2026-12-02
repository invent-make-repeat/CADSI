import re
import unittest
from pathlib import Path

from helpers import REDACTED_STRINGS, TempProject, edit, fake_revision, hole_diameter, node_path

from steve_docs import build as docs
from steve_docs.errors import DocsError, DocsErrors
from steve_docs.nodes import load_node
from steve_docs.prose import DraftRequest, FakeWriter, GrokNotConfigured, GrokWriter
from steve_docs.render import COLOURS, CSS, MARKS


def site_text(out):
    return {p.name: p.read_text(encoding='utf-8') for p in Path(out).iterdir() if p.is_file()}


def strip_generated(text):
    return re.sub(r'<!-- steve-docs:generated .*?<!-- /steve-docs:generated -->', '<GEN>', text, flags=re.S)


class BuildTests(unittest.TestCase):
    def test_sample_builds_every_public_node_with_nav_and_is_repeatable(self):
        with TempProject() as t:
            report = docs.build(t.project, t.out)
            first = site_text(t.out)
            docs.build(t.project, t.out)
            self.assertEqual(first, site_text(t.out), 'two builds of the same inputs differ')
        self.assertEqual(sorted(report['pages']), ['ana-edge-distance', 'comp-plate', 'docs-sample-plate',
                                                   'feat-holes', 'feat-round-corners', 'study-hole-size'])
        for slug in report['pages']:
            self.assertIn('data-gate="nav"', first[f'{slug}.html'])
            self.assertIn('data-layer="summary"', first[f'{slug}.html'])
            self.assertIn('data-layer="detail"', first[f'{slug}.html'])
        self.assertTrue(all(p['status'] == 'current' for p in report['pins'].values()))
        self.assertNotIn('{{', first['feat-holes.html'])
        self.assertIn('6 mm', first['feat-holes.html'])

    def test_live_refs_follow_the_model(self):
        with TempProject() as t:
            fake_revision(t.project, hole_diameter(8))
            docs.build(t.project, t.out)
            html = (t.out / 'feat-holes.html').read_text()
        self.assertIn('<dt>Diameter</dt><dd>8 mm</dd>', html)

    def test_broken_ref_is_a_hard_error_with_file_line_and_hint(self):
        with TempProject() as t:
            edit(node_path(t.project, 'feat-holes'), '{{holes.measured.diameter}}', '{{holes.measured.diamter}}')
            with self.assertRaises(DocsErrors) as caught:
                docs.build(t.project, t.out)
            self.assertFalse(t.out.exists(), 'a failed build must not write output')
        message = str(caught.exception)
        self.assertRegex(message, r'feat-holes\.md:\d+: broken reference \{\{holes\.measured\.diamter\}\}')
        self.assertIn('Did you mean holes.measured.diameter', message)

    def test_broken_summary_ref_link_and_dataset_are_errors(self):
        with TempProject() as t:
            edit(node_path(t.project, 'comp-plate'), 'ref: plate.length', 'ref: plate.lenght')
            edit(node_path(t.project, 'feat-holes'), '[[study-hole-size]]', '[[study-hole-sizes]]')
            edit(node_path(t.project, 'study-hole-size'), 'dataset: hole-size-study', 'dataset: hole-size')
            with self.assertRaises(DocsErrors) as caught:
                docs.build(t.project, t.out)
        message = str(caught.exception)
        self.assertIn('{{plate.lenght}}', message)
        self.assertIn('broken link [[study-hole-sizes]]', message)
        self.assertIn("names dataset 'hole-size'", message)

    def test_structure_rules(self):
        cases = [
            ('feat-holes', 'id: feat-holes', 'id: feat-holes-2', 'must match the file name'),
            ('feat-holes', '## Requirements\n', '## Requirements\nA loose sentence.\n', 'text outside a generated, human or steve-embed block'),
            ('feat-holes', '## Requirements', '## Tolerances', "section 'Tolerances' is not in the feature template"),
            ('comp-plate', 'parent: docs-sample-plate', 'parent: feat-round-corners', 'a component node cannot sit under a feature node'),
            ('feat-round-corners', 'anchors: [feature:round_corners]', 'anchors: [feature:no_such]', "anchor 'feature:no_such' is not in revision"),
            ('feat-holes', 'id="HS-holes-2"', 'id="HS-holes-1"', 'HS-holes-1 is used more than once'),
            ('docs-sample-plate', '  - {label: Revision, ref: rev.id}\n', '', "summary is missing the 'Revision' field"),
            ('ana-edge-distance', '## Method\n', '', "required section 'Method' is missing"),
        ]
        for slug, old, new, expected in cases:
            with self.subTest(expected=expected), TempProject() as t:
                edit(node_path(t.project, slug), old, new)
                if 'file name' in expected:
                    node_path(t.project, slug).rename(node_path(t.project, slug))
                with self.assertRaises((DocsErrors, DocsError)) as caught:
                    docs.build(t.project, t.out)
                self.assertIn(expected, str(caught.exception))

    def test_human_block_not_allowed_in_generated_only_section(self):
        with TempProject() as t:
            edit(node_path(t.project, 'feat-holes'), '## Geometry\n', '## Geometry\n::: human id="HS-x" author="Darrin"\nNo.\n:::\n')
            with self.assertRaises(DocsErrors) as caught:
                docs.status(t.project)
        self.assertIn('human blocks are not allowed in Geometry', str(caught.exception))


class PinningTests(unittest.TestCase):
    def test_new_revision_marks_only_affected_nodes_stale(self):
        with TempProject() as t:
            fake_revision(t.project, hole_diameter(8))
            report = docs.status(t.project)
        pins = {k: v['status'] for k, v in report['pins'].items()}
        self.assertEqual(pins['feat-holes'], 'stale')
        self.assertEqual(pins['ana-edge-distance'], 'stale')
        self.assertEqual(pins['study-hole-size'], 'stale')
        self.assertEqual(pins['docs-sample-plate'], 'stale')
        self.assertEqual(pins['feat-round-corners'], 'moved')

    def test_revision_with_same_geometry_is_moved_not_stale_and_pin_clears_it(self):
        with TempProject() as t:
            fake_revision(t.project, lambda g, d: None, 'Message only')
            report = docs.status(t.project)
            self.assertEqual({v['status'] for v in report['pins'].values()}, {'moved'})
            changed = docs.pin(t.project)
            self.assertEqual(len(changed), 7)
            report = docs.status(t.project)
            self.assertEqual({v['status'] for v in report['pins'].values()}, {'current'})

    def test_timing_noise_does_not_change_hashes(self):
        def jitter(g, d):
            for f in g['features']:
                f['ms'] = f.get('ms', 0) + 123.4
        with TempProject() as t:
            fake_revision(t.project, jitter)
            report = docs.status(t.project)
        self.assertEqual({v['status'] for v in report['pins'].values()}, {'moved'})

    def test_unpinned(self):
        with TempProject() as t:
            edit(node_path(t.project, 'feat-holes'), 'pin: {', 'old_pin: {')
            report = docs.status(t.project)
        self.assertEqual(report['pins']['feat-holes']['status'], 'unpinned')


class StatementTests(unittest.TestCase):
    def test_statuses_holds_contradicted_unchecked(self):
        with TempProject() as t:
            before = docs.status(t.project)
            fake_revision(t.project, hole_diameter(8))
            after = docs.status(t.project)
        s = lambda r, n: {x.id: x.status for x in r['statements'][n]}
        self.assertEqual(s(before, 'feat-holes'), {'HS-holes-1': 'holds', 'HS-holes-2': 'holds'})
        self.assertEqual(s(before, 'comp-plate'), {'HS-plate-2': 'unchecked'})
        self.assertEqual(s(after, 'feat-holes'), {'HS-holes-1': 'contradicted', 'HS-holes-2': 'holds'})
        self.assertEqual(s(after, 'ana-edge-distance'), {'HS-ana-1': 'contradicted'})

    def test_bad_checks_are_errors(self):
        with TempProject() as t:
            edit(node_path(t.project, 'comp-plate'), 'author="Darrin"', 'author="Darrin" check="nope"')
            with self.assertRaises(DocsErrors) as caught:
                docs.status(t.project)
            self.assertIn("names check 'nope', which docs/checks.py does not define", str(caught.exception))
        with TempProject() as t:
            edit(t.project / 'docs' / 'checks.py', "'four_holes': lambda f: f('holes.measured.count') == 4",
                 "'four_holes': lambda f: f('holes.measured.count')")
            with self.assertRaises(DocsErrors) as caught:
                docs.status(t.project)
            self.assertIn('must return True or False', str(caught.exception))

    def test_statement_text_renders_verbatim(self):
        with TempProject() as t:
            docs.build(t.project, t.out)
            html = (t.out / 'feat-holes.html').read_text()
        self.assertIn('The mounting holes are M5 clearance holes, between 5.3 mm (ISO 273 fine) and 6.6 mm.', html)
        self.assertIn('protected, never edited', html)


class ProseTests(unittest.TestCase):
    def test_regen_only_rewrites_generated_blocks(self):
        with TempProject() as t:
            path = node_path(t.project, 'feat-holes')
            before = path.read_text()
            node_before = load_node(path)
            edit(path, 'and name the screw.', 'and name the screw and the standard.')
            changed = docs.regen(t.project)
            after = path.read_text()
            node_after = load_node(path)
        self.assertEqual(changed, {'feat-holes': ['Purpose']})
        self.assertEqual([b.raw for b in node_before.blocks('human')], [b.raw for b in node_after.blocks('human')])
        self.assertEqual([b.raw for b in node_before.blocks('embed')], [b.raw for b in node_after.blocks('embed')])
        self.assertEqual(strip_generated(before).replace('and name the screw.', 'and name the screw and the standard.'),
                         strip_generated(after))
        self.assertNotEqual(before, after)

    def test_regen_is_a_no_op_when_inputs_are_unchanged(self):
        with TempProject() as t:
            files = {p: p.read_text() for p in (t.project / 'docs' / 'nodes').glob('*.md')}
            self.assertEqual(docs.regen(t.project), {})
            self.assertEqual(files, {p: p.read_text() for p in files})

    def test_new_revision_makes_prose_out_of_date_until_regen(self):
        with TempProject() as t:
            fake_revision(t.project, hole_diameter(8))
            self.assertEqual(docs.status(t.project)['prose']['feat-holes']['Geometry'], 'out-of-date')
            docs.regen(t.project)
            self.assertEqual(docs.status(t.project)['prose']['feat-holes']['Geometry'], 'current')

    def test_writer_output_is_validated_and_file_left_alone(self):
        class Bad:
            def __init__(self, text):
                self.text, self.name = text, 'bad'
            def draft(self, request):
                return self.text
        for text, expected in [('The holes are 6 mm.', 'types a number'),
                               ('Uses {{data.internal-cost.cost_factor}}.', 'not in the facts'),
                               ('Hello ::: world', 'markers and HTML'),
                               ('See [[internal-cost-basis]].', 'was not offered')]:
            with self.subTest(text=text), TempProject() as t:
                path = node_path(t.project, 'feat-holes')
                before = path.read_text()
                with self.assertRaises(DocsError) as caught:
                    docs.regen(t.project, Bad(text), force=True, ids=['feat-holes'])
                self.assertIn(expected, str(caught.exception))
                self.assertEqual(before, path.read_text())

    def test_fake_writer_is_deterministic_and_grok_is_stubbed(self):
        req = DraftRequest('n', 'feature', 'Holes', 'Purpose', '', 'Say why.', (('holes.diameter', '6 mm'),))
        self.assertEqual(FakeWriter().draft(req), FakeWriter().draft(req))
        with self.assertRaises(GrokNotConfigured):
            GrokWriter().draft(req)
        seen = []
        writer = GrokWriter(transport=lambda messages: seen.append(messages) or 'Holes take screws.')
        self.assertEqual(writer.draft(req), 'Holes take screws.')
        self.assertIn('never type a digit', seen[0][0]['content'])
        self.assertIn('{{holes.diameter}} = 6 mm', seen[0][1]['content'])


class RedactionTests(unittest.TestCase):
    def test_redacted_values_never_appear_in_output(self):
        with TempProject() as t:
            report = docs.build(t.project, t.out)
            files = site_text(t.out)
        self.assertNotIn('internal-cost-basis', report['pages'])
        for name, text in files.items():
            for needle in REDACTED_STRINGS:
                self.assertNotIn(needle, text, f'{needle} leaked into {name}')

    def test_public_ref_to_redacted_value_is_refused(self):
        for slug, old, new in [
            ('comp-plate', 'ref: plate.length', 'ref: data.internal-cost.cost_factor'),
            ('comp-plate', 'ref: plate.length', 'ref: data.plate-specs.purchasing.supplier_code'),
            ('feat-holes', '{{holes.measured.count}}', '{{data.internal-cost.cost_method}}'),
            ('feat-holes', '[[study-hole-size]]', '[[internal-cost-basis]]'),
        ]:
            with self.subTest(new=new), TempProject() as t:
                edit(node_path(t.project, slug), old, new)
                with self.assertRaises(DocsErrors) as caught:
                    docs.build(t.project, t.out)
                self.assertRegex(str(caught.exception), 'redacted')
                self.assertFalse(t.out.exists())
                for needle in REDACTED_STRINGS[:3]:
                    self.assertNotIn(needle, str(caught.exception))

    def test_redacted_dataset_in_embed_is_refused(self):
        with TempProject() as t:
            edit(node_path(t.project, 'study-hole-size'), 'dataset: hole-size-study\nrows: cases\ncolumns: [case, diameter_mm, edge_mm, e_over_d]',
                 'dataset: internal-cost')
            with self.assertRaises(DocsErrors) as caught:
                docs.build(t.project, t.out)
        self.assertIn('redacted dataset internal-cost', str(caught.exception))

    def test_scan_gate_catches_a_literal_leak_in_human_text(self):
        with TempProject() as t:
            edit(node_path(t.project, 'comp-plate'), 'machined from plate stock.', 'machined from plate stock, factor 7.4319.')
            with self.assertRaises(DocsError) as caught:
                docs.build(t.project, t.out)
            self.assertFalse(t.out.exists())
        self.assertIn('gate: redacted content found in output', str(caught.exception))
        self.assertNotIn('7.4319', str(caught.exception))

    def test_listing_all_fields_skips_redacted_fields(self):
        with TempProject() as t:
            edit(node_path(t.project, 'comp-plate'), 'features: [plate, round_corners]\ncaption: Body features\n```',
                 'features: [plate, round_corners]\ncaption: Body features\n```\n```steve-embed\ntype: data-table\ndataset: plate-specs\n```')
            docs.build(t.project, t.out)
            html = (t.out / 'comp-plate.html').read_text()
        self.assertIn('6061-T6 aluminium', html)
        self.assertNotIn('SYNTH-SUPPLIER-ZX81', html)

    def test_block_level_redaction_omits_the_block(self):
        with TempProject() as t:
            edit(node_path(t.project, 'feat-holes'), 'caption: Hole facts (source and measured)', 'caption: Hole facts (source and measured)\nredacted: true')
            docs.build(t.project, t.out)
            html = (t.out / 'feat-holes.html').read_text()
        self.assertNotIn('Hole facts (source and measured)', html)


class EmbedAndMarkerTests(unittest.TestCase):
    def test_unknown_embed_type_is_an_error(self):
        with TempProject() as t:
            edit(node_path(t.project, 'feat-holes'), 'type: feature-table', 'type: spinny-3d')
            with self.assertRaises(DocsErrors) as caught:
                docs.build(t.project, t.out)
        self.assertIn("unknown embed type 'spinny-3d'", str(caught.exception))

    def test_illumination_view_renders_static_fallback(self):
        with TempProject() as t:
            (t.project / 'docs' / 'data' / 'lighting.yaml').write_text(
                'id: lighting\nvalues:\n  cases:\n    desk-a: {mean_lux: 512, uniformity: 0.71}\n')
            edit(node_path(t.project, 'study-hole-size'), '## Findings\n',
                 '## Findings\n```steve-embed\ntype: illumination-view\ndataset: lighting\ncase: desk-a\n```\n')
            docs.build(t.project, t.out)
            html = (t.out / 'study-hole-size.html').read_text()
        self.assertIn('data-steve-embed="illumination-view"', html)
        self.assertIn('data-case="desk-a"', html)
        self.assertIn('<td>mean_lux</td><td>512</td>', html)

    def test_model_view_fallback_is_static_svg_and_table(self):
        with TempProject() as t:
            docs.build(t.project, t.out)
            html = (t.out / 'docs-sample-plate.html').read_text()
        self.assertIn('<svg class="topview"', html)
        self.assertEqual(html.count('class="edge"'), 8)  # 4 corner arcs + 4 holes on the top face
        self.assertIn('<td>80 mm</td><td>50 mm</td><td>6 mm</td>', html)

    def test_embed_css_hides_the_summary_and_keeps_the_nav(self):
        """In-app view adds html.embed; the page nav stays, the summary column does not, and the content uses the width."""
        self.assertIn('html.embed aside.summary{display:none}', CSS)
        self.assertNotIn('html.embed nav', CSS)
        self.assertIn('html.embed .layout{grid-template-columns:240px minmax(0,1fr)}', CSS)
        with TempProject() as t:
            docs.build(t.project, t.out)
            page = (t.out / 'feat-holes.html').read_text(encoding='utf-8')
            style = (t.out / 'style.css').read_text(encoding='utf-8')
        self.assertIn('data-gate="nav"', page)
        self.assertIn('data-layer="summary"', page)
        self.assertNotRegex(page, r'<html[^>]*\bclass="embed"')
        self.assertIn('html.embed aside.summary', style)

    def test_status_markers_are_colourblind_safe(self):

        allowed = {'#0072B2', '#E69F00', '#F0E442', '#7B5EA7'}
        self.assertEqual(set(COLOURS.values()), allowed)
        self.assertEqual({c for _, c, _ in MARKS.values()}, {'blue', 'orange', 'yellow', 'purple'})
        for status, (shape, colour, label) in MARKS.items():
            self.assertTrue(label)
        # Same meaning, same shape: "good" is always a circle, "out of date" a triangle, "wrong" an octagon.
        self.assertEqual({MARKS[s][0] for s in ('current', 'holds', 'prose-current')}, {'circle'})
        self.assertEqual({MARKS[s][0] for s in ('stale', 'prose-out-of-date')}, {'triangle'})
        self.assertEqual(MARKS['contradicted'][:2], ('octagon', 'orange'))
        self.assertNotEqual(MARKS['contradicted'][0], MARKS['stale'][0])
        with TempProject() as t:
            fake_revision(t.project, hole_diameter(8))
            docs.build(t.project, t.out)
            text = '\n'.join(site_text(t.out).values()) + CSS
        hexes = {h.upper() for h in re.findall(r'#[0-9a-fA-F]{6}\b', text)}
        for h in hexes:
            r, g, b = (int(h[i:i + 2], 16) for i in (1, 3, 5))
            self.assertFalse(r > 180 and g < 90 and b < 90, f'red-like colour {h}')
            self.assertFalse(g > 150 and r < 100 and b < 100, f'green-like colour {h}')
        self.assertNotRegex(text.lower(), r'\b(red|green)\b')
        for m in re.finditer(r'<span class="mark (\w+)" data-status="([\w-]+)"><svg[^>]*>.*?</svg>([^<]+)</span>', text):
            self.assertTrue(m.group(3).strip(), 'marker without a text label')
        self.assertIn('data-status="stale"', text)
        self.assertIn('data-status="contradicted"', text)
        self.assertIn('data-status="moved"', text)


if __name__ == '__main__':
    unittest.main()
