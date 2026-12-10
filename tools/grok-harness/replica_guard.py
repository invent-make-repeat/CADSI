"""Transport and freshness guards for the replica loop driver (cadsi-replica/replica.py), testable offline.

* Stop on a transport drop: a prompt whose request died (SSL EOF, connection reset, timeout, a truncated or non-JSON
  body) or came back with a non-2xx status (409 conflict, 429, 5xx gateway errors) may not have been applied. The run
  must stop with a clear error so the next step never runs on a base that is missing this one (models 63, 72).
  The driver records the halt in the model's state.json and refuses further asks until it is resumed after a fresh check.
* No stale checks: the replica check is recorded against the build it just fetched. Source and geometry are read
  together; the check is only accepted when both report the same document revision and the geometry is built. The
  record carries that revision, the build id and the fetch time.
"""
from __future__ import annotations

import http.client
import socket
import ssl
import time
import urllib.error


class TransportDrop(RuntimeError):
    """A prompt did not complete cleanly; the step may be unapplied. Carries a one-line reason for the operator."""


class StaleBuild(RuntimeError):
    """The source and the build read back for a check are not the same document revision."""


TRANSPORT_ERRORS = (urllib.error.URLError, ssl.SSLError, ConnectionError, TimeoutError, socket.timeout, http.client.HTTPException,
                    EOFError, ValueError)  # ValueError: json.loads on a truncated body (JSONDecodeError)


def is_transport_error(exc: BaseException) -> bool:
    return isinstance(exc, TRANSPORT_ERRORS)


def describe_error(exc: BaseException) -> str:
    return f'{type(exc).__name__}: {str(exc)[:160]}'


def guarded_ask(ask, doc_id, prompt, conversation_id=None):
    """Call ask(doc_id, prompt, conversation_id) -> (status, body). Raises TransportDrop on any transport error or a
    non-2xx status; otherwise returns (status, body) unchanged."""
    try:
        status, body = ask(doc_id, prompt, conversation_id)
    except Exception as exc:  # noqa: BLE001
        if is_transport_error(exc):
            raise TransportDrop(f'the request to the assistant did not complete ({describe_error(exc)}); this step may not be applied') from exc
        raise
    if not isinstance(status, int) or status < 200 or status >= 300:
        code = ((body or {}).get('detail') or {}).get('code') if isinstance(body, dict) else None
        raise TransportDrop(f'the assistant answered HTTP {status}{" " + str(code) if code else ""}; this step may not be applied')
    return status, body


def fetch_fresh(source_fn, geometry_fn, doc_id, tries=6, wait=5.0, sleep=time.sleep):
    """Read source and geometry of doc_id for one check. Returns {'source', 'geometry', 'revision', 'build_id',
    'fetched_at'} when both are the same revision and the geometry is built; retries while the build catches up and
    raises StaleBuild when it never does."""
    last = ''
    for i in range(tries):
        try:
            src = source_fn(doc_id) or {}
            geo = geometry_fn(doc_id) or {}
            src2 = source_fn(doc_id) or {}      # the source must not move while the geometry is read
        except Exception as exc:  # noqa: BLE001 - a dropped read is retried; a check is never recorded from a partial read
            if not is_transport_error(exc):
                raise
            last = f'read dropped ({describe_error(exc)})'
            if i + 1 < tries:
                sleep(wait)
            continue
        rev = src.get('revision')
        if rev is not None and rev == src2.get('revision') == geo.get('revision') and geo.get('built'):
            return {'source': src, 'geometry': geo, 'revision': rev, 'build_id': geo.get('build_id'),
                    'fetched_at': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
        last = f"source revision {rev}/{src2.get('revision')}, build revision {geo.get('revision')}, built {geo.get('built')}"
        if i + 1 < tries:
            sleep(wait)
    raise StaleBuild(f'the build does not match the source after {tries} reads ({last}); not recording a check')
