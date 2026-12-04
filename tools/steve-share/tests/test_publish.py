import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHARE = HERE.parent
sys.path.insert(0, str(SHARE))
sys.path.insert(0, str(SHARE.parent / 'steve-docs' / 'tests'))

import publish  # noqa: E402
from helpers import REDACTED_STRINGS, SAMPLE, copy_sample, copy_public_sample, set_class  # noqa: E402


BUILT = (SAMPLE / 'revisions' / 'afef1684f074' / 'preview.glb').is_file()   # kernel outputs are not committed (see steve-docs/sample/.gitignore)


@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class PublishTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.project = copy_public_sample(cls.tmp)
        cls.out = Path(cls.tmp) / 'share'
        cls.info = publish.publish(cls.project, cls.out, name='Docs sample plate', snapshot='rev2-test')
        cls.public = cls.out / 'public'
        cls.data = json.loads((cls.public / 'viewer-data.json').read_text())

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_folder_is_self_contained(self):
        for name in ('index.html', 'viewer.js', 'viewer.css', 'model.glb', 'model.step', 'viewer-data.json', 'docs/index.html', 'docs/feat-holes.html', '_headers'):
            self.assertTrue((self.public / name).is_file(), name)
        self.assertFalse((self.out / 'functions').exists())   # no comments API, no database binding
        for gone in ('schema.sql', 'wrangler.toml'):
            self.assertFalse((self.out / gone).exists(), gone)
        self.assertTrue((self.public / 'model.step').read_text().startswith('ISO-10303-21'))
        self.assertEqual((self.public / 'model.glb').read_bytes()[:4], b'glTF')
        html = (self.public / 'index.html').read_text()
        self.assertNotIn('__TITLE__', html)
        for text in (html, (self.public / 'viewer.js').read_text()):   # no external hosts: everything is served from the share itself
            self.assertNotRegex(text.replace('http://www.w3.org', '').replace('https://threejs.org', ''), r'src=["\']https?://')

    def test_every_face_has_the_docs_node_that_explains_it(self):
        faces = self.data['faces']
        self.assertEqual(len(faces), 14)
        by_ref = {f['ref']: f['node'] for f in faces}
        for i in range(4):
            self.assertEqual(by_ref[f'holes.wall({i})'], 'feat-holes')
        self.assertEqual(by_ref['plate.top'], 'comp-plate')
        self.assertTrue(all(f['node'] for f in faces))

    def test_viewer_data_carries_what_the_feature_set_needs(self):
        self.assertEqual({f['bodies'][0] for f in self.data['faces']}, {'plate'})
        self.assertIn('feature:holes', self.data['nodes']['feat-holes']['anchors'])
        html = (self.public / 'index.html').read_text()
        for control in ('id="views"', 'id="spin"', 'id="xray"', 'id="light"', 'id="shot"', 'id="link"', 'id="section-body"', 'id="tree"'):
            self.assertIn(control, html)

    def test_hole_note_and_measure_data_ride_along(self):
        holes = self.data['nodes']['feat-holes']
        self.assertIn('threadlocker', holes['note'].lower())
        circles = [e for e in self.data['edges'] if e['type'] == 'circle' and e['radius'] == 3]
        self.assertEqual(len(circles), 8)   # a rim at the top and the bottom of each of four holes

    def test_redacted_nodes_never_leave(self):
        self.assertNotIn('internal-cost-basis', self.data['nodes'])
        for path in self.out.rglob('*'):
            if path.is_file() and path.suffix in ('.html', '.json', '.js', '.css', '.step', '.sql', '.toml'):
                text = path.read_text(errors='ignore')
                for secret in REDACTED_STRINGS:
                    self.assertNotIn(secret, text, f'{secret} in {path.name}')

    def test_forbidden_strings_gate_blocks_publish(self):
        import os
        os.environ[publish.LEAK_STRINGS_ENV] = 'Mounting holes'
        try:
            with self.assertRaises(publish.DocsError):
                publish.publish(self.project, Path(self.tmp) / 'blocked', snapshot='x')
        finally:
            del os.environ[publish.LEAK_STRINGS_ENV]
        self.assertFalse((Path(self.tmp) / 'blocked').exists())

    def test_snapshot_ids_carry_the_design_slug(self):
        info = publish.publish(self.project, Path(self.tmp) / 'slugged', slug='plate-abc123')
        self.assertRegex(info['snapshot'], r'^plate-abc123-afef1684f074-\d{8}-\d{4}$')

    def test_bad_snapshot_id_is_refused(self):
        with self.assertRaises(publish.DocsError):
            publish.publish(self.project, Path(self.tmp) / 'bad', snapshot='a b/../c')

    def test_viewer_has_no_comment_ui_and_calls_no_api(self):
        html = (self.public / 'index.html').read_text().lower()
        for text in ('comment', 'id="me"'):
            self.assertNotIn(text, html)
        self.assertNotIn(b'/api/', (self.public / 'viewer.js').read_bytes())



