import { useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button, Section } from '@/ui';
import { useApp, type Pick } from '@/state/store';
import { openDocsPage, useDocs, type DocsNode, type DocsStatus } from '@/state/docsTree';
import { docsNodeToShow, type MapContext } from '@/state/docsMap';
import { bodiesOfPick, componentBodyOfPick, designOf, featureOfPick } from '@/modeling/bodies';
import { instanceOfNode } from '@/placement/placement';
import { DocsMark } from '@/workspaces/design/DocsGroup';
import { viewer } from '@/viewport/viewer';
import styles from './Panels.module.css';

/** What a pick is, for the docs mapping: the feature that made it, the body it is on, and (designs) its component. */
export function contextOfPick(pick: Pick): MapContext {
  const model = viewer.model;
  if (!model) return {};
  const design = designOf(model.build);
  const instance = design ? instanceOfNode(pick.node) : null;
  const component = (instance && design?.instances.find((item) => item.name === instance)?.component) || null;
  const body = component ? componentBodyOfPick(pick, component, model) : bodiesOfPick(pick, model)[0] ?? null;
  return { feature: featureOfPick(pick, model), body, component };
}

/** One line each, no hashes: what the pin says about the geometry. */
const PIN_TEXT: Record<string, string> = { current: 'Pinned to current geometry', moved: 'Geometry unchanged since pinned', stale: 'Geometry changed since pinned', unpinned: 'Not pinned' };
const PIN_MARK: Record<string, DocsStatus> = { current: 'current', moved: 'moved', stale: 'stale', unpinned: 'unchecked' };
const SHOWN = 3;
const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;

/** Few fields by default, the rest inline on request (no nested scroller); long values cut with an ellipsis until then. */
function Summary({ node }: { node: DocsNode }) {
  const [all, setAll] = useState(false);
  const extra = Math.max(0, node.fields.length - SHOWN);
  const fields = all ? node.fields : node.fields.slice(0, SHOWN);
  return (
    <>
      {node.sentence && <p className={styles.muted} title={node.sentence} style={{ fontSize: 11.5, lineHeight: 1.45, userSelect: 'text', margin: 0, ...(all ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}>{node.sentence}</p>}
      {node.note && <p title={node.note} style={{ fontSize: 11.5, lineHeight: 1.45, margin: 0, userSelect: 'text', ...(all ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}><b>Note: </b>{node.note}</p>}
      {fields.length > 0 && (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 12, rowGap: 3, fontSize: 11.5 }}>
          {fields.map((field) => (
            <div key={field.label} style={{ display: 'contents' }}>
              <dt className={styles.muted} style={ellipsis}>{field.label}</dt>
              <dd title={field.value} style={{ margin: 0, textAlign: 'right', ...(all ? { overflowWrap: 'anywhere' } : ellipsis) }}>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(extra > 0 || !!node.note) && (
        <button type="button" id="docs-more" aria-expanded={all} onClick={() => setAll(!all)}
          style={{ alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, color: 'var(--accent, #56b4e9)', cursor: 'pointer', fontSize: 11.5 }}>{all ? 'Show less' : extra > 0 ? `+${extra} more` : 'Show more'}</button>
      )}
    </>
  );
}

/**
 * The Inspector's Docs section (top item): the summary layer of the docs node the selection belongs to. Absent when the
 * project has no docs or the selection maps to no node. Opens itself for each new node (keyed by node), and a collapse
 * is kept until the selection moves to a different node.
 */
export default function DocsSection() {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const selection = useApp((state) => state.selection);
  const version = useApp((state) => state.modelVersion);
  const docs = useDocs((state) => (state.documentId === documentId ? state.tree : null));
  const treeSelected = useDocs((state) => state.selected);
  const nodes = docs?.present ? docs.nodes : undefined;
  const id = useMemo(() => {
    if (!nodes?.length || selection.length > 1) return null;
    return docsNodeToShow(nodes, selection.length ? contextOfPick(selection[0]) : null, treeSelected);
  }, [nodes, selection, treeSelected, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const node = nodes?.find((item) => item.id === id);
  if (!documentId || !docs?.present || !node) return null;
  const pin = node.pin ?? 'unpinned';
  return (
    <Section key={node.id} id="docs" title="Docs" actions={<DocsMark status={node.status} />}>
      <div className={styles.stack} data-docs-node={node.id} style={{ gap: 6 }}>
        <div style={{ fontWeight: 600 }}>{node.title}</div>
        <Summary node={node} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, minWidth: 0 }} data-docs-pin={pin} title={PIN_TEXT[pin] ?? pin}>
          <DocsMark status={PIN_MARK[pin] ?? 'unchecked'} /><span className={styles.muted} style={ellipsis}>{PIN_TEXT[pin] ?? pin}</span>
        </div>
        <div><Button size="sm" icon={<ExternalLink />} id="open-docs-page" onClick={() => void openDocsPage(documentId, node.id)}>Open full page</Button></div>
      </div>
    </Section>
  );
}
