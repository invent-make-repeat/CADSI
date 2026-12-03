/**
 * File > Share and the Share button: publish this design as a read-only snapshot for coworkers. Shows the snapshot's
 * name and when it was last published; Publish builds and deploys it, then shows the link with a copy button.
 * Palette: blue for done, orange for problems, each with a shape and words (never colour alone).
 */
import { useEffect } from 'react';
import { CheckCircle2, Copy, Share2, TriangleAlert } from 'lucide-react';
import { Button, Dialog } from '@/ui';
import { set, toast, useApp } from '@/state/store';
import { openSettings } from '@/settings/registry';
import { CLOUD_STORAGE_SECTION, lastPublished, loadShare, needsCloudSetup, publishBlocker, publishShare, usePublish } from '@/state/publishShare';

const box = { display: 'flex', flexDirection: 'column', gap: 10 } as const;
const note = (color: string) => ({ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 6, border: `1px solid ${color}`, background: 'rgba(127,127,127,.08)', fontSize: 13, lineHeight: 1.45, whiteSpace: 'pre-wrap' } as const);
const BLUE = '#0072b2';
const ORANGE = '#e69f00';

export default function PublishShareDialog({ open }: { open: boolean }) {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const { info, phase, error, loading } = usePublish();
  useEffect(() => { if (open) void loadShare(documentId); }, [open, documentId]);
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
