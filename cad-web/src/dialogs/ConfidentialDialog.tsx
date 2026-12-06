/**
 * File > Confidential access… (hosted cadsi.studio only): private costs, stage 1.
 *
 * Cost records live on the Worker beside the model, never in it: not in the source, revisions, drawings, exports, page
 * docs, comments or get_document. Each library has one Confidential Owner, named here by the library's owner with an
 * emailed code, and nobody can see or enter costs until it is set. The Confidential Owner grants access per document
 * to people the document is already shared with, revokes it, transfers the role (emailed code again) and reads the
 * audit trail. Losing every role on a document revokes access automatically.
 *
 * Every write sends x-cadsi-mode: edit, and only in Edit: Review mode refuses them here (reviewBlocksRequest) and on the
 * server. Palette: blue and orange, each with words; never red against green.
 */
import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Lock, TriangleAlert } from 'lucide-react';
import { Button, Dialog, Field } from '@/ui';
import { api } from '@/lib/api';
import { set, useApp } from '@/state/store';
import { canEdit, useCanEdit } from '@/review/review';

const BLUE = '#0072b2';
const ORANGE = '#e69f00';

/** Common ISO 4217 codes for the first (and only) library currency pick. USD is the default until one is chosen. */
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'MXN', 'JPY', 'CNY', 'AUD', 'CHF', 'INR'] as const;
const OTHER = 'OTHER';


interface Access {
  you?: string; class: string; can_read: boolean; can_write: boolean; has_confidential_access: boolean; is_confidential_owner: boolean;
  library?: { name: string; kind: string }; confidential_owner?: string | null; confidential_owner_set?: boolean;
  can_set_confidential_owner?: boolean; can_transfer?: boolean; currency?: string; currency_chosen?: boolean;
}
interface CostRecord { amount: number | null; currency: string; source_type: string | null; as_of_date: string | null; note: string | null; include_in_cost: boolean; zero_entered?: boolean; as_of_revision?: number }
interface Records { cost_revision: number; currency: string; currency_chosen: boolean; document: CostRecord | null; components: Record<string, CostRecord> }
interface Grant { email: string; scope: string; granted_at: string; note: string | null }
interface AuditEntry { at: string; action: string; actor: string; target: string | null; document_id: string | null; old_class?: string | null; new_class?: string | null; via: string }

const base = (id: string) => `/studio/costs/${encodeURIComponent(id)}`;
const write = <T,>(url: string, method: string, body: unknown) => api<T>(url, {
  method, headers: { 'Content-Type': 'application/json', ...(canEdit() ? { 'x-cadsi-mode': 'edit' } : {}) }, body: JSON.stringify(body),
});
const box = (color: string) => ({ padding: '8px 10px', borderRadius: 6, border: `1px solid ${color}`, fontSize: 13, lineHeight: 1.45 }) as const;
const input = { font: 'inherit', fontSize: 13, padding: '4px 6px', borderRadius: 4, border: '1px solid rgba(127,127,127,.45)', background: 'transparent', color: 'inherit', width: '100%' } as const;
const ACTION_WORDS: Record<string, string> = {
  confidential_owner_set: 'named Confidential Owner', confidential_owner_transferred: 'transferred Confidential Owner', confidential_owner_recovered: 'recovered Confidential Owner (operator)',
  access_granted: 'granted access', access_revoked: 'revoked access', access_revoked_role_lost: 'access ended (no role left)', currency_set: 'set the currency',
  class_set_public: 'made a model Public', class_changed_from_public: 'changed a model from Public',
};
const money = (r: CostRecord | null) => !r ? 'No cost entered' : r.amount === null ? 'No amount' : `${r.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${r.currency}${r.source_type ? ` (${r.source_type.replace('_', ' ')}${r.as_of_date ? `, ${r.as_of_date}` : ''})` : ''}${r.include_in_cost ? '' : ' · not included'}`;

