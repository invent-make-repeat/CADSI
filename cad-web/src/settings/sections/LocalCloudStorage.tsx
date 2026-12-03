import { useEffect, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { api } from '@/lib/api';
import { Card, Note, SettingsPage } from '../ui';
import { settingsSections } from '../registry';
import account from './LocalAccount.module.css';
import controls from '../Controls.module.css';

/** Status of the Cloudflare Pages token. The secret itself is never returned. */
export type CloudSource = 'settings' | 'environment' | 'keychain';
export type CloudStatus = { saved: boolean; ready: boolean; source: CloudSource | null };
type Response = { cloudflare: CloudStatus };

const PATH = '/v1/settings/cloud-storage';
const HEADLINES: Record<string, string> = {
  settings: 'Token saved on this device',
  environment: 'Using the STEVE_SHARE_CF_TOKEN environment variable',
  keychain: 'Using the macOS Keychain',
};

/** Cloudflare Pages token for publishing share sites. The secret is stored in the encrypted vault and is never shown after save. */
export default function LocalCloudStorage() {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let closed = false;
    void api<Response>(PATH).then((value) => { if (!closed) setStatus(value.cloudflare); })
      .catch((caught) => { if (!closed) setError((caught as Error).message); });
    return () => { closed = true; };
  }, []);
  const save = async () => {
    setBusy(true); setError('');
    try {
      const value = await api<Response>(PATH, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      setStatus(value.cloudflare);
      setToken('');
      setReplacing(false);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true); setError('');
    try {
      const value = await api<Response>(PATH, { method: 'DELETE' });
      setStatus(value.cloudflare);
      setToken('');
      setReplacing(false);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  const saved = !!status?.saved;
  const ready = !!status?.ready;
  const headline = status ? (HEADLINES[status.source ?? ''] ?? (ready ? 'Cloudflare is set up on this computer' : 'Not set up')) : 'Checking Cloudflare setup';
  const showField = !saved || replacing;
  return (
    <SettingsPage section={settingsSections().find((section) => section.id === 'local-cloud-storage')!}>
      <Card title="Cloudflare Pages" id="local-cloudflare" description="Paste an Account-scoped API token so this computer can publish read-only share sites. Other providers can be added here later.">
        <div className={account.status} role="status" data-provider="cloudflare" data-configured={ready || undefined} data-saved={saved || undefined}>
          <span className={account.dot} data-connected={ready || undefined} />
          <strong>{headline}</strong>
          {(!status || busy) && !error && <Spinner size={14} />}
        </div>
        <Note>Create the token in Cloudflare with one permission: Developer Platform / Cloudflare Pages / Edit, limited to your account, and nothing else.</Note>
        {ready && !saved && <p className={account.note}>Sharing already works with the environment variable or the macOS Keychain, so you do not have to paste a token here. A token saved here is used first.</p>}
        {showField && (
          <label className={controls.field} htmlFor="cloudflare-pages-token">Cloudflare Pages token
            <input id="cloudflare-pages-token" className={controls.input} type="password" autoComplete="off" spellCheck={false}
              value={token} placeholder="Paste the token" onChange={(event) => setToken(event.target.value)} />
          </label>
        )}
        <div className={account.actions}>
          {showField && <Button variant="primary" icon={<Save />} disabled={busy || !token.trim()} onClick={() => void save()}>{saved ? 'Replace token' : 'Save token'}</Button>}
          {saved && !replacing && <Button variant="primary" disabled={busy} onClick={() => { setReplacing(true); setError(''); }}>Replace</Button>}
          {replacing && <Button disabled={busy} onClick={() => { setReplacing(false); setToken(''); setError(''); }}>Cancel</Button>}
          {saved && <Button icon={<Trash2 />} disabled={busy} onClick={() => void clear()}>Clear</Button>}
        </div>
        <p className={account.note}>The token is stored in this app&apos;s encrypted vault on this device and is never shown again after you save it. Clear removes only the copy saved here; a Keychain or environment token is left alone.</p>
        {error && <p className={account.error} role="alert">{error}</p>}
      </Card>
    </SettingsPage>
  );
}
