/**
 * The class (Public, Internal or Confidential) of the open model, in the right panel: always visible, and changed
 * in place by anyone who can edit the model. Review mode, a team viewer and a past-version preview see it but cannot
 * change it. A new model gets the default class silently (Settings > Classification), so nothing asks each time.
 * Palette: blue, orange, purple, each with its own shape and words (never colour alone, never red against green).
 */
import { useEffect, useState } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { Button, Section } from '@/ui';
import { api } from '@/lib/api';
import { readOnlyReason, useApp } from '@/state/store';
import { useInReview } from '@/review/review';
import {
  CLASS_CHOICES, chooseClass, classSummary, confirmPublic, defaultClass, keepClass, loadClass, useModelClass,
  type ClassInfo, type ModelClass, type PublicWarning,
} from '@/state/documentClass';
import styles from './Panels.module.css';

const ORANGE = '#e69f00';

/** The server's warning that making a model Public would expose confidential data (the product rule: it warns first). */
export function PublicWarningBox({ warning, saving, onKeep, onConfirm }: { warning: PublicWarning; saving: boolean; onKeep: () => void; onConfirm: () => void }) {
  return (
    <div role="alertdialog" id="classify-public-warning" aria-label="Make this model Public?" style={{ padding: '10px 12px', borderRadius: 8, border: `2px solid ${ORANGE}`, fontSize: 13, lineHeight: 1.45 }}>
      <div style={{ display: 'flex', gap: 8, fontWeight: 600 }}><TriangleAlert size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} />Making this model Public exposes confidential data</div>
      <p style={{ margin: '6px 0' }}>Anyone who can open it would be able to read:</p>
      <ul style={{ margin: '0 0 6px 18px', padding: 0 }}>{warning.exposed.map((item) => <li key={item}>{item}</li>)}</ul>
      <p style={{ margin: '0 0 8px' }}><b>Once someone has seen it, it can't be recalled.</b> This change is recorded in the confidential access trail.</p>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
        <Button size="sm" onClick={onKeep} disabled={saving}>Keep the current class</Button>
        <Button size="sm" variant="primary" onClick={onConfirm} disabled={saving}>Make it Public anyway</Button>
      </div>
    </div>
  );
}

