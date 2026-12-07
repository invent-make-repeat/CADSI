"""Unit tests for the Grok CAD-edit regression registry. Run on the box (no CAD app, no vault):

    python -m unittest test_registry.py
"""
from __future__ import annotations

import io
import re
import json
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

import yaml

import import_results
import new_case
import registry
import run as runmod
import summarize
from registry import Case, RegistryError, recorded_at, result_record, validate_case

DETROIT = ZoneInfo('America/Detroit')
HERE = Path(__file__).resolve().parent
ARCHIVED = registry.CASES_DIR / 'archived'


def archived_cases():
    """Grok cases retired from active regression (2026-12-07); still kept valid so they can come back."""
    return registry.load_cases(ARCHIVED)


class ReplyBrief(unittest.TestCase):
    def test_edit_reply_case_is_registered_and_rejects_the_flagged_reply(self):
        import reply_check
        case = archived_cases()['edit_reply_brief']
        self.assertEqual(case.runner, 'reply')
        flagged = ('Done. The plate is now 11 mm thick. New revision 3f9a1c7e2b40 built, '
                   'volume changed from 21600 mm3 to 39600 mm3.')
        self.assertTrue(reply_check.check_reply(flagged))
        self.assertTrue(reply_check.check_reply('Done. Revision 3f9a1c7e2b40.'))
        self.assertTrue(reply_check.check_reply('One. Two. Three sentences here.'))
        self.assertEqual(reply_check.check_reply('Done. The plate is now 11 mm thick.'), [])
        self.assertEqual(reply_check.self_test(), [])


class Seeding(unittest.TestCase):
    def test_active_regression_is_replica_cases_plus_offline_docs_checks(self):
        cases = registry.load_cases()
        replica = [i for i in cases if i.startswith('replica_')]
        self.assertGreaterEqual(len(replica), 8)
        for ident in ('docs_build', 'docs_redaction', 'docs_export_roundtrip', 'docs_stale_revision'):
            self.assertEqual(cases[ident].runner, 'steve-docs')
            self.assertIn('docs', cases[ident].tags)
        for ident, case in cases.items():
            self.assertEqual(ident, case.id)
            self.assertTrue(case.path.exists())
            self.assertEqual(case.path.stem, ident)
            self.assertTrue(case.prompt)
            self.assertTrue(case.checks)
            if case.runner == 'grok':
                # the only Grok cases in active regression are replica cases
                self.assertTrue(ident.startswith('replica_'), ident)
                self.assertIn(case.fixture, registry.FIXTURES)
                self.assertTrue(case.fixture_code.strip())
            else:
                self.assertEqual(case.runner, 'steve-docs')

    def test_archived_cases_still_load_and_are_not_active(self):
        old = archived_cases()
        self.assertGreaterEqual(len(old), 50)
        for ident in ('box', 'edit_cbore_screws', 'edit_csk_legacy', 'tut_simple_pin', 'edit_reply_brief'):
            self.assertIn(ident, old)
        self.assertFalse(set(old) & set(registry.load_cases()))
        for ident, case in old.items():
            self.assertEqual(ident, case.path.stem)
            if case.runner == 'grok':
                self.assertIn(case.fixture, registry.FIXTURES)

    def test_manual_countersink_and_screws_cases_keep_their_prompts(self):
        cases = archived_cases()
        csk = cases['edit_csk_legacy']
        self.assertEqual(csk.origin, 'manual, 2026-12-02')
        self.assertIn('12mm countersunk', csk.prompt)
        self.assertIn('3 mm toward the front', csk.prompt)
        self.assertEqual(csk.fixture, 'plate_legacy')
        self.assertTrue(any(c['id'] == 'corners_kept' for c in csk.checks))
        self.assertTrue(any(c['id'] == 'countersink_at' for c in csk.checks))
        screws = cases['edit_cbore_screws']
        self.assertIn('socket screws of length 10mm', screws.prompt)
        self.assertTrue(any(c['id'] == 'heads_seated' for c in screws.checks))
        self.assertIn('counterbore floor', (screws.flaky or '') + ' '.join(c.get('note') or '' for c in screws.checks))


class Validation(unittest.TestCase):
    def test_a_malformed_case_is_rejected(self):
        with self.assertRaises(RegistryError):
            validate_case({'id': 'Bad', 'title': 'x', 'prompt': 'x', 'fixture': 'plate_model', 'origin': 'suite', 'checks': [{'id': 'a', 'kind': 'solids'}]})
        with self.assertRaises(RegistryError):
            validate_case({'id': 'ok', 'title': 'x', 'prompt': 'x', 'fixture': 'nope', 'origin': 'suite', 'checks': [{'id': 'a', 'kind': 'solids'}]})
        with self.assertRaises(RegistryError):
            validate_case({'id': 'ok', 'title': 'x', 'prompt': 'x', 'fixture': 'plate_model', 'origin': 'suite', 'checks': []})
        with self.assertRaises(RegistryError):
            validate_case({'id': 'ok', 'title': 'x', 'prompt': 'x', 'fixture': 'plate_model', 'origin': 'suite',
                           'checks': [{'id': 'a', 'kind': 'solids'}, {'id': 'a', 'kind': 'volume'}]})

        with self.assertRaises(RegistryError):
            validate_case({'id': 'ok', 'title': 'x', 'prompt': 'x', 'origin': 'suite',
                           'checks': [{'id': 'a', 'kind': 'docs'}], 'runner': 'nope'})
        docs = validate_case({'id': 'ok', 'title': 'x', 'prompt': 'x', 'origin': 'suite',
                              'checks': [{'id': 'a', 'kind': 'docs'}], 'runner': 'steve-docs'})
        self.assertEqual(docs.runner, 'steve-docs')
        self.assertEqual(docs.fixture, '')


