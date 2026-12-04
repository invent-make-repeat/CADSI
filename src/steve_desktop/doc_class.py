"""Document-level class for 3D models: public, internal or confidential, kept in the document's project.steve.

    "classification": "public" | "internal" | "confidential"   chosen by the person, in CADSI
    "classification": "pending"                                 a new model nobody has classified yet
    (no key)                                                     a model made before the gate existed

Rules, the same fail-closed rules as the docs gate (tools/steve-docs/steve_docs/policy.py, which imports from here):
  * No class is confidential until a person explicitly sets public, internal or confidential. That includes a model
    with no "classification" key (one made before the gate), a new model still "pending", and a key that is not
    exactly one of the three levels. Nothing writes the key for these models; absence itself is confidential. Grok's
    CAD tools, shares, archives and publishes all refuse them. There is no silent default of public or any other class.
  * Every model created from now on is written as "pending". CADSI asks the person to choose; until they do, it
    counts as confidential.
  * A project.steve that cannot be read also counts as confidential.
  * Only a person sets the class (set_class, behind CADSI's own HTTP API). No Grok tool can read or change it, and
    nothing auto-sets a class.
"""
from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

LEVELS = ('public', 'internal', 'confidential')
PENDING = 'pending'
KEY = 'classification'
# What each audience may see. A project's docs policy can lower these for docs, never raise them.
PROFILE_MAX = {'connector-grok': 'internal', 'access-site': 'internal', 'share-coworker': 'public', 'box-only': 'confidential'}


def rank(level) -> int:
    """Position of a class; anything that is not exactly a known level ranks as confidential."""
    return LEVELS.index(level) if isinstance(level, str) and level in LEVELS else len(LEVELS) - 1


def document_class(state) -> str:
    """The effective class of a project.steve state. No key, pending, or anything other than a chosen level is confidential."""
    if not isinstance(state, dict):
        return 'confidential'
    value = state[KEY] if KEY in state else None
    return value if value in LEVELS else 'confidential'      # no key, pending, misspelled or odd: closed


def is_pending(state) -> bool:
    return isinstance(state, dict) and state.get(KEY) == PENDING


def unchosen(state) -> bool:
    """True when the person has not set a class: no key (a pre-gate model), or still pending."""
    return isinstance(state, dict) and (KEY not in state or state.get(KEY) == PENDING)


def read_state(folder):
    try:
        return json.loads((Path(folder) / 'project.steve').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def folder_class(folder) -> str:
    state = read_state(folder)
    return 'confidential' if state is None else document_class(state)


def allows(level: str, profile: str) -> bool:
    if profile not in PROFILE_MAX:
        raise ValueError(f'unknown profile {profile!r}')
    return rank(level) <= rank(PROFILE_MAX[profile])


def visible_folder(folder, profile: str) -> bool:
    return allows(folder_class(folder), profile)


def describe(state) -> dict:
    return {'classification': document_class(state), 'pending': is_pending(state), 'legacy': isinstance(state, dict) and KEY not in state}


def refusal(state) -> str:
    """Plain words for Grok's tool result. Says what to do, never what the model holds."""
    if unchosen(state):
        return 'This model has not been given a class yet. Ask the person to choose public, internal or confidential for it in CAD SI.'
    return 'This model is not available to Grok: its class does not allow it. Only the person can change that in CAD SI.'


def session_state(context) -> dict:
    """The unsaved model's class, from the session. Missing, or anything other than a real level or pending, is
    pending (closed), the same rule as a saved model with no class chosen."""
    if not isinstance(context, dict):
        return {KEY: PENDING}
    value = context.get(KEY, PENDING)
    return {KEY: value if value in (*LEVELS, PENDING) else PENDING}


def write_class(path, level):
    """Set the class in project.steve, keeping every other key. Atomic. Only a real level may be written."""
    if level not in LEVELS:
        raise ValueError('Choose public, internal or confidential.')
    path = Path(path)
    state = json.loads(path.read_text(encoding='utf-8'))
    state[KEY] = level
    temp = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temp.open('w', encoding='utf-8') as stream:
            json.dump(state, stream, indent=2, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
