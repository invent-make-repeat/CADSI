import { useEffect, useState } from 'react';
import { useAccount } from '@/auth/auth';

/**
 * Owner-only warning: the CAD server's files are saved to durable storage (R2) after changes. When the last save
 * failed, recent changes exist only on the CAD server until a save succeeds, and a restart could lose them. Only the
 * workspace owner sees this; the Worker refuses everyone else (403 on /studio/storage-health).
 */
export function StorageWarning() {
  const owner = useAccount((state) => state.account?.workspace_owner === true);
  const [health, setHealth] = useState<{ ok: boolean; failed_since: string | null; reason: string | null; restore_kept_catalog_at: string | null } | null>(null);
  const [dismissedKept, setDismissedKept] = useState(false);
  useEffect(() => {
    if (!owner) return;   // the Worker answers 403 to everyone else, and the route exists only when hosted
    let alive = true;
    const read = async () => {
      try {
        const r = await fetch('/studio/storage-health', { credentials: 'same-origin', cache: 'no-store' });
        if (alive && r.ok && (r.headers.get('content-type') ?? '').includes('application/json')) setHealth(await r.json());
      } catch { /* try again next time */ }
    };
    void read();
    const timer = window.setInterval(() => { void read(); }, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [owner]);
  if (!owner || !health) return null;
  const failing = !health.ok;
  const kept = !failing && !!health.restore_kept_catalog_at && !dismissedKept;
  if (!failing && !kept) return null;
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');
  return (
    <div id="storage-warning" role="alert" style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 12px', background: '#fff3cd', color: '#1b1b1b', borderBottom: '2px solid #b8860b', fontSize: 13 }}>
      <b aria-hidden="true">⚠</b>
      {failing ? (
        <span>
          <b>Storage warning:</b> recent changes are not being saved to durable storage{health.failed_since ? ` (failing since ${when(health.failed_since)})` : ''}.
          They could be lost if the CAD server restarts. Please tell the maintainer before making more changes.
        </span>
      ) : (
        <span>
          <b>Storage notice:</b> at the last restart the CAD server already had a different library catalog, so the saved copy was not restored over it ({when(health.restore_kept_catalog_at)}). Please check the library.
        </span>
      )}
      {kept && <button type="button" onClick={() => setDismissedKept(true)} style={{ marginLeft: 'auto' }}>Dismiss</button>}
    </div>
  );
}
