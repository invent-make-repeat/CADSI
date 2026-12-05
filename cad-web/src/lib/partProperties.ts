/** A part's Part number and Description (kept in its document record, not in its code), and what a placed instance shows. */
export interface PartProps { part_number?: string; description?: string }
export interface PartInfo {
  /** What the instance shows: its own override, else the part's. */
  partNumber: string;
  /** Description to show; empty when none is set (the subtitle then falls back to the alias). */
  description: string;
  /** The link alias the design calls it (the tree's label), or null for a component or a part opened on its own. */
  alias: string | null;
  fromPart: PartProps;
  /** A linked instance has no override of its own: its values are the origin document's, read only. Only a component of this design has one. */
  override: PartProps;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** `parts`: each link alias's current values (the origin document's latest revision). `overrides`: the design's per-instance ones, which only a component of this design
 *  (not a linked part or assembly) has: a linked instance shows its origin's values and any override stored for it is ignored. */
export function resolveInstance(instance: { name: string; component: string; link?: boolean } | undefined, parts: Record<string, PartProps | undefined>, overrides: Record<string, PartProps> | undefined): PartInfo {
  const alias = instance?.link ? instance.component : null;
  const fromPart = alias ? parts[alias] ?? {} : {};
  const override = (!alias && instance && overrides?.[instance.name]) || {};
  return {
    partNumber: text(override.part_number) || text(fromPart.part_number),
    description: text(override.description) || text(fromPart.description),
    alias, fromPart, override,
  };
}

/** The line under a title: the description, else the alias it has in this design. */
export const subtitleOf = (info: PartInfo) => info.description || info.alias || '';

/** The part number is shown under the title only when it says something the name doesn't. */
export const partNumberShown = (partNumber: string, name: string | undefined) => !!partNumber && partNumber !== (name ?? '').trim();

/** Words for the assistant's selection summary. */
export function propertiesSentence(info: PartInfo): string {
  const bits = [info.partNumber && `part number ${info.partNumber}`, info.description && `description “${info.description}”`, info.alias && `called “${info.alias}” in this design`].filter(Boolean);
  return bits.length ? ` Its ${bits.join(', ')}.` : '';
}
