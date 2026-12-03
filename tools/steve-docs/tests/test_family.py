"""0029: S1-S7 x LH/RH family table -> generated params.py overrides. Synthetic table."""
import json
import unittest

import yaml

from helpers import TempProject

from steve_docs.errors import DocsError
from steve_docs.family import generate, plan
from steve_docs.params import parse_params


def table(t, values=None, cls='internal', ident='pod-family'):
    values = values or {
        'common': {'height': 90, 'glazing': 'solid'},
        'sizes': {'S1': {'width': 84, 'depth': 50, 'label': 'S1 84x50'}, 'S2': {'width': 96, 'depth': 62, 'label': 'S2 96x62'}},
        'hands': {'LH': {'hand': 0}, 'RH': {'hand': 1}}}
    (t.project / 'docs' / 'data' / f'{ident}.yaml').write_text(yaml.safe_dump(
        {'id': ident, 'classification': cls, 'units': {'width': 'mm', 'depth': 'mm', 'height': 'mm'}, 'values': values}))


class FamilyTests(unittest.TestCase):
    def test_generates_one_numeric_params_file_per_variant_and_keeps_strings_data_side(self):
        with TempProject() as t:
            table(t)
            info = generate(t.project, 'pod-family', t.out / 'family')
            S1RH = (t.out / 'family' / 'S1-RH' / 'params.py').read_text()
            listing = json.loads((t.out / 'family' / 'family.json').read_text())
        self.assertEqual(info['variants'], ['S1-LH', 'S1-RH', 'S2-LH', 'S2-RH'])
        got = parse_params(S1RH)
        self.assertEqual({k: v['value'] for k, v in got.items()}, {'depth': 50, 'hand': 1, 'height': 90, 'width': 84})
        self.assertEqual(got['width']['unit'], 'mm')
        self.assertNotIn('solid', S1RH)
        self.assertNotIn('S1 84x50', S1RH)
        self.assertEqual(listing['variants']['S1-RH']['data'], {'glazing': 'solid', 'label': 'S1 84x50'})
        self.assertEqual(listing['variants']['S2-LH']['params']['hand'], 0)

    def test_deterministic_and_hand_free_table_works(self):
        with TempProject() as t:
            table(t, {'sizes': {'S1': {'width': 1}, 'S2': {'width': 2}}})
            generate(t.project, 'pod-family', t.out / 'a')
            generate(t.project, 'pod-family', t.out / 'b')
            self.assertEqual((t.out / 'a' / 'S1' / 'params.py').read_bytes(), (t.out / 'b' / 'S1' / 'params.py').read_bytes())

    def test_a_missing_cell_a_clash_or_a_bad_name_is_an_error(self):
        bad = [
            {'sizes': {'S1': {'width': 1, 'depth': 2}, 'S2': {'width': 1}}},
            {'common': {'width': 5}, 'sizes': {'S1': {'width': 1}}},
            {'sizes': {'S1': {'wid th': 1}}},
            {'sizes': {'S1': {'class': 1}}},
            {'sizes': {'../x': {'width': 1}}},
            {'sizes': {}},
        ]
        for values in bad:
            with TempProject() as t:
                table(t, values)
                with self.assertRaises(DocsError, msg=str(values)):
                    plan(t.project, 'pod-family')

    def test_overrides_must_exist_in_the_base_params(self):
        with TempProject() as t:
            table(t)
            base = t.project.parent / 'params.py'
            base.write_text('width = 80  # mm\ndepth = 50\nheight = 90\n')
            with self.assertRaisesRegex(DocsError, 'hand'):
                plan(t.project, 'pod-family', base)
            base.write_text('width = 80\ndepth = 50\nheight = 90\nhand = 1\n')
            self.assertEqual(len(plan(t.project, 'pod-family', base)['variants']), 4)

    def test_the_gate_decides_and_nothing_is_written_when_hidden(self):
        with TempProject() as t:
            table(t, cls='confidential')
            with self.assertRaisesRegex(DocsError, 'not visible'):
                generate(t.project, 'pod-family', t.out / 'f', profile='access-site')
            self.assertFalse((t.out / 'f').exists())
            self.assertEqual(len(generate(t.project, 'pod-family', t.out / 'f')['variants']), 4)      # the owner's box-only run

    def test_refuses_to_replace_a_foreign_folder(self):
        with TempProject() as t:
            table(t)
            t.out.mkdir()
            (t.out / 'keep.txt').write_text('x')
            with self.assertRaisesRegex(DocsError, 'not an earlier family output'):
                generate(t.project, 'pod-family', t.out)
            self.assertTrue((t.out / 'keep.txt').exists())


if __name__ == '__main__':
    unittest.main()
