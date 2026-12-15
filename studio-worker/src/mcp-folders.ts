// MCP tool: create_folder. Makes a folder inside this account's own library folder (Agent library by default), through the
// existing agent API route POST documents/folders (src/library-docs.ts createFolder), so the token check, rate limits,
// account scoping and the "inside your library folder only" rule apply exactly as for move_document.
// Idempotent: a folder of that name already in the parent is returned (created: false), not duplicated. No delete.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;

export const FOLDER_TOOLS = [
  { name: "create_folder", title: "Create a folder", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Creates a folder in this library, inside the Agent library folder by default, or inside parent_path (for example \"Agent library/Rails\"). If a folder of that name already exists there, it is returned (created: false) and nothing changes. The name is 1 to 80 characters, without \"/\" or control characters. Folders can only go inside your own library folder. Use the returned folder id or path with move_document. There is no tool to delete or rename folders.",
    inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: {
      name: { type: "string", description: "Folder name, 1 to 80 characters, without \"/\"." },
      parent_path: { type: "string", description: "Optional path of the parent folder, e.g. \"Agent library/Rails\". Default: the Agent library folder." },
    } },
    call: (a: Json) => {
      if (typeof a.name !== "string" || a.name.trim() === "") return '"name" is required (text).';
      if (a.parent_path !== undefined && (typeof a.parent_path !== "string" || a.parent_path.trim() === "")) return '"parent_path" must be a folder path, e.g. "Agent library/Rails".';
      const body: Json = { name: a.name };
      if (a.parent_path !== undefined) body.parent_path = a.parent_path;
      return { method: "POST", path: AGENT_PREFIX + "/library/documents/folders", body };
    } },
];
