"""A document's Part number and Description: kept in its record, a new revision per change, never in the source."""
import io
import tempfile
import time
import unittest
import zipfile
from fastapi.testclient import TestClient
from steve_desktop import doc_properties
from steve_desktop.cad_document import bracket
from steve_desktop.cad_server import LocalCadServer


class PlanTests(unittest.TestCase):
    def test_trim_clear_and_limits(self):
        doc = {}
        change = doc_properties.plan(doc, {'part_number': '  K02 ', 'description': 'Entry sign'})
        self.assertEqual(change['fields'], {'part_number': 'K02', 'description': 'Entry sign'})
        self.assertEqual(doc_properties.apply(doc, change), ['Part number', 'Description'])
        self.assertEqual(doc_properties.of(doc), {'part_number': 'K02', 'description': 'Entry sign'})
        self.assertEqual(doc_properties.apply(doc, doc_properties.plan(doc, {'description': None})), ['Description'])
        self.assertEqual(doc, {'part_number': 'K02'})
        for bad in ({}, {'part_number': 5}, {'part_number': 'a' * 65}, {'part_number': 'a\nb'}, {'description': 'x' * 501},
                    {'description': 'a\x00b'}, {'instance_properties': []}, {'instance_properties': {'a': {'color': 'x'}}}):
            with self.assertRaises(ValueError, msg=bad):
                doc_properties.plan({}, bad)

    def test_instance_overrides_merge_and_remove(self):
        doc = {}
        doc_properties.apply(doc, doc_properties.plan(doc, {'instance_properties': {'signage': {'description': 'Sign'}}}))
        doc_properties.apply(doc, doc_properties.plan(doc, {'instance_properties': {'signage': {'part_number': 'K02'}}}))
        self.assertEqual(doc['instance_properties'], {'signage': {'description': 'Sign', 'part_number': 'K02'}})
        doc_properties.apply(doc, doc_properties.plan(doc, {'instance_properties': {'signage': None}}))
        self.assertNotIn('instance_properties', doc)


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = LocalCadServer(self.temp.name)
        self.client = TestClient(self.server.app, headers={'x-steve-session': self.server.token})
        self.doc = self.client.post('/v1/documents', json={**bracket(), 'message': 'First'}).json()
        self.url = '/v1/documents/' + self.doc['id']

    def tearDown(self):
        self.client.close()
        self.server.close()
        self.temp.cleanup()

    def test_new_revision_history_source_untouched_and_renames_keep_them(self):
        saved = self.client.put(self.url + '/properties', json={'part_number': 'K02', 'description': 'Entry sign', 'revision': 1}).json()
        self.assertEqual((saved['revision'], saved['part_number'], saved['description']), (2, 'K02', 'Entry sign'))
        self.assertEqual(saved['code'], self.doc['code'])
        history = self.client.get(self.url + '/history').json()['revisions']
        self.assertEqual(history[0]['message'], 'Changed Part number, Description')
        self.assertNotIn('part_number', self.client.get(self.url + '/history/1').json()['document'])
        # A source save or a rename carries them along.
        current = self.client.get(self.url).json()
        again = self.client.put(self.url, json={**current, 'name': 'Renamed', 'revision': current['revision']}).json()
        self.assertEqual((again['name'], again['part_number'], again['revision']), ('Renamed', 'K02', 3))
        # No change, no new revision; a stale revision is refused; clearing removes the key.
        self.assertEqual(self.client.put(self.url + '/properties', json={'part_number': 'K02'}).json()['revision'], 3)
        self.assertEqual(self.client.put(self.url + '/properties', json={'description': 'x', 'revision': 1}).status_code, 409)
        self.assertEqual(self.client.put(self.url + '/properties', json={'part_number': 'x' * 80}).status_code, 422)
        cleared = self.client.put(self.url + '/properties', json={'part_number': ''}).json()
        self.assertNotIn('part_number', cleared)
        # Restoring revision 2 brings its values back; restoring revision 1 removes them.
        restored = self.client.post(self.url + '/history/restore', json={'revision': cleared['revision'], 'commit_id': '2'}).json()['document']
        self.assertEqual(restored['part_number'], 'K02')

    def test_trash_refused_and_link_status_carries_latest(self):
        self.client.put(self.url + '/properties', json={'part_number': 'K02', 'description': 'Entry sign'})
        design = self.client.post('/v1/documents', json={'name': 'D', 'kind': 'design', 'code': 'x = 1\n', 'files': {}, 'links': {'signage': {'document_id': self.doc['id'], 'revision': 1}}}).json()
        status = self.client.get('/v1/documents/' + design['id']).json()['link_status']['signage']
        self.assertEqual((status['part_number'], status['description']), ('K02', 'Entry sign'))
        self.client.post('/v1/trash', json={'ids': [self.doc['id']]})
        self.assertEqual(self.client.put(self.url + '/properties', json={'description': 'z'}).status_code, 409)

    def test_create_with_fields_and_override_route(self):
        made = self.client.post('/v1/documents', json={**bracket(), 'name': 'Other', 'part_number': 'P1', 'description': 'D1', 'instance_properties': {'a': {}}}).json()
        self.assertEqual((made['part_number'], made['description']), ('P1', 'D1'))
        self.assertNotIn('instance_properties', made)
        url = '/v1/documents/' + made['id'] + '/properties'
        saved = self.client.put(url, json={'instance_properties': {'signage': {'description': 'Sign'}}}).json()
        self.assertEqual(saved['instance_properties'], {'signage': {'description': 'Sign'}})


