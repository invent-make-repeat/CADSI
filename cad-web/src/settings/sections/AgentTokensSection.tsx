/**
 * Settings → Agent tokens: mint, list and revoke tokens for an agent to read and write this
 * person's CAD SI library (hosted CAD SI). Calls the same-origin JSON API under the Access
 * session (`GET`/`POST /v1/auth/agent-tokens`, `DELETE /v1/auth/agent-tokens/{id}`). The secret
 * is shown once, in a readonly field that can be selected and copied even if a Copy button
 * can't run (or the clipboard is blocked). The token is never written to the log.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, TriangleAlert } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { ApiError, api, json } from '@/lib/api';
import { askConfirm } from '@/ui/confirm';
import { settingsSections } from '../registry';
import { Card, Note, Past, SettingsPage } from '../ui';
import { CONNECT_NOTE } from '@/panels/WorkWithBot';
import styles from './AgentTokens.module.css';

interface AgentToken {
  id: string;
  label: string;
  scope: string;
  created_at: string;
  expires_at: string;
  last_used: string | null;
  revoked_at: string | null;
  active: boolean;
}

/** A Bot that signed in to CAD SI through https://cadsi.studio/mcp (MCP OAuth) and was allowed on the consent page. */
interface ConnectedBot {
  id: string;
  client_id: string;
  name: string;
  redirect_host: string;
  scope: string;
  created_at: string;
  last_used: string | null;
  revoked_at: string | null;
  active: boolean;
}

const LABEL_OK = /^[A-Za-z0-9 ._()+,:@#/-]{1,64}$/;
const DAY_CHOICES = [7, 30, 90, 180, 365];
/** The usual choices up to the owner's longest, plus the owner's default and longest themselves. */
export const dayChoices = ({ default_days, max_days }: { default_days: number; max_days: number }) =>
  [...new Set([...DAY_CHOICES.filter((count) => count <= max_days), default_days, max_days])].filter((count) => count >= 1 && count <= max_days).sort((a, b) => a - b);
const when = (value: string | null) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Labels for the list: library access is always on; cost scopes only when granted. */
const scopeWords = (scope: string) => {
  const parts = scope.split(' ');
  const words = ['library access'];
  if (parts.includes('costs:read')) words.push('read costs');
  if (parts.includes('costs:write')) words.push('write costs');
  return words.join(' · ');
};


/** Copy without relying on a page-inline script: Clipboard API first, then select the field and execCommand. */
async function copyToken(value: string, field: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall through to selecting the field */ }
  if (!field) return false;
  field.focus();
  field.select();
  try { return document.execCommand('copy'); } catch { return false; }
}

