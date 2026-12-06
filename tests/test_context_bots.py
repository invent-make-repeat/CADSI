"""The bot catalog: Bot is the default, other assistants are added from bots/catalog.json, removed again, and every fallback."""
import json
import os
import re
import unittest
from pathlib import Path

from PySide6.QtWidgets import QApplication

from steve_desktop.context_pack import MAX_BYTES, ContextPacks, PackWatcher
from tests.test_context_pack import MARKER, PackBase, pack_text, wait

APP = QApplication.instance() or QApplication([])
REPO = Path(__file__).resolve().parents[1]


def entry(bot, name=None, version='0.1-draft', pack=None, description='Notes for testing.'):
    return {'id': bot, 'name': name or bot.title(), 'description': description, 'version': version, 'pack': pack or f'{bot}.md'}


class BotBase(PackBase):
    def setUp(self):
        super().setUp()
        self.packs = ContextPacks(self.temp.name)
        self.directory = self.packs.directory
        (self.directory / 'available').mkdir()

    def offer(self, bot, version='0.1-draft', body=None, name=None, catalog=True):
        """Put an offered pack in available/ and (by default) list it in the catalog."""
        (self.directory / 'available' / f'{bot}.md').write_text(
            pack_text(version, body=body or f'{bot} notes {MARKER}', bot=bot, name=name or bot.title()), encoding='utf-8')
        if catalog:
            items = self.catalog_items()
            items.append(entry(bot, name or bot.title(), version))
            self.write_catalog(items)

    def catalog_items(self):
        try:
            return json.loads((self.directory / 'catalog.json').read_text(encoding='utf-8'))['bots']
        except OSError:
            return []

    def write_catalog(self, items):
        (self.directory / 'catalog.json').write_text(json.dumps({'format': 1, 'bots': items}), encoding='utf-8')

    def ids(self, view=None):
        return [item['id'] for item in (view or self.packs.overview())['catalog']]


class Catalog(BotBase):
    def test_no_catalog_means_only_bot_and_nothing_to_add(self):
        view = self.packs.overview()
        self.assertEqual(([item['id'] for item in view['bots']], view['catalog'], view['catalog_note']), (['bot'], [], ''))
        self.assertEqual((view['selected'], view['effective'], view['fallback']), ('bot', 'bot', ''))

    def test_the_catalog_lists_offered_bots_that_are_not_added_yet(self):
        self.offer('jig', name='Jig Engineer')
        self.offer('pod')
        view = self.packs.overview()
        self.assertEqual(self.ids(view), ['jig', 'pod'])
        self.assertEqual(view['catalog'][0], {'id': 'jig', 'name': 'Jig Engineer', 'description': 'Notes for testing.', 'version': '0.1-draft'})
        self.packs.add('jig')
        self.assertEqual(self.ids(), ['pod'])  # an added bot leaves the picker list
        self.assertEqual([item['id'] for item in self.packs.overview()['bots']], ['bot', 'jig'])

    def test_bad_catalogs_and_entries_are_skipped_with_a_note_that_never_quotes_them(self):
        self.offer('good')
        items = self.catalog_items() + [
            entry('bot'),                                   # Bot is implicit, never offered
            entry('Bad Id'), entry('dup'), entry('dup'),
            entry('evil', pack='../bot.md'), entry('slash', pack='a/b.md'), entry('long', name='x' * 61),
            entry('nover', version=''), 'text', {'id': 5}, entry('big', description='d' * 201)]
        self.write_catalog(items)
        view = self.packs.overview()
        self.assertEqual(self.ids(view), ['good'])
        self.assertRegex(view['catalog_note'], r'skipped')
        self.assertNotIn(MARKER, view['catalog_note'])
        for broken in ('{not json', '[]', '{"bots": "x"}', '', '\x00'):
            (self.directory / 'catalog.json').write_text(broken, encoding='utf-8')
            view = self.packs.overview()
            self.assertEqual(view['catalog'], [])
            self.assertIn('catalog is not usable', view['catalog_note'])
        (self.directory / 'catalog.json').write_text(json.dumps({'bots': [entry('x', description='y' * MAX_BYTES)]}), encoding='utf-8')
        self.assertIn('not usable', self.packs.overview()['catalog_note'])
        self.assertEqual([item['id'] for item in self.packs.overview()['bots']], ['bot'])  # Bot is still there

    def test_an_offered_pack_must_pass_the_normal_pack_rules_or_it_is_not_offered(self):
        self.offer('ok')
        for bot, text in (('badfm', 'no front matter'), ('mismatch', pack_text(bot='other')), ('toobig', pack_text(body='x' * (MAX_BYTES + 1))),
                          ('empty', '---\nid: empty\nname: E\nversion: 1\n---\n')):
            (self.directory / 'available' / f'{bot}.md').write_text(text, encoding='utf-8')
            self.write_catalog(self.catalog_items() + [entry(bot)])
        self.write_catalog(self.catalog_items() + [entry('nofile')])
        view = self.packs.overview()
        self.assertEqual(self.ids(view), ['ok'])
        self.assertIn('5 catalog bots have no usable pack yet', view['catalog_note'])
        for bot in ('badfm', 'mismatch', 'toobig', 'empty', 'nofile', 'unknown'):
            with self.assertRaises(ValueError):
                self.packs.add(bot)
            self.assertFalse((self.directory / f'{bot}.md').exists())
        self.assertEqual(self.packs.known(), ['bot'])

    def test_the_https_only_source_rule_still_applies_to_an_added_pack(self):
        (self.directory / 'available' / 'src.md').write_text(pack_text(bot='src', name='Src', extra='source: http://insecure.example.test/src.md\n'), encoding='utf-8')
        self.write_catalog([entry('src')])
        self.packs.add('src')
        state = self.packs.state('src')
        self.assertEqual((state['status'], state['source']), ('loaded', False))
        self.assertIn('https', state['note'])


