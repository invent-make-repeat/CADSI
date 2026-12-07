// Feedback reports (bugs and enhancements) kept in the AuthStore's SQLite. Pure SQL helpers with no imports, so auth.ts can
// call them without a cycle; src/feedback.ts has the routes. A report is text the person typed plus optional page context
// (page name, document id, app build, browser). Never geometry, files, exports or screenshots: nothing here can hold them.
//
// Lifecycle: new -> approved | declined (the workspace owner decides). Approving only sets status and approved_at: it starts
// no work and calls nothing. An agent later lists the approved reports not yet taken and marks one taken (taken_at).

export const FEEDBACK_TYPES = ["bug", "enhancement"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];
export const FEEDBACK_STATUSES = ["new", "approved", "declined"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_LIMITS = {
  title: 120, description: 4000, page: 160, version: 60, browser: 240,
  perHour: 10, perAccount: 500, listMax: 200,
} as const;

export interface FeedbackContext { page?: string; document_id?: string; app_version?: string; browser?: string }
export interface FeedbackReport {
  id: string; type: FeedbackType; title: string; description: string; context: FeedbackContext; status: FeedbackStatus;
  created_at: string; approved_at: string | null; declined_at: string | null; taken_at: string | null;
}
/** What the owner (and the agent) also see: who wrote it. */
export interface FeedbackReportWho extends FeedbackReport { reporter: string }

type Row = {
  id: string; account_id: string; reporter: string; type: string; title: string; description: string; context: string; status: string;
  created_at: number; decided_at: number | null; approved_at: number | null; taken_at: number | null;
};
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const COLUMNS = "id, account_id, reporter, type, title, description, context, status, created_at, decided_at, approved_at, taken_at";

function parseContext(text: string): FeedbackContext {
  try { const v = JSON.parse(text) as FeedbackContext; return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function view(r: Row): FeedbackReportWho {
  return {
    id: r.id, type: r.type as FeedbackType, title: r.title, description: r.description, context: parseContext(r.context), status: r.status as FeedbackStatus,
    created_at: iso(r.created_at)!, approved_at: iso(r.approved_at), declined_at: r.status === "declined" ? iso(r.decided_at) : null, taken_at: iso(r.taken_at),
    reporter: r.reporter,
  };
}
/** Without the reporter's name: what a person sees of their own report. */
const own = ({ reporter: _reporter, ...rest }: FeedbackReportWho): FeedbackReport => rest;

export function feedbackTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, reporter TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('bug','enhancement')), title TEXT NOT NULL, description TEXT NOT NULL, context TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','approved','declined')), created_at INTEGER NOT NULL, decided_at INTEGER, decided_by TEXT, approved_at INTEGER, taken_at INTEGER, taken_by TEXT)");
  sql.exec("CREATE INDEX IF NOT EXISTS feedback_queue ON feedback (status, taken_at, approved_at)");
  sql.exec("CREATE INDEX IF NOT EXISTS feedback_account ON feedback (account_id, created_at)");
}

export function feedbackAdd(sql: SqlStorage, o: { id: string; accountId: string; reporter: string; type: FeedbackType; title: string; description: string; context: FeedbackContext; now?: number }): { report: FeedbackReport } | { error: "rate_limited" | "too_many" } {
  const now = o.now ?? Date.now();
  const recent = Number(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM feedback WHERE account_id = ? AND created_at > ?", o.accountId, now - 3600_000).one().n);
  if (recent >= FEEDBACK_LIMITS.perHour) return { error: "rate_limited" };
  const total = Number(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM feedback WHERE account_id = ?", o.accountId).one().n);
  if (total >= FEEDBACK_LIMITS.perAccount) return { error: "too_many" };
  sql.exec("INSERT INTO feedback (id, account_id, reporter, type, title, description, context, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)",
    o.id, o.accountId, o.reporter, o.type, o.title, o.description, JSON.stringify(o.context), now);
  return { report: own(view(sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`, o.id).one())) };
}

/** The owner sees every report (with who wrote it); anyone else only their own. Newest first. */
export function feedbackList(sql: SqlStorage, o: { accountId: string; owner: boolean; type?: FeedbackType; status?: FeedbackStatus; limit?: number }): FeedbackReport[] | FeedbackReportWho[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (!o.owner) { where.push("account_id = ?"); args.push(o.accountId); }
  if (o.type) { where.push("type = ?"); args.push(o.type); }
  if (o.status) { where.push("status = ?"); args.push(o.status); }
  const limit = Math.min(Math.max(o.limit ?? FEEDBACK_LIMITS.listMax, 1), FEEDBACK_LIMITS.listMax);
  const rows = sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id LIMIT ?`, ...args, limit).toArray().map(view);
  return o.owner ? rows : rows.map(own);
}

/** Approve or decline. An approved report that an agent already took can't be changed. Approving again keeps approved_at. */
export function feedbackDecide(sql: SqlStorage, id: string, decision: "approved" | "declined", by: string, now = Date.now()): { report: FeedbackReportWho } | { error: "not_found" | "taken" } {
  const row = sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`, id).toArray()[0];
  if (!row) return { error: "not_found" };
  if (row.taken_at !== null) return { error: "taken" };
  if (row.status !== decision) {
    if (decision === "approved") sql.exec("UPDATE feedback SET status = 'approved', approved_at = ?, decided_at = ?, decided_by = ?, taken_at = NULL WHERE id = ?", now, now, by, id);
    else sql.exec("UPDATE feedback SET status = 'declined', approved_at = NULL, decided_at = ?, decided_by = ? WHERE id = ?", now, by, id);
  }
  return { report: view(sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`, id).one()) };
}

/** The agent's queue: approved and not yet taken, oldest approval first. */
export function feedbackQueue(sql: SqlStorage, limit = 50): FeedbackReportWho[] {
  return sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE status = 'approved' AND taken_at IS NULL ORDER BY approved_at, id LIMIT ?`, Math.min(Math.max(limit, 1), 100)).toArray().map(view);
}

/** Marks one approved report taken. Taking it again changes nothing and says so. */
export function feedbackTake(sql: SqlStorage, id: string, by: string, now = Date.now()): { report: FeedbackReportWho; already_taken: boolean } | { error: "not_found" | "not_approved" } {
  const row = sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`, id).toArray()[0];
  if (!row) return { error: "not_found" };
  if (row.status !== "approved") return { error: "not_approved" };
  if (row.taken_at !== null) return { report: view(row), already_taken: true };
  sql.exec("UPDATE feedback SET taken_at = ?, taken_by = ? WHERE id = ?", now, by, id);
  return { report: view(sql.exec<Row>(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`, id).one()), already_taken: false };
}
