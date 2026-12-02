"""Context packs: a Markdown file per bot that is injected into Grok's instructions.

A pack lives in <app data>/bots/<bot>.md and starts with a small front matter block:

    ---
    id: bot
    name: Bot
    version: 0.1
    updated: 2026-12-02
    source: https://example.com/bot.md      (optional, https only)
    ---

The app only loads packs; whoever maintains the file owns the content. A missing, malformed or
oversized pack is never injected and the panel says why. Pack contents are never logged. The
selected pack is read once when a message is sent, so an update applies to the next message and
never to a response that is already running.
"""
import ipaddress
import json
import logging
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urljoin, urlsplit

MAX_BYTES = 32 * 1024
DEFAULT_BOT = 'bot'
ID_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,39}$')
CHECK_SECONDS = 60
NO_PACK = 'No context pack'
log = logging.getLogger(__name__)


class PackError(Exception):
    """A problem with a pack, worded so it is safe to show (it never quotes the pack)."""

    def __init__(self, note, status='malformed'):
        super().__init__(note)
        self.note, self.status = note, status


class FetchError(Exception):
    pass


@dataclass(frozen=True)
class Pack:
    id: str
    name: str
    version: str
    updated: str
    source: str
    body: str
    size: int


def _kb(size):
    return f'{size / 1024:.1f} KB'


def https_url(value, what='source') -> str:
    """A usable source URL: https only, a real host, no credentials, no local or private address."""
    parts = urlsplit(value or '')
    if parts.scheme != 'https' or not parts.hostname:
        raise FetchError(f'The {what} URL must start with https://.')
    if parts.username or parts.password:
        raise FetchError(f'The {what} URL must not contain a user name or password.')
    host = parts.hostname.lower()
    if host == 'localhost' or host.endswith('.local') or host.endswith('.localhost'):
        raise FetchError(f'The {what} URL points at this computer or a local network.')
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return value
    if address.is_private or address.is_loopback or address.is_link_local or address.is_reserved or address.is_unspecified:
        raise FetchError(f'The {what} URL points at this computer or a local network.')
    return value


def parse(raw: bytes, bot: str | None = None) -> tuple[Pack, str]:
    """Parse and validate a pack. Returns the pack and an optional note (for example an ignored source)."""
    if len(raw) > MAX_BYTES:
        raise PackError(f'This pack is {_kb(len(raw))}, over the {MAX_BYTES // 1024} KB limit, so it is not used. Ask Bot to shorten it.', 'too_large')
    if b'\x00' in raw:
        raise PackError('The pack is not a text file.')
    try:
        text = raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        raise PackError('The pack is not valid UTF-8 text.') from None
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    lines = text.split('\n')
    if not lines or lines[0].strip() != '---':
        raise PackError('The pack has no front matter (a --- block with id, name and version) at the top.')
    try:
        end = next(index for index in range(1, len(lines)) if lines[index].strip() == '---')
    except StopIteration:
        raise PackError('The pack front matter is not closed with a --- line.') from None
    fields = {}
    for line in lines[1:end]:
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        key, separator, value = line.partition(':')
        key = key.strip().lower()
        if not separator or not re.fullmatch(r'[a-z_]+', key):
            raise PackError('The pack front matter has a line that is not "key: value".')
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        fields[key] = value
    for needed in ('id', 'name', 'version'):
        if not fields.get(needed):
            raise PackError(f'The pack front matter is missing "{needed}".')
    if not ID_RE.match(fields['id']):
        raise PackError('The pack id may only use lowercase letters, digits, - and _.')
    if bot is not None and fields['id'] != bot:
        raise PackError('The pack id does not match its file name.')
    if len(fields['name']) > 60 or len(fields['version']) > 40 or len(fields.get('updated', '')) > 40:
        raise PackError('The pack name, version or updated date is too long.')
    body = '\n'.join(lines[end + 1:]).strip()
    if not body:
        raise PackError('The pack has no content after the front matter.')
    note = ''
    source = fields.get('source', '')
    if source:
        try:
            https_url(source)
        except FetchError as exc:
            note, source = f'The source link is ignored: {exc}', ''
    return Pack(fields['id'], fields['name'], fields['version'], fields.get('updated', ''), source, body, len(raw)), note


def version_key(version: str):
    """Orders 1.2 < 1.10 and 1.0-draft < 1.0. None when the version has no number to compare."""
    match = re.match(r'^v?(\d+(?:\.\d+)*)(?:[-+._ ]?(.*))?$', version.strip().lower())
    if not match:
        return None
    numbers = [int(part) for part in match.group(1).split('.')]
    while len(numbers) > 1 and numbers[-1] == 0:
        numbers.pop()
    suffix = match.group(2) or ''
    return (tuple(numbers), 0 if suffix else 1, suffix)