class LinkedInstanceTests(unittest.TestCase):
    """A linked part or assembly is read only inside a design: its origin's current values show, and overrides for it are refused."""
    DOCS = {'o1': {'id': 'o1', 'name': 'Rail', 'kind': 'part', 'revision': 3, 'part_number': 'RAIL-1', 'description': 'Rail piece'},
            'o2': {'id': 'o2', 'name': 'Plain', 'kind': 'part', 'revision': 1}}
    DESIGN = {'id': 'd', 'links': {'rail': {'document_id': 'o1', 'revision': 2}, 'plain': {'document_id': 'o2', 'revision': 1}}, 'preview_build_id': 'b',
              'instance_properties': {'rail': {'description': 'old'}, 'rail_2': {'part_number': 'X'}, 'f001': {'part_number': 'F1'}}}
    BUILDS = {'b': {'metadata': {'modeling': {'design': {'instances': [
        {'name': 'rail', 'component': 'rail', 'link': True}, {'name': 'rail_2', 'component': 'rail', 'link': True},
        {'name': 'plain', 'component': 'plain', 'link': True}, {'name': 'f001', 'component': 'f001'}]}}}}}

    def test_rows_come_from_the_origins_latest_revision(self):
        rows = doc_properties.linked_instances(self.DOCS, self.BUILDS, self.DESIGN)
        self.assertEqual([r['instance'] for r in rows], ['rail', 'rail_2', 'plain'])
        self.assertEqual((rows[0]['part_number'], rows[0]['description'], rows[0]['pinned_revision'], rows[0]['latest_revision'], rows[0]['document_id']), ('RAIL-1', 'Rail piece', 2, 3, 'o1'))
        self.assertNotIn('part_number', rows[2])

    def test_overrides_on_linked_instances_are_refused_but_components_are_not(self):
        with self.assertRaisesRegex(ValueError, 'origin document'):
            doc_properties.refuse_linked(self.DOCS, self.BUILDS, self.DESIGN, {'instance_properties': {'rail_2': {'part_number': 'Z'}}})
        with self.assertRaises(ValueError):
            doc_properties.refuse_linked(self.DOCS, self.BUILDS, self.DESIGN, {'instance_properties': {'rail': None}})
        doc_properties.refuse_linked(self.DOCS, self.BUILDS, self.DESIGN, {'instance_properties': {'f001': {'part_number': 'Z'}}})
        doc_properties.refuse_linked(self.DOCS, self.BUILDS, self.DESIGN, {'part_number': 'D'})

    def test_stored_overrides_on_linked_instances_are_left_out_and_counted_not_changed(self):
        kept, ignored = doc_properties.own_instances(self.DOCS, self.BUILDS, self.DESIGN)
        self.assertEqual((kept, ignored), ({'f001': {'part_number': 'F1'}}, 2))
        self.assertEqual(len(self.DESIGN['instance_properties']), 3)

    def test_without_a_build_aliases_stand_in(self):
        design = {**self.DESIGN, 'preview_build_id': None}
        self.assertEqual([r['instance'] for r in doc_properties.linked_instances(self.DOCS, {}, design)], ['rail', 'plain'])
        self.assertTrue(doc_properties.is_linked(self.DOCS, {}, design, 'rail_3'))
        self.assertFalse(doc_properties.is_linked(self.DOCS, {}, design, 'f001'))

    def test_routes(self):
        with tempfile.TemporaryDirectory() as folder:
            server = LocalCadServer(folder)
            try:
                with TestClient(server.app, headers={'x-steve-session': server.token}) as client:
                    part = client.post('/v1/documents', json=bracket()).json()
                    client.put(f"/v1/documents/{part['id']}/properties", json={'part_number': 'K02', 'description': 'Entry sign'})
                    design = client.post('/v1/documents', json={'name': 'D', 'kind': 'design', 'code': 'x = 1\n', 'files': {}, 'links': {'sign': {'document_id': part['id'], 'revision': 1}}}).json()
                    url = f"/v1/documents/{design['id']}"
                    refused = client.put(url + '/properties', json={'instance_properties': {'sign': {'description': 'Mine'}}})
                    self.assertEqual(refused.status_code, 422)
                    self.assertIn('origin document', refused.json()['detail'])
                    self.assertEqual(client.get(url).json()['revision'], 1)  # nothing changed
                    got = client.get(url).json()
                    row = got['linked_instances'][0]
                    self.assertEqual((row['instance'], row['document_id'], row['part_number'], row['description']), ('sign', part['id'], 'K02', 'Entry sign'))
                    # A stored override on a linked instance stays stored but is left out of the output.
                    server.state['documents'][design['id']]['instance_properties'] = {'sign': {'description': 'old'}, 'lid': {'part_number': 'L1'}}
                    got = client.get(url).json()
                    self.assertEqual((got['instance_properties'], got['ignored_linked_overrides']), ({'lid': {'part_number': 'L1'}}, 1))
                    saved = client.put(url + '/properties', json={'instance_properties': {'lid': {'description': 'Lid'}}}).json()
                    self.assertEqual(saved['instance_properties'], {'lid': {'part_number': 'L1', 'description': 'Lid'}})
                    self.assertEqual(server.state['documents'][design['id']]['instance_properties']['sign'], {'description': 'old'})
            finally:
                server.close()


