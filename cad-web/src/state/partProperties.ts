/** Editing a part's Part number and Description (a new revision of its document, same source), and per-instance overrides in a design. */
import { Api, type CadDocument, type PartProperties } from '@/lib/api';
import { get, patchDoc, toast } from './store';
import { resolveInstance, type PartInfo, type PartProps } from '@/lib/partProperties';
import { viewer } from '@/viewport/viewer';

type DesignReport = { instances?: { name: string; component: string; link?: boolean }[]; links?: Record<string, PartProps> };

/** What a node of the open design shows: for a linked part or assembly, its origin document's current values (read only; the origin is where they are edited);
 *  for a component of this design, its override; and the alias. The latest revision wins over the build's pinned one. */
export function infoForNode(node: string | null | undefined): PartInfo | null {
  const state = get();
  const model = viewer.model;
  if (!model || !node) return null;
  const instance = model.instanceOf(node);
  const design = (state.displayed?.metadata as { modeling?: { design?: DesignReport } } | null | undefined)?.modeling?.design;
  const parts: Record<string, PartProps | undefined> = { ...(design?.links ?? {}), ...(state.doc.saved?.link_status ?? {}) };
  return resolveInstance(instance, parts, state.doc.saved?.instance_properties);
}

/** Saves the open document's own fields (or instance overrides) as its next revision; the open source and edits stay as they are. */
export async function saveProperties(body: PartProperties & { instance_properties?: Record<string, PartProperties | null> }): Promise<boolean> {
  const { doc } = get();
  if (!doc.saved || doc.branch !== 'main') { toast('info', 'Save first', 'Save this document to give it a part number or description.'); return false; }
  try {
    const saved: CadDocument = await Api.setProperties(doc.saved.id, { ...body, revision: doc.saved.revision });
    patchDoc({ saved: { ...doc.saved, ...saved, link_status: doc.saved.link_status } });
    return true;
  } catch (error) {
    toast('danger', 'Couldn’t save', (error as Error).message);
    return false;
  }
}
