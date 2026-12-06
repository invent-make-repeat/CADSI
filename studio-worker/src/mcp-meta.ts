// MCP tool for a document's Part number and Description (src/library-meta.ts). get_document and read_document_source
// read them through the same route.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);
const S = (description: string, extra: Json = {}) => ({ type: "string", description, ...extra });
const OVERRIDES = { type: "object", description: "Overrides for the design's OWN components (not linked parts or assemblies): {\"<instance name>\": {\"part_number\": \"..\", \"description\": \"..\"}}; null removes an override. A linked part or assembly is read only in the design and is refused: set its part number and description on its origin document instead." };

export const METADATA_TOOLS = [
  { name: "set_document_metadata", title: "Set part number and description", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: {
      document_id: S("A CAD SI document id (UUID) from list_documents."),
      part_number: S("Part number, one line, up to 64 characters. Empty text clears it."),
      description: S("Description, up to 500 characters. Empty text clears it."),
      instance_properties: OVERRIDES,
      expected_revision: { type: "integer", description: "Optional: refuse if the document changed since you read it.", minimum: 1 } } },
    description: "Sets a document's Part number and Description (kept beside its source, so they never change a build). A field you leave out stays. It adds a revision to the document's history. Call get_document to read them. Inherited vs override: a part or assembly linked into a design shows its origin document's current values and cannot be overridden in the design (the request is refused); change them on the origin document. instance_properties is only for the design's own components.",
    call: (a: Json) => {
      const d = str(a, "document_id");
      if (!d) return "\"document_id\" is required.";
      const body: Json = {};
      for (const k of ["part_number", "description", "instance_properties", "expected_revision"]) if (a[k] !== undefined) body[k] = a[k];
      return { method: "POST", path: AGENT_PREFIX + "/library/documents/" + encodeURIComponent(d) + "/metadata", body };
    } },
];
