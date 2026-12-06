import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from steve_desktop import cad_share
from steve_desktop.cad_server import LocalCadServer

REPO = Path(__file__).resolve().parents[1]
SAMPLE = REPO / 'tools' / 'steve-docs' / 'sample' / 'plate-project'
CODE = 'from steve import Model\nmodel = Model()\nmodel.box("plate", 80, 50, 6)\nresult = model.result()\n'
BUILT = (SAMPLE / 'revisions' / 'afef1684f074' / 'preview.glb').is_file()   # kernel outputs are not committed (see tools/steve-docs/sample/.gitignore)
needs_build = unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
TOKEN = 'cf-test-token-SHOULD-NEVER-APPEAR'


class ShareRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})
        self.publish, self.deploy = cad_share.tools()
        self.env = patch.dict(os.environ, {}, clear=False)
        self.env.start()
        os.environ.pop(self.deploy.ENV_TOKEN, None)
        self.platform = patch.object(self.deploy.sys, 'platform', 'linux')   # no Keychain lookups in tests
        self.platform.start()
        self.probe = patch.object(cad_share, 'PROBE', lambda url: 'login')    # no network: the share site asks for a sign-in
        self.probe.start()

    def tearDown(self):
        self.probe.stop()
        self.platform.stop()
        self.env.stop()
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def document(self, docs=True):
        doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})
        folder = self.server.project_for(doc['id']).folder
        if docs:
            shutil.rmtree(folder)
            shutil.copytree(SAMPLE, folder, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
        return doc['id']

    def test_missing_credential_says_how_to_set_it_up_and_publishes_nothing(self):
        identifier = self.document()
        state = self.client.get(f'/v1/documents/{identifier}/share').json()
        self.assertFalse(state['credential'])
        self.assertIn('Settings', state['setup'])
        self.assertIn('Cloud Storage', state['setup'])
        self.assertIn('Cloudflare Pages / Edit', state['setup'])
        self.assertNotIn('security add-generic-password', state['setup'])
        with patch.object(self.deploy, 'deploy') as sent:
            reply = self.client.post(f'/v1/documents/{identifier}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 412)
        self.assertIn('Cloud Storage', reply.json()['detail'])
        self.assertNotIn('security add-generic-password', reply.json()['detail'])
        sent.assert_not_called()

    def test_project_without_docs_is_refused_in_plain_words(self):
        os.environ[self.deploy.ENV_TOKEN] = TOKEN
        reply = self.client.post(f'/v1/documents/{self.document(False)}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 422)
        self.assertIn('no docs', reply.json()['detail'])

    @needs_build
    def test_publish_records_the_last_publish_and_leaves_the_project_alone(self):
        os.environ[self.deploy.ENV_TOKEN] = TOKEN
        identifier = self.document()
        folder = self.server.project_for(identifier).folder
        from steve_desktop.doc_class import write_class
        write_class(folder / 'project.steve', 'internal')   # already Internal, so sharing it as Internal changes nothing
        before = {p: p.read_bytes() for p in folder.rglob('*') if p.is_file()}
        seen = {}

        def fake_deploy(out, token, cfg=None, call=None, slug=None, sites=None):
            seen['files'] = sorted(p.relative_to(out).as_posix() for p in Path(out).rglob('*') if p.is_file())
            seen['token'], seen['slug'] = token, slug
            return {'id': 'dep-1', 'url': self.deploy.design_url(self.deploy.config(), slug)}
        with patch.object(self.deploy, 'deploy', fake_deploy):
            reply = self.client.post(f'/v1/documents/{identifier}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 200, reply.text)
        last = reply.json()['last']
        self.assertRegex(last['url'], r'^https://steve-share\.pages\.dev/d/plate-[0-9a-f]{6}/$')
        self.assertEqual(seen['slug'], last['url'].rstrip('/').rsplit('/', 1)[1])
        self.assertRegex(last['snapshot'], r'^' + seen['slug'] + r'-afef1684f074-\d{8}-\d{4}$')
        self.assertEqual(self.client.get(f'/v1/documents/{identifier}/share').json()['link'], last['url'])
        self.assertEqual(seen['token'], TOKEN)
        self.assertIn('public/model.step', seen['files'])
        self.assertEqual(self.client.get(f'/v1/documents/{identifier}/share').json()['last'], last)
        self.assertEqual(before, {p: p.read_bytes() for p in folder.rglob('*') if p.is_file()}, 'project files changed')
        self.assertNotIn(TOKEN, reply.text)
        for path in Path(self.temp.name).rglob('*'):
            if path.is_file():
                self.assertNotIn(TOKEN.encode(), path.read_bytes(), f'token written to {path.name}')

    def test_unbuildable_revision_gives_a_short_message_with_no_path(self):
        os.environ[self.deploy.ENV_TOKEN] = TOKEN
        identifier = self.document()
        folder = self.server.project_for(identifier).folder
        for name in ('preview.glb', 'topology.json', 'model.brep'):
            (folder / 'revisions' / 'afef1684f074' / name).unlink(missing_ok=True)
        def broken(args):
            raise RuntimeError('kernel down')
        with patch.object(self.publish, 'kernel_runner', broken), patch.object(self.deploy, 'deploy') as sent:
            reply = self.client.post(f'/v1/documents/{identifier}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 422)
        detail = reply.json()['detail']
        self.assertIn('could not be prepared for sharing', detail)
        self.assertNotIn(self.temp.name, detail)
        self.assertNotIn('/', detail.replace('and/or', ''))
        sent.assert_not_called()

    @needs_build
    def test_cloudflare_failure_is_plain_and_records_nothing(self):
        os.environ[self.deploy.ENV_TOKEN] = TOKEN
        identifier = self.document()
        def refuse(*a, **k):
            raise self.deploy.ShareError('Could not reach Cloudflare. Check the internet connection and try again.')
        with patch.object(self.deploy, 'deploy', refuse):
            reply = self.client.post(f'/v1/documents/{identifier}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 502)
        self.assertEqual(reply.json()['detail'], 'Could not reach Cloudflare. Check the internet connection and try again.')
        self.assertIsNone(self.client.get(f'/v1/documents/{identifier}/share').json()['last'])


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.publish, self.deploy = cad_share.tools()

    def test_token_comes_from_vault_then_environment_then_keychain(self):
        deploy = self.deploy
        class Done:
            returncode, stdout = 0, 'keychain-token\n'
        calls = []
        def run(cmd, **kw):
            calls.append(cmd)
            return Done
        # Vault wins; the Keychain helper is not consulted.
        self.assertEqual(deploy.find_token(stored=' vault-token ', environ={deploy.ENV_TOKEN: 'env-token'}, platform='darwin', run=run), 'vault-token')
        self.assertEqual(calls, [])
        # Environment wins over Keychain when the vault is empty.
        self.assertEqual(deploy.find_token(stored='  ', environ={deploy.ENV_TOKEN: ' env-token '}, platform='darwin', run=run), 'env-token')
        self.assertEqual(calls, [])
        self.assertEqual(deploy.find_token(run=run, environ={}, platform='darwin'), 'keychain-token')
        self.assertEqual(calls[0][:3], ['security', 'find-generic-password', '-s'])
        self.assertIn(deploy.KEYCHAIN_SERVICE, calls[0])
        self.assertIsNone(deploy.find_token(stored=None, environ={}, platform='linux', run=run))

    def test_dialog_describes_a_share_without_comments(self):
        # Off-server Pages publish is off; Share is the in-app link dialog (view / STEP / code), not comments.
        self.assertFalse((REPO / 'cad-web' / 'src' / 'dialogs' / 'PublishShareDialog.tsx').exists())
        text = (REPO / 'cad-web' / 'src' / 'dialogs' / 'ShareDialog.tsx').read_text(encoding='utf-8')
        self.assertIn('View only', text)
        self.assertIn('STEP', text)
        self.assertNotIn('comment', text.lower())

    def test_dialog_sends_people_to_cloud_storage_settings_when_not_set_up(self):
        # The Pages publish dialog that opened Cloud Storage settings is gone. Desktop settings and the
        # deploy helper text remain for when publishing is turned back on.
        self.assertFalse((REPO / 'cad-web' / 'src' / 'dialogs' / 'PublishShareDialog.tsx').exists())
        dialogs = (REPO / 'cad-web' / 'src' / 'dialogs' / 'Dialogs.tsx').read_text(encoding='utf-8')
        self.assertNotIn('PublishShare', dialogs)
        settings = (REPO / 'cad-web' / 'src' / 'settings' / 'registry.ts').read_text(encoding='utf-8')
        self.assertIn("id: 'local-cloud-storage'", settings)
        self.assertIn('Cloud Storage', self.deploy.SETUP_HELP)
        self.assertNotIn('security add-generic-password', self.deploy.SETUP_HELP)

    def test_dialog_copies_the_link_and_does_not_open_a_browser(self):
        text = (REPO / 'cad-web' / 'src' / 'dialogs' / 'ShareDialog.tsx').read_text(encoding='utf-8')
        self.assertIn('navigator.clipboard.writeText', text)
        self.assertNotIn('window.open', text)
        self.assertNotIn('ExternalLink', text)
        self.assertIn('Copy', text)

    def test_deploy_sends_only_static_files_and_keeps_the_token_in_headers_only(self):
        out = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, out, ignore_errors=True)
        (out / 'public').mkdir()
        (out / 'public' / 'index.html').write_text('<p>hi</p>')
        (out / 'public' / 'viewer-data.json').write_text('{"title": "Plate"}')
        (out / 'public' / '_headers').write_text('/*\n  X-Robots-Tag: noindex\n')
        sent = []
        def call(method, path, token, body=None, ctype='application/json'):
            sent.append((method, path, token, body))
            if path.endswith('/upload-token'):
                return {'result': {'jwt': 'upload-jwt'}}
            if path.endswith('check-missing'):
                return {'result': body['hashes']}
            if path.endswith('/deployments'):
                return {'result': {'id': 'd1', 'url': 'https://d1.steve-share.pages.dev'}}
            return {'result': {}}
        result = self.deploy.deploy(out, TOKEN, {'account_id': 'acct', 'project': 'proj', 'url': 'https://x.pages.dev/'}, call=call, slug='plate-abc123', sites=out / 'sites')
        self.assertEqual(result['url'], 'https://x.pages.dev/d/plate-abc123/')
        paths = [p for _, p, _, _ in sent]
        self.assertEqual(paths[0], '/accounts/acct/pages/projects/proj/upload-token')
        self.assertEqual(paths[-1], '/accounts/acct/pages/projects/proj/deployments')
        self.assertEqual([t for _, p, t, _ in sent if p.startswith('/pages/assets')], ['upload-jwt'] * 3)
        body = sent[-1][3]
        for needle in (b'name="manifest"', b'"/d/plate-abc123/index.html"', b'name="_headers"'):
            self.assertIn(needle, body)
        for needle in (b'_worker', b'_routes', b'/api/', b'main_module'):   # no Function, no comments API, no database
            self.assertNotIn(needle, body)
        self.assertTrue(all(TOKEN.encode() not in (b if isinstance(b, bytes) else json.dumps(b).encode()) for _, _, _, b in sent if b is not None))

    def test_republishing_one_design_keeps_the_others_and_replaces_only_its_own_files(self):
        sites = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, sites, ignore_errors=True)
        manifests = []
        def call(method, path, token, body=None, ctype='application/json'):
            if path.endswith('/upload-token'):
                return {'result': {'jwt': 'j'}}
            if path.endswith('check-missing'):
                return {'result': []}
            if path.endswith('/deployments'):
                manifests.append(json.loads(body.split(b'name="manifest"\r\n\r\n')[1].split(b'\r\n--')[0]))
                return {'result': {'id': 'd', 'url': 'u'}}
            return {'result': {}}
        def design(version, title):
            out = Path(tempfile.mkdtemp())
            self.addCleanup(shutil.rmtree, out, ignore_errors=True)
            (out / 'public').mkdir()
            (out / 'public' / 'index.html').write_text(version)
            (out / 'public' / 'viewer-data.json').write_text(json.dumps({'title': title}))
            return out
        cfg = {'account_id': 'a', 'project': 'p', 'url': 'https://x.pages.dev/'}
        self.deploy.deploy(design('A1', 'Bracket'), TOKEN, cfg, call=call, slug='bracket-111111', sites=sites)
        self.deploy.deploy(design('B1', 'Plate'), TOKEN, cfg, call=call, slug='plate-222222', sites=sites)
        self.deploy.deploy(design('A2', 'Bracket'), TOKEN, cfg, call=call, slug='bracket-111111', sites=sites)
        last = manifests[-1]
        self.assertIn('/d/plate-222222/index.html', last)
        self.assertIn('/d/bracket-111111/index.html', last)
        self.assertEqual(last['/d/plate-222222/index.html'], manifests[1]['/d/plate-222222/index.html'], 'the other design is unchanged')
        self.assertNotEqual(last['/d/bracket-111111/index.html'], manifests[0]['/d/bracket-111111/index.html'])
        self.assertEqual((sites / 'bracket-111111' / 'index.html').read_text(), 'A2')
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        self.deploy.compose(sites, root)
        listing = (root / 'index.html').read_text()
        self.assertIn('d/plate-222222/', listing)
        self.assertIn('d/bracket-111111/', listing)

    def test_slugs_are_stable_and_path_safe(self):
        slug = self.deploy.slugify('Mounting Plate / v2 <b>', 'ABC-123-def')
        self.assertEqual(slug, 'mounting-plate-v2-b-abc123')
        self.assertEqual(slug, self.deploy.slugify('Mounting Plate / v2 <b>', 'ABC-123-def'))
        self.assertRegex(self.deploy.slugify('###', 'x'), r'^design-x$')

    def test_http_failures_become_plain_messages(self):
        import urllib.error
        def opener(code):
            def fail(req, timeout=None):
                raise urllib.error.HTTPError(req.full_url, code, 'x', {}, None)
            return fail
        with self.assertRaisesRegex(self.deploy.ShareError, 'did not accept the token'):
            self.deploy.request('GET', '/x', TOKEN, urlopen=opener(403))
        with self.assertRaisesRegex(self.deploy.ShareError, 'Could not reach Cloudflare'):
            self.deploy.request('GET', '/x', TOKEN, urlopen=lambda *a, **k: (_ for _ in ()).throw(OSError()))


class MemoryVault:
    """In-memory stand-in for the encrypted credentials vault. Tests never open Keychain or DPAPI."""
    def __init__(self, data=None):
        self.data = dict(data or {})

    def load(self):
        return dict(self.data)

    def save(self, value):
        self.data = dict(value)


class CloudStorageSettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})
        self.publish, self.deploy = cad_share.tools()
        self.vault = MemoryVault()
        self.server.share_vault = self.vault
        self.env = patch.dict(os.environ, {}, clear=False)
        self.env.start()
        os.environ.pop(self.deploy.ENV_TOKEN, None)
        self.platform = patch.object(self.deploy.sys, 'platform', 'linux')
        self.platform.start()

    def tearDown(self):
        self.platform.stop()
        self.env.stop()
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def document(self, docs=True):
        doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})
        folder = self.server.project_for(doc['id']).folder
        if docs:
            shutil.rmtree(folder)
            shutil.copytree(SAMPLE, folder, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
        return doc['id']

    def test_save_load_clear_never_returns_the_token(self):
        fake = 'vault-cf-token-fake'
        missing = self.client.get('/v1/settings/cloud-storage')
        self.assertEqual(missing.status_code, 200)
        self.assertEqual(missing.json()['cloudflare'], {'saved': False, 'ready': False, 'source': None})
        self.assertNotIn(fake, missing.text)

        empty = self.client.put('/v1/settings/cloud-storage', json={'token': '   '})
        self.assertEqual(empty.status_code, 422)
        self.assertNotIn(fake, empty.text)

        saved = self.client.put('/v1/settings/cloud-storage', json={'token': f' {fake} '})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['cloudflare'], {'saved': True, 'ready': True, 'source': 'settings'})
        self.assertNotIn(fake, saved.text)
        self.assertNotIn(fake, ' '.join(map(str, saved.headers.values())))
        self.assertTrue(self.vault.load().get(cad_share.TOKEN_FIELD))

        again = self.client.get('/v1/settings/cloud-storage')
        self.assertEqual(again.json()['cloudflare'], {'saved': True, 'ready': True, 'source': 'settings'})
        self.assertNotIn(fake, again.text)

        os.environ[self.deploy.ENV_TOKEN] = 'env-cf-token-fake'
        both = self.client.get('/v1/settings/cloud-storage')
        self.assertEqual(both.json()['cloudflare']['source'], 'settings')
        self.assertNotIn(fake, both.text)
        self.assertNotIn('env-cf-token-fake', both.text)

        cleared = self.client.delete('/v1/settings/cloud-storage')
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(cleared.json()['cloudflare'], {'saved': False, 'ready': True, 'source': 'environment'})
        self.assertNotIn(fake, cleared.text)
        self.assertNotIn('env-cf-token-fake', cleared.text)
        self.assertFalse(self.vault.load().get(cad_share.TOKEN_FIELD))

    def test_settings_are_not_required_when_the_environment_already_has_a_token(self):
        os.environ[self.deploy.ENV_TOKEN] = 'env-cf-token-fake'
        status = self.client.get('/v1/settings/cloud-storage').json()['cloudflare']
        self.assertEqual(status, {'saved': False, 'ready': True, 'source': 'environment'})
        identifier = self.document()
        info = self.client.get(f'/v1/documents/{identifier}/share')
        self.assertTrue(info.json()['credential'])
        self.assertIsNone(info.json()['setup'])
        self.assertNotIn('env-cf-token-fake', info.text)

    def test_a_vault_token_marks_share_as_ready_without_environment_or_keychain(self):
        fake = 'vault-cf-token-fake'
        self.vault.save({cad_share.TOKEN_FIELD: fake})
        identifier = self.document()
        info = self.client.get(f'/v1/documents/{identifier}/share')
        self.assertTrue(info.json()['credential'])
        self.assertIsNone(info.json()['setup'])
        self.assertNotIn(fake, info.text)

    def test_lookup_order_is_vault_then_environment_then_keychain(self):
        deploy = self.deploy
        vault = MemoryVault()
        class Done:
            returncode, stdout = 0, 'keychain-token\n'
        def run(cmd, **kw):
            return Done
        vault.save({cad_share.TOKEN_FIELD: 'vault-token'})
        self.assertEqual(cad_share.cloudflare_status(vault, deploy, environ={deploy.ENV_TOKEN: 'env-token'}, platform='darwin', run=run),
                         {'saved': True, 'ready': True, 'source': 'settings'})
        vault.save({})
        self.assertEqual(cad_share.cloudflare_status(vault, deploy, environ={deploy.ENV_TOKEN: 'env-token'}, platform='darwin', run=run),
                         {'saved': False, 'ready': True, 'source': 'environment'})
        self.assertEqual(cad_share.cloudflare_status(vault, deploy, environ={}, platform='darwin', run=run),
                         {'saved': False, 'ready': True, 'source': 'keychain'})
        self.assertEqual(cad_share.cloudflare_status(vault, deploy, environ={}, platform='linux', run=run),
                         {'saved': False, 'ready': False, 'source': None})



