"""A document's material, read from and written into its source code (the `model.material("<id>")` statement).

CAD SI already has one material system: a Part or a Design component file carries `model.material(...)`, the build reports
mass from the material's density, and a person's own materials ("my:" ids, the project's `materials`) are registered with the
build. This module only reads that statement and edits it, so a Bot (or any API caller) sets a material the way the Materials
dialog does. Nothing is stored beside the source: the material is the statement, and each edit is a new revision.

    part     main.py                    the part's material (a part-level `model.material("<id>")`; body overrides are kept)
    design   components/<id>.py         each OWN component's material; a linked part or assembly takes its origin's, read only

Not written here: cost, and any security class.
"""
from __future__ import annotations

import re

from modeling.parse import _char, parse

CODE_LINKED = 'linked_instance'
STATEMENT = re.compile(r'\.material\(')
COMPONENT_FILE = re.compile(r'components/([^/]+)\.py')


def _quote(text: str) -> str:
    return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


def _statements(code: str):
    """(parse result, material statements) of one source file; no parse when the text has no `.material(` at all."""
    if not isinstance(code, str) or not STATEMENT.search(code):
        return None, []
    result = parse(code)
    return result, list(result.get('materials') or [])


def read_file(code: str) -> dict:
    """What one source file says: {"material": id|None (part level), "bodies": {body: id}, "editable": bool, "reason"?: str}."""
    result, statements = _statements(code)
    material, bodies = None, {}
    for statement in statements:
        if statement.get('material') is None:
            continue
        if statement.get('bodies'):
            for body in statement['bodies']:
                bodies[body] = statement['material']
        else:
            material = statement['material']
    out = {'material': material, 'bodies': bodies, 'editable': True}
    if statements and any(not s.get('editable') for s in statements):
        out.update(editable=False, reason='A material here is computed in code; change it in the source.')
    elif result is not None and not result.get('canonical'):
        out.update(editable=False, reason='This source is not in the modeling format (model = Model() ... result = model.result()), so its material is not read here.')
    return out


def own_components(doc) -> list[str]:
    """The ids of a design's own components: the files components/<id>.py."""
    files = doc.get('files') if isinstance(doc.get('files'), dict) else {}
    return sorted(m.group(1) for path in files if (m := COMPONENT_FILE.fullmatch(path)))


def _origin_view(origin) -> dict:
    """What a linked part or assembly's origin document says now (its latest revision)."""
    if origin.get('kind') == 'design':
        files = origin.get('files') if isinstance(origin.get('files'), dict) else {}
        found = {cid: read_file(files[f'components/{cid}.py']) for cid in own_components(origin)}
        return {'components': {cid: v['material'] for cid, v in found.items() if v['material']},
                'component_count': len(found)}
    one = read_file(origin.get('code') or '')
    return {'material': one['material'], **({'bodies': one['bodies']} if one['bodies'] else {})}


def view(documents, builds, doc, linked_rows, revision_of=None) -> dict:
    """The document's materials: its own (a part), its own components' (a design) and, per linked instance, the origin's material, read only there:
    `pinned` (the revision this design's links pin, which is what its build uses) and `latest` (the origin's latest revision).
    `linked_rows`: doc_properties.linked_instances(); `revision_of(document_id, revision)`: that revision's record, or None."""
    if doc.get('kind') == 'design':
        files = doc.get('files') if isinstance(doc.get('files'), dict) else {}
        components = {cid: read_file(files[f'components/{cid}.py']) for cid in own_components(doc)}
        out = {'kind': 'design', 'document': {'applies': False, 'note': 'A design takes its materials from its components: set them per component.'},
               'components': components}
    else:
        out = {'kind': doc.get('kind'), 'document': {'applies': True, **read_file(doc.get('code') or '')}, 'components': {}}
    linked = []
    for row in linked_rows or []:
        origin = documents.get(row.get('document_id')) if row.get('document_id') else None
        pinned = None
        if origin and revision_of and row.get('pinned_revision') is not None:
            try:
                record = revision_of(row['document_id'], row['pinned_revision'])
            except Exception:  # noqa: BLE001 - a pin whose revision is gone: just not shown
                record = None
            pinned = _origin_view(record) if record else None
        linked.append({'instance': row['instance'], 'link': row.get('link'), 'document_id': row.get('document_id'), 'pinned_revision': row.get('pinned_revision'),
                       'latest_revision': row.get('latest_revision'), 'kind': origin.get('kind') if origin else None,
                       'latest': _origin_view(origin) if origin else None, 'pinned': pinned})
    out['linked_instances'] = linked
    return out


def _insert(code: str, result: dict, statement: str) -> str:
    """The statement added where the Materials dialog puts it: before `result = model.result()`, else at the end."""
    model = result.get('model') or {}
    span = model.get('result_span')
    at = _char(code, span[0]) if span else len(code)
    before = code[:at]
    spacer = '' if before == '' or before.endswith('\n') else '\n'
    return f'{before}{spacer}{statement}\n' + ('\n' + code[at:].lstrip('\n') if span else '')


