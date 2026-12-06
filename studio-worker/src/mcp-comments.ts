// MCP tools for the comments on a document (src/library-comments.ts): list_comments, add_comment, resolve_comment.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);
const S = (description: string, extra: Json = {}) => ({ type: "string", description, ...extra });
const DOC = S("A CAD SI document id (UUID) from list_documents.");
const docPath = (d: string) => AGENT_PREFIX + "/library/documents/" + encodeURIComponent(d) + "/comments";
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export const COMMENT_TOOLS = [
  { name: "list_comments", title: "List comments", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: {
      document_id: DOC,
      status: S("open, resolved or all (default all).", { enum: ["open", "resolved", "all"] }),
      for_agents: { type: "boolean", description: "Only the comments addressed to AI agents (marked For AI, or mentioning @ai): your work queue." },
      branch: S("The branch (default main).") } },
    description: "Lists the comments people pinned to a document's faces, edges, corners and components in the CAD SI app. Each thread has a number (the pin's number in the viewport), its text, status, whether it is for AI, the anchor (what was selected: the viewer's description of each pick, the component and a world point in mm) and its replies. Read the threads marked for_agents, change the model if asked, then add_comment a reply and resolve_comment.",
    call: (a: Json) => {
      const d = str(a, "document_id");
      if (!d) return "\"document_id\" is required.";
      const query: Record<string, string> = {};
      if (str(a, "status")) query.status = str(a, "status")!;
      if (str(a, "branch")) query.branch = str(a, "branch")!;
      if (a.for_agents === true) query.for_agents = "true";
      return { method: "GET", path: docPath(d), query };
    } },
  { name: "add_comment", title: "Reply to a comment", annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id", "body"], properties: {
      document_id: DOC,
      body: S("The text, up to 4000 characters.", { maxLength: 4000 }),
      parent_id: S("The id of the thread to reply to (from list_comments). Leave out for a general comment on the document."),
      for_agents: { type: "boolean", description: "Mark a general comment as addressed to AI agents." } } },
    description: "Replies to a comment thread (send its id as parent_id), or adds a general comment to the document. It is shown to the person in the Comments panel as written by their AI agent. It does not resolve the thread: use resolve_comment when the work is done.",
    call: (a: Json) => {
      const d = str(a, "document_id"), b = str(a, "body");
      if (!d || !b) return "\"document_id\" and \"body\" are required.";
      const body: Json = { body: b };
      if (str(a, "parent_id")) body.parent_id = str(a, "parent_id");
      if (a.for_agents === true) body.for_agents = true;
      return { method: "POST", path: docPath(d), body };
    } },
  { name: "resolve_comment", title: "Resolve or reopen a comment", annotations: { ...WRITE, idempotentHint: true },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id", "comment_id"], properties: {
      document_id: DOC,
      comment_id: S("The thread's id from list_comments."),
      status: S("resolved (default) or open (reopens it).", { enum: ["resolved", "open"] }) } },
    description: "Marks a comment thread resolved (recording that your agent did it, and the document's revision) or reopens it. Resolve a thread only after the change it asked for is made or you have answered it.",
    call: (a: Json) => {
      const d = str(a, "document_id"), c = str(a, "comment_id");
      if (!d || !c) return "\"document_id\" and \"comment_id\" are required.";
      return { method: "POST", path: docPath(d) + "/" + encodeURIComponent(c) + "/resolve", body: a.status === undefined ? {} : { status: a.status } };
    } },
];
