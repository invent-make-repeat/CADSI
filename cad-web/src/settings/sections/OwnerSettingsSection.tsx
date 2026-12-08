/**
 * Settings → Workspace (owner), hosted CAD SI: the workspace owner's settings for everyone who signs in. Shown only to the
 * owner (/v1/me workspace_owner); the Worker refuses everyone else (403 owner_only on /studio/owner/*), so hiding here is
 * only for looks. Allowed email domains are hashed (SHA-256) in this browser before they're sent: the server never gets
 * or keeps a domain name. Colors are colorblind-safe (blue, orange, purple), always with a word and a shape.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Button, Spinner } from '@/ui';
import { ApiError, api, json } from '@/lib/api';
import { askConfirm, askText } from '@/ui/confirm';
import { openStudioFeedback } from '@/feedback/studioFeedback';
import { settingsSections } from '../registry';
import { Card, SettingsPage } from '../ui';
import { DOMAIN_OK, hashDomain, normalizeDomain } from '../ownerDomains';
import styles from './OwnerSettings.module.css';
import { TransferOwnership } from './OwnershipTransfer';

type Num = 'session_hours' | 'agent_token_default_days' | 'agent_token_max_days' | 'mcp_access_minutes' | 'mcp_refresh_days' | 'agent_requests_per_hour' | 'agent_mints_per_hour';
export interface OwnerView {
  settings: Record<Num, number> & { exports_off: boolean; updated_at?: string | null };
  bounds: Record<Num, [number, number, number]>;
  domains: { builtin: string[]; added: string[]; removed: string[]; effective: string[]; own: string; max: number };
  exports: { off: boolean; locked: boolean; note: string };
  sign_out_confirm: string;
  sessions: { active: number };
}

const OWNER_API = '/studio/owner';
const useOwner = create<{ view: OwnerView | null; error: string }>(() => ({ view: null, error: '' }));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
async function load() {
  try { useOwner.setState({ view: await api<OwnerView>(`${OWNER_API}/settings`), error: '' }); }
  catch (error) { useOwner.setState({ error: error instanceof ApiError && error.status === 403 ? 'Only the workspace owner can see these settings.' : messageOf(error) }); }
}

const FIELDS: Record<Num, { label: string; unit: string; hint?: (value: number) => string }> = {
  session_hours: { label: 'Sign-in lasts', unit: 'hours', hint: (v) => (v >= 24 ? `${+(v / 24).toFixed(1)} days` : `${v} hours`) },
  agent_token_default_days: { label: 'Agent token default', unit: 'days' },
  agent_token_max_days: { label: 'Agent token longest', unit: 'days' },
  mcp_access_minutes: { label: 'Connector access token', unit: 'minutes' },
  mcp_refresh_days: { label: 'Connector refresh token', unit: 'days' },
  agent_requests_per_hour: { label: 'Agent requests', unit: 'per hour' },
  agent_mints_per_hour: { label: 'New agent tokens', unit: 'per hour' },
};

function Numbers({ view, fields, id }: { view: OwnerView; fields: Num[]; id: string }) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => { setDraft(Object.fromEntries(fields.map((field) => [field, String(view.settings[field])]))); }, [view, fields.join()]);
  const changed = fields.filter((field) => draft[field] !== undefined && draft[field] !== String(view.settings[field]));
  const bad = fields.filter((field) => {
    const value = Number(draft[field]); const [min, max] = view.bounds[field];
    return !Number.isInteger(value) || value < min || value > max;
  });
  const save = async () => {
    setSaving(true); setNote(null);
    try {
      const next = await api<OwnerView>(`${OWNER_API}/settings`, json('PUT', Object.fromEntries(changed.map((field) => [field, Number(draft[field])]))));
      useOwner.setState({ view: next }); setNote({ text: 'Saved. New sign-ins and new tokens use these; existing ones keep theirs.' });
    } catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setSaving(false);
  };
  return <>
    <div className={styles.grid} id={id}>
      {fields.map((field) => {
        const [min, max, def] = view.bounds[field]; const value = Number(draft[field]); const meta = FIELDS[field];
        const out = bad.includes(field);
        return <div className={styles.field} key={field}>
          <label htmlFor={`owner-${field}`}>{meta.label}</label>
          <div className={styles.inline}>
            <input id={`owner-${field}`} className={styles.input} type="number" min={min} max={max} step={1} value={draft[field] ?? ''} aria-invalid={out || undefined}
              onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
            <span>{meta.unit}</span>
          </div>
          <span className={styles.hint}>{out ? <><b>▲ Out of range.</b> </> : meta.hint && Number.isFinite(value) ? `${meta.hint(value)}. ` : ''}From {min} to {max}; default {def}.</span>
        </div>;
      })}
    </div>
    <div className={styles.actions}>
      <Button variant="primary" disabled={!changed.length || bad.length > 0 || saving} onClick={() => void save()} id={`${id}-save`}>{saving ? 'Saving…' : 'Save'}</Button>
      {changed.length ? <Button disabled={saving} onClick={() => setDraft(Object.fromEntries(fields.map((field) => [field, String(view.settings[field])])))}>Undo changes</Button> : null}
      {note ? <span className={styles.message} data-tone={note.warn ? 'warn' : undefined} role="status">{note.warn ? '▲ ' : '● '}{note.text}</span> : null}
    </div>
  </>;
}

function Sessions({ view }: { view: OwnerView }) {
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  const signOut = async (scope: 'me' | 'everyone') => {
    setNote(null);
    if (scope === 'me') {
      if (!await askConfirm({ title: 'Sign yourself out everywhere?', detail: 'Ends your sign-ins on every browser, this one too. Your agent and connector tokens keep working.', action: 'Sign me out everywhere' })) return;
    } else {
      const typed = await askText({ title: 'Sign everyone out?', detail: `Ends every person's sign-in, yours too. Everyone signs in again with an emailed code. Agent and connector tokens keep working. Type ${view.sign_out_confirm} to confirm.`,
        action: 'Sign everyone out', text: { label: 'Confirmation', placeholder: view.sign_out_confirm } });
      if (typed === null) return;
      if (typed.trim() !== view.sign_out_confirm) { setNote({ text: `Not signed out: type ${view.sign_out_confirm} exactly.`, warn: true }); return; }
    }
    try {
      await api(`${OWNER_API}/sign-out`, json('POST', scope === 'me' ? { scope } : { scope, confirm: view.sign_out_confirm }));
      location.reload();   // this browser's sign-in ended too
    } catch (error) { setNote({ text: messageOf(error), warn: true }); }
  };
  return <>
    <Card title="Sign-in length" id="owner-session-length" description="How long a sign-in lasts before CAD SI asks for a new emailed code. Changing it applies to new sign-ins; people already signed in keep the expiry they got.">
      <Numbers view={view} fields={['session_hours']} id="owner-session-fields" />
    </Card>
    <Card title="Sign out everywhere" id="owner-sign-out" description={`${view.sessions.active} active sign-in${view.sessions.active === 1 ? '' : 's'} now, across everyone.`}>
      <div className={styles.actions}>
        <Button onClick={() => void signOut('me')} id="owner-sign-out-me">Sign me out everywhere…</Button>
        <Button onClick={() => void signOut('everyone')} id="owner-sign-out-everyone">Sign everyone out…</Button>
        {note ? <span className={styles.message} data-tone={note.warn ? 'warn' : undefined} role="status">{note.warn ? '▲ ' : '● '}{note.text}</span> : null}
      </div>
    </Card>
    <TransferOwnership />
  </>;
}

function Domains({ view }: { view: OwnerView }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  const domain = normalizeDomain(text);
  const add = async () => {
    if (!DOMAIN_OK.test(domain)) { setNote({ text: 'That doesn’t look like an email domain (like example.com).', warn: true }); return; }
    setBusy(true); setNote(null);
    try {
      const hash = await hashDomain(domain);
      if (view.domains.effective.includes(hash)) { setNote({ text: 'That domain can already sign in.' }); setText(''); }
      else { useOwner.setState({ view: await api<OwnerView>(`${OWNER_API}/domains`, json('POST', { hash })) }); setText(''); setNote({ text: 'Added. People with that email domain can sign in now.' }); }
    } catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  const remove = async (hash: string) => {
    if (!await askConfirm({ title: 'Stop allowing this domain?', detail: 'New sign-ins from it are refused. People already signed in keep their sign-in until it ends (use Sign everyone out to end it now).', action: 'Stop allowing' })) return;
    setBusy(true); setNote(null);
    try { useOwner.setState({ view: await api<OwnerView>(`${OWNER_API}/domains/${hash}`, { method: 'DELETE' }) }); setNote({ text: 'Removed.' }); }
    catch (error) { setNote({ text: messageOf(error), warn: true }); }
    setBusy(false);
  };
  const builtin = new Set(view.domains.builtin);
  return <Card title="Allowed email domains" id="owner-domains-list" description="Only people whose email is at one of these domains can sign in. CAD SI keeps each domain only as a SHA-256 hash, so the names aren’t shown; type a domain to add it (it’s hashed in this browser first).">
    <ul className={styles.list} id="owner-domains-hashes">
      {view.domains.effective.map((hash) => <li key={hash} data-hash={hash}>
        <span className={styles.hash} title={hash}>{hash.slice(0, 12)}…{hash.slice(-6)}</span>
        {hash === view.domains.own ? <span className={styles.badge} data-tone="own">◆ Your domain</span> : null}
        <span className={styles.badge}>{builtin.has(hash) ? '■ Built in' : '● Added'}</span>
        <span style={{ flex: 1 }} />
        <Button size="sm" disabled={busy || hash === view.domains.own || view.domains.effective.length <= 1} onClick={() => void remove(hash)}
          title={hash === view.domains.own ? 'Your own sign-in domain can’t be removed.' : undefined}>Remove</Button>
      </li>)}
    </ul>
    <div className={styles.actions}>
      <label htmlFor="owner-domain-new" className={styles.hint}>Add a domain</label>
      <input id="owner-domain-new" className={`${styles.input} ${styles.wide}`} value={text} placeholder="example.com" autoComplete="off" spellCheck={false}
        onChange={(event) => { setText(event.target.value); setNote(null); }} onKeyDown={(event) => { if (event.key === 'Enter') void add(); }} />
      <Button variant="primary" disabled={busy || !domain} onClick={() => void add()} id="owner-domain-add">Add</Button>
      {note ? <span className={styles.message} data-tone={note.warn ? 'warn' : undefined} role="status">{note.warn ? '▲ ' : '● '}{note.text}</span> : null}
    </div>
    <p className={styles.hint}>{view.domains.effective.length} allowed; up to {view.domains.max} added.</p>
  </Card>;
}

function Exports({ view }: { view: OwnerView }) {
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  const turnOn = async () => {
    if (!await askConfirm({ title: 'Turn exports on?', detail: 'Exports would let people and agents take models, drawings and files off the server.', action: 'Turn exports on' })) return;
    try { useOwner.setState({ view: await api<OwnerView>(`${OWNER_API}/settings`, json('PUT', { exports_off: false })) }); }
    catch (error) { setNote({ text: messageOf(error), warn: true }); }
  };
  return <Card title="Exports" id="owner-exports-state" description={view.exports.note}>
    <div className={styles.state} id="owner-exports-now">
      <span className={styles.badge} data-tone={view.exports.off ? undefined : 'warn'}>{view.exports.off ? '■ Off' : '▲ On'}</span>
      <b>{view.exports.off ? 'Exports are off: nothing can be exported off the server.' : 'Exports are on.'}</b>
    </div>
    <div className={styles.actions}>
      <Button onClick={() => void turnOn()} disabled={!view.exports.off} id="owner-exports-toggle">Turn exports on…</Button>
      {view.exports.locked ? <span className={styles.hint}>Locked off in this build: the server refuses turning them on.</span> : null}
      {note ? <span className={styles.message} data-tone="warn" role="status">▲ {note.text}</span> : null}
    </div>
  </Card>;
}

export default function OwnerSettingsSection({ section: id }: { section: string }) {
  const section = settingsSections().find((item) => item.id === id);
  const { view, error } = useOwner();
  useEffect(() => { if (id !== 'owner-feedback') void load(); }, [id]);
  if (!section) return null;
  if (id === 'owner-feedback') {
    return <SettingsPage section={section}>
      <Card title="Feedback queue" id="owner-feedback-queue" description="Every report people send waits here for you to approve or turn down. Approving only records your decision.">
        <div className={styles.actions}><Button variant="primary" onClick={() => openStudioFeedback('reports')} id="owner-feedback-open">Open the feedback queue</Button></div>
      </Card>
    </SettingsPage>;
  }
  if (!view) {
    return <SettingsPage section={section}>
      {error ? <p className={styles.message} data-tone="warn" role="alert">▲ {error}</p> : <Spinner size={18} />}
    </SettingsPage>;
  }
  return <SettingsPage section={section}>
    {id === 'owner-sessions' ? <Sessions view={view} /> : null}
    {id === 'owner-tokens' ? <>
      <Card title="Agent tokens" id="owner-agent-tokens" description="How long a new agent token lasts. People choose up to the longest; the default is picked for them. Existing tokens keep their expiry.">
        <Numbers view={view} fields={['agent_token_default_days', 'agent_token_max_days']} id="owner-agent-token-fields" />
      </Card>
      <Card title="Connector (MCP) tokens" id="owner-mcp-tokens" description="Apps connected over MCP get a short access token and a longer refresh token. New tokens use these.">
        <Numbers view={view} fields={['mcp_access_minutes', 'mcp_refresh_days']} id="owner-mcp-token-fields" />
      </Card>
      <Card title="Agent rate limits" id="owner-agent-limits" description="How much one agent token may do in an hour, and how many new tokens one person may make in an hour.">
        <Numbers view={view} fields={['agent_requests_per_hour', 'agent_mints_per_hour']} id="owner-agent-limit-fields" />
      </Card>
    </> : null}
    {id === 'owner-domains' ? <Domains view={view} /> : null}
    {id === 'owner-exports' ? <Exports view={view} /> : null}
  </SettingsPage>;
}
