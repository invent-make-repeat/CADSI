// MCP tools for materials (src/library-material.ts): list_materials, create_material, set_material. get_document returns the materials too.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);
const S = (description: string, extra: Json = {}) => ({ type: "string", description, ...extra });
const LIB = AGENT_PREFIX + "/library";
const CATEGORIES = ["aluminum", "cast-iron", "ceramic", "composite", "construction", "copper", "elastomer", "glass", "metal", "nickel", "other", "plastic", "precious", "printing", "stainless", "steel", "titanium", "wood"];

export const MATERIAL_TOOLS = [
  { name: "list_materials", title: "List materials", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, properties: {
      query: S("Words that must all appear in a material's id, name or category, e.g. \"stainless 304\" or \"plywood\"."),
      category: S("Only this category.", { enum: CATEGORIES }),
      source: S("standard (the shared library), custom (this library's own) or all (default).", { enum: ["standard", "custom", "all"] }),
      limit: { type: "integer", minimum: 1, maximum: 500, description: "Most standard materials returned (default 500)." } } },
    description: "Lists the materials a Part or Design component can have: the standard library (id, name, category, density_kg_m3, appearance color) and this library's custom materials (made with create_material). Use an id with set_material. Standard first: only create a custom material when no standard one fits.",
    call: (a: Json) => ({ method: "GET", path: LIB + "/materials", query: { query: str(a, "query") ?? undefined, category: str(a, "category") ?? undefined, source: str(a, "source") ?? undefined, limit: a.limit === undefined ? undefined : String(a.limit) } }) },
  { name: "create_material", title: "Create a custom material", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["name", "density_kg_m3"], properties: {
      name: S("Material name, up to 100 characters (for example \"Mixed wall package\")."),
      density_kg_m3: { type: "number", exclusiveMinimum: 0, maximum: 30000, description: "Density in kg per cubic metre (water is 1000)." },
      description: S("What it stands for, up to 1000 characters (for example \"Generic mixed-material package space, not a real material\")."),
      color: S("Optional appearance color, hex such as #b08d57."),
      category: S("Optional category (default other).", { enum: CATEGORIES }) } },
    description: "Creates a custom material in this library, for when list_materials has no standard one (for example a generic mixed material standing for package space). A name that is already a standard or custom material returns that material (created: false) instead of making a duplicate. Custom materials belong to this library only. Then use its id with set_material.",
    call: (a: Json) => {
      if (!str(a, "name")) return "\"name\" is required.";
      if (typeof a.density_kg_m3 !== "number") return "\"density_kg_m3\" is required (a number, kg per cubic metre).";
      const body: Json = {};
      for (const k of ["name", "density_kg_m3", "description", "color", "category"]) if (a[k] !== undefined) body[k] = a[k];
      return { method: "POST", path: LIB + "/materials", body };
    } },
  { name: "set_material", title: "Set a material", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: {
      document_id: S("A CAD SI document id (UUID) from list_documents."),
      material: S("For a Part: a material id (or exact material name) from list_materials. Empty/omitted leaves it; use clear_material to remove."),
      components: { type: "object", description: "For a Design: {\"<own component id>\": \"<material id or name>\"}; the ids are the components in get_document (components/<id>.py). Use null as a value to clear one. Linked parts and assemblies are refused: set their origin document's material." },
      clear_material: { type: "boolean", description: "True removes the Part's own material." },
      expected_revision: { type: "integer", minimum: 1, description: "Optional: refuse if the document changed since you read it." },
      skip_build: { type: "boolean", description: "Save even if the hosted build check fails (default false)." } } },
    description: "Sets the material of a Part, or of a Design's own components, by writing the model.material statement in the source (the same one the Materials dialog writes; mass uses its density). It adds a revision after a hosted build check, and refuses reviewers. A linked part or assembly in a design is read only there and is refused with code linked_instance: set its origin document instead (the design takes it when its link is updated). Per-body overrides in a source stay. A security class is never changed. Call get_document to read the materials back.",
    call: (a: Json) => {
      const d = str(a, "document_id");
      if (!d) return "\"document_id\" is required.";
      const body: Json = {};
      if (a.clear_material === true) body.material = null; else if (a.material !== undefined) body.material = a.material;
      for (const k of ["components", "expected_revision", "skip_build"]) if (a[k] !== undefined) body[k] = a[k];
      return { method: "POST", path: LIB + "/documents/" + encodeURIComponent(d) + "/material", body };
    } },
];
