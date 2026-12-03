import { useEffect, useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { FileText, RefreshCw } from 'lucide-react';
import { useApp } from '@/state/store';
import { useGroupOpen } from '@/state/treeOpen';
import { loadDocs, openDocsPage, rebuildDocs, selectDocsNode, useDocs, type DocsNode, type DocsStatus } from '@/state/docsTree';
import TreeRow from '@/shell/TreeRow';
import { BrowserGroup } from '@/shell/Browser';
import styles from '@/shell/Browser.module.css';
import marks from './DocsGroup.module.css';

/** Shape per status (a circle is current, a diamond moved, a triangle stale, an octagon with an exclamation mark contradicted, a square unchecked). */
const SHAPES: Record<DocsStatus, string> = {
  current: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z',
  moved: 'M8 1 15 8 8 15 1 8Z',
  stale: 'M8 1.5 15 14.5H1Z',
  contradicted: 'M4.8.8h6.4l4 4v6.4l-4 4H4.8l-4-4V4.8Z',
  unchecked: 'M2 2h12v12H2Z',
};

/** Plain-language hover and accessible name for a status marker. Never colour or a bare word alone. */
export const STATUS_HINT: Record<DocsStatus, string> = {
  current: 'Current: this doc matches the pinned revision and geometry',
  moved: 'Moved: the project has a new revision, but this doc’s geometry is unchanged',
  stale: 'Stale: the geometry changed since this doc was pinned',
  contradicted: 'Contradicted: a statement on this doc no longer holds',
  unchecked: 'Unchecked: a statement on this doc has not been checked, or the doc is not pinned',
};

export function docsStatusHint(status: DocsStatus, detail?: string) {
  return detail ? `${STATUS_HINT[status]}. ${detail}` : STATUS_HINT[status];
}

export function DocsMark({ status, detail }: { status: DocsStatus; detail?: string }) {
  const label = docsStatusHint(status, detail);
  return (
    <span className={marks.markWrap} title={label} aria-label={label}>
      <svg className={marks.mark} data-status={status} viewBox="0 0 16 16" aria-hidden="true"><path d={SHAPES[status]} />{status === 'contradicted' && <path className={marks.bang} d="M8 4.2V8.6M8 10.9V11.6" />}</svg>
    </span>
  );
}

function why(node: DocsNode) {
  const flagged = node.statements.filter((item) => item.status !== 'holds');
  const prose = Object.entries(node.prose).filter(([, state]) => state !== 'current');
  return [...flagged.map((item) => `${item.id} ${item.status}`),
    ...prose.map(([section, state]) => `${section} ${state}`)].join(' · ') || undefined;
}

function DocsRow({ documentId, node, children, depth }: { documentId: string; node: DocsNode; children: Map<string | null, DocsNode[]>; depth: number }) {
  const selected = useDocs((state) => state.selected === node.id);
  const kids = children.get(node.id) ?? [];
  const [open, setOpen] = useGroupOpen(`docs:${node.id}`, true);
  const reason = why(node);
  return (
    <>
      <TreeRow depth={depth} icon={<DocsMark status={node.status} detail={reason} />} label={node.title} item={`docs:${node.id}`} selected={selected}
        title={`${node.title} · click to show its docs page`}
        expanded={kids.length ? open : undefined} onToggle={kids.length ? () => setOpen(!open) : undefined}
        onClick={() => { selectDocsNode(node.id); void openDocsPage(documentId, node.id); }} />
      <AnimatePresence initial={false}>
        {open && kids.length > 0 && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }} style={{ overflow: 'hidden' }}>
            {kids.map((kid) => <DocsRow key={kid.id} documentId={documentId} node={kid} children={children} depth={depth + 1} />)}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/** Docs: the project's documentation nodes (design, components, features, analyses, studies) and their status. */
export default function DocsGroup() {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const revision = useApp((state) => state.doc.saved?.revision);
  const built = useApp((state) => state.displayed?.id);
  const design = useApp((state) => state.workspace === 'design');
  const tree = useDocs((state) => (state.documentId === documentId ? state.tree : null));
  const busy = useDocs((state) => state.busy);
  useEffect(() => { void loadDocs(documentId); }, [documentId, revision, built]);
  const nodes = tree?.nodes;
  const children = useMemo(() => {
    const map = new Map<string | null, DocsNode[]>();
    for (const node of nodes ?? []) map.set(node.parent, [...(map.get(node.parent) ?? []), node]);
    return map;
  }, [nodes]);
  // Plain CADSI: no docs folder, nothing drawn.
  if (!design || !documentId || !tree?.present) return null;
  const known = new Set((nodes ?? []).map((node) => node.id));
  const roots = (nodes ?? []).filter((node) => node.parent === null || !known.has(node.parent));
  const problem = tree.available === false ? tree.error : tree.error ? `Docs have errors: ${tree.error.split('\n').find((line) => line.trim() && !/docs error/.test(line))?.trim() ?? tree.error}` : null;
  return (
    <BrowserGroup title="Docs" icon={<FileText size={15} />} count={nodes?.length ?? 0} depth={1} item="docs" tooltip="The project's documentation, built from docs/ beside the project"
      actions={tree.available !== false && (
        <button type="button" className={styles.eye} disabled={busy} aria-label="Rebuild docs" title="Rebuild the docs pages"
          onClick={(event) => { event.stopPropagation(); void rebuildDocs(documentId); }}><RefreshCw size={12} /></button>
      )}>
      {roots.map((node) => <DocsRow key={node.id} documentId={documentId} node={node} children={children} depth={2} />)}
      {problem && <p className={styles.emptyHint} title={tree.error}>{problem}</p>}
    </BrowserGroup>
  );
}
