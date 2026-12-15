// MCP tool: share_project (src/project-share.ts). Shares a Product (or a Design) and every document it links, at any depth,
// with people by sign-in email as Reviewers or Editors. dry_run defaults to true. Never gives cost or confidential access,
// never makes anything Public (no such option), and records every share in the access audit trail.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);

export const SHARE_TOOLS = [
  { name: "share_project", title: "Share a project", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Shares a whole project: the Product (or Design) and every document it links, at any depth, each once, with people by their CAD SI sign-in email, as Reviewers (look) or Editors (change). Same result as the Share button on the Product row. dry_run is true by default: it returns what would be shared and every skipped item with its reason, and changes nothing; send dry_run: false to share. Items this account doesn't own are skipped and listed. Never gives confidential cost access (a cost or confidential field is refused). Never makes anything Public. Every share (not a dry run) is recorded in the access audit trail. Needs a token with libraries:write; only this token's own Products and documents.",
    inputSchema: { type: "object", additionalProperties: true, required: ["product_id", "emails", "role"], properties: {
      product_id: { type: "string", description: "The Product id (prd_...) of the project, or the id of a Design (or Part) that is the project's root." },
      emails: { type: "array", items: { type: "string" }, description: "Sign-in email addresses to share with (up to 50)." },
      role: { type: "string", enum: ["reviewer", "editor"], description: "reviewer: can open and view. editor: can open, view and change." },
      dry_run: { type: "boolean", description: "Default true: report what would be shared and change nothing. false: share." },
    } },
    call: (a: Json) => {
      const id = str(a, "product_id");
      if (!id || !Array.isArray(a.emails) || !str(a, "role")) return '"product_id", "emails" (a list) and "role" are required.';
      const { product_id: _p, emails, role, ...rest } = a;
      const r = String(role).toLowerCase();
      // Every other field is passed on unchanged, so the server refuses cost / confidential / Public fields itself.
      return { method: "POST", path: AGENT_PREFIX + "/library/project-share/" + encodeURIComponent(id), body: { ...rest, members: (emails as unknown[]).map((e) => ({ email: e, role: r })) } };
    } },
];
