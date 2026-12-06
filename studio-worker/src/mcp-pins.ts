// MCP tool to pin a design's linked parts and assemblies to a chosen (or latest) origin revision,
// without resubmitting source. The Worker still runs a hosted build first: a different linked
// revision can change the geometry, the parts list and the drawings.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);

export const PIN_TOOLS = [
  { name: "update_linked_pins", title: "Update linked revisions",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id", "pins", "expected_revision"], properties: {
      document_id: { type: "string", description: "A CAD SI document id (UUID) from list_documents. Usually a Design that links parts or assemblies." },
      pins: { description: "\"latest\" pins every linked part or assembly to its origin's current revision. Or a map of instance name (the link alias, e.g. acc_rail) to \"latest\" or a revision number." },
      expected_revision: { type: "integer", description: "The revision you read with read_document_source; refused if the document changed since.", minimum: 1 },
      message: { type: "string", description: "Revision message, up to 200 characters." } } },
    description: "Pins a design's linked parts and assemblies to a chosen revision of their origin (or to each origin's current revision). The design's Python source is unchanged. A hosted build always runs first, because a different linked revision can change the geometry, the parts list and the drawings; if the build fails, nothing is changed. When pins is \"latest\", origins you can't access or that are in Trash are skipped and reported. When you name an instance in the map, a pin that can't be applied refuses the whole request. Only this library's documents. Respects the same access and document-class rules as update_document_source.",
    call: (a: Json) => {
      const d = str(a, "document_id");
      if (!d) return "\"document_id\" is required.";
      if (a.pins === undefined) return "\"pins\" is required (\"latest\" or a map of instance to revision).";
      if (a.expected_revision === undefined) return "\"expected_revision\" is required.";
      const body: Json = { pins: a.pins, expected_revision: a.expected_revision };
      if (a.message !== undefined) body.message = a.message;
      return { method: "POST", path: AGENT_PREFIX + "/library/documents/" + encodeURIComponent(d) + "/pins", body };
    } },
];
