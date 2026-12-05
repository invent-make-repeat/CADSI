"""A document's Part number and Description, kept in the document's own record (not in its source code).

    "part_number":  short text, for example a drawing or inventory number
    "description":  one or two plain sentences
    "instance_properties": {instance name: {"part_number": ..., "description": ...}}   a design's per-instance overrides

They are not part of the source, so editing them never invalidates a build or its preview. Each change is a new
revision of the document (the same history as any other edit), and the older revisions keep their values.
"""
from __future__ import annotations

import re

PART_NUMBER_MAX = 64
DESCRIPTION_MAX = 500
INSTANCE_MAX = 200
INSTANCE_NAME_MAX = 128
FIELDS = ('part_number', 'description')
_LIMITS = {'part_number': PART_NUMBER_MAX, 'description': DESCRIPTION_MAX}
_LABELS = {'part_number': 'Part number', 'description': 'Description'}
_CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')


def clean(field: str, value):
    """The stored text for a field: trimmed, '' for none. None clears. Anything else that is not short text is refused."""
    if value is None:
        return ''
    if not isinstance(value, str):
        raise ValueError(f'{_LABELS[field]} must be text.')
    text = value.replace('\r\n', '\n').strip()
    if _CONTROL.search(text):
        raise ValueError(f'{_LABELS[field]} cannot hold control characters.')
    if field == 'part_number' and '\n' in text:
        raise ValueError('Part number must be one line.')
    if len(text) > _LIMITS[field]:
        raise ValueError(f'{_LABELS[field]} can be at most {_LIMITS[field]} characters.')
    return text


def of(doc) -> dict:
    """The properties a document record carries: only the fields that are set."""
    return {key: doc[key] for key in FIELDS if isinstance(doc.get(key), str) and doc[key]}


def instances_of(doc) -> dict:
    found = doc.get('instance_properties')
    return found if isinstance(found, dict) else {}


def _report_instances(builds, doc):
    """The placed instances of a design's last build ({name, component, link}), or None when there is no build that matches its source."""
    entry = (builds or {}).get(doc.get('preview_build_id') or '')
    design = (((entry or {}).get('metadata') or {}).get('modeling') or {}).get('design')
    found = design.get('instances') if isinstance(design, dict) else None
    return found if isinstance(found, list) else None


def linked_instances(documents, builds, doc) -> list[dict]:
    """The linked parts and assemblies placed in a design, read only there: each with the origin document it comes from and that
    origin's CURRENT (latest revision) Part number and Description. Instances come from the last build's report; with no
    build, one row per link alias. {instance, link, document_id, name, kind, pinned_revision, latest_revision, part_number?, description?, trashed?}"""
    links = doc.get('links') if isinstance(doc.get('links'), dict) else {}
    if not links:
        return []
    report = _report_instances(builds, doc)
    placed = ([(i['name'], i['component']) for i in report if isinstance(i, dict) and i.get('link') and i.get('component') in links and isinstance(i.get('name'), str)]
              if report is not None else [(alias, alias) for alias in links])
    rows = []
    for name, alias in placed:
        ref = links[alias] if isinstance(links[alias], dict) else {}
        origin = documents.get(ref.get('document_id'))
        rows.append({'instance': name, 'link': alias, 'document_id': ref.get('document_id'), 'name': origin.get('name') if origin else None,
                     'kind': origin.get('kind') if origin else None, 'pinned_revision': ref.get('revision'),
                     'latest_revision': origin.get('revision') if origin else None,
                     **(of(origin) if origin else {}), **({'trashed': True} if origin and origin.get('deleted_at') else {})})
    return rows


def is_linked(documents, builds, doc, name: str) -> bool:
    """True when `name` is a linked instance of this design (from its build report; without one, an alias or alias_2, alias_3...)."""
    links = doc.get('links') if isinstance(doc.get('links'), dict) else {}
    if not links:
        return False
    report = _report_instances(builds, doc)
    if report is not None:
        return any(isinstance(i, dict) and i.get('name') == name and i.get('link') for i in report)
    return any(re.fullmatch(re.escape(alias) + r'(_\d+)?', name) for alias in links)