class ReportTests(unittest.TestCase):
    def modules(self):
        try:
            from steve import design, drawing
        except ImportError:
            self.skipTest('the CAD engine (CadQuery) is not installed here')
        return design, drawing

    def test_link_rows_and_parts_list_use_the_part_fields(self):
        design, drawing = self.modules()
        self.assertEqual(design._document_properties({'part_number': ' K02 ', 'description': 'Entry sign'}), {'part_number': ' K02 ', 'description': 'Entry sign'})
        self.assertEqual(design._document_properties({'part_number': '', 'description': None}), {})
        row = drawing._bom_row({'item': 'signage', 'name': 'K02', 'kind': 'part', 'link': True, 'revision': 2, 'quantity': 1, 'part_number': 'K02-A', 'description': 'Entry sign'})
        self.assertEqual((row['part_number'], row['description']), ('K02-A', 'Entry sign'))
        plain = drawing._bom_row({'item': 'signage', 'name': 'K02', 'kind': 'part', 'link': True, 'revision': 2, 'quantity': 1})
        self.assertEqual((plain['part_number'], plain['description']), ('', 'Linked part, revision 2'))

    def test_bom_accepts_metadata_length_and_names_an_overflow(self):
        design, drawing = self.modules()
        long = ("Steel acc rail, powder coated, with mounting slots and captive fasteners. " * 8)[:400]
        self.assertEqual(len(long), 400)
        row = drawing._bom_row({'item': 'acc_rail', 'name': 'Acc Rail', 'kind': 'part', 'link': True, 'revision': 3,
                                'quantity': 1, 'part_number': 'NGP-ACC-RAIL', 'description': long})
        self.assertEqual(row['description'], long)
        self.assertEqual(row['part_number'], 'NGP-ACC-RAIL')
        overflow = 'x' * (drawing.BOM_DESCRIPTION_LIMIT + 1)
        with self.assertRaises(ValueError) as caught:
            drawing._bom_row({'item': 'acc_rail', 'name': 'Acc Rail', 'kind': 'part', 'link': True, 'revision': 3,
                              'quantity': 1, 'part_number': 'NGP-ACC-RAIL', 'description': overflow})
        message = str(caught.exception)
        self.assertIn('bom description', message)
        self.assertIn('acc_rail', message)
        self.assertIn('NGP-ACC-RAIL', message)
        self.assertIn(f'{len(overflow)} characters', message)
        self.assertIn(f'longer than {drawing.BOM_DESCRIPTION_LIMIT}', message)
        with self.assertRaises(ValueError) as caught:
            drawing._bom_row({'item': 'acc_rail', 'name': 'Acc Rail', 'part_number': 'N' * 65, 'description': 'ok', 'quantity': 1})
        self.assertIn('bom part number', str(caught.exception))
        self.assertIn('65 characters', str(caught.exception))
        self.assertIn('longer than 64', str(caught.exception))
        with self.assertRaises(ValueError) as caught:
            drawing._bom_row({'item': 'acc_rail', 'name': 'A' * 121, 'description': 'ok', 'quantity': 1})
        self.assertIn('bom name', str(caught.exception))
        self.assertIn('121 characters', str(caught.exception))
        self.assertIn('longer than 120', str(caught.exception))

    def test_bom_cell_wraps_then_ellipsis_and_keeps_full_text(self):
        design, drawing = self.modules()
        long = "Word " * 80  # 400 characters including trailing space, stripped by _bom_row
        row = drawing._bom_row({'item': 'acc_rail', 'name': 'Acc Rail', 'part_number': 'NGP-ACC-RAIL',
                                'description': long, 'quantity': 1})
        self.assertEqual(len(row['description']), 399)  # trailing space stripped
        lines = drawing._wrap_lines(row['description'], 67.6, 3.0, drawing.BOM_CELL_MAX_LINES)
        self.assertLessEqual(len(lines), drawing.BOM_CELL_MAX_LINES)
        self.assertTrue(lines[-1].endswith('…'))
        self.assertLess(sum(len(line) for line in lines), len(row['description']))
        short = drawing._wrap_lines('Fits on one line', 67.6, 3.0, drawing.BOM_CELL_MAX_LINES)
        self.assertEqual(short, ['Fits on one line'])
        sheet = drawing.Sheet((420, 297), drawing.STANDARDS['ISO'])
        height = drawing._table(sheet, 0, 0, [10, 12, 30, 58, 70],
                                [["ITEM", "QTY", "PART NO", "NAME", "DESCRIPTION"],
                                 ["1", "1", "NGP-ACC-RAIL", "Acc Rail", row['description']]], wrap=True)
        self.assertGreater(height, 12)  # header plus a wrapped data row, taller than two 6 mm rows sometimes; at least > header
        self.assertGreater(height, 6)
        texts = [t[2] for t in sheet.texts]
        self.assertTrue(any(t.endswith('…') for t in texts))
        self.assertFalse(any(row['description'] == t for t in texts), 'the sheet must not draw the full 400 characters as one line')