def hexes(css):
    import re
    return [tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) for h in re.findall(r'#([0-9a-fA-F]{6})\b', css)]




class DocsSameTabTests(unittest.TestCase):
    """Docs in the published viewer stay in the same tab, as they do in the app."""

    def test_docs_links_do_not_open_a_new_window(self):
        html = (SHARE / 'viewer' / 'index.html').read_text()
        src = (SHARE / 'viewer' / 'src' / 'main.js').read_text()
        bundled = (SHARE / 'viewer' / 'viewer.js').read_text()
        # The top-bar Docs button is gone; docs stay in the left browser and inspector.
        self.assertNotIn('>Docs</a>', html)
        self.assertNotIn('href="docs/index.html"', html)
        self.assertIn('id="docs-tree"', html)
        self.assertIn('id="docs-list"', html)
        self.assertIn("textContent: 'Open full page'", src)
        self.assertIn('docs/${encodeURIComponent(id)}.html', src)
        # STEP is still a real download of model.step, labelled like the app's Export.
        step = re.search(r'<a\b[^>]*\bid="step"[^>]*>', html)
        self.assertIsNotNone(step, 'the STEP download control is missing')
        self.assertIn('href="model.step"', step.group(0))
        self.assertIn('download', step.group(0))
        self.assertIn('>STEP</span></a>', html)
        # Full Screen sits in the top bar immediately left of STEP, like the app; the 3D toolbar no longer has #full.
        topbar = re.search(r'<header class="topbar">.*?</header>', html, re.S)
        self.assertIsNotNone(topbar, 'the top bar is missing')
        topbar = topbar.group(0)
        self.assertIn('id="full"', topbar)
        self.assertIn('class="icon-btn"', topbar)
        self.assertIn('class="icon-expand"', topbar)
        self.assertIn('class="icon-restore"', topbar)
        self.assertIn('d="M15 3h6v6"', topbar)       # lucide Maximize2
        self.assertIn('d="M20 10h-6V4"', topbar)     # lucide Minimize2
        css = (SHARE / 'viewer' / 'viewer.css').read_text()
        self.assertIn('button.icon-btn[data-full] .icon-expand', css)
        self.assertIn('button.icon-btn:not([data-full]) .icon-restore', css)
        self.assertLess(topbar.find('id="full"'), topbar.find('id="step"'), 'Full Screen should sit immediately left of STEP')
        toolbar = re.search(r'<div id="toolbar"[^>]*>.*?</div>', html, re.S)
        self.assertIsNotNone(toolbar, 'the 3D toolbar is missing')
        self.assertNotIn('id="full"', toolbar.group(0))
        self.assertNotIn('title="Full screen">', toolbar.group(0))
        self.assertIn('installFullscreen', src)
        for text in (src, bundled):
            self.assertIn('fullscreenEnabled', text)
            self.assertIn('fullscreenchange', text)
            self.assertIn('Exit full screen', text)
        # Headless browsers often cannot enter real fullscreen; these tests only check markup and wiring.
        for text in (html, src, bundled):
            self.assertNotIn('_blank', text)
            self.assertNotIn('window.open', text)


