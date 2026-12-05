import { useEffect, useState } from 'react';
import { Button, Section } from '@/ui';
import type { PartProperties } from '@/lib/api';
import styles from './Panels.module.css';

/** Part number and Description, two plain fields with Save. `placeholder`: what shows when the field is empty (the part's own values for an instance override). */
export default function PartPropertiesFields({ title = 'Part number and description', value, placeholder, note, disabled, onSave, id }: {
  title?: string; value: PartProperties; placeholder?: PartProperties; note?: string; disabled?: string | null; onSave: (next: Required<PartProperties>) => Promise<boolean> | boolean; id: string;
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
    <Section title={title} id={id}>
      <div className={styles.propFields}>
        <label className={styles.propField}>Part number
          <input id={`${id}-part-number`} value={partNumber} maxLength={64} disabled={!!disabled || saving} placeholder={placeholder?.part_number ?? ''} spellCheck={false}
            onChange={(event) => setPartNumber(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && changed) void save(); }} />
        </label>
        <label className={styles.propField}>Description
          <textarea id={`${id}-description`} value={description} maxLength={500} rows={2} disabled={!!disabled || saving} placeholder={placeholder?.description ?? ''}
            onChange={(event) => setDescription(event.target.value)} />
        </label>
        <div><Button size="sm" id={`${id}-save`} disabled={!!disabled || saving || !changed} onClick={() => void save()}>Save</Button></div>
      </div>
      {(disabled || note) && <p className={styles.propNote}>{disabled || note}</p>}
    </Section>
  );
}
