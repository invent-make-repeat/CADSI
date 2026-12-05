import { Button } from '@/ui';
import { useLibrary } from '@/lib/materials';
import { useEditing } from '@/state/propertiesEditing';
import { openMaterials } from '@/materials/actions';
import styles from './Panels.module.css';

/** The material under a title (read view); with the pencil's Edit open and where editing is allowed, a button that opens the Materials dialog.
 *  `inherited`: a linked part or assembly, read only here: its origin's material as pinned, and the origin's newest when that differs. */
export default function MaterialLine({ id, materialId, editKey, canEdit, inherited, latestId, label = 'Material' }: {
  id: string; materialId: string | null | undefined; editKey: string; canEdit: boolean; inherited?: boolean; latestId?: string | null; label?: string;
}) {
  const library = useLibrary();
  const editing = useEditing(editKey);
  const name = (value: string | null | undefined) => (value ? library?.byId.get(value)?.name ?? value : null);
  const shown = name(materialId);
  if (!shown && !(editing && canEdit)) return null;
  const newer = inherited && latestId !== undefined && (latestId ?? null) !== (materialId ?? null);
  return (
    <>
      <div className={styles.heroAlias} id={id}>{label} {shown ?? 'none yet'}{inherited ? ' (from origin)' : ''}</div>
      {newer && <div className={styles.heroAlias} id={`${id}-latest`}>Origin’s latest: {name(latestId) ?? 'none'}; update the link to take it</div>}
      {editing && canEdit && !inherited && <div style={{ marginTop: 4 }}><Button size="sm" variant="ghost" id={`${id}-change`} onClick={() => openMaterials('part')}>Change material…</Button></div>}
    </>
  );
}