class SectionCutLookTests(unittest.TestCase):
    """The published section cut matches the app: plane outline, arrow, and a hatched solid cap, not an empty interior."""

    def test_viewer_draws_the_apps_section_visuals(self):
        src = (SHARE / 'viewer' / 'src' / 'main.js').read_text()
        bundled = (SHARE / 'viewer' / 'viewer.js').read_text()
        for text in (src, bundled):
            self.assertIn('localClippingEnabled', text)
            self.assertIn('uHatch', text)
            self.assertIn('#e0782a', text)
            self.assertIn('#8fdcc0', text)
            self.assertIn('#7a3510', text)
            self.assertIn('fract(coord)', text)  # hatch is a pattern, not color alone
        self.assertIn('NotEqualStencilFunc', src)
        self.assertIn('IncrementWrapStencilOp', src)
        self.assertIn('ConeGeometry', src)
        self.assertIn('CylinderGeometry', src)
        self.assertIn('function renderScene', src)
        self.assertIn('renderer.clippingPlanes = []', src)
        # Y Flip is swapped like the app: unchecked keeps +Y (the back) so the cap faces a Front or isometric viewer.
        self.assertIn('planes: [{ on: false, flip: false, v: 0 }, { on: false, flip: false, v: 0 }, { on: false, flip: false, v: 0 }]', src)
        self.assertIn('function keepsPositive(i, flip)', src)
        self.assertIn('i === 1 ? !flip : flip', src)
        self.assertIn('n[i] = keepsPositive(i, p.flip) ? 1 : -1;', src)

    def test_viewer_drags_the_plane_and_arrow_like_the_slider(self):
        """Dragging the section plane or its arrow sets the same slider the Position control uses; no second handle."""
        src = (SHARE / 'viewer' / 'src' / 'main.js').read_text()
        bundled = (SHARE / 'viewer' / 'viewer.js').read_text()
        self.assertIn("from './sectionDrag.js'", src)
        self.assertIn('function sectionAt(event)', src)
        self.assertIn("sl.dispatchEvent(new Event('input'))", src)   # the drag goes through the slider's own handler
        self.assertIn('controls.enabled = false', src)               # a press on the plane or arrow never orbits
        self.assertIn('stopImmediatePropagation', src)
        self.assertIn('keepsPositive(i, p.flip) ? -1 : 1', src)      # the grab line follows the arrow, STE-14's Y meaning
        self.assertEqual(src.count('new THREE.ConeGeometry'), 1)     # still one arrow, not a second handle
        self.assertIn('arrowTip', src)
        for needle in ('stopImmediatePropagation', 'grabbing', 'releasePointerCapture'):
            self.assertIn(needle, bundled)   # the committed bundle was rebuilt with the drag


