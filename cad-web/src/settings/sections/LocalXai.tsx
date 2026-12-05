import { useEffect, useState } from 'react';
import { LogIn, LogOut, RefreshCw } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { api } from '@/lib/api';
import { assistantConfig } from '@/panels/steve';
import { HOSTED_ASSISTANT_NOTE, isHostedWorkspace } from '@/hosted';
import { Card } from '../ui';
import account from './LocalAccount.module.css';

type OAuth = { state: string; busy: boolean; signed_in: boolean; email: string; message: string; user_code: string | null;
  verification_uri: string | null; verification_uri_complete: string | null; expires_in: number | null; opened: boolean };
const OAUTH = '/v1/assistant/xai/oauth';
const TITLES: Record<string, string> = { idle: 'Not signed in', starting: 'Contacting xAI', pending: 'Waiting for browser approval', signed_in: 'Signed in', done: 'Signed in', limit: 'Signed in, usage limit reached',
  needs_login: 'Sign-in expired', denied: 'Sign-in not approved', not_eligible: 'Plan not allowed', expired: 'Code expired', cancelled: 'Sign-in cancelled', error: 'Sign-in failed' };

/** Sign in with xAI for Grok. Tokens stay in the encrypted vault and are never sent to this page; only the state, code and email are. */
export default function LocalXai() {
  if (isHostedWorkspace()) {
    return <Card title="xAI (Grok)" id="local-xai-account">
      <p className={account.note} role="status">{HOSTED_ASSISTANT_NOTE}</p>
    </Card>;
  }
  return <DesktopXai />;
}

function DesktopXai() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [oauth, setOauth] = useState<OAuth | null>(null);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { const value = await api<OAuth>(OAUTH); if (!closed) setOauth(value); if (!closed && value.busy) timer = setTimeout(() => void tick(), 1000); else if (!closed) void assistantConfig(true).catch(() => undefined); }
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
    try { setOauth(await api<OAuth>(OAUTH, { method: 'DELETE' })); await assistantConfig(true); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const refresh = async () => {
    setBusy(true); setError('');
    try { await api('/v1/assistant/xai/models', { method: 'POST' }); await assistantConfig(true); }
    catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const waiting = !!oauth?.busy;
  const connected = !!oauth?.signed_in;
  const headline = oauth ? TITLES[oauth.state] ?? oauth.state : 'Checking sign-in';
  return <Card title="xAI (Grok)" id="local-xai-account" description="Sign in with your xAI account (SuperGrok or X Premium+) to use Grok in CAD SI, the same way as ChatGPT. The sign-in is stored encrypted on this device.">
    <div className={account.status} role="status" data-provider="xai" data-configured={connected || undefined}>
      <span className={account.dot} data-connected={connected || undefined} />
      <strong>{headline}{connected && oauth?.email ? ` as ${oauth.email}` : ''}</strong>
      {(waiting || busy || !oauth) && !error && <Spinner size={14} />}
    </div>
    {oauth?.state === 'pending' && oauth.user_code && <div className={account.note} role="group" aria-label="xAI sign-in code">
      <p>{oauth.opened ? 'Your browser should have opened.' : 'Open the link below in your browser.'} Check that the code shown there matches, then approve:</p>
      <p><code style={{ fontSize: '1.6em', letterSpacing: '0.12em' }} data-testid="xai-user-code">{oauth.user_code}</code></p>
      <p><a href={oauth.verification_uri_complete ?? oauth.verification_uri ?? '#'} target="_blank" rel="noopener noreferrer">Open the xAI sign-in page</a>
        {oauth.verification_uri ? <> — or go to {oauth.verification_uri} and enter the code.</> : null}
        {oauth.expires_in != null ? ` The code expires in about ${Math.max(1, Math.round(oauth.expires_in / 60))} min.` : ''}</p>
    </div>}
    {oauth?.message && oauth.state !== 'pending' && <p className={connected && oauth.state !== 'limit' ? account.note : oauth.state === 'idle' ? account.note : account.error} role={connected && oauth.state !== 'limit' || oauth.state === 'idle' ? undefined : 'alert'}>{oauth.message}</p>}
    <div className={account.actions}>
      <Button variant="primary" icon={<LogIn />} disabled={busy || waiting} onClick={() => void signIn()}>{connected ? 'Sign in again' : 'Sign in with xAI'}</Button>
      {waiting && <Button onClick={() => void cancelSignIn()}>Cancel</Button>}
      <Button icon={<RefreshCw />} disabled={busy || waiting || !connected} onClick={() => void refresh()}>Refresh models</Button>
      {connected && <Button icon={<LogOut />} disabled={busy || waiting} onClick={() => void signOut()}>Sign out</Button>}
    </div>
    <p className={account.note}>Signing in needs an eligible Grok subscription. If xAI does not approve it, or your plan is not allowed to use Grok through CAD SI, sign in with another account or upgrade the plan.</p>
    {error && <p className={account.error} role="alert">{error}</p>}
  </Card>;
}
