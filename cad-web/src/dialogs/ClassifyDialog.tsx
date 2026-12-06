/**
 * Choose a 3D model's class: File > Model class…. A new model no longer opens this; it gets the default class from Settings >
 * Classification silently, and the right panel's Classification section shows and changes it. A choice on an unsaved model is held in the session so Grok can use it at
 * once, and is written into the model on first save. Palette: blue, orange, purple, each with its own shape and words.
 */
import { useEffect } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { Button, Dialog } from '@/ui';
import { set, useApp } from '@/state/store';
import { PublicWarningBox } from '@/panels/ClassSection';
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
        {publicWarning && <PublicWarningBox warning={publicWarning} saving={saving} onKeep={keepClass} onConfirm={() => void confirmPublic(publicWarning).then((done) => { if (done) set({ dialog: null }); })} />}
        {error && <div role="alert" style={{ fontSize: 13, color: 'inherit', border: `1px solid ${ORANGE}`, borderRadius: 6, padding: '8px 10px' }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={() => set({ dialog: null })} disabled={saving}>{pending ? 'Ask me later' : 'Close'}</Button>
        </div>
      </div>
    </Dialog>
  );
}
