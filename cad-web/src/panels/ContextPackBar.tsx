import { useCallback, useEffect, useRef, useState } from 'react';
import { BookText, Plus, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { IconButton, Spinner } from '@/ui';
import { api } from '@/lib/api';
import styles from './ContextPackBar.module.css';

export type PackState = { id: string; name: string; version: string; updated: string; status: string; note: string; fetch_note: string; source: boolean; size: number; max_bytes: number; fetching: boolean; removable: boolean };
export type CatalogBot = { id: string; name: string; description: string; version: string };
type Overview = { selected: string; effective: string; fallback: string; bots: PackState[]; catalog: CatalogBot[]; catalog_note: string; max_bytes: number };
const BASE = '/v1/assistant/context-packs';
const ADD = '__add__';
const post = (path: string, body: object) => api<Overview>(`${BASE}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The context pack Grok reads with each message. Bot, the account's main assistant, is the default. The picker lists
 *  the packs added so far, then "Add bot…" opens the other assistants that can be added. The file is re-read when a
 *  document opens and every few seconds while this panel shows; an update applies to the next message.
 *  Colours are blue (add) and orange (remove) and every state also has words or an icon, never red against green. */
export default function ContextPackBar({ documentId }: { documentId: string | null }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const closed = useRef(false);
  const load = useCallback(async () => {
    try { const next = await api<Overview>(BASE); if (!closed.current) { setOverview(next); setError(''); } }
    catch (caught) { if (!closed.current) setError((caught as Error).message); }
  }, []);
  const refresh = useCallback(async () => {
    setBusy(true);
    try { const next = await post('refresh', {}); if (!closed.current) { setOverview(next); setError(''); } }
    catch (caught) { if (!closed.current) setError((caught as Error).message); }
    finally { if (!closed.current) setBusy(false); }
  }, []);
  useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);
  useEffect(() => { void refresh(); }, [refresh, documentId]); // refresh when a document opens
  useEffect(() => {
    const timer = setInterval(() => void load(), 5000);
    const focus = () => void load();
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [load]);
  const choose = async (bot: string) => {
    if (bot === ADD) { setPicking(true); setConfirming(false); return; }
    setPicking(false); setConfirming(false);
    try { setOverview(await api<Overview>(`${BASE}/selected`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bot }) })); setError(''); }
    catch (caught) { setError((caught as Error).message); }
  };
  const change = async (path: 'add' | 'remove', bot: string) => {
    setBusy(true);
    try { setOverview(await post(path, { bot })); setError(''); setPicking(false); setConfirming(false); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const catalog = overview?.catalog ?? []; // an older app answers without a catalog until it is restarted
  const selected = overview?.bots.find((item) => item.id === overview.selected);
  const used = overview?.bots.find((item) => item.id === (overview.effective ?? overview.selected)); // the pack Grok really reads
  const loaded = used?.status === 'loaded';
  const fellBack = !!overview?.fallback;
  const warn = fellBack || (!!used && ['too_large', 'malformed', 'error'].includes(used.status));
  const note = error || overview?.fallback || (selected?.id === used?.id ? used?.note : '') || '';
  const value = overview && overview.bots.some((item) => item.id === overview.selected) ? overview.selected : (overview?.effective ?? overview?.selected);
  return <div className={styles.bar} role="group" aria-label="Context pack" data-status={used?.status ?? 'loading'} data-fallback={fellBack || undefined} data-testid="context-pack-bar">
    <span className={styles.label}>
      {warn ? <TriangleAlert size={12} aria-hidden /> : <BookText size={12} aria-hidden />}
      {used ? (loaded
        ? <span data-testid="context-pack-label">{fellBack ? 'Using' : 'Context pack:'} <strong>{used.name}</strong> v{used.version}</span>
        : <span data-testid="context-pack-label">{warn ? 'Warning: ' : ''}{used.status === 'missing' ? 'No context pack' : 'Context pack not used'}</span>)
        : <span>Context pack…</span>}
    </span>
    <span className={styles.spacer} />
    {overview && <select className={styles.select} aria-label="Bot" value={picking ? ADD : value} onChange={(event) => void choose(event.target.value)}>
      {overview.bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      <option value={ADD}>Add bot…</option>
    </select>}
    {selected?.removable && !picking && !confirming && <button type="button" className={styles.remove} onClick={() => setConfirming(true)} disabled={busy} aria-label={`Remove ${selected.name}`} data-testid="context-pack-remove"><X size={11} aria-hidden /> Remove</button>}
    {busy || used?.fetching ? <Spinner size={12} /> : null}
    <IconButton label="Refresh context pack" onClick={() => void refresh()} disabled={busy}><RefreshCw size={12} /></IconButton>
    {confirming && selected && <div className={styles.confirm} role="alertdialog" aria-label={`Remove ${selected.name}`} data-testid="context-pack-confirm">
      <span>Remove <strong>{selected.name}</strong> from this list? You can add it again later. The Bot pack is used instead.</span>
      <button type="button" className={styles.remove} onClick={() => void change('remove', selected.id)} disabled={busy}>Remove {selected.name}</button>
      <button type="button" className={styles.plain} onClick={() => setConfirming(false)}>Keep</button>
    </div>}
    {picking && overview && <div className={styles.picker} role="region" aria-label="Add a bot" data-testid="context-pack-picker">
      <strong className={styles.pickerTitle}>Add a bot</strong>
      {catalog.length === 0
        ? <span className={styles.note}>{overview.catalog_note || 'Every assistant Bot offers is already added.'}</span>
        : <ul className={styles.list}>
          {catalog.map((item) => <li key={item.id} className={styles.item}>
            <span className={styles.itemText}><strong>{item.name}</strong> <span className={styles.version}>v{item.version}</span><br /><span>{item.description}</span></span>
            <button type="button" className={styles.add} onClick={() => void change('add', item.id)} disabled={busy} aria-label={`Add ${item.name}`}><Plus size={11} aria-hidden /> Add</button>
          </li>)}
        </ul>}
      {catalog.length > 0 && overview.catalog_note && <span className={styles.note}>{overview.catalog_note}</span>}
      <button type="button" className={styles.plain} onClick={() => setPicking(false)}>Cancel</button>
    </div>}
    {note && <span className={styles.note} role={warn || error ? 'alert' : 'status'}>{note}{selected?.fetch_note && selected.id === used?.id ? ` ${selected.fetch_note}` : ''}</span>}
    {!note && selected?.fetch_note && <span className={styles.note} role="status">{selected.fetch_note}</span>}
  </div>;
}
