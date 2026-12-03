/**
 * File > Share and the Share button: publish this design as a read-only snapshot for coworkers. Shows the snapshot's
 * name and when it was last published; Publish builds and deploys it, then shows the link with a copy button.
 * Palette: blue for done, orange for problems, each with a shape and words (never colour alone).
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Share2, TriangleAlert } from 'lucide-react';
import { Button, Dialog } from '@/ui';
import { set, toast, useApp } from '@/state/store';
import { openSettings } from '@/settings/registry';
import { ADDRESS_NOTE, CLOUD_STORAGE_SECTION, SHARE_DOMAINS, addressLink, checkSharePath, lastPublished, loadShare, needsCloudSetup, publishBlocker, publishShare, saveShareAddress, usePublish } from '@/state/publishShare';

const box = { display: 'flex', flexDirection: 'column', gap: 10 } as const;
const note = (color: string) => ({ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 6, border: `1px solid ${color}`, background: 'rgba(127,127,127,.08)', fontSize: 13, lineHeight: 1.45, whiteSpace: 'pre-wrap' } as const);
const BLUE = '#0072b2';
const ORANGE = '#e69f00';

export default function PublishShareDialog({ open }: { open: boolean }) {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const { info, phase, error, loading } = usePublish();
  useEffect(() => { if (open) void loadShare(documentId); }, [open, documentId]);
  // The address: only cadsi.studio is offered (a fixed list; the Cloudflare account's other domains are never listed), plus a path.
  const saved = info?.address ?? null;
  const [domain, setDomain] = useState(SHARE_DOMAINS[0]);
  const [path, setPath] = useState('');
  const [addressError, setAddressError] = useState('');
  const [addressSaved, setAddressSaved] = useState(false);
  useEffect(() => { if (saved) { setDomain(saved.domain); setPath(saved.path); setAddressError(''); setAddressSaved(saved.chosen); } }, [saved?.domain, saved?.path, saved?.chosen]);
  const checked = checkSharePath(path);
  const addressDirty = !saved || !saved.chosen || saved.domain !== domain || saved.path !== checked.path;
  const saveAddress = async () => {
    if (!documentId || checked.path === null) { setAddressError(checked.error ?? ''); return; }
    const problem = await saveShareAddress(documentId, domain, checked.path);
    setAddressError(problem ?? '');
    setAddressSaved(!problem);
  };
  const blocker = publishBlocker(info);
  const last = info?.last ?? null;
  const url = last?.url ?? info?.link ?? '';
  const copy = () => { void navigator.clipboard.writeText(url).then(() => toast('success', 'Share link copied.')).catch(() => toast('warning', 'Could not copy. Select the link and copy it.')); };
  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value && phase !== 'publishing') set({ dialog: null }); }} title="Share a read-only snapshot"
      description="Coworkers you allow can look at the model, read its docs and notes, measure and download STEP. It changes only when you publish." icon={<Share2 size={20} />} width={520}>
      <div style={box} id="publish-share">
        {!documentId && <div style={note(ORANGE)} role="alert"><TriangleAlert size={16} aria-hidden /> Save the design first, then share it.</div>}
        {documentId && (
          <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 14px', margin: 0, fontSize: 13 }}>
            <dt style={{ opacity: 0.7 }}>Snapshot</dt><dd style={{ margin: 0 }} data-testid="snapshot">{info ? `${info.name}${info.revision ? ` · revision ${info.revision}` : ''}` : loading ? 'Loading…' : '—'}</dd>
            <dt style={{ opacity: 0.7 }}>Published</dt><dd style={{ margin: 0 }} data-testid="published">{info ? lastPublished(last) : '—'}</dd>
          </dl>
        )}
        {documentId && info && (
          <fieldset style={{ border: '1px solid rgba(127,127,127,.35)', borderRadius: 6, padding: '8px 10px', margin: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }} id="publish-address" disabled={phase === 'publishing'}>
            <legend style={{ padding: '0 4px', opacity: 0.8 }}>Address</legend>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <label htmlFor="publish-domain" style={{ opacity: 0.7 }}>Domain</label>
              <select id="publish-domain" value={domain} onChange={(e) => { setDomain(e.target.value); setAddressSaved(false); }} style={{ font: 'inherit', padding: '3px 4px' }}>
                {SHARE_DOMAINS.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <label htmlFor="publish-path" style={{ opacity: 0.7 }}>Path</label>
              <span style={{ opacity: 0.7 }}>/</span>
              <input id="publish-path" value={path} spellCheck={false} aria-invalid={checked.error ? true : undefined} aria-describedby="publish-address-note"
                onChange={(e) => { setPath(e.target.value); setAddressSaved(false); setAddressError(''); }} style={{ flex: 1, minWidth: 120, font: 'inherit', padding: '3px 6px' }} />
              <Button size="sm" id="publish-address-save" disabled={!!checked.error || !addressDirty} onClick={() => void saveAddress()}>{addressSaved && !addressDirty ? 'Saved' : 'Save address'}</Button>
            </div>
            {checked.path !== null && <span style={{ opacity: 0.8 }} data-testid="address-preview">Address: {addressLink(domain, checked.path)}</span>}
            {(checked.error || addressError) && path.trim() !== '' && <span role="alert" id="publish-address-error" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}><TriangleAlert size={14} aria-hidden style={{ flex: 'none', marginTop: 2, color: ORANGE }} />{addressError || checked.error}</span>}
            <span id="publish-address-note" style={{ opacity: 0.8, lineHeight: 1.45 }}>{ADDRESS_NOTE}</span>
          </fieldset>
        )}
        {documentId && blocker && phase !== 'publishing' && (
          <div style={note(ORANGE)} role="status" id="publish-blocker">
            <TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <span>
              {blocker}
              {needsCloudSetup(info) && (
                <span style={{ display: 'block', marginTop: 8 }}>
                  <Button size="sm" variant="primary" id="publish-open-settings" onClick={() => openSettings(CLOUD_STORAGE_SECTION)}>Open Cloud Storage settings</Button>
                </span>
              )}
            </span>
          </div>
        )}
        {phase === 'publishing' && <div style={note(BLUE)} role="status" id="publish-progress"><span aria-hidden>◔</span><span>Publishing… building the snapshot and sending it to Cloudflare. This takes a few seconds.</span></div>}
        {phase === 'error' && <div style={note(ORANGE)} role="alert" id="publish-error"><TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} /><span>{error}</span></div>}
        {last && phase !== 'publishing' && phase !== 'error' && (
          <div style={note(BLUE)} role="status" id="publish-done">
            <CheckCircle2 size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <span style={{ minWidth: 0 }}>{phase === 'done' ? 'Published. ' : ''}This design's link (people sign in with the email you allow); publishing again replaces only this design:
              <span style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
                <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0, font: 'inherit', padding: '4px 6px' }} />
                <Button size="sm" icon={<Copy />} id="copy-share-link" onClick={copy}>Copy</Button>
              </span>
            </span>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={() => set({ dialog: null })} disabled={phase === 'publishing'}>Close</Button>
          <Button variant="primary" id="publish-share-go" disabled={!documentId || !!blocker || phase === 'publishing' || loading} onClick={() => documentId && void publishShare(documentId)}>
            {phase === 'publishing' ? 'Publishing…' : last ? 'Publish again' : 'Publish'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
