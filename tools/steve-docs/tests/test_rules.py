"""0028: rules.yaml adapter, diagnostics, node rule statuses, severity levels."""
import unittest

import yaml

from helpers import TempProject
from test_records import write_record

from steve_docs import build as docs
from steve_docs.checks import severity_level
from steve_docs.rules import load_rules, node_status, run_rules
from steve_docs.errors import DocsError

RULES = {'classification': 'public', 'rules': [
    {'id': 'EW-001', 'status': 'active', 'severity': 'error', 'statement': 'Four holes.', 'check': {'fn': 'four'}},
    {'id': 'EW-002', 'status': 'active', 'severity': 'warning', 'statement': 'Holes are 99 mm.', 'check': {'fn': 'big'}},
    {'id': 'EW-003', 'status': 'active', 'severity': 'new_design', 'statement': 'Future rule.', 'check': {'fn': 'future'}},
    {'id': 'EW-004', 'status': 'active', 'severity': 'error', 'statement': 'No code for this.', 'check': {'fn': 'missing_fn'}},
    {'id': 'EW-005', 'status': 'archived', 'severity': 'error', 'statement': 'Old.', 'check': {'fn': 'four'}},
    {'id': 'EW-006', 'status': 'active', 'severity': 'error', 'statement': 'Raises.', 'check': {'fn': 'boom'}},
]}
CHECKS_ADD = """
def _boom(f, rule):
    raise RuntimeError('x')
RULE_CHECKS = {
    'four': lambda f, rule: f('holes.measured.count') == 4,
    'big': lambda f, rule: (f('holes.measured.diameter') == 99, 'Holes are not 99 mm.'),
    'future': lambda f, rule: True,
    'boom': _boom,
}
"""


def setup(t, classification='public'):
    docs_folder = t.project / 'docs'
    (docs_folder / 'checks.py').write_text((docs_folder / 'checks.py').read_text() + CHECKS_ADD)
    (docs_folder / 'rules.yaml').write_text(yaml.safe_dump({**RULES, 'classification': classification}))


def by_rule(report):
    return {d['rule']: d for d in report['diagnostics']}


class RulesTests(unittest.TestCase):
    def test_diagnostics_statuses_and_severity_levels(self):
        with TempProject() as t:
            setup(t)
            d = by_rule(docs.status(t.project))
        self.assertEqual({k: v['status'] for k, v in d.items()},
                         {'EW-001': 'pass', 'EW-002': 'fail', 'EW-003': 'pass', 'EW-004': 'not-run', 'EW-006': 'error'})
        self.assertEqual(d['EW-003']['severity'], 'new_design')      # kept as written
        self.assertEqual(d['EW-003']['level'], 'info')
        self.assertEqual(d['EW-002']['message'], 'Holes are not 99 mm.')
        self.assertEqual([severity_level(x) for x in ('error', 'warning', 'info', 'adapter', None)], ['error', 'warning', 'info', 'info', 'info'])
        self.assertNotIn('EW-005', d)                                  # archived rules do not run

    def test_node_rule_status_is_the_worst_of_its_rules(self):
        diag = [{'rule': 'A', 'status': 'pass', 'level': 'error'}, {'rule': 'B', 'status': 'fail', 'level': 'warning'},
                {'rule': 'C', 'status': 'fail', 'level': 'error'}, {'rule': 'D', 'status': 'not-run', 'level': 'error'}]
        self.assertEqual(node_status(diag, ['A']), 'passes')
        self.assertEqual(node_status(diag, ['A', 'B']), 'warns')
        self.assertEqual(node_status(diag, ['A', 'B', 'C']), 'fails')
        self.assertEqual(node_status(diag, ['A', 'D']), 'not-run')
        self.assertEqual(node_status(diag, ['A', 'Z']), 'not-run')      # a rule id nobody ran is not a pass
        self.assertIsNone(node_status(diag, None))

    def test_record_citing_rules_gets_a_status_and_a_labelled_marker(self):
        with TempProject() as t:
            setup(t)
            write_record(t.project, 'DR-190', classification='public', meta={'rule_ids': ['EW-001', 'EW-002']})
            report = docs.build(t.project, t.out, profile='share-coworker')
            page = (t.out / 'DR-190.html').read_text()
        self.assertEqual(report['rule_status']['DR-190'], 'warns')
        self.assertIn('data-status="rule-warns"', page)
        self.assertIn('Rule warning', page)

    def test_unclassified_rules_are_hidden_and_produce_nothing(self):
        with TempProject() as t:
            setup(t, classification='confidential')
            write_record(t.project, 'DR-190', classification='public', meta={'rule_ids': ['EW-001']})
            hidden = docs.status(t.project, profile='connector-grok')
            owner = docs.status(t.project, profile='box-only')
        self.assertEqual(hidden['diagnostics'], [])
        self.assertEqual(hidden['rule_status'].get('DR-190'), 'not-run')   # never a pass, and no rule text
        self.assertEqual(len(owner['diagnostics']), 5)

    def test_bad_rules_file_and_no_rules_file(self):
        with TempProject() as t:
            self.assertIsNone(load_rules(t.project / 'docs'))
            self.assertEqual(docs.status(t.project)['diagnostics'], [])
            (t.project / 'docs' / 'rules.yaml').write_text('rules:\n  - {id: A}\n  - {id: A}\n')
            with self.assertRaises(DocsError):
                load_rules(t.project / 'docs')


if __name__ == '__main__':
    unittest.main()