class AddAndRemove(BotBase):
    def test_adding_installs_a_validated_copy_atomically_and_leaves_the_offer_in_place(self):
        self.offer('jig')
        offered = (self.directory / 'available' / 'jig.md').read_bytes()
        self.assertEqual(self.packs.add('jig'), 'jig')
        self.assertEqual((self.directory / 'jig.md').read_bytes(), offered)
        self.assertEqual(self.packs.state('jig')['status'], 'loaded')
        self.assertEqual([item.name for item in self.directory.iterdir() if item.name.startswith('.')], [])  # no temp file left behind
        self.assertTrue((self.directory / 'available' / 'jig.md').exists())
        self.assertIn(MARKER, self.packs.injection('jig'))
        self.assert_quiet()

    def test_adding_twice_changes_nothing_and_bot_cannot_be_added(self):
        self.offer('jig')
        self.packs.add('jig')
        mine = pack_text('9', body='my own edit', bot='jig', name='Jig')
        (self.directory / 'jig.md').write_text(mine, encoding='utf-8')
        self.assertEqual(self.packs.add('jig'), 'jig')
        self.assertEqual((self.directory / 'jig.md').read_text(encoding='utf-8'), mine)
        for bad in ('bot', '../x', 'A', '', None, 5):
            with self.assertRaises(ValueError):
                self.packs.add(bad)

    def test_removing_moves_the_file_aside_never_deletes_it_and_never_touches_bot(self):
        (self.directory / 'bot.md').write_text(pack_text('1', body=f'Main {MARKER}'), encoding='utf-8')
        self.offer('jig')
        self.packs.add('jig')
        self.packs.remove('jig')
        self.assertEqual(self.packs.known(), ['bot'])
        self.assertTrue((self.directory / 'removed' / 'jig.md').exists())
        self.assertEqual(self.ids(), ['jig'])  # offered again
        with self.assertRaises(ValueError) as caught:
            self.packs.remove('bot')
        self.assertIn('cannot be removed', str(caught.exception))
        self.assertIn(MARKER, (self.directory / 'bot.md').read_text(encoding='utf-8'))
        for bad in ('../x', 'A', '', None):
            with self.assertRaises(ValueError):
                self.packs.remove(bad)
        self.packs.remove('never-added')  # nothing to do, and no error
        self.packs.add('jig')  # it can be added again
        self.assertEqual(self.packs.state('jig')['status'], 'loaded')
        self.assertFalse(self.packs.state('bot')['removable'])
        self.assertTrue(self.packs.state('jig')['removable'])

    def test_a_pack_placed_by_hand_is_listed_and_can_be_removed_without_losing_it(self):
        (self.directory / 'steve.md').write_text(pack_text(bot='steve', name='CADSI'), encoding='utf-8')
        self.assertEqual(self.packs.known(), ['bot', 'steve'])
        self.packs.remove('steve')
        self.assertEqual(self.packs.known(), ['bot'])
        self.assertIn('id: steve', (self.directory / 'removed' / 'steve.md').read_text(encoding='utf-8'))

    def test_a_newer_offered_pack_updates_an_added_bot_but_an_unusable_copy_is_left_alone(self):
        self.offer('jig', version='0.1-draft')
        self.packs.add('jig')
        self.packs.update_added()
        self.assertEqual(self.packs.state('jig')['version'], '0.1-draft')
        (self.directory / 'available' / 'jig.md').write_text(pack_text('0.2', body='newer', bot='jig', name='Jig'), encoding='utf-8')
        self.packs.update_added()
        self.assertEqual(self.packs.state('jig')['version'], '0.2')
        (self.directory / 'available' / 'jig.md').write_text(pack_text('0.1', body='older', bot='jig', name='Jig'), encoding='utf-8')
        self.packs.update_added()
        self.assertEqual(self.packs.state('jig')['version'], '0.2')  # never goes backwards
        (self.directory / 'jig.md').write_text('broken', encoding='utf-8')
        (self.directory / 'available' / 'jig.md').write_text(pack_text('5', bot='jig', name='Jig'), encoding='utf-8')
        self.packs.update_added()
        self.assertEqual((self.directory / 'jig.md').read_text(encoding='utf-8'), 'broken')  # a hand-edited broken file is not overwritten

    def test_the_watcher_updates_added_bots_when_bot_publishes_a_newer_pack(self):
        self.offer('jig', version='1')
        self.packs.add('jig')
        watcher = PackWatcher(self.packs, debounce_ms=50)
        self.addCleanup(watcher.owner.deleteLater)
        temp = self.directory / 'available' / '.jig.upload'
        temp.write_text(pack_text('2', bot='jig', name='Jig'), encoding='utf-8')
        os.replace(temp, self.directory / 'available' / 'jig.md')
        wait(lambda: self.packs.state('jig')['version'] == '2')
        self.assertIn(str(self.directory / 'catalog.json'), watcher.watcher.files())
        self.assertIn(str(self.directory / 'available'), watcher.watcher.directories())


