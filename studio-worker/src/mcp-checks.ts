// MCP tool for a document's saved checks (src/checks.ts): list_checks. Read only.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);

export const CHECK_TOOLS = [
  { name: "list_checks", title: "List saved checks", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: {
      document_id: { type: "string", description: "A CAD SI document id (UUID) from list_documents." } } },
    description: "Lists the checks people pinned on a document in the CAD SI app (Inspect results with a pass/fail limit, such as a gap of at least 2 mm or a mass of at most 4 kg): name, kind (clearance, mass, wall, profile, stackup, frame), metric, comparison (>= or <=), limit and unit, what it measures (tree labels), and the latest result: value with its unit, pass, when, a stack-up check's dimension chain (nominal, + and − tolerances, direction), and its geometry basis (mesh: fast, on the displayed tessellation; exact: the CAD server's solid geometry). The app re-runs them on every save. Read only.",
    call: (a: Json) => {
      const d = str(a, "document_id");
      if (!d) return "\"document_id\" is required.";
      return { method: "GET", path: AGENT_PREFIX + "/library/documents/" + encodeURIComponent(d) + "/checks" };
    } },
];
