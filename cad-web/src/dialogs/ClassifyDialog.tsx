/**
 * Choose a 3D model's class. Opens when a new model is created (File > New and the other new-model paths), and from
 * File > Model class… to change it later. A choice on an unsaved model is held in the session so Grok can use it at
 * once, and is written into the model on first save. Palette: blue, orange, purple, each with its own shape and words.
 */
import { useEffect } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { Button, Dialog } from '@/ui';
import { set, useApp } from '@/state/store';
import { CLASS_CHOICES, chooseClass, confirmPublic, keepClass, loadClass, needsClass, pendingNote, useModelClass } from '@/state/documentClass';

const ORANGE = '#e69f00';

export default function ClassifyDialog({ open }: { open: boolean }) {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const openDoc = useApp((state) => state.doc.open);
  const { info, saving, error, publicWarning } = useModelClass();
  useEffect(() => { if (open) { keepClass(); void loadClass(documentId); } }, [open, documentId]);
  const pending = needsClass(info);
  const canChoose = openDoc || !!documentId;
  const pick = async (level: (typeof CLASS_CHOICES)[number]['id']) => { if (canChoose && await chooseClass(documentId, level)) set({ dialog: null }); };
  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value && !saving) set({ dialog: null }); }} title="Choose this model's class"
      description="Who may see this model: Grok in the chat panel, and anyone you share or export it to. Only you can change it." icon={<ShieldCheck size={20} />} width={560}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} id="classify-model">
        {!canChoose && <div role="alert" style={{ display: 'flex', gap: 8, padding: '8px 10px', borderRadius: 6, border: `1px solid ${ORANGE}`, fontSize: 13 }}><TriangleAlert size={16} aria-hidden /> Open or start a model, then choose its class.</div>}
        {pending && <div role="status" id="classify-pending" style={{ display: 'flex', gap: 8, padding: '8px 10px', borderRadius: 6, border: `1px solid ${ORANGE}`, fontSize: 13, lineHeight: 1.45 }}><TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} /><span>{pendingNote(info)}</span></div>}
        {CLASS_CHOICES.map((choice) => (
          <button key={choice.id} type="button" data-class={choice.id} disabled={!canChoose || saving} onClick={() => void pick(choice.id)} aria-pressed={info?.classification === choice.id && !pending}
            style={{ display: 'flex', gap: 12, alignItems: 'flex-start', textAlign: 'left', padding: '10px 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit', color: 'inherit', background: 'rgba(127,127,127,.08)',
              border: `2px solid ${choice.color}`, outline: info?.classification === choice.id && !pending ? `2px solid ${choice.color}` : 'none', outlineOffset: 2 }}>
            <span aria-hidden style={{ color: choice.color, fontSize: 22, lineHeight: 1 }}>{choice.shape}</span>
            <span><b>{choice.label}</b>{info?.classification === choice.id && !pending ? ' (current)' : ''}<br /><span style={{ fontSize: 13, opacity: 0.85 }}>{choice.help}</span></span>
          </button>
        ))}
        {publicWarning && (
          <div role="alertdialog" id="classify-public-warning" aria-label="Make this model Public?" style={{ padding: '10px 12px', borderRadius: 8, border: `2px solid ${ORANGE}`, fontSize: 13, lineHeight: 1.45 }}>
            <div style={{ display: 'flex', gap: 8, fontWeight: 600 }}><TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} />Making this model Public exposes confidential data</div>
            <p style={{ margin: '6px 0' }}>Anyone who can open it would be able to read:</p>
            <ul style={{ margin: '0 0 6px 18px', padding: 0 }}>{publicWarning.exposed.map((item) => <li key={item}>{item}</li>)}</ul>
            <p style={{ margin: '0 0 8px' }}><b>Once someone has seen it, it can't be recalled.</b> This change is recorded in the confidential access trail.</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button onClick={keepClass} disabled={saving}>Keep the current class</Button>
              <Button variant="primary" onClick={() => void confirmPublic(publicWarning).then((done) => { if (done) set({ dialog: null }); })} disabled={saving}>Make it Public anyway</Button>
            </div>
          </div>
        )}
        {error && <div role="alert" style={{ fontSize: 13, color: 'inherit', border: `1px solid ${ORANGE}`, borderRadius: 6, padding: '8px 10px' }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={() => set({ dialog: null })} disabled={saving}>{pending ? 'Ask me later' : 'Close'}</Button>
        </div>
      </div>
    </Dialog>
  );
}
