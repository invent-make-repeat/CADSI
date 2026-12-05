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