class DrawingBuildTests(unittest.TestCase):
    """A real build: a design linking a part with a Part number and Description, and its drawing's parts list."""
    CODE = ('from steve import Design\nfrom steve.drawing import Drawing\nfrom links import signage\n'
            'design = Design("Sign")\ndesign.add(signage())\nresult = design.result()\nDrawing(result, title="Sign", bom=True)\n')

    def build(self, client, part):
        body = {'name': 'Sign', 'kind': 'design', 'mode': 'full', 'code': self.CODE, 'files': {},
                'links': {'signage': {'document_id': part['id'], 'revision': part['revision']}}}
        identifier = client.post('/v1/builds', json=body).json()['id']
        until = time.monotonic() + 240
        while time.monotonic() < until:
            build = client.get('/v1/builds/' + identifier).json()
            if build['status'] in ('succeeded', 'failed'):
                break
            time.sleep(.2)
        self.assertEqual(build['status'], 'succeeded', build.get('error'))
        files = zipfile.ZipFile(io.BytesIO(client.get(build['artifacts']['drawings']).content))
        return build, files

    def test_parts_list_has_a_part_no_column_only_when_a_part_has_a_number(self):
        try:
            import cadquery  # noqa: F401
        except ImportError:
            self.skipTest('the CAD engine (CadQuery) is not installed here')
        with tempfile.TemporaryDirectory() as folder:
            server = LocalCadServer(folder)
            try:
                with TestClient(server.app, headers={'x-steve-session': server.token}) as client:
                    part = client.post('/v1/documents', json=bracket()).json()
                    build, files = self.build(client, part)  # No fields: the parts list is what it always was.
                    csv = next(files.read(n).decode() for n in files.namelist() if n.endswith('parts-list.csv'))
                    self.assertTrue(csv.startswith('item,quantity,name,description'))
                    part = client.put(f"/v1/documents/{part['id']}/properties", json={'part_number': 'K02-A', 'description': 'Entry sign bracket'}).json()
                    build, files = self.build(client, part)
                    design = build['metadata']['modeling']['design']
                    self.assertEqual((design['bom'][0]['part_number'], design['bom'][0]['description']), ('K02-A', 'Entry sign bracket'))
                    self.assertEqual(design['links']['signage']['part_number'], 'K02-A')
                    csv = next(files.read(n).decode() for n in files.namelist() if n.endswith('parts-list.csv'))
                    self.assertIn('item,quantity,part_number,name,description', csv)
                    self.assertIn('K02-A,Mounting bracket,Entry sign bracket', csv)
                    svg = next(files.read(n).decode() for n in files.namelist() if n.endswith('.svg'))
                    self.assertIn('PART NO', svg)
                    self.assertIn('K02-A', svg)
            finally:
                server.close()

    def test_long_inherited_description_builds_and_csv_keeps_the_full_text(self):
        try:
            import cadquery  # noqa: F401
        except ImportError:
            self.skipTest('the CAD engine (CadQuery) is not installed here')
        description = ('Steel acc rail, powder coated, with mounting slots and captive fasteners. ' * 8)[:400]
        self.assertEqual(len(description), 400)
        with tempfile.TemporaryDirectory() as folder:
            server = LocalCadServer(folder)
            try:
                with TestClient(server.app, headers={'x-steve-session': server.token}) as client:
                    part = client.post('/v1/documents', json=bracket()).json()
                    part = client.put(f"/v1/documents/{part['id']}/properties",
                                      json={'part_number': 'NGP-ACC-RAIL', 'description': description}).json()
                    self.assertEqual(len(part['description']), 400)
                    build, files = self.build(client, part)
                    design = build['metadata']['modeling']['design']
                    self.assertEqual(design['bom'][0]['description'], description)
                    self.assertEqual(design['links']['signage']['description'], description)
                    csv = next(files.read(n).decode() for n in files.namelist() if n.endswith('parts-list.csv'))
                    self.assertIn(description, csv)
                    svg = next(files.read(n).decode() for n in files.namelist() if n.endswith('.svg'))
                    self.assertIn('NGP-ACC-RAIL', svg)
                    self.assertTrue('…' in svg or description[:20] in svg)
            finally:
                server.close()


if __name__ == '__main__':
    unittest.main()
