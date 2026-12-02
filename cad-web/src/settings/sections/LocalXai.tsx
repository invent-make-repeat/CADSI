import { useEffect, useState } from 'react';
import { LogIn, LogOut, RefreshCw } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { api } from '@/lib/api';
import { assistantConfig } from '@/panels/steve';
import { Card } from '../ui';
import account from './LocalAccount.module.css';
import fields from './LocalAgentSettings.module.css';

type Status = { configured: boolean };
type OAuth = { state: string; busy: boolean; signed_in: boolean; email: string; message: string; user_code: string | null;
  verification_uri: string | null; verification_uri_complete: string | null; expires_in: number | null; opened: boolean };
const OAUTH = '/v1/assistant/xai/oauth';
const TITLES: Record<string, string> = { starting: 'Contacting xAI', pending: 'Waiting for browser approval', signed_in: 'Signed in', done: 'Signed in', limit: 'Signed in, usage limit reached',
  needs_login: 'Sign-in expired', denied: 'Sign-in not approved', not_eligible: 'Plan not allowed', expired: 'Code expired', cancelled: 'Sign-in cancelled', error: 'Sign-in failed' };

/** xAI API key for Grok. The saved key is never sent back; only whether one is stored. */
export default function LocalXai() {
  const [status, setStatus] = useState<Status | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [oauth, setOauth] = useState<OAuth | null>(null);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { const value = await api<OAuth>(OAUTH); if (!closed) setOauth(value); if (!closed && value.busy) timer = setTimeout(() => void tick(), 1000); else if (!closed) void assistantConfig(true).then(() => load()).catch(() => undefined); }
      catch (caught) { if (!closed) { setError((caught as Error).message); timer = setTimeout(() => void tick(), 4000); } }
    };
    void tick();
    return () => { closed = true; clearTimeout(timer); };
  }, [oauth?.busy]);
  const signIn = async () => {
    setBusy(true); setError('');
    try { setOauth(await api<OAuth>(`${OAUTH}/start`, { method: 'POST' })); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const cancelSignIn = async () => { try { setOauth(await api<OAuth>(`${OAUTH}/cancel`, { method: 'POST' })); } catch (caught) { setError((caught as Error).message); } };
  const signOut = async () => {
    setBusy(true); setError('');
    try { setOauth(await api<OAuth>(OAUTH, { method: 'DELETE' })); await assistantConfig(true); await load(); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const load = async () => {
    const config = await assistantConfig(true);
    const provider = config.providers.find((item) => item.id === 'xai');
    setStatus({ configured: !!(provider as { api_key?: boolean } | undefined)?.api_key });
  };
  useEffect(() => { void load().catch((caught) => setError((caught as Error).message)); }, []);
  const save = async () => {
    setBusy(true); setError('');
    try {
      const next = await api<Status>('/v1/assistant/xai/key', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ api_key: value }) });
      setValue('');
      setStatus(next);
      await assistantConfig(true);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const refresh = async () => {
    setBusy(true); setError('');
    try { setStatus(await api<Status>('/v1/assistant/xai/models', { method: 'POST' })); await assistantConfig(true); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setError('');
    try { setStatus(await api<Status>('/v1/assistant/xai/key', { method: 'DELETE' })); setValue(''); await assistantConfig(true); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const waiting = !!oauth?.busy;
  const headline = oauth?.state && oauth.state !== 'idle' ? TITLES[oauth.state] ?? oauth.state : status?.configured ? 'API key saved' : 'Not connected';
  const connected = !!oauth?.signed_in || !!status?.configured;
  return <Card title="xAI (Grok)" id="local-xai-account" description="Sign in with your xAI account (SuperGrok or X Premium+) to use Grok in Steve, the same way as ChatGPT. An API key also works as a fallback. Everything is stored encrypted on this device.">
    <div className={account.status} role="status" data-provider="xai" data-configured={connected || undefined}>
      <span className={account.dot} data-connected={connected || undefined} />
      <strong>{headline}{oauth?.signed_in && oauth.email ? ` as ${oauth.email}` : ''}</strong>
      {(waiting || busy || !status) && !error && <Spinner size={14} />}
    </div>
    {oauth?.state === 'pending' && oauth.user_code && <div className={account.note} role="group" aria-label="xAI sign-in code">
      <p>{oauth.opened ? 'Your browser should have opened.' : 'Open the link below in your browser.'} Check that the code shown there matches, then approve:</p>
      <p><code style={{ fontSize: '1.6em', letterSpacing: '0.12em' }} data-testid="xai-user-code">{oauth.user_code}</code></p>
      <p><a href={oauth.verification_uri_complete ?? oauth.verification_uri ?? '#'} target="_blank" rel="noopener noreferrer">Open the xAI sign-in page</a>
        {oauth.verification_uri ? <> — or go to {oauth.verification_uri} and enter the code.</> : null}
        {oauth.expires_in != null ? ` The code expires in about ${Math.max(1, Math.round(oauth.expires_in / 60))} min.` : ''}</p>
    </div>}
    {oauth?.message && oauth.state !== 'pending' && <p className={oauth.signed_in && oauth.state !== 'limit' ? account.note : account.error} role={oauth.signed_in && oauth.state !== 'limit' ? undefined : 'alert'}>{oauth.message}</p>}
    <div className={account.actions}>
      <Button variant="primary" icon={<LogIn />} disabled={busy || waiting} onClick={() => void signIn()}>{oauth?.signed_in ? 'Sign in again' : 'Sign in with xAI'}</Button>
      {waiting && <Button onClick={() => void cancelSignIn()}>Cancel</Button>}
      {oauth?.signed_in && <Button icon={<LogOut />} disabled={busy || waiting} onClick={() => void signOut()}>Sign out</Button>}
    </div>
    <p className={account.note}>Sign-in needs an eligible Grok subscription. If xAI does not approve it, or your plan is not allowed, use an API key below.</p>
    {error && <p className={account.error} role="alert">{error}</p>}
    <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (value.trim() && !busy) void save(); }}>
    <p className={account.note}><strong>Or use an API key (fallback)</strong></p>
    <label className={fields.field}>API key
      <input className={fields.input} type="password" autoComplete="off" spellCheck={false} value={value}
        placeholder={status?.configured ? 'Key saved — enter a new key to replace it' : 'xai-…'}
        aria-label="xAI API key" id="xai-api-key" onChange={(event) => setValue(event.target.value)} />
    </label>
    <p className={account.note}>Create a key at <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer">console.x.ai</a>. Steve lists chat models from xAI and calls them with the same local CAD tools as ChatGPT.</p>
    <div className={account.actions}>
      <Button type="submit" variant="primary" disabled={busy || !value.trim()}>{status?.configured ? 'Replace key' : 'Save key'}</Button>
      <Button type="button" icon={<RefreshCw />} disabled={busy || !connected} onClick={() => void refresh()}>Refresh models</Button>
      {status?.configured && <Button type="button" icon={<LogOut />} disabled={busy} onClick={() => void remove()}>Remove key</Button>}
    </div>
    </form>
  </Card>;
}
