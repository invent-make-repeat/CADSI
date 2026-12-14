import { useEffect, useState } from 'react';
import { Button, Dialog } from '@/ui';
import { api } from '@/lib/api';
import { auditLine, type AuditEntry } from './auditText';

/** The library's audit trail, opened from the Product row without opening a design. The server answers only the Confidential Owner. */
export default function LibraryAuditDialog({ folderId, libraryName, onClose }: { folderId: string; libraryName: string; onClose: () => void }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api<{ entries: AuditEntry[] }>(`/studio/library-audit/${encodeURIComponent(folderId)}?limit=500`)
      .then((body) => { if (live) setEntries(body.entries); })
      .catch((e: Error) => { if (live) setError(e.message || 'The audit trail isn’t available to you.'); });
    return () => { live = false; };
  }, [folderId]);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title={`Audit trail · ${libraryName}`}>
      <div id="library-audit" style={{ maxHeight: 420, overflow: 'auto', fontSize: 13, lineHeight: 1.5 }}>
        <div style={{ opacity: 0.8, marginBottom: 6 }}>Append-only. No amounts.</div>
        {error && <div role="alert" style={{ border: '1px solid #e69f00', borderRadius: 6, padding: '6px 8px' }}>{error}</div>}
        {!error && entries === null && <div>Loading…</div>}
        {entries && entries.length === 0 && <div>No entries yet.</div>}
        {entries?.map((e, i) => <div key={i}>{auditLine(e)}</div>)}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}><Button onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}
