import { useEffect } from 'react';
import { BookOpen } from 'lucide-react';
import { openPageDoc, refreshPageDocs, usePageDocs } from '@/state/pageDocs';
import { isHostedWorkspace } from '@/hosted';
import styles from './PageDocViewer.module.css';

/** File → Open: the page docs nested in the folder being shown (all of them under "All documents"). */
export default function PageDocsHere({ here, query, onOpen }: { here: string | null; query: string; onOpen: () => void }) {
  const list = usePageDocs((state) => state.list);
  useEffect(() => { if (isHostedWorkspace()) void refreshPageDocs(); }, []);
  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter((doc) => doc.state === 'present' && (here === null || doc.folder?.id === here || (!doc.folder && doc.role !== 'owner')) && (!q || doc.name.toLowerCase().includes(q)));
  if (!shown.length) return null;
  return (
    <div className={styles.here} id="page-docs-here" aria-label="Docs in this folder">
      <span className={styles.hereLabel}><BookOpen size={13} aria-hidden="true" /> Docs</span>
      {shown.map((doc) => (
        <button key={doc.id} type="button" className={styles.hereItem} title={`Open ${doc.name} (stored pages)`} onClick={() => { onOpen(); void openPageDoc(doc); }}>
          <BookOpen size={13} aria-hidden="true" /> {doc.name}
        </button>
      ))}
    </div>
  );
}