class Fallback(BotBase):
    def setUp(self):
        super().setUp()
        (self.directory / 'bot.md').write_text(pack_text('1', body=f'Main notes {MARKER}'), encoding='utf-8')

    def test_bot_is_the_default_when_nothing_valid_is_selected(self):
        for selected in (None, '', 'bot', '../x', 'A', 5):
            self.assertEqual(self.packs.effective(selected), ('bot', ''))
            self.assertIn('Main notes', self.packs.injection(selected))

    def test_a_missing_or_malformed_or_oversized_selection_falls_back_to_bot_with_a_note(self):
        self.assertEqual(self.packs.effective('steve')[0], 'bot')
        self.assertIn('is missing, so the Bot pack is used', self.packs.effective('steve')[1])
        for text in ('no front matter', pack_text(bot='other'), pack_text(body='x' * (MAX_BYTES + 1), bot='steve')):
            (self.directory / 'steve.md').write_text(text, encoding='utf-8')
            bot, note = self.packs.effective('steve')
            self.assertEqual(bot, 'bot')
            self.assertIn('not usable, so the Bot pack is used', note)
            self.assertIn('Main notes', self.packs.injection('steve'))
            self.assertNotIn('x' * 50, note)
        view = self.packs.overview('steve')
        self.assertEqual((view['selected'], view['effective']), ('steve', 'bot'))
        self.assertIn('Bot pack is used', view['fallback'])

    def test_a_good_selection_is_used_and_only_then_without_bot_is_there_no_pack(self):
        (self.directory / 'steve.md').write_text(pack_text('3', body='CADSI notes', bot='steve', name='CADSI'), encoding='utf-8')
        self.assertEqual(self.packs.effective('steve'), ('steve', ''))
        self.assertIn('CADSI notes', self.packs.injection('steve'))
        self.assertNotIn('Main notes', self.packs.injection('steve'))
        (self.directory / 'steve.md').write_text('broken', encoding='utf-8')
        (self.directory / 'bot.md').write_text('broken too', encoding='utf-8')
        self.assertEqual(self.packs.injection('steve'), '')
        self.assertEqual(self.packs.injection(None), '')
        (self.directory / 'bot.md').unlink()
        self.assertEqual(self.packs.injection('steve'), '')

    def test_removing_the_selected_bot_falls_back_to_bot(self):
        self.offer('jig')
        self.packs.add('jig')
        self.assertEqual(self.packs.effective('jig')[0], 'jig')
        self.packs.remove('jig')
        self.assertEqual(self.packs.effective('jig')[0], 'bot')
        self.assertIn('Main notes', self.packs.injection('jig'))