class NewCase(unittest.TestCase):
    def test_new_case_writes_a_valid_file_in_one_step(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            new_case.main(['--id', 'edit_slot', '--title', 'Add a slot', '--prompt', 'Cut a 20 mm slot.',
                           '--fixture', 'plate_legacy', '--origin', 'manual, 2026-12-02',
                           '--tag', 'edit', '--dir', str(folder)])
            path = folder / 'edit_slot.yaml'
            self.assertTrue(path.exists())
            data = yaml.safe_load(path.read_text())
            case = validate_case(data, path)
            self.assertEqual(case.origin, 'manual, 2026-12-02')
            self.assertEqual(case.tags, ['edit'])
            self.assertEqual(new_case.main(['--id', 'edit_slot', '--title', 'x', '--prompt', 'x',
                                            '--fixture', 'plate_legacy', '--origin', 'suite', '--dir', str(folder)]), 1)


class History(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.history = Path(self.temp.name) / 'history.jsonl'

    def test_recorded_at_is_america_detroit_with_offset(self):
        stamp = recorded_at(datetime(2026, 12, 2, 15, 52, 43, tzinfo=DETROIT))
        self.assertTrue(stamp.startswith('2026-12-02T15:52:43'))
        self.assertTrue(stamp.endswith('-05:00'))
        from_unix = recorded_at(1796244763.262031)
        self.assertTrue(from_unix.startswith('2026-12-02T15:52:43'))
        self.assertIn('-05:00', from_unix)

    def test_import_normalizes_suite_jsonl_and_skips_duplicates_and_code(self):
        raw = Path(self.temp.name) / 'raw.jsonl'
        rec = {
            'test': 'edit_cbore_screws', 'run': 0, 'provider': 'xai', 'model': 'grok-4.20-0309-non-reasoning',
            'group': 'edit-fastener', 'ts': 1796244763.262031, 'passed': False, 'secs': 14.6,
            'code': 'SECRET should never be stored', 'claim': 'I added screws.',
            'checks': {'builds': True, 'cbore_2mm': True, 'heads_seated': False, 'screw_detail': {'present': False}},
        }
        raw.write_text(json.dumps(rec) + '\n' + json.dumps(rec) + '\n', encoding='utf-8')
        import_results.main(['--batch', 'cbore-before', '--app-update', '17', '--commit', 'dd56ae6',
                             '--backfilled', '--history', str(self.history), str(raw)])
        rows = registry.read_history(self.history)
        self.assertEqual(len(rows), 1)  # the duplicate line is skipped
        row = rows[0]
        self.assertEqual(row['case'], 'edit_cbore_screws')
        self.assertEqual(row['batch'], 'cbore-before')
        self.assertEqual(row['app_update'], '17')
        self.assertEqual(row['commit'], 'dd56ae6')
        self.assertTrue(row['backfilled'])
        self.assertFalse(row['passed'])
        self.assertEqual(row['provider'], 'xai')
        self.assertTrue(row['recorded_at'].startswith('2026-12-02T15:52:43'))
        self.assertTrue(row['checks']['builds'])
        self.assertFalse(row['checks']['heads_seated'])
        self.assertNotIn('screw_detail', row['checks'])  # nested non-bool dropped
        blob = self.history.read_text()
        self.assertNotIn('SECRET', blob)
        self.assertNotIn('I added screws', blob)

    def test_summary_prints_pass_rates_and_flags_a_regression(self):
        def add(batch, case, passed, when, run=0, checks=None):
            registry.append_results([
                result_record(case, passed=passed, checks=checks or {'overall': passed},
                              recorded_at_value=when, app_update='7', batch=batch, run=run, backfilled=True)
            ], self.history)

        add('vocab-r1', 'split', False, '2026-12-02T12:30:00-05:00')
        add('vocab-r1', 'box', True, '2026-12-02T12:30:01-05:00')
        add('vocab-r2', 'split', True, '2026-12-02T12:50:00-05:00')
        add('vocab-r2', 'box', True, '2026-12-02T12:50:01-05:00')
        add('vocab-r3', 'split', False, '2026-12-02T13:00:00-05:00')  # regression
        add('vocab-r3', 'box', True, '2026-12-02T13:00:01-05:00')
        buf = io.StringIO()
        with patch('sys.stdout', buf):
            summarize.main(['--history', str(self.history)])
        text = buf.getvalue()
        self.assertIn('vocab-r1', text)
        self.assertIn('split', text)
        self.assertIn('1/1', text)
        self.assertIn('0/1', text)
        self.assertIn('Regressions against the previous batch', text)
        self.assertIn('split:', text)
        self.assertIn('vocab-r2', text)
        self.assertIn('vocab-r3', text)
        # box did not regress
        self.assertNotIn('box:', '\n'.join(line for line in text.splitlines() if '->' in line))

    def test_run_dry_run_prints_the_suite_command_and_does_not_need_a_vault(self):
        buf = io.StringIO()
        with patch('sys.stdout', buf):
            code = runmod.main(['--id', 'replica_mgn12c_block', '--times', '3', '--dry-run', '--batch', 'dry'])
        self.assertEqual(code, 0)
        text = buf.getvalue()
        self.assertIn('suite.py', text)
        self.assertIn('replica_mgn12c_block', text)
        self.assertIn(' 3 ', text)




    def test_archived_failed_cases_are_not_loaded(self):
        cases = registry.load_cases()
        archived = registry.CASES_DIR / 'archived-failed'
        self.assertTrue(archived.is_dir())
        archived_ids = {p.stem for p in archived.glob('*.yaml')}
        self.assertTrue(archived_ids)
        self.assertFalse(archived_ids & set(cases))
        for case in cases.values():
            self.assertNotIn(case.path.parent.name, ('archived-failed', 'archived'))
        import step_edit
        self.assertFalse(archived_ids & set(step_edit.step_cases()))

class StepEdit(unittest.TestCase):
    """Random STEP edit sequences (cases/step_*.yaml). The STEP files live outside the repo."""

    def test_step_cases_are_well_formed(self):
        import step_edit
        cases = registry.load_cases()
        steps_cases = [c for c in cases.values() if 'step-edit' in c.tags]
        for case in steps_cases:
            raw = yaml.safe_load(case.path.read_text(encoding='utf-8'))
            steps = raw['steps']
            self.assertTrue(4 <= len(steps) <= 6, case.id)
            self.assertTrue(raw['step_model']['path'] and len(raw['step_model']['sha256']) == 64)
            for i, step in enumerate(steps, 1):
                self.assertTrue(step['prompt'].strip())
                # topology ids such as imported.face(3) or face:12, not the word "face" itself
                self.assertIsNone(re.search(r'(imported\.|\b(face|edge)[:()]\d)', step['prompt']), case.id)
                self.assertTrue(any(c.get('step') == i for c in case.checks), f'{case.id} step {i} has no check')
            for check in case.checks:
                self.assertIn(check['kind'], step_edit.CHECK_KINDS)
                self.assertTrue(1 <= check['step'] <= len(steps))

    def test_checks_pass_on_the_change_and_fail_on_a_no_op(self):
        import step_edit
        hole = lambda d, x: {'d': d, 'axis': [0.0, 0.0, 1.0], 'center': [x, 0.0, 2.0], 'length': 4.0}
        base = {'vol': 1000.0, 'solids': 1, 'bounds': [-20, 20, -10, 10, 0, 4], 'types': {'PLANE': 6, 'CYLINDER': 2},
                'holes': [hole(5.0, -10.0), hole(5.0, 10.0)], 'bosses': [], 'rounds': [], 'planes': [], 'cones': []}
        after = {**base, 'vol': 990.0, 'holes': [hole(6.0, -10.0), hole(5.0, 10.0)]}
        checks = [{'id': 'd', 'kind': 'hole_at', 'center': [-10.0, 0.0, 0.0], 'axis': [0, 0, 1], 'd': 6.0},
                  {'id': 'kept', 'kind': 'holes_kept', 'except': [{'center': [-10.0, 0.0, 2.0], 'axis': [0, 0, 1]}]},
                  {'id': 'bbox', 'kind': 'bbox_same'}, {'id': 'n', 'kind': 'hole_count_delta', 'delta': 0},
                  {'id': 'v', 'kind': 'volume_delta', 'min': -15.0, 'max': -5.0}]
        self.assertTrue(all(step_edit.evaluate(checks, base, after).values()))
        self.assertFalse(all(step_edit.evaluate(checks, base, base).values()))
        moved = {**after, 'holes': [hole(6.0, -10.0), hole(5.0, 12.0)]}
        self.assertFalse(step_edit.evaluate(checks, base, moved)['kept'])

    def test_suite_skips_step_cases_when_the_corpus_is_missing(self):
        import importlib
        import sys
        with tempfile.TemporaryDirectory() as empty, patch.dict(os.environ, {'CADSI_STEP_CORPUS': empty}):
            sys.modules.pop('suite', None)
            suite = importlib.import_module('suite')
            self.assertFalse([k for k in suite.T if k.startswith('step_')])
        sys.modules.pop('suite', None)
        import step_edit
        if (step_edit.corpus_root() / 'models.json').exists() and step_edit.step_cases():
            suite = importlib.import_module('suite')
            ids = [k for k in suite.T if k.startswith('step_')]
            self.assertTrue(ids)
            self.assertTrue(all(suite.T[k]['steps'] for k in ids))
        sys.modules.pop('suite', None)


if __name__ == '__main__':
    unittest.main()