/** A class as a badge: its shape and its name, in its own colour. */
export function ClassBadge({ info, id }: { info: ClassInfo | null; id?: string }) {
  const summary = classSummary(info);
  if (!summary) return <span id={id} className={styles.muted}>Loading…</span>;
  return (
    <span id={id} data-class={summary.level ?? 'unclassified'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 10px', borderRadius: 999, border: `2px solid ${summary.color}`, fontWeight: 600, fontSize: 12.5 }}>
      <span aria-hidden style={{ color: summary.color, fontSize: 15, lineHeight: 1 }}>{summary.shape}</span>{summary.label}
    </span>
  );
}

/** A linked instance's class, read only (it belongs to the linked document and is changed there). */
export function LinkedClassLine({ documentId }: { documentId: string }) {
  const [info, setInfo] = useState<ClassInfo | null>(null);
  useEffect(() => {
    let live = true;
    setInfo(null);
    void api<ClassInfo>(`/v1/documents/${documentId}/classification`).then((value) => { if (live) setInfo(value); }).catch(() => { /* not shown */ });
    return () => { live = false; };
  }, [documentId]);
  if (!info) return null;
  return <div className={styles.heroAlias} id="selection-class" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>Class <ClassBadge info={info} /> <span>(set in the linked document)</span></div>;
}

export default function ClassSection() {
  const doc = useApp((state) => state.doc);
  const pastVersion = useApp((state) => state.pastVersion);
  const readOnly = useApp((state) => readOnlyReason(state));
  const reviewing = useInReview();
  const documentId = doc.saved?.id ?? null;
  const { documentId: shownFor, info: stored, saving, error, publicWarning } = useModelClass();
  const [askPublic, setAskPublic] = useState(false);
  useEffect(() => { setAskPublic(false); keepClass(); void loadClass(documentId); }, [documentId, doc.open]);
  const held = doc.classification;
  // An unsaved model shows the class it holds in the session; a saved one, the server's.
  const info: ClassInfo | null = !documentId && held && held !== 'pending' ? { classification: held, pending: false, legacy: false }
    : shownFor === documentId ? stored : null;
  const summary = classSummary(info);
  const blockedBy = reviewing ? 'Review mode is read-only.' : readOnly ? readOnly : pastVersion ? 'A past version is a preview; open the current one to change its class.' : '';
  const disabled = !!blockedBy || saving || !(doc.open || documentId);
  const pick = (level: ModelClass) => {
    if (disabled || summary?.level === level) return;
    if (level === 'public') { setAskPublic(true); return; }
    setAskPublic(false);
    void chooseClass(documentId, level);
  };
  const fallback = defaultClass();
  const fallbackLabel = CLASS_CHOICES.find((choice) => choice.id === fallback)!.label;
  return (
    <Section title="Classification" id="classification" actions={<ShieldCheck size={14} aria-hidden />}>
      <div className={styles.stack} id="class-section">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <ClassBadge info={info} id="class-current" />
          {saving && <span className={styles.muted} role="status" style={{ fontSize: 11.5 }}>Saving…</span>}
        </div>
        {summary && <p className={styles.muted} id="class-note" style={{ fontSize: 11.5, lineHeight: 1.5, margin: 0 }}>{summary.note}</p>}
        <div role="radiogroup" aria-label="Class" id="class-choices" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {CLASS_CHOICES.map((choice) => {
            const on = summary?.level === choice.id;
            return (
              <button key={choice.id} type="button" role="radio" aria-checked={on} data-class={choice.id} disabled={disabled} title={disabled && blockedBy ? blockedBy : choice.help}
                onClick={() => pick(choice.id)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 8, font: 'inherit', fontSize: 12.5, color: 'inherit', background: 'rgba(127,127,127,.08)',
                  cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1, border: `2px solid ${choice.color}`, outline: on ? `2px solid ${choice.color}` : 'none', outlineOffset: 2 }}>
                <span aria-hidden style={{ color: choice.color, fontSize: 15, lineHeight: 1 }}>{choice.shape}</span>{choice.label}
              </button>
            );
          })}
        </div>
        {summary && summary.level === null && !disabled && (
          <div><Button size="sm" id="class-use-default" onClick={() => void chooseClass(documentId, fallback)}>Use the default ({fallbackLabel})</Button></div>
        )}
        {blockedBy && <p className={styles.muted} id="class-blocked" style={{ fontSize: 11.5, margin: 0 }}>{blockedBy}</p>}
        {askPublic && !publicWarning && (
          <div role="alertdialog" id="class-public-ask" aria-label="Make this model Public?" style={{ padding: '8px 10px', borderRadius: 8, border: `2px solid ${ORANGE}`, fontSize: 12.5, lineHeight: 1.45 }}>
            <div style={{ display: 'flex', gap: 8, fontWeight: 600 }}><TriangleAlert size={15} aria-hidden style={{ flex: 'none', marginTop: 2 }} />Make this model Public?</div>
            <p style={{ margin: '4px 0 8px' }}>Anyone who can open it may read it, and it can go in a public share.</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <Button size="sm" onClick={() => setAskPublic(false)} disabled={saving}>Cancel</Button>
              <Button size="sm" variant="primary" id="class-public-confirm" disabled={saving} onClick={() => { void chooseClass(documentId, 'public').then(() => setAskPublic(false)); }}>Make it Public</Button>
            </div>
          </div>
        )}
        {publicWarning && (
          <PublicWarningBox warning={publicWarning} saving={saving} onKeep={() => { keepClass(); setAskPublic(false); }} onConfirm={() => void confirmPublic(publicWarning).then(() => setAskPublic(false))} />
        )}
        {error && <div role="alert" id="class-error" style={{ fontSize: 12, border: `1px solid ${ORANGE}`, borderRadius: 6, padding: '6px 8px' }}>{error}</div>}
      </div>
    </Section>
  );
}