class SeededPacks(unittest.TestCase):
    """The catalog and draft packs shipped in context-pack/ are valid and keep personal details, secrets and cost data out."""

    def test_the_seed_catalog_and_packs_are_valid_safe_and_cover_the_cad_assistants(self):
        import tempfile
        import shutil
        with tempfile.TemporaryDirectory() as temp:
            packs = ContextPacks(temp)
            shutil.copy(REPO / 'context-pack' / 'catalog.json', packs.directory / 'catalog.json')
            shutil.copytree(REPO / 'context-pack' / 'available', packs.directory / 'available')
            view = packs.overview()
            self.assertEqual(self.names(view), ['3D Printing Engineer', 'Athena Spring Plate', 'Electrical Engineer', 'Jig Engineer', 'Next Gen Pod'])
            self.assertEqual(view['catalog_note'], '')
            catalog = json.loads((packs.directory / 'catalog.json').read_text(encoding='utf-8'))
            offered = {item['id']: item['version'] for item in catalog['bots']}
            for item in view['catalog']:
                # Catalog and pack front matter must agree; the exact draft label can change.
                self.assertEqual(item['version'], offered[item['id']])
                self.assertTrue(item['version'])
                packs.add(item['id'])
                state = packs.state(item['id'])
                self.assertEqual((state['status'], state['note']), ('loaded', ''))
        for path in [*(REPO / 'context-pack' / 'available').glob('*.md'), REPO / 'context-pack' / 'catalog.json']:
            text = path.read_text(encoding='utf-8')
            self.assertLess(len(text.encode()), MAX_BYTES)
            self.assertFalse(re.search(r'[\w.+-]+@[\w-]+\.[\w.]+|xai-|sk-[A-Za-z0-9]|token|password|secret|api[_ ]key|https?://', text, re.I), path.name)
            self.assertFalse(re.search(r'\$\s?\d|\b(cost|costs|price|prices|pricing|budget|usd)\b', text.replace('Do not add or quote prices, costs or bill-of-materials values.', ''), re.I), path.name)

    @staticmethod
    def names(view):
        return sorted(item['name'] for item in view['catalog'])


if __name__ == '__main__':
    unittest.main()