LINKED_REFUSAL = ('"{name}" is a linked part or assembly, so it is read only in this design. '
                  'Edit its part number and description in the origin document (id {origin}).')


def refuse_linked(documents, builds, doc, body) -> None:
    """Raises ValueError when a request would set an override on a linked instance (they are edited in the origin document)."""
    given = body.get('instance_properties') if isinstance(body, dict) else None
    if not isinstance(given, dict):
        return
    for name in given:
        if is_linked(documents, builds, doc, name):
            origin = next((r['document_id'] for r in linked_instances(documents, builds, doc) if r['instance'] == name), None)
            if origin is None:
                alias = next((a for a in (doc.get('links') or {}) if name == a or re.fullmatch(re.escape(a) + r'(_\d+)?', name)), None)
                origin = ((doc.get('links') or {}).get(alias) or {}).get('document_id')
            raise ValueError(LINKED_REFUSAL.format(name=name, origin=origin or 'unknown'))


def own_instances(documents, builds, doc) -> tuple[dict, int]:
    """The overrides of this design's own components (what the API and the app show), and how many stored overrides on linked
    instances were left out. The stored data is never changed here."""
    kept, ignored = {}, 0
    for name, value in instances_of(doc).items():
        if is_linked(documents, builds, doc, name):
            ignored += 1
        else:
            kept[name] = value
    return kept, ignored


def plan(doc, body) -> dict:
    """What a request changes, checked: {'fields': {...}, 'instances': {name: {...} | None}}; raises ValueError.
    A field that is left out stays; '' or null clears it. For an instance, null removes its whole override."""
    if not isinstance(body, dict):
        raise ValueError('Send a JSON object.')
    fields = {key: clean(key, body[key]) for key in FIELDS if key in body}
    instances = {}
    given = body.get('instance_properties')
    if given is not None:
        if not isinstance(given, dict):
            raise ValueError('instance_properties must be an object of instance names.')
        for name, value in given.items():
            if not isinstance(name, str) or not name.strip() or len(name) > INSTANCE_NAME_MAX or _CONTROL.search(name):
                raise ValueError('An instance name must be 1 to 128 characters of plain text.')
            if value is None:
                instances[name] = None
                continue
            if not isinstance(value, dict) or set(value) - set(FIELDS):
                raise ValueError('An instance override holds part_number and description only.')
            merged = {**instances_of(doc).get(name, {}), **{key: clean(key, value[key]) for key in FIELDS if key in value}}
            instances[name] = {key: text for key, text in merged.items() if text}
    if not fields and not instances and 'instance_properties' not in body:
        raise ValueError('Send part_number, description or instance_properties.')
    return {'fields': fields, 'instances': instances}


def apply(doc, change: dict) -> list[str]:
    """Writes a planned change into the record (no empty values are kept); returns what changed, for the revision message."""
    changed = []
    for key, text in change['fields'].items():
        if (doc.get(key) or '') != text:
            changed.append(_LABELS[key])
        if text:
            doc[key] = text
        else:
            doc.pop(key, None)
    held = dict(instances_of(doc))
    for name, value in change['instances'].items():
        if (held.get(name) or None) != (value or None):
            changed.append(f'{name} override')
        if value:
            held[name] = value
        else:
            held.pop(name, None)
    if len(held) > INSTANCE_MAX:
        raise ValueError(f'At most {INSTANCE_MAX} instance overrides are kept.')
    if held:
        doc['instance_properties'] = held
    else:
        doc.pop('instance_properties', None)
    return changed


def message(changed: list[str]) -> str:
    return ('Changed ' + ', '.join(changed))[:200]