class ShareAddressTests(unittest.TestCase):
    """The domain and path chosen for a share: cadsi.studio only, recorded, never bound or sent to Cloudflare."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})
        self.publish, self.deploy = cad_share.tools()
        self.doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})['id']
        self.probe = patch.object(cad_share, 'PROBE', lambda url: 'login')
        self.probe.start()

    def tearDown(self):
        self.probe.stop()
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def put(self, **body):
        return self.client.put(f'/v1/documents/{self.doc}/share/address', json=body)

    def test_only_cadsi_studio_is_offered_and_nothing_asks_cloudflare(self):
        self.assertEqual(cad_share.SHARE_DOMAINS, ('cadsi.studio',))
        with patch.object(self.deploy, 'request') as sent, patch('urllib.request.urlopen') as net:
            state = self.client.get(f'/v1/documents/{self.doc}/share').json()
            for other in ('family-site.example.test', 'side-project.example.test', 'side-project-2.example.test', 'side-project-3.example.test', 'side-project-4.example.test', 'personal.example.test', 'steve-share.pages.dev', 'www.cadsi.studio', 'dl.cadsi.studio', 'cadsi.studio.evil.com'):
                reply = self.put(domain=other, path='d/plate')
                self.assertEqual(reply.status_code, 422, other)
                self.assertIn('Only cadsi.studio', reply.json()['detail'])
            self.assertEqual(self.put(domain='cadsi.studio', path='d/plate').status_code, 200)
        sent.assert_not_called()
        net.assert_not_called()
        self.assertEqual(state['domains'], ['cadsi.studio'])

    def test_the_default_address_is_cadsi_studio_with_the_designs_own_path_and_is_not_live(self):
        address = self.client.get(f'/v1/documents/{self.doc}/share').json()['address']
        self.assertEqual(address['domain'], 'cadsi.studio')
        self.assertTrue(address['path'].startswith('d/plate-'))
        self.assertEqual(address['url'], f"https://cadsi.studio/{address['path']}/")
        self.assertFalse(address['chosen'])
        self.assertFalse(address['live'])

    def test_a_chosen_path_is_normalised_saved_and_still_not_live(self):
        reply = self.put(domain='CadSI.Studio', path=' /Team/My-Plate/ ')
        self.assertEqual(reply.status_code, 200)
        address = reply.json()['address']
        self.assertEqual((address['domain'], address['path'], address['chosen'], address['live']), ('cadsi.studio', 'team/my-plate', True, False))
        again = self.client.get(f'/v1/documents/{self.doc}/share').json()['address']
        self.assertEqual(again['url'], 'https://cadsi.studio/team/my-plate/')
        # the publish link is untouched: still the Pages site
        self.assertTrue(self.client.get(f'/v1/documents/{self.doc}/share').json()['link'].startswith(self.deploy.config()['url']))

    def test_bad_paths_are_refused_in_words(self):
        for bad in ('', '   ', 'a b', 'a.b', 'a//b', '../x', '-a', 'a/b/c/d/e', 'x' * 81, 'api', 'api/x', 'login', 'cdn-cgi/trace', 'dl/x', 'www'):
            reply = self.put(domain='cadsi.studio', path=bad)
            self.assertEqual(reply.status_code, 422, bad)
            self.assertTrue(reply.json()['detail'])

    def test_choosing_an_address_publishes_nothing_and_binds_nothing(self):
        with patch.object(self.deploy, 'deploy') as sent, patch.object(self.deploy, 'request') as api:
            self.assertEqual(self.put(domain='cadsi.studio', path='d/plate').status_code, 200)
        sent.assert_not_called()
        api.assert_not_called()
        source = Path(cad_share.__file__).read_text(encoding='utf-8')
        for word in ('/zones', 'custom_domain', 'dns_records', 'workers/', 'accounts/'):
            self.assertNotIn(f"'{word}", source)

    def test_a_publish_that_is_refused_is_still_refused_with_an_address_chosen(self):
        os.environ[self.deploy.ENV_TOKEN] = TOKEN
        self.addCleanup(os.environ.pop, self.deploy.ENV_TOKEN, None)
        self.put(domain='cadsi.studio', path='d/plate')
        with patch.object(self.deploy, 'deploy') as sent:
            reply = self.client.post(f'/v1/documents/{self.doc}/share/publish', json={'level': 'internal'})
        self.assertEqual(reply.status_code, 422)   # no docs folder here: refused before anything is sent. The classification gate itself is in publish.py, untouched.
        sent.assert_not_called()


if __name__ == '__main__':
    unittest.main()


class SignInProbeTests(unittest.TestCase):
    """The unauthenticated check, against a real local HTTP server: no redirect is followed, nothing is signed in."""

    @classmethod
    def setUpClass(cls):
        import http.server, threading
        routes = {'/open': (200, None), '/access': (302, 'https://team.cloudflareaccess.com/cdn-cgi/access/login/site?x=1'),
                  '/elsewhere': (302, 'https://example.com/welcome'), '/denied': (401, None), '/forbidden': (403, None),
                  '/gone': (404, None), '/broken': (500, None)}
        cls.hits = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                cls.hits.append((self.path, self.headers.get('Cookie'), self.headers.get('Authorization')))
                code, location = routes.get(self.path, (404, None))
                self.send_response(code)
                if location:
                    self.send_header('Location', location)
                self.end_headers()

            def log_message(self, *args):
                pass
        cls.httpd = http.server.HTTPServer(('127.0.0.1', 0), Handler)
        cls.base = f'http://127.0.0.1:{cls.httpd.server_port}'
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def test_each_answer_is_read_the_safe_way(self):
        expect = {'/open': 'open', '/access': 'login', '/denied': 'login', '/forbidden': 'login', '/gone': 'missing',
                  '/elsewhere': 'unknown', '/broken': 'unknown'}
        for path, want in expect.items():
            self.assertEqual(cad_share.probe(self.base + path, timeout=5), want, path)
        self.assertEqual(cad_share.probe('http://127.0.0.1:9/', timeout=2), 'unknown')
        # no redirect followed (example.com never asked), and no credential ever sent
        self.assertTrue(all(cookie is None and auth is None for _, cookie, auth in self.hits))

    def test_status_and_level_rules_only_fail_safe(self):
        def status(front, own):
            with patch.object(cad_share, 'PROBE', lambda url: front if url == 'S' else own):
                return cad_share.sign_in_status('S', 'P')
        self.assertEqual(status('login', 'login'), 'required')
        self.assertEqual(status('open', 'open'), 'none')
        self.assertEqual(status('open', 'missing'), 'none')
        for front, own in (('login', 'open'), ('open', 'login'), ('login', 'missing'), ('unknown', 'login'), ('open', 'unknown'), ('missing', 'missing')):
            self.assertEqual(status(front, own), 'unknown', (front, own))
        ok = lambda level, s: cad_share.level_check(level, s, 'https://steve-share.pages.dev/')['ok']
        self.assertEqual((ok('internal', 'required'), ok('internal', 'none'), ok('internal', 'unknown')), (True, False, False))
        self.assertEqual((ok('public', 'none'), ok('public', 'required'), ok('public', 'unknown')), (True, False, False))


class ShareLevelTests(unittest.TestCase):
    """Share asks for Internal or Public; each is checked against the live share address before anything is sent."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(Path(self.temp.name) / 'data')
        self.client = TestClient(self.server.app, headers={'X-Steve-Session': self.server.token})
        self.publish, self.deploy = cad_share.tools()
        self.env = patch.dict(os.environ, {self.deploy.ENV_TOKEN: TOKEN})
        self.env.start()
        self.answer = 'login'
        self.probe = patch.object(cad_share, 'PROBE', lambda url: self.answer)
        self.probe.start()
        self.doc = self.server.create_document({'name': 'Plate', 'kind': 'part', 'code': CODE, 'files': {}, 'links': {}})['id']
        (self.server.project_for(self.doc).folder / 'docs').mkdir(exist_ok=True)
        self.sent = []

        def fake_publish(project, out, **kw):
            self.sent.append(('publish', kw.get('destination'), kw.get('profile')))
            Path(out, 'public').mkdir(parents=True)
            return {'snapshot': 's', 'revision': 'r'}

        def fake_deploy(out, token, **kw):
            self.sent.append(('deploy',))
            return {'id': 'dep', 'url': self.deploy.design_url(self.deploy.config(), kw['slug'])}
        self.patches = [patch.object(self.publish, 'publish', fake_publish), patch.object(self.deploy, 'deploy', fake_deploy)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        self.probe.stop()
        self.env.stop()
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def klass(self):
        return self.client.get(f'/v1/documents/{self.doc}/classification').json()

    def set_class(self, level):
        from steve_desktop.doc_class import write_class
        write_class(self.server.project_for(self.doc).folder / 'project.steve', level)

    def share(self, level=None):
        return self.client.post(f'/v1/documents/{self.doc}/share/publish', json={} if level is None else {'level': level})

    def test_no_level_or_confidential_is_never_shared(self):
        for body in (None, 'confidential', 'pending', 'secret'):
            reply = self.share(body)
            self.assertEqual(reply.status_code, 422, body)
            self.assertIn('Internal or Public', reply.json()['detail'])
        self.assertEqual(self.sent, [])
        self.assertTrue(self.klass()['pending'])   # a new model is still unclassified, so still closed

    def test_internal_goes_only_behind_a_sign_in_and_is_published_privately(self):
        self.answer = 'open'
        reply = self.share('internal')
        self.assertEqual(reply.status_code, 409)
        self.assertIn('opens without signing in', reply.json()['detail'])
        self.assertEqual(self.sent, [])
        self.assertTrue(self.klass()['pending'])   # refused: the class is not changed either
        self.answer = 'login'
        reply = self.share('internal')
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(self.sent, [('publish', 'private', 'access-site'), ('deploy',)])
        self.assertEqual(reply.json()['last']['level'], 'internal')
        self.assertEqual(self.klass()['classification'], 'internal')   # Share was the person's choice of class

    def test_public_needs_an_address_with_no_sign_in(self):
        self.set_class('public')
        reply = self.share('public')
        self.assertEqual(reply.status_code, 409)
        self.assertIn('can’t hold a Public share', reply.json()['detail'])
        self.assertEqual(self.sent, [])
        self.answer = 'open'
        self.assertEqual(self.share('public').status_code, 200)
        self.assertEqual(self.sent[0], ('publish', 'public', None))

    def test_a_check_that_cannot_answer_blocks_both(self):
        self.answer = 'unknown'
        for level in ('internal', 'public'):
            reply = self.share(level)
            self.assertEqual(reply.status_code, 409)
            self.assertIn('couldn’t check', reply.json()['detail'])
        self.assertEqual(self.sent, [])

    def test_share_state_says_what_each_level_would_do(self):
        state = self.client.get(f'/v1/documents/{self.doc}/share').json()
        self.assertEqual(state['destination']['sign_in'], 'required')
        self.assertTrue(state['destination']['site'].startswith(self.deploy.config()['url']))
        self.assertNotIn('cadsi.studio', state['destination']['url'])   # the recorded address is not the live one
        self.assertTrue(state['levels']['internal']['ok'])
        self.assertFalse(state['levels']['public']['ok'])
        self.assertTrue(state['classification']['pending'])

    def change(self, level):
        return self.client.put(f'/v1/documents/{self.doc}/classification', json={'classification': level})

    def test_class_change_between_internal_and_public_checks_the_share_address(self):
        self.set_class('internal')
        self.answer = 'login'
        reply = self.change('public')
        self.assertEqual(reply.status_code, 409)
        self.assertIn('stays Internal', reply.json()['detail'])
        self.assertEqual(self.klass()['classification'], 'internal')
        self.answer = 'open'
        self.assertEqual(self.change('public').status_code, 200)
        # Public → Internal: refused while the share address opens without a sign-in, allowed once it asks for one
        reply = self.change('internal')
        self.assertEqual(reply.status_code, 409)
        self.assertIn('stays Public', reply.json()['detail'])
        self.answer = 'unknown'
        self.assertEqual(self.change('internal').status_code, 409)
        self.answer = 'login'
        self.assertEqual(self.change('internal').status_code, 200)
        self.assertEqual(self.klass()['classification'], 'internal')

    def test_other_class_changes_are_not_held_up_by_the_check(self):
        self.answer = 'unknown'
        for level in ('confidential', 'internal', 'confidential', 'public', 'confidential'):
            self.assertEqual(self.change(level).status_code, 200, level)
        self.assertEqual(self.sent, [])
