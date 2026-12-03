"""Unit tests for the Grok CAD-edit regression registry. Run on the box (no CAD app, no vault):

    python -m unittest test_registry.py
"""
from __future__ import annotations

import io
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


class ReplyBrief(unittest.TestCase):
    def test_edit_reply_case_is_registered_and_rejects_the_flagged_reply(self):
        import reply_check
        case = registry.load_cases()['edit_reply_brief']
        self.assertEqual(case.runner, 'reply')
        flagged = ('Done. The plate is now 11 mm thick. New revision 3f9a1c7e2b40 built, '
                   'volume changed from 21600 mm3 to 39600 mm3.')
        self.assertTrue(reply_check.check_reply(flagged))
        self.assertTrue(reply_check.check_reply('Done. Revision 3f9a1c7e2b40.'))
        self.assertTrue(reply_check.check_reply('One. Two. Three sentences here.'))
        self.assertEqual(reply_check.check_reply('Done. The plate is now 11 mm thick.'), [])
        self.assertEqual(reply_check.self_test(), [])


class Seeding(unittest.TestCase):
    def test_every_seeded_case_loads_and_ids_match_file_names(self):
        cases = registry.load_cases()
        self.assertGreaterEqual(len(cases), 53)
        self.assertIn('edit_cbore_screws', cases)
        self.assertIn('edit_csk_legacy', cases)
        self.assertIn('box', cases)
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
                self.assertIn(case.fixture, registry.FIXTURES)
                self.assertTrue(case.fixture_code.strip())
            else:
                self.assertIn(case.runner, ('steve-docs', 'reply'))

    def test_manual_countersink_and_screws_cases_keep_their_prompts(self):
        cases = registry.load_cases()
        csk = cases['edit_csk_legacy']
        self.assertEqual(csk.origin, 'Darrin manual, 2026-12-02')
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
                           '--fixture', 'plate_legacy', '--origin', 'Darrin manual, 2026-12-02',
                           '--tag', 'edit', '--dir', str(folder)])
            path = folder / 'edit_slot.yaml'
            self.assertTrue(path.exists())
            data = yaml.safe_load(path.read_text())
            case = validate_case(data, path)
            self.assertEqual(case.origin, 'Darrin manual, 2026-12-02')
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
            code = runmod.main(['--id', 'box', '--times', '3', '--dry-run', '--batch', 'dry'])
        self.assertEqual(code, 0)
        text = buf.getvalue()
        self.assertIn('suite.py', text)
        self.assertIn('box', text)
        self.assertIn(' 3 ', text)


if __name__ == '__main__':
    unittest.main()