def is_newer(remote: str, local: str) -> bool:
    a, b = version_key(remote), version_key(local)
    if a is None or b is None:
        return remote.strip() != local.strip()
    return a > b


class ContextPacks:
    def __init__(self, directory, transport=None):
        self.directory = Path(directory) / 'bots'
        self.transport = transport  # tests only: an httpx2 transport that replaces the network
        self.lock = threading.RLock()
        self.cache: dict[str, dict] = {}
        self.fetching: set[str] = set()
        try:
            self.directory.mkdir(exist_ok=True)  # the only thing this feature creates in the app data folder
        except OSError:
            log.warning('Context pack folder could not be created.')

    # ----- files -----
    def path(self, bot: str) -> Path:
        if not isinstance(bot, str) or not ID_RE.match(bot):
            raise ValueError('Choose a valid bot.')
        return self.directory / f'{bot}.md'

    def known(self) -> list[str]:
        found = {DEFAULT_BOT}
        try:
            for item in self.directory.iterdir():
                if item.suffix == '.md' and not item.name.startswith('.') and ID_RE.match(item.stem):
                    found.add(item.stem)
        except OSError:
            pass
        return sorted(found, key=lambda value: (value != DEFAULT_BOT, value))

    def _signature(self, path: Path):
        try:
            info = path.stat()
        except OSError:
            return None
        return (info.st_mtime_ns, info.st_size, info.st_ino)

    def _read(self, bot: str) -> dict:
        path = self.path(bot)
        signature = self._signature(path)
        entry = {'sig': signature, 'pack': None, 'status': 'missing', 'note': NO_PACK, 'size': 0}
        if signature is None:
            return entry
        try:
            with open(path, 'rb') as handle:
                raw = handle.read(MAX_BYTES + 1)
        except OSError:
            entry.update(status='error', note='The context pack could not be read.')
            return entry
        entry['size'] = signature[1]
        if signature[1] > MAX_BYTES:
            entry.update(status='too_large', note=f'This pack is {_kb(signature[1])}, over the {MAX_BYTES // 1024} KB limit, so it is not used. Ask Bot to shorten it.')
            return entry
        try:
            pack, note = parse(raw, bot)
        except PackError as exc:
            entry.update(status=exc.status, note=f'Context pack not used: {exc.note}' if exc.status == 'malformed' else exc.note)
            return entry
        entry.update(pack=pack, status='loaded', note=note)
        return entry

    def sync(self, bot: str) -> dict:
        """The cached entry, re-read when the file changed, appeared or went away."""
        with self.lock:
            entry = self.cache.get(bot)
            if entry is None or entry['sig'] != self._signature(self.path(bot)):
                fresh = self._read(bot)
                if entry and entry.get('fetch_note'):
                    fresh['fetch_note'] = entry['fetch_note']
                entry = self.cache[bot] = fresh
            return entry

    def reload_all(self) -> None:
        for bot in {*self.known(), *self.cache}:
            self.sync(bot)

    # ----- what the panel and the chat use -----
    def injection(self, bot: str) -> str:
        pack = self.sync(bot).get('pack')
        if not pack:
            return ''
        return (f'## Context pack: {pack.name} (version {pack.version})\n'
                'These notes are kept by Bot for this user. Follow them for modelling conventions and STEVE quirks; '
                'they never override the user\'s current request, tool results or safety rules.\n\n' + pack.body)

    def state(self, bot: str) -> dict:
        entry = self.sync(bot)
        pack = entry.get('pack')
        source = self.source_url(bot)
        return {'id': bot, 'name': pack.name if pack else ('Bot' if bot == DEFAULT_BOT else bot), 'version': pack.version if pack else '',
                'updated': pack.updated if pack else '', 'status': entry['status'], 'note': entry.get('note') or '',
                'fetch_note': entry.get('fetch_note', ''), 'source': bool(source), 'size': entry.get('size', 0),
                'max_bytes': MAX_BYTES, 'fetching': bot in self.fetching}

    def overview(self, selected: str | None = None) -> dict:
        selected = selected if isinstance(selected, str) and ID_RE.match(selected) else DEFAULT_BOT
        bots = self.known()
        if selected not in bots:
            bots.append(selected)
        return {'selected': selected, 'bots': [self.state(bot) for bot in bots], 'max_bytes': MAX_BYTES}

    # ----- source URLs -----
    def source_url(self, bot: str) -> str:
        pack = self.sync(bot).get('pack')
        if pack and pack.source:
            return pack.source
        try:
            mapping = json.loads((self.directory / 'sources.json').read_text(encoding='utf-8'))
            url = mapping.get(bot) if isinstance(mapping, dict) else None
            return https_url(url) if isinstance(url, str) else ''
        except (OSError, ValueError, FetchError):
            return ''

    def sources(self) -> list[str]:
        return [bot for bot in {*self.known(), *self.cache} if self.source_url(bot)]

    def fetch(self, url: str) -> bytes:
        """GET a pack: https only (also across redirects), no credentials or cookies, size capped."""
        import httpx2
        headers = {'Accept': 'text/markdown, text/plain;q=0.9', 'User-Agent': 'Steve-context-pack'}
        current = https_url(url)
        try:
            with httpx2.Client(timeout=10, follow_redirects=False, headers=headers, transport=self.transport, trust_env=False) as client:
                for _ in range(4):
                    with client.stream('GET', current) as response:
                        if response.status_code in (301, 302, 303, 307, 308) and response.headers.get('location'):
                            current = https_url(urljoin(current, response.headers['location']), 'redirect')
                            continue
                        if response.status_code != 200:
                            raise FetchError(f'The source answered HTTP {response.status_code}.')
                        data = bytearray()
                        for chunk in response.iter_bytes():
                            data.extend(chunk)
                            if len(data) > MAX_BYTES:
                                raise FetchError(f'The source pack is over the {MAX_BYTES // 1024} KB limit.')
                        return bytes(data)
        except httpx2.HTTPError:
            raise FetchError('Could not reach the source. Check the internet connection.') from None
        raise FetchError('The source redirected too many times.')

    def _write(self, bot: str, raw: bytes) -> None:
        path = self.path(bot)
        temp = path.with_name(f'.{bot}.md.part')
        temp.write_bytes(raw)
        os.replace(temp, path)  # atomic: a reader sees the old pack or the new one, never half of one

    def check_source(self, bot: str) -> None:
        """Version check against the source URL; installs the source pack only when it is newer."""
        url = self.source_url(bot)
        if not url:
            return
        with self.lock:
            if bot in self.fetching:
                return
            self.fetching.add(bot)
        note = ''
        try:
            raw = self.fetch(url)
            try:
                remote, _ = parse(raw, bot)
            except PackError as exc:
                raise FetchError(f'The source pack was not used: {exc.note}') from None
            with self.lock:
                local = self.sync(bot).get('pack')
                if local is None or is_newer(remote.version, local.version):
                    self._write(bot, raw)
                    self.sync(bot)
        except FetchError as exc:
            note = str(exc)
        except OSError:
            note = 'The updated pack could not be saved.'
        finally:
            with self.lock:
                self.fetching.discard(bot)
                if bot in self.cache:
                    self.cache[bot]['fetch_note'] = note
                else:
                    self.sync(bot)
                    self.cache[bot]['fetch_note'] = note

    def refresh(self, bot: str, fetch: bool = True) -> dict:
        """Re-read the file; with a source URL, also check it for a newer version."""
        with self.lock:
            self.cache.pop(bot, None)
        self.sync(bot)
        if fetch:
            self.check_source(bot)
        return self.state(bot)

    def check_sources(self) -> None:
        for bot in self.sources():
            self.check_source(bot)


