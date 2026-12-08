/**
 * Hosted CAD SI workspace ownership transfer. The owner's card (Settings → Workspace (owner) → Sign-in & sessions) checks
 * the other account first (what would move, and anything that would collide), then offers the workspace after the typed
 * confirmation. The offered account sees a banner at the top of Settings with Accept and Decline. The Worker checks every
 * step again (owner only to offer; only the offered account to accept). Colorblind-safe: blue and orange, with words and shapes.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/ui';
import { api, json } from '@/lib/api';
import { askConfirm, askText } from '@/ui/confirm';
import { useAccount } from '@/auth/auth';
import { Card } from '../ui';
import styles from './OwnerSettings.module.css';

const TRANSFER_API = '/studio/owner/transfer';
const OWNERSHIP_API = '/studio/ownership';
interface Clash { code: string; message: string; count: number }
interface Preflight { target: { email: string }; confirm: string; clashes: Clash[]; r2: { page_blobs: number; library_files: number };
  moves: { folders_and_documents: number; agent_library_files: number; page_docs: number; products: number; confidential_and_cost_records: number; shares_given: number } }
interface Pending { email: string | null; expires_at: string }
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function TransferOwnership() {
  const [email, setEmail] = useState('');
  const [pre, setPre] = useState<Preflight | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => { void api<{ pending: Pending | null }>(TRANSFER_API).then((r) => setPending(r.pending)).catch(() => undefined); }, []);
  const check = async () => {
    setBusy(true); setNote(null); setPre(null);
    try { setPre(await api<Preflight>(`${TRANSFER_API}/preflight?email=${encodeURIComponent(email.trim())}`)); }
    catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  const offer = async () => {
    if (!pre) return;
    const typed = await askText({ title: 'Transfer workspace ownership?', detail: `${pre.target.email} becomes the workspace owner once they accept, and everything you own moves to that account. You become an ordinary user. Type ${pre.confirm} to confirm.`,
      action: 'Offer ownership', text: { label: 'Confirmation', placeholder: pre.confirm } });
    if (typed === null) return;
    if (typed.trim() !== pre.confirm) { setNote({ text: `Not offered: type ${pre.confirm} exactly.`, warn: true }); return; }
    setBusy(true); setNote(null);
    try {
      const r = await api<{ pending: Pending }>(TRANSFER_API, json('POST', { email: pre.target.email, confirm: pre.confirm }));
      setPending(r.pending); setPre(null); setEmail('');
      setNote({ text: 'Offered. Sign in with the other account and open Settings to accept.' });
    } catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  const cancel = async () => {
    if (!await askConfirm({ title: 'Withdraw the offer?', detail: 'The other account can no longer accept it. Nothing has moved.', action: 'Withdraw offer' })) return;
    setBusy(true);
    try { await api(TRANSFER_API, { method: 'DELETE' }); setPending(null); setNote({ text: 'Offer withdrawn.' }); }
    catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  return <Card title="Transfer ownership" id="owner-transfer" description="Make another CAD SI account the workspace owner and move everything you own to it: folders, documents, the agent library, page docs, Products, private costs and the shares you gave. Your sign-ins, agent tokens and connected apps stay with you. The other account must have signed in once and should be empty.">
    {pending ? <div className={styles.actions} id="owner-transfer-pending">
      <span className={styles.badge}>● Offered to {pending.email ?? 'another account'}</span>
      <span className={styles.hint}>Until {when(pending.expires_at)}</span>
      <Button disabled={busy} onClick={() => void cancel()} id="owner-transfer-cancel">Withdraw offer</Button>
    </div> : <>
      <div className={styles.actions}>
        <label htmlFor="owner-transfer-email" className={styles.hint}>Other account’s email</label>
        <input id="owner-transfer-email" className={`${styles.input} ${styles.wide}`} type="email" value={email} placeholder="name@example.com" autoComplete="off" spellCheck={false}
          onChange={(event) => { setEmail(event.target.value); setPre(null); setNote(null); }} onKeyDown={(event) => { if (event.key === 'Enter' && email.trim()) void check(); }} />
        <Button disabled={busy || !email.trim()} onClick={() => void check()} id="owner-transfer-check">Check</Button>
      </div>
      {pre ? <div id="owner-transfer-preflight">
        <ul className={styles.list}>
          <li>{pre.moves.folders_and_documents} folders and documents with a recorded owner (plus everything else in the workspace that has none)</li>
          <li>{pre.moves.agent_library_files} agent library files · {pre.moves.page_docs} page docs · {pre.moves.products} Products</li>
          <li>{pre.moves.confidential_and_cost_records} private cost and confidential records · {pre.moves.shares_given} shares you gave</li>
          <li>{pre.r2.page_blobs + pre.r2.library_files} stored files to copy to the other account ({pre.r2.page_blobs} used by page docs · {pre.r2.library_files} agent library)</li>
        </ul>
        {pre.clashes.length ? <div className={styles.message} data-tone="warn" role="alert" id="owner-transfer-clashes">
          ▲ This can’t be transferred: both accounts hold something that would collide.
          <ul>{pre.clashes.map((c) => <li key={c.code}>{c.message} ({c.count})</li>)}</ul>
        </div> : <div className={styles.actions}>
          <Button variant="primary" disabled={busy} onClick={() => void offer()} id="owner-transfer-offer">Transfer ownership…</Button>
        </div>}
      </div> : null}
    </>}
    {note ? <p className={styles.message} data-tone={note.warn ? 'warn' : undefined} role="status">{note.warn ? '▲ ' : '● '}{note.text}</p> : null}
  </Card>;
}

/** Top of Settings, for the account a workspace ownership offer waits for (/v1/me ownership_offered). */
export function OwnershipOffer() {
  const offered = useAccount((state) => state.account?.ownership_offered === true);
  const [info, setInfo] = useState<{ from: string | null; expires_at: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => { if (offered) void api<{ offered: boolean; from: string | null; expires_at: string | null }>(OWNERSHIP_API).then((r) => setInfo(r.offered ? r : null)).catch(() => undefined); }, [offered]);
  if (!offered || !info) return null;
  const act = async (action: 'accept' | 'decline') => {
    if (action === 'accept' && !await askConfirm({ title: 'Accept workspace ownership?', detail: 'You become the workspace owner and everything the current owner has moves to your account. This can take a moment.', action: 'Accept' })) return;
    setBusy(true); setNote(null);
    try {
      await api(`${OWNERSHIP_API}/${action}`, json('POST', {}));
      if (action === 'accept') { location.reload(); return; }
      useAccount.setState((state) => ({ account: state.account ? { ...state.account, ownership_offered: false } : state.account }));
    } catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  return <div className={styles.offer} id="ownership-offer" role="region" aria-label="Workspace ownership offered to you">
    <b>◆ Workspace ownership offered to you</b>
    <span className={styles.hint}>{info.from ? `From ${info.from}. ` : ''}{info.expires_at ? `Open until ${when(info.expires_at)}.` : ''} Accepting moves everything the current owner has to your account.</span>
    <div className={styles.actions}>
      <Button variant="primary" disabled={busy} onClick={() => void act('accept')} id="ownership-accept">{busy ? 'Working…' : 'Accept'}</Button>
      <Button disabled={busy} onClick={() => void act('decline')} id="ownership-decline">Decline</Button>
      {note ? <span className={styles.message} data-tone="warn" role="alert">▲ {note.text}</span> : null}
    </div>
  </div>;
}
