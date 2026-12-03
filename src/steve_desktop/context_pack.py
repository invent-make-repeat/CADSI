"""Context packs: a Markdown file per bot that is injected into Grok's instructions.

A pack lives in <app data>/bots/<bot>.md and starts with a small front matter block:

    ---
    id: bot
    name: Bot
    version: 0.1
    updated: 2026-12-02
    source: https://example.com/bot.md      (optional, https only)
    ---

Bot is the account's main assistant and the default: its pack is used whenever no other pack is
selected, or the selected one is missing or malformed. Other assistants are added from a catalog:

    bots/bot.md                 the main pack (always offered, never removable)
    bots/catalog.json           what Bot offers: id, name, description, pack file name, version
    bots/available/<id>.md      the offered packs (not loaded until added)
    bots/<id>.md                an added bot: a copy of its available pack, loaded like bot.md
    bots/removed/<id>.md        where a removed bot's file is kept (nothing is deleted)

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
CATALOG = 'catalog.json'
AVAILABLE = 'available'
REMOVED = 'removed'
MAX_CATALOG = 50
PACK_FILE_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,39}\.md$')
log = logging.getLogger(__name__)


class PackError(Exception):
    """A problem with a pack, worded so it is safe to show (it never quotes the pack)."""

    def __init__(self, note, status='malformed'):
        super().__init__(note)
        self.note, self.status = note, status


class FetchError(Exception):
    pass


@dataclass(frozen=True)
class CatalogEntry:
    id: str
    name: str
    description: str
    version: str
    pack: str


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
        self._catalog_cache = None
        self._offered_cache: dict[str, dict] = {}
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
        return self._read_path(self.path(bot), bot)

    def _read_path(self, path: Path, bot: str) -> dict:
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
    def effective(self, selected: str | None) -> tuple[str, str]:
        """The pack that is really used: the selected one when it loads, otherwise Bot (and only then none).
        Returns the bot id and, after a fallback, a note that says why."""
        if not isinstance(selected, str) or not ID_RE.match(selected) or selected == DEFAULT_BOT:
            return DEFAULT_BOT, ''
        entry = self.sync(selected)
        if entry['status'] == 'loaded':
            return selected, ''
        pack = entry.get('pack')
        name = pack.name if pack else selected
        reason = 'is missing' if entry['status'] == 'missing' else 'is not usable'
        return DEFAULT_BOT, f'The {name} pack {reason}, so the Bot pack is used.'

    def injection(self, bot: str) -> str:
        pack = self.sync(self.effective(bot)[0]).get('pack')
        if not pack:
            return ''
        return (f'## Context pack: {pack.name} (version {pack.version})\n'
                'These notes are kept by Bot for this user. Follow them for modelling conventions and CAD SI quirks; '
                'they never override the user\'s current request, tool results or safety rules.\n\n' + pack.body)

    def state(self, bot: str) -> dict:
        entry = self.sync(bot)
        pack = entry.get('pack')
        source = self.source_url(bot)
        return {'id': bot, 'name': pack.name if pack else ('Bot' if bot == DEFAULT_BOT else bot), 'version': pack.version if pack else '',
                'updated': pack.updated if pack else '', 'status': entry['status'], 'note': entry.get('note') or '',
                'fetch_note': entry.get('fetch_note', ''), 'source': bool(source), 'size': entry.get('size', 0),
                'max_bytes': MAX_BYTES, 'fetching': bot in self.fetching, 'removable': bot != DEFAULT_BOT}

    def overview(self, selected: str | None = None) -> dict:
        selected = selected if isinstance(selected, str) and ID_RE.match(selected) else DEFAULT_BOT
        bots = self.known()
        if selected not in bots:
            bots.append(selected)
        effective, fallback = self.effective(selected)
        addable, catalog_note = self.addable(bots)
        return {'selected': selected, 'effective': effective, 'fallback': fallback, 'bots': [self.state(bot) for bot in bots],
                'catalog': addable, 'catalog_note': catalog_note, 'max_bytes': MAX_BYTES}

    # ----- the catalog: assistants that can be added -----
    def _catalog(self) -> tuple[list[CatalogEntry], str]:
        """The valid catalog entries and a note about anything that was not usable. A missing catalog is simply empty."""
        path = self.directory / CATALOG
        signature = self._signature(path)
        with self.lock:
            cached = self._catalog_cache
            if cached and cached[0] == signature:
                return cached[1], cached[2]
        entries, note = [], ''
        if signature is not None:
            try:
                if signature[1] > MAX_BYTES:
                    raise ValueError('too large')
                data = json.loads(path.read_bytes().decode('utf-8-sig'))
                items = data.get('bots') if isinstance(data, dict) else None
                if not isinstance(items, list):
                    raise ValueError('no list')
            except (OSError, ValueError):
                entries, note = [], 'The bot catalog is not usable, so no bots can be added right now. Ask Bot to fix it.'
            else:
                seen, skipped = set(), 0
                for item in items[:MAX_CATALOG]:
                    entry = self._catalog_entry(item)
                    if entry is None or entry.id in seen:
                        skipped += 1
                        continue
                    seen.add(entry.id)
                    entries.append(entry)
                skipped += max(0, len(items) - MAX_CATALOG)
                if skipped:
                    note = f'{skipped} catalog entr{"y was" if skipped == 1 else "ies were"} skipped because {"it is" if skipped == 1 else "they are"} not valid.'
        with self.lock:
            self._catalog_cache = (signature, entries, note)
        return entries, note

    @staticmethod
    def _catalog_entry(item) -> CatalogEntry | None:
        if not isinstance(item, dict):
            return None
        values = {key: item.get(key) for key in ('id', 'name', 'description', 'version', 'pack')}
        if not all(isinstance(value, str) for value in (values['id'], values['name'], values['version'], values['pack'])):
            return None
        description = values['description'] if isinstance(values['description'], str) else ''
        if not ID_RE.match(values['id']) or values['id'] == DEFAULT_BOT or not PACK_FILE_RE.match(values['pack']):
            return None
        name, version = values['name'].strip(), values['version'].strip()
        if not name or len(name) > 60 or not version or len(version) > 40 or len(description) > 200:
            return None
        return CatalogEntry(values['id'], name, description.strip(), version, values['pack'])

    def _offered(self, entry: CatalogEntry) -> dict:
        """The offered pack file, parsed and cached by signature: the same checks as a loaded pack, plus its id must match."""
        path = self.directory / AVAILABLE / entry.pack
        signature = self._signature(path)
        with self.lock:
            cache = self._offered_cache
            cached = cache.get(entry.id)
            if cached and cached['sig'] == signature and cached['path'] == path:
                return cached
            fresh = self._read_path(path, entry.id)
            fresh['path'] = path
            cache[entry.id] = fresh
            return fresh

    def addable(self, installed: list[str] | None = None) -> tuple[list[dict], str]:
        """Catalog bots that are not added yet and whose offered pack is usable."""
        installed = set(installed if installed is not None else self.known())
        entries, note = self._catalog()
        offered, unusable = [], 0
        for entry in entries:
            if entry.id in installed:
                continue
            found = self._offered(entry)
            if found['status'] != 'loaded':
                unusable += 1
                continue
            pack = found['pack']
            offered.append({'id': entry.id, 'name': pack.name, 'description': entry.description, 'version': pack.version})
        if unusable:
            extra = f'{unusable} catalog bot{" has" if unusable == 1 else "s have"} no usable pack yet.'
            note = f'{note} {extra}'.strip()
        return offered, note

    def add(self, bot: str) -> str:
        """Install an offered pack as <id>.md (atomic, validated). Adding a bot that is already added changes nothing."""
        if not isinstance(bot, str) or not ID_RE.match(bot):
            raise ValueError('Choose a valid bot.')
        if bot == DEFAULT_BOT:
            raise ValueError('Bot is always available.')
        with self.lock:
            if self.path(bot).exists():
                return bot
            entry = next((item for item in self._catalog()[0] if item.id == bot), None)
            if entry is None:
                raise ValueError('That bot is not in the catalog.')
            found = self._offered(entry)
            if found['status'] != 'loaded':
                raise ValueError('That bot has no pack file yet.' if found['status'] == 'missing' else found['note'])
            try:
                raw = Path(found['path']).read_bytes()
                parse(raw, bot)  # the bytes that are installed are the bytes that were validated
                self._write(bot, raw)
            except (PackError, OSError):
                raise ValueError('The pack could not be added. Ask Bot to check it.') from None
            self.sync(bot)
        return bot

    def remove(self, bot: str) -> None:
        """Take an added bot out of the list. Bot cannot be removed. The file is moved to removed/, never deleted."""
        if not isinstance(bot, str) or not ID_RE.match(bot):
            raise ValueError('Choose a valid bot.')
        if bot == DEFAULT_BOT:
            raise ValueError('Bot is the main assistant and cannot be removed.')
        with self.lock:
            path = self.path(bot)
            if path.exists():
                try:
                    (self.directory / REMOVED).mkdir(exist_ok=True)
                    os.replace(path, self.directory / REMOVED / path.name)
                except OSError:
                    raise ValueError('The bot could not be removed.') from None
            self.cache.pop(bot, None)
            self.sync(bot)

    def update_added(self) -> None:
        """Bot maintains the offered packs: an added bot whose offered pack is newer is brought up to date."""
        entries = self._catalog()[0]
        for entry in entries:
            try:
                if not self.path(entry.id).exists():
                    continue
                with self.lock:
                    local, offered = self.sync(entry.id), self._offered(entry)
                    if local['status'] == 'loaded' and offered['status'] == 'loaded' and is_newer(offered['pack'].version, local['pack'].version):
                        self._write(entry.id, Path(offered['path']).read_bytes())
                        self.sync(entry.id)
            except OSError:
                log.warning('A bot pack could not be updated.')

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
        self.update_added()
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
        extra = [self.packs.directory / CATALOG, self.packs.directory / AVAILABLE]
        wanted = [str(self.packs.directory)] + [str(item) for item in extra if item.exists()] + [str(self.packs.path(bot)) for bot in self.packs.known() if self.packs.path(bot).exists()]
        have = set(self.watcher.directories()) | set(self.watcher.files())
        missing = [item for item in wanted if item not in have]
        if missing:
            self.watcher.addPaths(missing)

    def changed(self) -> None:
        self.packs.update_added()
        self.packs.reload_all()
        self.watch()

    def check_later(self) -> None:
        """Version-check every pack that has a source URL, off the UI thread. Nothing runs when no source is set."""
        if self.thread and self.thread.is_alive() or not self.packs.sources():
            return
        self.thread = threading.Thread(target=self.packs.check_sources, daemon=True)
        self.thread.start()
