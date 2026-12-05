import { useEffect, useState } from 'react';
import { ExternalLink, Pencil } from 'lucide-react';
import { Button, IconButton, Section } from '@/ui';
import { startEditing, stopEditing, useEditing } from '@/state/propertiesEditing';
import type { PartProperties } from '@/lib/api';
import styles from './Panels.module.css';

/** Part number and Description, two plain fields with Save and Cancel (shown by Edit in the Inspector's header). `placeholder`: what shows when the field is empty (the part's own values for an instance override). */
export default function PartPropertiesFields({ title = 'Part number and description', value, placeholder, note, disabled, onSave, onCancel, id }: {
  title?: string; value: PartProperties; placeholder?: PartProperties; note?: string; disabled?: string | null; onSave: (next: Required<PartProperties>) => Promise<boolean> | boolean; onCancel?: () => void; id: string;
}) {
  const [partNumber, setPartNumber] = useState(value.part_number ?? '');
  const [description, setDescription] = useState(value.description ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setPartNumber(value.part_number ?? ''); setDescription(value.description ?? ''); }, [value.part_number, value.description, id]);
  const changed = partNumber.trim() !== (value.part_number ?? '') || description.trim() !== (value.description ?? '');
  const save = async () => {
    setSaving(true);
    try { await onSave({ part_number: partNumber.trim(), description: description.trim() }); } finally { setSaving(false); }
  };
  return (
    <Section title={title} id={id} startOpen>
      <div className={styles.propFields}>
        <label className={styles.propField}>Part number
          <input id={`${id}-part-number`} value={partNumber} maxLength={64} disabled={!!disabled || saving} placeholder={placeholder?.part_number ?? ''} spellCheck={false}
            onChange={(event) => setPartNumber(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && changed) void save(); }} />
        </label>
        <label className={styles.propField}>Description
          <textarea id={`${id}-description`} value={description} maxLength={500} rows={2} disabled={!!disabled || saving} placeholder={placeholder?.description ?? ''}
            onChange={(event) => setDescription(event.target.value)} />
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          <Button size="sm" id={`${id}-save`} disabled={!!disabled || saving || !changed} onClick={() => void save()}>Save</Button>
          {onCancel && <Button size="sm" variant="ghost" id={`${id}-cancel`} disabled={saving} onClick={onCancel}>Cancel</Button>}
        </div>
      </div>
      {(disabled || note) && <p className={styles.propNote}>{disabled || note}</p>}
    </Section>
  );
}

/** The small Edit button in the Inspector's header; only drawn where editing is allowed (the caller decides). Hidden while the fields are open. */
export function EditPropertiesButton({ editKey, id }: { editKey: string; id: string }) {
  const open = useEditing(editKey);
  if (open) return null;
  return <IconButton id={id} label="Edit part number and description" small onClick={() => startEditing(editKey)} style={{ flexShrink: 0 }}><Pencil /></IconButton>;
}

/** The fields under the header, hidden until Edit is clicked; Save or Cancel hides them again. */
export function EditablePartProperties({ editKey, onSave, ...rest }: { editKey: string; title?: string; value: PartProperties; id: string; onSave: (next: Required<PartProperties>) => Promise<boolean> | boolean }) {
  const open = useEditing(editKey);
  if (!open) return null;
  return <PartPropertiesFields {...rest} onCancel={stopEditing} onSave={async (next) => { const ok = await onSave(next); if (ok) stopEditing(); return ok; }} />;
}

/** The header line for a part with nothing set yet, when it can be edited. */
export const NoPropertiesHint = ({ id }: { id: string }) => <div className={styles.heroAlias} id={id}>No part number or description yet</div>;

/** A linked part or assembly inside a design is read only: the way to its origin document, where its part number and description are edited. */
export function OpenOriginButton({ onOpen, id }: { onOpen: () => void; id: string }) {
  return <Button size="sm" variant="ghost" id={id} icon={<ExternalLink />} onClick={onOpen}>Open origin to edit</Button>;
}