class ToolbarAndNavigationTests(unittest.TestCase):
    """The published toolbar and navigation follow the app's, and stay review only (no modeling tools)."""

    def test_toolbar_is_the_apps_nav_bar_order_and_has_no_edit_tools(self):
        html = (SHARE / 'viewer' / 'index.html').read_text()
        bar = html[html.index('id="toolbar"'):html.index('</div>', html.index('id="toolbar"'))]
        order = [bar.index(m) for m in ('id="fit"', 'id="views"', 'id="xray"', 'data-tool="select"', 'data-tool="distance"', 'id="shot"')]
        self.assertEqual(order, sorted(order), 'Fit all, Standard views, display, measure, then capture, as in the app')
        self.assertIn('>Fit all<', bar)
        for edit in ('Sketch', 'Extrude', 'Revolve', 'Sweep', 'Loft', 'Boundary fill', 'Primitive', 'ribbon'):
            self.assertNotIn(edit, html)
        css = (SHARE / 'viewer' / 'viewer.css').read_text()
        rule = css[css.index('#toolbar {'):css.index('}', css.index('#toolbar {'))]
        for part in ('bottom:16px', 'left:50%', 'translate:-50% 0'):
            self.assertIn(part, rule)   # floats at the bottom centre like the app's nav bar

    def test_the_top_bar_keeps_full_screen_left_of_step_and_has_no_docs_button(self):
        html = (SHARE / 'viewer' / 'index.html').read_text()
        self.assertLess(html.index('id="full"'), html.index('id="step"'))
        self.assertNotIn('id="docs"', html)

    def test_every_published_docs_page_can_go_back_to_the_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            docs = Path(tmp)
            page = '<html><body><header class="top"><span class="brand">Plate</span></header><main>x</main></body></html>'
            (docs / 'a.html').write_text(page)
            (docs / 'b.html').write_text(page)
            (docs / 'style.css').write_text('body{margin:0}')
            publish.add_back_to_model(docs)
            publish.add_back_to_model(docs)   # twice changes nothing more
            for name in ('a.html', 'b.html'):
                text = (docs / name).read_text()
                self.assertEqual(text.count('class="back"'), 1)
                self.assertIn('href="../index.html"', text)
                self.assertIn('Back to model', text)
                self.assertLess(text.index('class="back"'), text.index('class="brand"'))
            css = (docs / 'style.css').read_text()
            self.assertEqual(css.count('a.back{color'), 1)
            self.assertIn('html.embed header.top a.back{display:none}', css)   # the app's embedded docs keep their own Back to model

    def test_the_apps_own_docs_pages_get_no_viewer_link(self):
        src = (SHARE.parent / 'steve-docs' / 'steve_docs' / 'render.py').read_text()
        self.assertNotIn('Back to model', src)   # only a publish adds it: a page opened outside a share has no viewer to go back to


    def test_side_panels_have_the_apps_hide_and_collapse_actions(self):
        """Hide panel on both asides, Collapse all on the browser tree; a slim rail brings a hidden panel back. No modeling tools."""
        html = (SHARE / 'viewer' / 'index.html').read_text()
        src = (SHARE / 'viewer' / 'src' / 'main.js').read_text()
        css = (SHARE / 'viewer' / 'viewer.css').read_text()
        self.assertIn('id="tree-collapse"', html)
        self.assertIn('aria-label="Collapse all"', html)
        self.assertIn('id="browser-hide"', html)
        self.assertIn('id="inspector-hide"', html)
        self.assertIn('aria-label="Hide browser panel"', html)
        self.assertIn('aria-label="Hide inspector panel"', html)
        self.assertIn('id="browser-rail"', html)
        self.assertIn('id="inspector-rail"', html)
        self.assertIn("function collapseAll()", src)
        self.assertIn("function showPanel(id, on)", src)
        self.assertIn("state.collapsed.has(g.name)", src)
        self.assertIn('.panel-rail', css)
        for edit in ('Sketch', 'Extrude', 'Revolve'):
            self.assertNotIn(edit, html)