function OwnerCode({ documentId, kind, me, done }: { documentId: string; kind: 'set' | 'transfer'; me: string; done: () => void }) {
  const [email, setEmail] = useState(kind === 'set' ? me : '');
  const [sent, setSent] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editing = useCanEdit();
  const run = async (step: () => Promise<void>) => { setBusy(true); setError(''); try { await step(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} id={`confidential-${kind}`}>
      <Field label={kind === 'set' ? 'Confidential Owner (email)' : 'New Confidential Owner (email)'} hint={kind === 'set' ? 'Usually you. They must already have a CAD SI account.' : 'They must already have a CAD SI account. You keep library-wide access until they revoke it.'}>
        <input style={input} type="email" value={email} disabled={!!sent || busy} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
      </Field>
      {!sent ? (
        <Button variant="primary" disabled={!editing || busy || !email.includes('@')} onClick={() => void run(async () => {
          const r = await write<{ to: string }>(`${base(documentId)}/owner/code`, 'POST', { action: kind, email: email.trim() });
          setSent(r.to);
        })}>Send code</Button>
      ) : (<>
        <div role="status" style={box(BLUE)}>We emailed a 6-digit code to {sent}. It works once, for 10 minutes.</div>
        <Field label="Code"><input style={input} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-label="Code" /></Field>
        <Button variant="primary" disabled={!editing || busy || code.length !== 6} onClick={() => void run(async () => {
          await write(`${base(documentId)}/owner/confirm`, 'POST', { action: kind, email: email.trim(), code });
          done();
        })}>Confirm</Button>
      </>)}
      {!editing && <div style={box(ORANGE)}>Switch to Edit to change this.</div>}
      {error && <div role="alert" style={box(ORANGE)}>{error}</div>}
    </div>
  );
}

function CurrencyPicker({ documentId, current, editing, onDone }: { documentId: string; current: string; editing: boolean; onDone: () => void }) {
  const [choice, setChoice] = useState(CURRENCIES.includes(current as typeof CURRENCIES[number]) ? current : OTHER);
  const [typed, setTyped] = useState(CURRENCIES.includes(current as typeof CURRENCIES[number]) ? '' : current);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picked = (choice === OTHER ? typed : choice).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  const valid = /^[A-Z]{3}$/.test(picked);
  const choose = async () => {
    if (!valid || !editing) return;
    if (!confirming) { setConfirming(true); return; }
    setBusy(true); setError('');
    try {
      await write(`${base(documentId)}/currency`, 'PUT', { currency: picked });
      onDone();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <div id="confidential-currency" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Field label="Library currency" hint="One currency for every cost in this library.">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select style={{ ...input, maxWidth: 220 }} value={choice} disabled={!editing || busy} aria-label="Library currency"
            onChange={(e) => { setChoice(e.target.value); setConfirming(false); }}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            <option value={OTHER}>Other (type a 3-letter code)</option>
          </select>
          {choice === OTHER && (
            <input style={{ ...input, maxWidth: 120, textTransform: 'uppercase' }} value={typed} maxLength={3} spellCheck={false} autoComplete="off"
              disabled={!editing || busy} aria-label="3-letter currency code" placeholder="XXX"
              onChange={(e) => { setTyped(e.target.value); setConfirming(false); }} />
          )}
        </div>
      </Field>
      {confirming && (
        <div role="alertdialog" aria-label="Currency can't be changed once chosen" style={box(ORANGE)}>
          <div style={{ display: 'flex', gap: 8 }}><TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} /><span>This library currency can&apos;t be changed once chosen.</span></div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <Button onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" disabled={!editing || busy || !valid} onClick={() => void choose()}>Choose {picked}</Button>
          </div>
        </div>
      )}
      {!confirming && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="primary" disabled={!editing || busy || !valid} onClick={() => void choose()}>Choose currency…</Button>
        </div>
      )}
      {!editing && <div style={box(ORANGE)}>Switch to Edit to choose the currency.</div>}
      {error && <div role="alert" style={box(ORANGE)}>{error}</div>}
    </div>
  );
}

