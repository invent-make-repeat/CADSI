import { useEffect, useState } from 'react';
import { LogOut, RefreshCw } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { api } from '@/lib/api';
import { assistantConfig } from '@/panels/steve';
import { Card } from '../ui';
import account from './LocalAccount.module.css';
import fields from './LocalAgentSettings.module.css';

type Status = { configured: boolean };

/** xAI API key for Grok. The saved key is never sent back; only whether one is stored. */
export default function LocalXai() {
  const [status, setStatus] = useState<Status | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const config = await assistantConfig(true);
    const provider = config.providers.find((item) => item.id === 'xai');
    setStatus({ configured: !!provider?.configured });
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
  return <Card title="xAI (Grok)" id="local-xai-account" description="Use an xAI API key with Grok, alongside ChatGPT. The key is stored encrypted on this device and is not shown again after you save it.">
    <div className={account.status} role="status" data-provider="xai" data-configured={status?.configured || undefined}>
      <span className={account.dot} data-connected={status?.configured || undefined} />
      <strong>{status?.configured ? 'API key saved' : 'No API key'}</strong>
      {(busy || !status) && !error && <Spinner size={14} />}
    </div>
    {error && <p className={account.error} role="alert">{error}</p>}
    <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (value.trim() && !busy) void save(); }}>
    <label className={fields.field}>API key
      <input className={fields.input} type="password" autoComplete="off" spellCheck={false} value={value}
        placeholder={status?.configured ? 'Key saved — enter a new key to replace it' : 'xai-…'}
        aria-label="xAI API key" id="xai-api-key" onChange={(event) => setValue(event.target.value)} />
    </label>
    <p className={account.note}>Create a key at <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer">console.x.ai</a>. Steve lists chat models from xAI and calls them with the same local CAD tools as ChatGPT.</p>
    <div className={account.actions}>
      <Button type="submit" variant="primary" disabled={busy || !value.trim()}>{status?.configured ? 'Replace key' : 'Save key'}</Button>
      <Button type="button" icon={<RefreshCw />} disabled={busy || !status?.configured} onClick={() => void refresh()}>Refresh models</Button>
      {status?.configured && <Button type="button" icon={<LogOut />} disabled={busy} onClick={() => void remove()}>Remove key</Button>}
    </div>
    </form>
  </Card>;
}