function Secret({ secret, onDone }: { secret: string; onDone: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<'copied' | 'select' | null>(null);
  const copy = async () => {
    const ok = await copyToken(secret, field.current);
    setCopied(ok ? 'copied' : 'select');
    field.current?.select();
  };
  return (
    <div className={styles.secret} id="agent-tokens-secret" role="status">
      <p><TriangleAlert size={12} className={styles.warn} /> <b>Copy this token now. CAD SI shows it only once.</b> Send it as <code>Authorization: Bearer</code> plus the token. You can select the token and copy it if Copy doesn't work.</p>
      <textarea ref={field} className={styles.secretArea} id="agent-tokens-secret-value" readOnly rows={3} spellCheck={false} value={secret} aria-label="New agent token" onFocus={(event) => event.currentTarget.select()} />
      <div className={styles.actions}>
        <Button size="sm" icon={copied === 'copied' ? <Check size={13} /> : <Copy size={13} />} onClick={() => void copy()} id="agent-tokens-copy">{copied === 'copied' ? 'Copied' : 'Copy'}</Button>
        <Button size="sm" onClick={onDone} id="agent-tokens-secret-done">Done</Button>
        {copied === 'select' && <span className={styles.copyHint}>Select the token and copy it (Ctrl+C, or right-click).</span>}
      </div>
    </div>
  );
}

export default function AgentTokensSection() {
  const section = settingsSections().find((item) => item.id === 'agent-tokens')!;
  const [tokens, setTokens] = useState<AgentToken[] | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState(90);
  // The workspace owner's lifetimes (Settings → Workspace (owner)); the server enforces the longest.
  const [lifetime, setLifetime] = useState<{ default_days: number; max_days: number }>({ default_days: 90, max_days: 365 });
  const [costRead, setCostRead] = useState(false);
  const [costWrite, setCostWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [bots, setBots] = useState<ConnectedBot[] | null>(null);
  const [botError, setBotError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await api<{ tokens: AgentToken[]; lifetime?: { default_days: number; max_days: number } }>('/v1/auth/agent-tokens');
      setTokens(answer.tokens);
      if (answer.lifetime) {
        const life = answer.lifetime;
        setLifetime((before) => {
          // Move the choice to the owner's default the first time, or when it no longer fits.
          if (before.default_days !== life.default_days || before.max_days !== life.max_days) setDays((now) => (now > life.max_days || now === before.default_days ? life.default_days : now));
          return life;
        });
      }
      setUnavailable(null);
    } catch (failure) {
      setTokens(null);
      if (failure instanceof ApiError && failure.status === 401) setUnavailable('Sign in to manage agent tokens.');
      else if (failure instanceof ApiError && (failure.status === 404 || failure.status === 501)) {
        setUnavailable('Agent tokens are managed on hosted CAD SI, after you sign in.');
      } else setUnavailable(messageOf(failure));
    }
  }, []);

  const loadBots = useCallback(async () => {
    try {
      const answer = await api<{ grants: ConnectedBot[] }>('/v1/auth/mcp-grants');
      setBots(answer.grants);
    } catch {
      setBots(null);   // signed out or not hosted: the token card above already says so
    }
  }, []);

  useEffect(() => { void load(); void loadBots(); }, [load, loadBots]);

  const disconnect = async (bot: ConnectedBot) => {
    if (!await askConfirm({
      title: `Disconnect “${bot.name}”?`,
      detail: 'The Bot loses access to your library right away. To connect it again, add the connector in the Bot and allow it again.',
      action: 'Revoke',
    })) return;
    setBotError(null);
    try {
      await api(`/v1/auth/mcp-grants/${bot.id}`, { method: 'DELETE' });
      await loadBots();
    } catch (failure) {
      setBotError(messageOf(failure));
    }
  };

  const setBotScopes = async (bot: ConnectedBot, scopes: string[]) => {
    setBotError(null);
    try {
      await api(`/v1/auth/mcp-grants/${bot.id}`, json('PATCH', { scopes }));
      await loadBots();
    } catch (failure) {
      setBotError(messageOf(failure));
    }
  };

  const create = async () => {
    const trimmed = label.trim();
    if (!LABEL_OK.test(trimmed)) {
      setError('Give the token a label of 1-64 letters, digits, spaces or ._()+,:@#/-');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const scopes = [...(costRead ? ['costs:read'] : []), ...(costWrite ? ['costs:write'] : [])];
      const made = await api<AgentToken & { token: string }>('/v1/auth/agent-tokens', json('POST', { label: trimmed, expires_in_days: days, scopes }));
      setSecret(made.token);
      setLabel('');
      setCostRead(false);
      setCostWrite(false);
      await load();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: AgentToken) => {
    if (!await askConfirm({
      title: `Revoke “${token.label}”?`,
      detail: 'Agents using that token stop working right away. This can’t be undone: create a new token to give access again.',
      action: 'Revoke',
    })) return;
    setError(null);
    try {
      await api(`/v1/auth/agent-tokens/${token.id}`, { method: 'DELETE' });
      if (secret) setSecret(null);
      await load();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  const active = tokens?.filter((item) => item.active) ?? [];
  const past = tokens?.filter((item) => !item.active) ?? [];
  const labelOk = LABEL_OK.test(label.trim());
  const liveBots = bots?.filter((item) => item.active) ?? [];
  const pastBots = bots?.filter((item) => !item.active) ?? [];

  return (
    <SettingsPage section={section}>
      <Card title="Create a token" id="agent-tokens-create-card"
        description={`${CONNECT_NOTE} An agent token lets a Bot or agent read and write your CAD SI library only, through that MCP server or /api/v1/agent/library. It can't open your CAD workspace or anyone else's library, and it never starts the CAD server.`}>
        {unavailable && <Note tone="warning">{unavailable}</Note>}
        {secret && <Secret secret={secret} onDone={() => setSecret(null)} />}
        {!unavailable && (
          <div className={styles.form} id="agent-tokens-form">
            <div>
              <label className={styles.label} htmlFor="agent-tokens-label">Label</label>
              <input id="agent-tokens-label" className={styles.input} value={label} maxLength={64} placeholder="Agent01" autoComplete="off" spellCheck={false}
                onChange={(event) => setLabel(event.target.value)} />
            </div>
            <div>
              <label className={styles.label} htmlFor="agent-tokens-days">Expires after</label>
              <select id="agent-tokens-days" className={styles.input} value={days} onChange={(event) => setDays(Number(event.target.value))}>
                {dayChoices(lifetime).map((count) => <option key={count} value={count}>{count} days{count === lifetime.default_days ? ' (default)' : ''}</option>)}
              </select>
            </div>
            <div className={styles.scopes} id="agent-tokens-cost-scopes">
              <span className={styles.label}>Cost tools</span>
              <p className={styles.hint}>Off unless you check them. Cost access also needs a confidential grant on the document.</p>
              <label className={styles.check} htmlFor="agent-tokens-scope-read">
                <input id="agent-tokens-scope-read" type="checkbox" checked={costRead} onChange={(event) => setCostRead(event.target.checked)} />
                Read costs (costs:read)
              </label>
              <label className={styles.check} htmlFor="agent-tokens-scope-write">
                <input id="agent-tokens-scope-write" type="checkbox" checked={costWrite} onChange={(event) => setCostWrite(event.target.checked)} />
                Write costs (costs:write)
              </label>
            </div>
            {error && <Note tone="warning">{error}</Note>}
            <div className={styles.actions}>
              <Button variant="primary" disabled={busy || !labelOk || !!unavailable} onClick={() => void create()} id="agent-tokens-create">
                {busy ? 'Creating…' : 'Create token'}
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card title="Connected Bots" id="agent-tokens-bots-card" description="Bots you allowed after they signed in through https://cadsi.studio/mcp. The client name is the Bot's own claim. Revoking stops it at once.">
        {bots === null && !unavailable && <div className={styles.loading}><Spinner size={16} /> Loading Bots…</div>}
        {bots && !liveBots.length && <p className={styles.empty}>No Bots connected yet.</p>}
        {botError && <Note tone="warning">{botError}</Note>}
        {liveBots.map((item) => (
          <div key={item.id} className={styles.row} data-bot-name={item.name}>
            <div>
              <b>{item.name}</b>
              <p>Client {item.redirect_host} (unverified) · connected {when(item.created_at)} · last used {when(item.last_used)} · {scopeWords(item.scope)}</p>
              <div className={styles.botScopes}>
                <label className={styles.check}>
                  <input type="checkbox" checked={item.scope.split(' ').includes('costs:read')}
                    onChange={(event) => void setBotScopes(item, [...(event.target.checked ? ['costs:read'] : []), ...(item.scope.split(' ').includes('costs:write') ? ['costs:write'] : [])])}
                    aria-label={`Read costs for ${item.name}`} />
                  Read costs (costs:read)
                </label>
                <label className={styles.check}>
                  <input type="checkbox" checked={item.scope.split(' ').includes('costs:write')}
                    onChange={(event) => void setBotScopes(item, [...(item.scope.split(' ').includes('costs:read') ? ['costs:read'] : []), ...(event.target.checked ? ['costs:write'] : [])])}
                    aria-label={`Write costs for ${item.name}`} />
                  Write costs (costs:write)
                </label>
              </div>
            </div>
            <div className={styles.actions}>
              <Button size="sm" onClick={() => void disconnect(item)} data-action="revoke-bot">Revoke</Button>
            </div>
          </div>
        ))}
        <Past label="Revoked" count={pastBots.length}>
          {pastBots.map((item) => (
            <div key={item.id} className={styles.row} data-inactive="">
              <div>
                <b>{item.name}</b>
                <p>Client {item.redirect_host} · revoked {when(item.revoked_at)} · connected {when(item.created_at)} · {scopeWords(item.scope)}</p>
              </div>
            </div>
          ))}
        </Past>
      </Card>

      <Card title="Your tokens" id="agent-tokens-list-card" description="The secret is never listed again. Revoking a token stops agents that use it at once.">
        {tokens === null && !unavailable && <div className={styles.loading}><Spinner size={16} /> Loading tokens…</div>}
        {tokens && !active.length && <p className={styles.empty}>No active agent tokens yet.</p>}
        {active.map((item) => (
          <div key={item.id} className={styles.row} data-token-label={item.label}>
            <div>
              <b>{item.label}</b>
              <p>Created {when(item.created_at)} · last used {when(item.last_used)} · expires {day(item.expires_at)} · {scopeWords(item.scope)}</p>
            </div>
            <div className={styles.actions}>
              <Button size="sm" onClick={() => void revoke(item)} data-action="revoke">Revoke</Button>
            </div>
          </div>
        ))}
        <Past label="Revoked or expired" count={past.length}>
          {past.map((item) => (
            <div key={item.id} className={styles.row} data-inactive="">
              <div>
                <b>{item.label}</b>
                <p>{item.revoked_at ? `Revoked ${when(item.revoked_at)}` : 'Expired'} · created {when(item.created_at)} · expires {day(item.expires_at)} · {scopeWords(item.scope)}</p>
              </div>
            </div>
          ))}
        </Past>
      </Card>
    </SettingsPage>
  );
}