@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class AppLookTests(unittest.TestCase):
    """The published viewer and docs wear the app's look and are review only."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.project = copy_public_sample(cls.tmp)
        cls.out = Path(cls.tmp) / 'share'
        publish.publish(cls.project, cls.out, name='Docs sample plate', snapshot='look-test', destination='private', profile='access-site')
        cls.public = cls.out / 'public'

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_layout_is_the_apps_and_it_says_review_only(self):
        html = (self.public / 'index.html').read_text()
        for marker in ('class="topbar"', 'id="browser"', 'id="inspector"', 'class="status"', 'Review only', 'id="docs-list"'):
            self.assertIn(marker, html)
        css = (self.public / 'viewer.css').read_text()
        for token in ('--bg-1:#121518', '--vp-top:#2a3136', 'Inter Variable', '--topbar-h:40px'):
            self.assertIn(token, css)
        self.assertTrue((self.public / 'fonts' / 'inter-latin.woff2').is_file())
        self.assertIn('Review only', (self.public / 'docs' / 'index.html').read_text() + (self.public / 'docs' / 'docs-sample-plate.html').read_text())

    def test_nothing_in_it_edits_or_chats(self):
        html = (self.public / 'index.html').read_text().lower()
        for text in ('<textarea', 'file &gt; new', 'classif', 'grok', 'contenteditable', 'method="post"'):
            self.assertNotIn(text, html)
        self.assertNotIn(b'fetch(\'/', (self.public / 'viewer.js').read_bytes().replace(b'"', b"'"))

    def test_the_chosen_profile_is_shown_and_hidden_nodes_stay_hidden(self):
        data = json.loads((self.public / 'viewer-data.json').read_text())
        self.assertEqual((data['profile'], data['profile_label']), ('access-site', 'Internal'))
        self.assertEqual(sorted(data['nodes']), sorted(p.stem for p in (self.public / 'docs').glob('*.html') if p.stem != 'index'))

    def test_palette_never_separates_states_by_red_against_green(self):
        docs_css = (self.public / 'docs' / 'style.css').read_text()
        for css in ((self.public / 'viewer.css').read_text(), docs_css):
            for r, g, b in hexes(css):
                self.assertFalse(r > g + 90 and r > b + 90, f'red-dominant colour {(r, g, b)}')
                self.assertFalse(g > r + 60 and g > b + 60, f'green-dominant colour {(r, g, b)}')

    def test_docs_open_in_the_same_tab(self):
        html = (self.public / 'index.html').read_text()
        js = (self.public / 'viewer.js').read_text()
        docs = ''.join(p.read_text() for p in sorted((self.public / 'docs').glob('*.html')))
        self.assertNotIn('>Docs</a>', html)
        self.assertNotIn('href="docs/index.html"', html)
        self.assertIn('id="docs-tree"', html)
        self.assertIn('id="docs-list"', html)
        step = re.search(r'<a\b[^>]*\bid="step"[^>]*>', html)
        self.assertIsNotNone(step, 'the STEP download control is missing')
        self.assertIn('href="model.step"', step.group(0))
        self.assertIn('download', step.group(0))
        topbar = re.search(r'<header class="topbar">.*?</header>', html, re.S).group(0)
        self.assertIn('id="full"', topbar)
        self.assertLess(topbar.find('id="full"'), topbar.find('id="step"'))
        self.assertNotIn('id="full"', re.search(r'<div id="toolbar"[^>]*>.*?</div>', html, re.S).group(0))
        for text in (html, js, docs):
            self.assertNotIn('_blank', text)
            self.assertNotIn('window.open', text)



@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class PublishGateTests(unittest.TestCase):
    """The classification gate on the share path (steve_docs.policy)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.project = copy_public_sample(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def classified(self, levels):
        import test_policy as tp
        tp.classified(self.project, levels)

    def test_unclassified_docs_are_not_shared_and_nothing_is_written(self):
        (self.project / 'docs' / 'policy.yaml').unlink()
        with self.assertRaises(ValueError):    # DocsErrors, which cad_share turns into a plain 422
            publish.publish(self.project, self.tmp / 'out', snapshot='gate')
        self.assertFalse((self.tmp / 'out').exists())

    def test_public_destination_carries_public_nodes_only(self):
        self.classified({'study-hole-size': 'internal'})
        info = publish.publish(self.project, self.tmp / 'out', snapshot='gate')
        self.assertNotIn('study-hole-size', info['nodes'])
        self.assertIn('comp-plate', info['nodes'])
        self.assertFalse((self.tmp / 'out' / 'public' / 'docs' / 'study-hole-size.html').exists())

    def test_private_destination_adds_internal_but_never_confidential(self):
        self.classified({'study-hole-size': 'internal'})
        info = publish.publish(self.project, self.tmp / 'priv', snapshot='gate', destination='private', profile='access-site')
        self.assertIn('study-hole-size', info['nodes'])
        self.classified({'study-hole-size': 'confidential'})
        info = publish.publish(self.project, self.tmp / 'priv2', snapshot='gate', destination='private', profile='access-site')
        self.assertNotIn('study-hole-size', info['nodes'])

    def test_grok_cannot_publish_publicly_and_a_private_destination_needs_a_profile(self):
        self.classified({})
        with self.assertRaises(publish.DocsError):
            publish.publish(self.project, self.tmp / 'g', snapshot='gate', actor='grok')
        with self.assertRaises(publish.DocsError):
            publish.publish(self.project, self.tmp / 'p', snapshot='gate', destination='private')
        self.assertFalse((self.tmp / 'g').exists() or (self.tmp / 'p').exists())

    def test_banned_literal_in_the_share_blocks_it_without_printing_it(self):
        self.classified({})
        banned = self.tmp / 'banned.txt'
        banned.write_text('Mounting holes\n', encoding='utf-8')
        (self.project / 'docs' / 'policy.yaml').write_text(
            f'default_classification: public\ncost_key_patterns: []\nbanned_literals_file: {banned}\n', encoding='utf-8')
        with self.assertRaises(publish.DocsError) as ctx:
            publish.publish(self.project, self.tmp / 'b', snapshot='gate')
        self.assertNotIn('Mounting holes', str(ctx.exception))


@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class ModelClassPublishTests(unittest.TestCase):
    """The model's own class (steve_desktop/doc_class.py) gates its STEP and GLB in a share."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.project = copy_sample(self.tmp)       # a model from before the gate: no class key, so confidential

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def set_class(self, level):
        from steve_desktop import doc_class
        doc_class.write_class(self.project / 'project.steve', level)

    def pending(self):
        import json
        path = self.project / 'project.steve'
        state = json.loads(path.read_text())
        state['classification'] = 'pending'
        path.write_text(json.dumps(state))

    def gone(self, name):
        self.assertFalse((self.tmp / name).exists(), 'no 3D output may be written for a refused model')

    def test_a_model_from_before_the_gate_is_in_no_share(self):
        for name, kwargs in (('pub', {}), ('priv', {'destination': 'private', 'profile': 'access-site'})):
            with self.assertRaises(publish.DocsError) as ctx:
                publish.publish(self.project, self.tmp / name, snapshot='cls', **kwargs)
            self.assertIn('has not been given a class', str(ctx.exception))
            self.gone(name)
        self.assertNotIn('classification', json.loads((self.project / 'project.steve').read_text()))

    def test_public_model_is_allowed_publicly_and_privately(self):
        self.set_class('public')
        publish.publish(self.project, self.tmp / 'a', snapshot='cls')
        publish.publish(self.project, self.tmp / 'b', snapshot='cls', destination='private', profile='access-site')
        self.assertTrue((self.tmp / 'a' / 'public' / 'model.step').is_file() and (self.tmp / 'b' / 'public' / 'model.glb').is_file())

    def test_internal_model_is_not_in_a_public_share_but_is_in_a_private_one(self):
        self.set_class('internal')
        with self.assertRaises(publish.DocsError) as ctx:
            publish.publish(self.project, self.tmp / 'pub', snapshot='cls')
        self.assertIn('internal', str(ctx.exception))
        self.gone('pub')
        publish.publish(self.project, self.tmp / 'priv', snapshot='cls', destination='private', profile='access-site')
        self.assertTrue((self.tmp / 'priv' / 'public' / 'model.step').is_file())

    def test_confidential_model_is_in_no_share_and_never_through_grok(self):
        self.set_class('confidential')
        for name, kwargs in (('pub', {}), ('priv', {'destination': 'private', 'profile': 'access-site'}),
                             ('grok', {'destination': 'private', 'profile': 'box-only', 'actor': 'grok'})):
            with self.assertRaises(publish.DocsError, msg=name):
                publish.publish(self.project, self.tmp / name, snapshot='cls', **kwargs)
            self.gone(name)

    def test_a_new_model_nobody_has_classified_is_in_no_share(self):
        self.pending()
        for name, kwargs in (('pub', {}), ('priv', {'destination': 'private', 'profile': 'access-site'})):
            with self.assertRaises(publish.DocsError) as ctx:
                publish.publish(self.project, self.tmp / name, snapshot='cls', **kwargs)
            self.assertIn('has not been given a class', str(ctx.exception))
            self.gone(name)

    def test_an_odd_class_value_is_closed(self):
        import json
        path = self.project / 'project.steve'
        state = json.loads(path.read_text())
        state['classification'] = 'Public'
        path.write_text(json.dumps(state))
        with self.assertRaises(publish.DocsError):
            publish.publish(self.project, self.tmp / 'odd', snapshot='cls')
        self.gone('odd')

if __name__ == '__main__':
    unittest.main()


class RebuildTests(unittest.TestCase):
    """A project revision without kernel outputs (an archive import, or a design only ever built in the app) is rebuilt
    by CADSI's kernel into a scratch folder; the project itself is never written."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.project = Path(self.tmp) / 'project'
        shutil.copytree(SAMPLE, self.project, ignore=shutil.ignore_patterns('preview.glb', 'topology.json', 'model.brep', 'studio-metadata.json', 'model.py', '__pycache__', '.cache'))
        set_class(self.project, 'public')
        self.rev = self.project / 'revisions' / 'afef1684f074'
        self.before = {p.relative_to(self.project).as_posix(): p.read_bytes() for p in self.project.rglob('*') if p.is_file()}

    def project_unchanged(self):
        now = {p.relative_to(self.project).as_posix(): p.read_bytes() for p in self.project.rglob('*') if p.is_file()}
        self.assertEqual(self.before, now)

    @unittest.skipUnless(BUILT, 'needs the built sample plate as the stand-in kernel output')
    def test_missing_outputs_are_generated_into_scratch_and_the_project_is_untouched(self):
        calls = []
        def kernel(args):
            calls.append(args)
            build = Path(args[1])
            self.assertEqual({p.name for p in build.iterdir()}, {'document.json'})   # only the document goes in
            for name in publish.NEEDED:
                shutil.copyfile(SAMPLE / 'revisions' / 'afef1684f074' / name, build / name)
        info = publish.publish(self.project, Path(self.tmp) / 'share', run=kernel)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], 'build')
        self.assertTrue((Path(self.tmp) / 'share' / 'public' / 'model.step').read_text().startswith('ISO-10303-21'))
        self.assertEqual(info['faces'], 14)
        self.project_unchanged()
        self.assertFalse(any('rebuild' in p.name for p in (Path(self.tmp) / 'share').rglob('*')), 'scratch must not ship')

    def test_present_outputs_are_not_rebuilt(self):
        if not BUILT:
            self.skipTest('needs the built sample plate')
        def never(args):
            raise AssertionError('kernel called although outputs exist')
        publish.publish(copy_public_sample(self.tmp), Path(self.tmp) / 'share2', run=never)

    def test_a_failed_rebuild_is_a_short_plain_message_without_paths(self):
        def broken(args):
            raise RuntimeError('boom at ' + str(self.project))
        with self.assertRaises(publish.DocsError) as caught:
            publish.publish(self.project, Path(self.tmp) / 'share3', run=broken)
        text = str(caught.exception)
        self.assertEqual(text, publish.REBUILD_FAILED)
        self.assertNotIn(self.tmp, text)
        self.assertFalse((Path(self.tmp) / 'share3').exists())
        self.project_unchanged()

    def test_a_rebuild_that_writes_nothing_is_the_same_plain_failure(self):
        with self.assertRaises(publish.DocsError) as caught:
            publish.publish(self.project, Path(self.tmp) / 'share4', run=lambda args: None)
        self.assertEqual(str(caught.exception), publish.REBUILD_FAILED)