export default function ConfidentialDialog({ open }: { open: boolean }) {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const editing = useCanEdit();
  const [access, setAccess] = useState<Access | null>(null);
  const [records, setRecords] = useState<Records | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [panel, setPanel] = useState<'' | 'set' | 'transfer' | 'edit' | 'audit'>('');
  const [error, setError] = useState('');
  const [grantEmail, setGrantEmail] = useState('');
  const [draft, setDraft] = useState({ amount: '', source_type: 'quote', as_of_date: '', note: '' });

  const load = useCallback(async () => {
    if (!documentId) return;
    setError('');
    try {
      const a = await api<Access>(`${base(documentId)}/access`);
      setAccess(a);
      setRecords(a.can_read ? await api<Records>(base(documentId)) : null);
      setGrants(a.is_confidential_owner ? (await api<{ grants: Grant[] }>(`${base(documentId)}/grants`)).grants : []);
    } catch (e) { setError((e as Error).message); }
  }, [documentId]);
  useEffect(() => { if (open) { setPanel(''); void load(); } }, [open, load]);
  const act = async (step: () => Promise<unknown>) => { setError(''); try { await step(); await load(); } catch (e) { setError((e as Error).message); } };

  const r = records?.document ?? null;
  const startEdit = () => { setDraft({ amount: r?.amount?.toString() ?? '', source_type: r?.source_type ?? 'quote', as_of_date: r?.as_of_date ?? new Date().toISOString().slice(0, 10), note: r?.note ?? '' }); setPanel('edit'); };
  const save = () => act(async () => {
    const amount = draft.amount.trim() === '' ? null : Number(draft.amount);
    await write(base(documentId!), 'PUT', { amount, source_type: amount === null ? null : draft.source_type, as_of_date: draft.as_of_date || null, note: draft.note.trim() || null,
      expected_cost_revision: records?.cost_revision ?? 0 });
    setPanel('');
  });

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) set({ dialog: null }); }} title="Confidential access" icon={<Lock size={20} />} width={600}
      description="Private costs for this document. They are stored beside the model, never in it, and never go on drawings, exports, page docs, comments or what Grok reads by default.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }} id="confidential-access">
        {!documentId && <div style={box(ORANGE)}>Save or open a saved document first.</div>}
        {access && <div>
          {access.library && <div><b>Library:</b> {access.library.name}{access.library.kind === 'workspace' ? ' (your workspace)' : ''}</div>}
          {access.library && <div><b>Confidential Owner:</b> {access.confidential_owner ?? <span style={{ color: ORANGE }}>⚠ not set — nobody can see or enter costs yet</span>}</div>}
          <div><b>Model class:</b> {access.class}{access.class === 'public' ? ' — anyone who can open it may read its cost' : ' — cost is protected'}</div>
          <div><b>Your access:</b> {access.is_confidential_owner ? 'Confidential Owner' : access.can_write ? 'Read and edit' : access.can_read ? 'Read only' : 'None'}</div>
          {access.currency && access.currency_chosen && <div><b>Currency:</b> {access.currency} (chosen)</div>}
        </div>}
        {access?.is_confidential_owner && access.currency_chosen === false && documentId && (
          <div style={box(BLUE)}>
            <CurrencyPicker documentId={documentId} current={access.currency ?? 'USD'} editing={editing} onDone={() => void load()} />
          </div>
        )}
        {access?.can_set_confidential_owner && panel !== 'set' && (
          <div style={box(BLUE)}>As the library owner you name its one Confidential Owner. It is confirmed with a code we email to you.
            <div style={{ marginTop: 8 }}><Button variant="primary" icon={<KeyRound size={14} />} disabled={!editing} onClick={() => setPanel('set')}>Set Confidential Owner…</Button></div></div>
        )}
        {panel === 'set' && documentId && <OwnerCode documentId={documentId} kind="set" me={access?.you ?? ''} done={() => { setPanel(''); void load(); }} />}
        {access && !access.can_read && access.confidential_owner_set !== false && <div style={box(ORANGE)}><TriangleAlert size={14} aria-hidden /> Cost data isn&apos;t available to you on this document. The Confidential Owner can grant access.</div>}

        {records && panel !== 'edit' && (
          <div style={box(BLUE)} id="confidential-records">
            <div><b>Cost</b> (currency {records.currency}{records.currency_chosen ? ', chosen' : ', default'})</div>
            {Object.keys(records.components).length === 0 && <div>{money(r)}{r?.note ? ` — ${r.note}` : ''}</div>}
            {Object.entries(records.components).map(([name, c]) => <div key={name}>{name}: {money(c)}{c.note ? ` — ${c.note}` : ''}</div>)}
            {access?.can_write && Object.keys(records.components).length === 0 && <div style={{ marginTop: 8 }}><Button disabled={!editing} onClick={startEdit}>Edit cost…</Button></div>}
          </div>
        )}
        {panel === 'edit' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }} id="confidential-edit">
            <Field label={`Amount each (${records?.currency ?? 'USD'})`}><input style={input} inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} /></Field>
            <Field label="Source"><select style={input} value={draft.source_type} onChange={(e) => setDraft({ ...draft, source_type: e.target.value })}><option value="quote">Quote</option><option value="list_price">List price</option><option value="estimate">Estimate</option></select></Field>
            <Field label="As of"><input style={input} type="date" value={draft.as_of_date} onChange={(e) => setDraft({ ...draft, as_of_date: e.target.value })} /></Field>
            <Field label="Note" hint="Required for an estimate or a zero."><input style={input} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></Field>
            <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: 8 }}><Button onClick={() => setPanel('')}>Cancel</Button><Button variant="primary" disabled={!editing} onClick={() => void save()}>Save cost</Button></div>
          </div>
        )}

        {access?.is_confidential_owner && <div id="confidential-grants">
          <b>Who else may see this document&apos;s cost</b>
          {grants.length === 0 && <div style={{ opacity: 0.8 }}>Only you.</div>}
          {grants.map((g) => <div key={g.email + g.scope} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '4px 0' }}>
            <span>{g.email} · {g.scope}{g.note ? ` · ${g.note}` : ''}</span>
            <Button size="sm" disabled={!editing} onClick={() => void act(() => write(`${base(documentId!)}/grants/revoke`, 'POST', { email: g.email }))}>Revoke</Button>
          </div>)}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <input style={input} type="email" placeholder="Email of someone this document is shared with" value={grantEmail} onChange={(e) => setGrantEmail(e.target.value)} aria-label="Grant access to" />
            <Button disabled={!editing || !grantEmail.includes('@')} onClick={() => void act(async () => { await write(`${base(documentId!)}/grants`, 'POST', { email: grantEmail.trim() }); setGrantEmail(''); })}>Grant</Button>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <Button disabled={!editing} onClick={() => setPanel(panel === 'transfer' ? '' : 'transfer')}>Transfer Confidential Owner…</Button>
            <Button onClick={() => void act(async () => { setAudit((await api<{ entries: AuditEntry[] }>(`${base(documentId!)}/audit`)).entries); setPanel('audit'); })}>Audit trail</Button>
          </div>
        </div>}
        {panel === 'transfer' && documentId && <OwnerCode documentId={documentId} kind="transfer" me="" done={() => { setPanel(''); void load(); }} />}
        {panel === 'audit' && <div id="confidential-audit" style={{ maxHeight: 220, overflow: 'auto', borderTop: '1px solid rgba(127,127,127,.3)', paddingTop: 6 }}>
          {audit.length === 0 && <div>No entries yet.</div>}
          {audit.map((e, i) => <div key={i}>{new Date(e.at).toLocaleString()} · {e.actor} {ACTION_WORDS[e.action] ?? e.action}{e.target ? ` · ${e.target}` : ''}{e.new_class ? ` (${e.old_class ?? 'unclassified'} → ${e.new_class})` : ''}</div>)}
        </div>}
        {!editing && access?.has_confidential_access && <div style={box(ORANGE)}>Review mode: you can read, not change. Switch to Edit to change costs or access.</div>}
        {error && <div role="alert" style={box(ORANGE)}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}><Button onClick={() => set({ dialog: null })}>Close</Button></div>
      </div>
    </Dialog>
  );
}
