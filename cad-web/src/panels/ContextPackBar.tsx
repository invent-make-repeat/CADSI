import { useCallback, useEffect, useRef, useState } from 'react';
import { BookText, RefreshCw, TriangleAlert } from 'lucide-react';
import { IconButton, Spinner } from '@/ui';
import { api } from '@/lib/api';
import styles from './ContextPackBar.module.css';

export type PackState = { id: string; name: string; version: string; updated: string; status: string; note: string; fetch_note: string; source: boolean; size: number; max_bytes: number; fetching: boolean };
type Overview = { selected: string; bots: PackState[]; max_bytes: number };
const BASE = '/v1/assistant/context-packs';

/** The context pack Grok reads with each message: a bot picker, the pack name and version, and a Refresh button.
 *  The file is re-read when a document opens and every few seconds while this panel shows; an update applies to the next message. */
export default function ContextPackBar({ documentId }: { documentId: string | null }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const closed = useRef(false);
  const load = useCallback(async () => {
    try { const next = await api<Overview>(BASE); if (!closed.current) { setOverview(next); setError(''); } }
    catch (caught) { if (!closed.current) setError((caught as Error).message); }
  }, []);
  const refresh = useCallback(async () => {
    setBusy(true);
    try { const next = await api<Overview>(`${BASE}/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); if (!closed.current) { setOverview(next); setError(''); } }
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
    try { setOverview(await api<Overview>(`${BASE}/selected`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bot }) })); }
    catch (caught) { setError((caught as Error).message); }
  };
  const current = overview?.bots.find((item) => item.id === overview.selected);
  const loaded = current?.status === 'loaded';
  const warn = !!current && ['too_large', 'malformed', 'error'].includes(current.status);
  const note = error || current?.note || '';
  return <div className={styles.bar} role="group" aria-label="Context pack" data-status={current?.status ?? 'loading'} data-testid="context-pack-bar">
    <span className={styles.label}>
      {warn ? <TriangleAlert size={12} aria-hidden /> : <BookText size={12} aria-hidden />}
      {current ? (loaded
        ? <span data-testid="context-pack-label">Context pack: <strong>{current.name}</strong> v{current.version}</span>
        : <span data-testid="context-pack-label">{warn ? 'Warning: ' : ''}{current.status === 'missing' ? 'No context pack' : 'Context pack not used'}</span>)
        : <span>Context pack…</span>}
    </span>
    <span className={styles.spacer} />
    {overview && <select className={styles.select} aria-label="Bot" value={overview.selected} onChange={(event) => void choose(event.target.value)}>
      {overview.bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>}
    {busy || current?.fetching ? <Spinner size={12} /> : null}
    <IconButton label="Refresh context pack" onClick={() => void refresh()} disabled={busy}><RefreshCw size={12} /></IconButton>
    {note && <span className={styles.note} role={warn || error ? 'alert' : 'status'}>{note}{current?.fetch_note ? ` ${current.fetch_note}` : ''}</span>}
    {!note && current?.fetch_note && <span className={styles.note} role="status">{current.fetch_note}</span>}
  </div>;
}