@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class TreeSyncTests(unittest.TestCase):
    def test_publish_carries_the_docs_tree_for_its_profile_only(self):
        import json as _json
        import shutil as _sh
        import tempfile as _tf
        with _tf.TemporaryDirectory() as tmp:
            project = Path(tmp) / 'plate'
            _sh.copytree(SAMPLE, project)
            set_class(project, 'public')
            info = publish.publish(project, Path(tmp) / 'out', destination='public')
            tree = Path(tmp) / 'out' / 'public' / 'tree'
            manifest = _json.loads((tree / 'manifest.json').read_text())
            self.assertTrue(info['tree'])
            self.assertEqual(manifest['profile'], 'share-coworker')
            self.assertNotIn('internal-cost-basis', (tree / 'manifest.json').read_text())
            self.assertFalse((tree / 'nodes' / 'internal-cost-basis.md').exists())


@unittest.skipUnless(BUILT, 'the sample plate has no built kernel outputs; run tools/steve-docs/make_sample.py')
class EmbedMountTests(unittest.TestCase):
    """0030: a live viewer is mounted only in the share, only when its own class allows, and the static table always stays."""

    def setUp(self):
        from helpers import edit, node_path
        self.tmp = Path(tempfile.mkdtemp())
        self.project = copy_public_sample(self.tmp)
        (self.project / 'docs' / 'data' / 'illum.yaml').write_text('id: illum\nvalues:\n  cases:\n    A: {lux: 300}\n')
        edit(node_path(self.project, 'study-hole-size'), 'caption: Candidate diameters\n```\n',
             'caption: Candidate diameters\n```\n\n```steve-embed\ntype: illumination-view\ndataset: illum\ncase: A\nview: illumination-v1\n```\n')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def viewer(self, classification, extra=None):
        d = self.project / 'docs' / 'embeds' / 'illumination-v1'
        d.mkdir(parents=True)
        (d / 'embed.yaml').write_text(f'classification: {classification}\nentry: index.js\n')
        (d / 'index.js').write_text('export default function (el) { el.dataset.live = "yes"; }\n')
        (d / 'secret.txt').write_text('not an allowed type')
        for name in extra or ():
            (d / name).write_text('x')

    def test_mounted_when_the_class_allows_and_never_the_wrong_files(self):
        self.viewer('public')
        info = publish.publish(self.project, self.tmp / 'out', snapshot='e1')
        pub = self.tmp / 'out' / 'public'
        self.assertEqual(info['embeds'], ['illumination-v1'])
        self.assertTrue((pub / 'embeds' / 'illumination-v1' / 'index.js').is_file())
        self.assertFalse((pub / 'embeds' / 'illumination-v1' / 'secret.txt').exists())
        self.assertIn('embed-mount.js', (pub / 'docs' / 'study-hole-size.html').read_text())
        self.assertNotIn('embed-mount.js', (pub / 'docs' / 'comp-plate.html').read_text())
        self.assertIn('<table>', (pub / 'docs' / 'study-hole-size.html').read_text())

    def test_not_mounted_when_its_class_is_above_the_share(self):
        self.viewer('internal')
        info = publish.publish(self.project, self.tmp / 'out', snapshot='e2')      # public destination
        self.assertEqual(info['embeds'], [])
        self.assertFalse((self.tmp / 'out' / 'public' / 'embeds').exists())
        self.assertNotIn('embed-mount.js', (self.tmp / 'out' / 'public' / 'docs' / 'study-hole-size.html').read_text())
        private = publish.publish(self.project, self.tmp / 'out2', snapshot='e3', destination='private', profile='access-site')
        self.assertEqual(private['embeds'], ['illumination-v1'])

    def test_unclassified_or_missing_viewers_fail_closed_and_the_page_keeps_its_table(self):
        info = publish.publish(self.project, self.tmp / 'out', snapshot='e4')      # no viewer folder at all
        self.assertEqual(info['embeds'], [])
        self.viewer('confidential')
        self.assertEqual(publish.publish(self.project, self.tmp / 'out3', snapshot='e5', destination='private', profile='access-site')['embeds'], [])
        (self.project / 'docs' / 'embeds' / 'illumination-v1' / 'embed.yaml').write_text('classification: bogus\nentry: index.js\n')    # unknown class ranks confidential
        self.assertEqual(publish.publish(self.project, self.tmp / 'out4', snapshot='e6')['embeds'], [])