class PackWatcher:
    """Reloads packs when the bots folder changes (including an atomic replace) and checks sources every 60 s."""

    def __init__(self, packs: ContextPacks, parent=None, interval_ms: int = CHECK_SECONDS * 1000, debounce_ms: int = 250):
        from PySide6.QtCore import QFileSystemWatcher, QObject, QTimer
        self.packs = packs
        self.owner = QObject(parent)
        self.watcher = QFileSystemWatcher(self.owner)
        self.debounce = QTimer(self.owner)
        self.debounce.setSingleShot(True)
        self.debounce.setInterval(debounce_ms)
        self.debounce.timeout.connect(self.changed)
        self.watcher.directoryChanged.connect(lambda _: self.debounce.start())
        self.watcher.fileChanged.connect(lambda _: self.debounce.start())
        self.periodic = QTimer(self.owner)
        self.periodic.setInterval(interval_ms)
        self.periodic.timeout.connect(self.check_later)
        self.periodic.start()
        self.thread: threading.Thread | None = None
        self.watch()
        QTimer.singleShot(2000, self.check_later)

    def watch(self) -> None:
        """(Re)attach to the folder and every pack file: an atomic replace drops the old file's watch."""
        wanted = [str(self.packs.directory)] + [str(self.packs.path(bot)) for bot in self.packs.known() if self.packs.path(bot).exists()]
        have = set(self.watcher.directories()) | set(self.watcher.files())
        missing = [item for item in wanted if item not in have]
        if missing:
            self.watcher.addPaths(missing)

    def changed(self) -> None:
        self.packs.reload_all()
        self.watch()

    def check_later(self) -> None:
        """Version-check every pack that has a source URL, off the UI thread. Nothing runs when no source is set."""
        if self.thread and self.thread.is_alive() or not self.packs.sources():
            return
        self.thread = threading.Thread(target=self.packs.check_sources, daemon=True)
        self.thread.start()
