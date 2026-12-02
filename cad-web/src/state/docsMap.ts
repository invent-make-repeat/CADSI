/**
 * Which docs node a selection belongs to (the Inspector's Docs section). Pure: the caller works out what the pick is
 * (the feature that made its face, the body it is on, the component) and this picks the node, so it is testable.
 * Order: a feature node whose first anchor is that feature, then a node on the body, then the component's node,
 * then a feature node that only mentions the feature as a further anchor, then the design. Null: nothing to show.
 */
export interface MapNode { id: string; title: string; type: string; anchors?: string[] }
export interface MapContext { feature?: string | null; body?: string | null; component?: string | null }

const RANK: Record<string, number> = { feature: 0, component: 1, design: 2, analysis: 3, study: 4 };
const rank = (node: MapNode) => RANK[node.type] ?? 9;
const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
const best = (nodes: MapNode[]) => [...nodes].sort((a, b) => rank(a) - rank(b) || (a.anchors?.length ?? 0) - (b.anchors?.length ?? 0))[0]?.id ?? null;

export function docsNodeFor(nodes: MapNode[] | undefined, ctx: MapContext): string | null {
  if (!nodes?.length) return null;
  const has = (node: MapNode, anchor: string) => !!node.anchors?.includes(anchor);
  if (ctx.feature) {
    const own = nodes.filter((node) => node.anchors?.[0] === `feature:${ctx.feature}`);
    const found = best(own.filter((node) => node.type === 'feature')) ?? best(own);
    if (found) return found;
  }
  if (ctx.body) {
    const found = best(nodes.filter((node) => has(node, `body:${ctx.body}`) && (node.type === 'component' || node.type === 'feature')));
    if (found) return found;
  }
  if (ctx.component) {
    const key = norm(ctx.component);
    const found = nodes.find((node) => node.type === 'component' && (norm(node.title) === key || norm(node.id) === key || norm(node.id) === `comp${key}`));
    if (found) return found.id;
  }
  if (ctx.feature) {
    const found = best(nodes.filter((node) => node.type === 'feature' && has(node, `feature:${ctx.feature}`)));
    if (found) return found;
  }
  return nodes.find((node) => node.type === 'design')?.id ?? null;
}

/** The node to show: a selection in the model wins; with none, the docs row last clicked in the tree. */
export function docsNodeToShow(nodes: MapNode[] | undefined, ctx: MapContext | null, treeSelected: string | null): string | null {
  if (ctx) return docsNodeFor(nodes, ctx);
  return treeSelected && nodes?.some((node) => node.id === treeSelected) ? treeSelected : null;
}