def write_file(code: str, material: str | None) -> tuple[str, str | None]:
    """The source with its PART-level material set (None removes it); statements for some bodies stay. (new code, previous id)
    Raises ValueError('not_modeling_format: …' | 'computed_material: …') when the file can't be edited safely."""
    result = parse(code)
    if not result.get('canonical') or not result.get('model'):
        raise ValueError('not_modeling_format: this source is not in the modeling format (model = Model() ... result = model.result()), so its material can not be set here. Change it in the source.')
    statements = result.get('materials') or []
    if any(not s.get('editable') for s in statements):
        raise ValueError('computed_material: a material in this source is computed in code. Change it in the source.')
    part = [s for s in statements if not s.get('bodies')]
    previous = next((s['material'] for s in reversed(part) if s.get('material')), None)
    if previous == material and len(part) <= 1:
        return code, previous
    variable = result['model']['variable']
    out = code
    # Replace the first part-level statement (or add one), and drop the others, back to front so the spans stay valid.
    for s in sorted(part, key=lambda s: s['span'][0], reverse=True):
        start, end = _char(code, s['span'][0]), _char(code, s['span'][1])
        if not (s is part[0] and material is not None) and code[end:end + 1] == '\n' and (start == 0 or code[start - 2:start] == '\n\n'):
            end += 1  # A removed statement does not leave two blank lines behind.
        keep_first = s is part[0] and material is not None
        out = out[:start] + (f'{variable}.material({_quote(material)})\n' if keep_first else '') + out[end:]
    if not part and material is not None:
        out = _insert(code, result, f'{variable}.material({_quote(material)})')
    return out, previous


def known(material: str, custom: dict) -> bool:
    from steve.materials import library
    return material in library() or (material.startswith('my:') and material in (custom or {}))


def unknown_message(material: str) -> str:
    from steve.materials import hint, suggestions
    close = suggestions(material) if not material.startswith('my:') else []
    return (f'unknown_material: {material!r} is not a standard material or one of this library\'s custom materials (list_materials).'
            + (f' Did you mean {", ".join(hint(s, material) for s in close)}?' if close else ''))


def plan(documents, builds, custom: dict, doc, body: dict, is_linked, linked_rows=()) -> dict:
    """What a request changes, checked, without saving: {"code", "files", "changes": [{"target", "from", "to"}]}; raises ValueError('<code>: <message>').
    body: {"material": id|None (the document's own, a Part), "components": {"<own component id>": id|None}}. A key left out stays;
    None clears. A linked part or assembly is refused: its material is its origin's."""
    if not isinstance(body, dict):
        raise ValueError('invalid_material: send a JSON object.')
    asked = {k: v for k, v in body.items() if k in ('material', 'components')}
    if not asked:
        raise ValueError('invalid_material: send material (a Part) or components ({"<component id>": "<material id>"}).')
    targets: list[tuple[str, str | None]] = []
    if 'material' in asked:
        if doc.get('kind') == 'design':
            raise ValueError('design_has_no_material: a design takes its materials from its components; send components: {"<component id>": "<material id>"}.')
        targets.append(('document', asked['material']))
    if 'components' in asked:
        given = asked['components']
        if not isinstance(given, dict) or not given:
            raise ValueError('invalid_material: components is an object {"<component id>": "<material id>" or null}.')
        if doc.get('kind') != 'design':
            raise ValueError('no_such_component: only a design has components; a part takes material for itself.')
        own = own_components(doc)
        for cid, value in given.items():
            if is_linked(documents, builds, doc, cid):
                origin = next((r.get('document_id') for r in linked_rows if r.get('instance') == cid), None)
                raise ValueError(f'{CODE_LINKED}: "{cid}" is a linked part or assembly, so its material is read only in this design. Set the material on its origin document'
                                 + (f' (id {origin}).' if origin else '.'))
            if cid not in own:
                raise ValueError(f'no_such_component: this design has no component "{cid}" (its own components: {", ".join(own) or "none"}).')
            targets.append((cid, value))
    if len(targets) > 200:
        raise ValueError('invalid_material: at most 200 targets per request.')
    for _, value in targets:
        if value is None:
            continue
        if not isinstance(value, str) or not value.strip() or len(value) > 100:
            raise ValueError('invalid_material: a material is a material id (text), or null to clear it.')
        if not known(value.strip(), custom):
            raise ValueError(unknown_message(value.strip()))
    code, files, changes = doc.get('code') or '', dict(doc.get('files') or {}), []
    for target, value in targets:
        wanted = value.strip() if isinstance(value, str) else None
        if target == 'document':
            new, previous = write_file(code, wanted)
            code = new
        else:
            path = f'components/{target}.py'
            new, previous = write_file(files[path], wanted)
            files[path] = new
        changes.append({'target': target, 'from': previous, 'to': wanted, 'changed': previous != wanted})
    return {'code': code, 'files': files, 'changes': changes, 'changed': any(c['changed'] for c in changes)}


def message(changes: list[dict]) -> str:
    made = [c for c in changes if c['changed']]
    if len(made) == 1:
        c = made[0]
        who = 'material' if c['target'] == 'document' else f'material of {c["target"]}'
        return f'Changed {who}'[:200]
    return f'Changed material of {len(made)} items'[:200]
