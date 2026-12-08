// Workspace ownership transfer: pure SQL helpers on the AuthStore's SQLite (no imports, so auth.ts and tests can load it).
// A full move: every ownership record of the old owner goes to the new account. The other account may hold its own data:
// only a real collision (both accounts hold rows that would land on the same unique key) refuses the transfer; nothing is
// merged, and the other account keeps its own data. Personal items stay: tokens, sessions, MCP grants, feedback reports, settings.
// Every transfer leaves a record in meta (owner_transfer_log): ids and per-table counts only, never an email.

export const TRANSFER_CONFIRM = "TRANSFER OWNERSHIP";
export const TRANSFER_MS = 24 * 3600 * 1000;
const PENDING = "owner_transfer_pending";
const LOG = "owner_transfer_log";

export interface TransferPending { from: string; to: string; at: number; expires_at: number }
export interface TransferPlan { counts: Record<string, number>; r2: { page_blobs: number; library_files: number }; clashes: { code: string; message: string; count: number }[] }
export interface TransferRecord { at: number; from: string; to: string; counts: Record<string, number>; r2: { page_blobs: number; library_files: number } }

const count = (sql: SqlStorage, q: string, ...p: unknown[]) => Number(sql.exec<{ n: number }>(q, ...p).one().n);
const lib = (id: string) => "a:" + id;

// Tables keyed by the owning account (column account_id).
// page_blobs is handled apart: it is only an index (quota, "already stored?") of the stored page files, and one account may
// hold many uploaded files that no page doc uses any more. Only blobs a moved page doc uses are carried over.
const ACCOUNT_TABLES = ["cad_owner", "library_cad_folder", "library_cad", "library_cad_retired", "library_cad_docs", "library_files", "library_class_wanted", "page_docs", "products"] as const;
// Tables keyed by a library key; the owner's own workspace library is "a:<account>".
const LIBRARY_TABLES = ["conf_owner", "conf_grants", "conf_audit", "cost_sidecar", "cost_settings"] as const;

export function transferPlan(sql: SqlStorage, from: string, to: string): TransferPlan {
  const counts: Record<string, number> = {};
  for (const t of ACCOUNT_TABLES) counts[t] = count(sql, `SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`, from);
  for (const t of LIBRARY_TABLES) counts[t + "_library"] = count(sql, `SELECT COUNT(*) AS n FROM ${t} WHERE library_key = ?`, lib(from));
  counts.conf_owner_person = count(sql, "SELECT COUNT(*) AS n FROM conf_owner WHERE account_id = ?", from);
  counts.folder_shares_added_by = count(sql, "SELECT COUNT(*) AS n FROM folder_shares WHERE added_by = ?", from);
  const clashes: TransferPlan["clashes"] = [];
  // A clash needs rows on BOTH sides: the old owner's rows move, so only then can they land on a key the other account holds.
  const clash = (code: string, message: string, n: number) => { if (n > 0) clashes.push({ code, message, count: n }); };
  clash("agent_library_folder", "Both accounts have an Agent library folder, and each account can hold only one.",
    Math.min(counts.library_cad_folder!, count(sql, "SELECT COUNT(*) AS n FROM library_cad_folder WHERE account_id = ?", to)));
  const overlap = (t: string, col: string, extra = "") => count(sql, `SELECT COUNT(*) AS n FROM ${t} a JOIN ${t} b ON a.${col} = b.${col} WHERE a.account_id = ? AND b.account_id = ?${extra}`, from, to);
  clash("library_paths", "Both accounts' agent libraries have files at the same paths.", overlap("library_files", "path") + overlap("library_cad", "path") + overlap("library_class_wanted", "path"));
  clash("library_documents", "Both accounts' agent libraries list some of the same documents.", overlap("library_cad_docs", "document_id") + overlap("library_cad_retired", "document_id"));
  clash("page_docs", "Both accounts have a present page doc with the same name.", overlap("page_docs", "name", " AND a.state = 'present' AND b.state = 'present'"));
  clash("products", "Both accounts have a present Product with the same name.", overlap("products", "name", " AND a.state = 'present' AND b.state = 'present'"));
  clash("product_library", "Both accounts have a present Product in the same library folder (a library holds one Product).", overlap("products", "folder_id", " AND a.state = 'present' AND b.state = 'present'"));
  const keyed = (acct: string) => LIBRARY_TABLES.reduce((n, t) => n + count(sql, `SELECT COUNT(*) AS n FROM ${t} WHERE library_key = ?`, lib(acct)), 0);
  clash("confidential", "Both accounts have confidential or cost records in their own workspace library.", Math.min(keyed(from), keyed(to)));
  return { counts, r2: transferCopyCounts(sql, from), clashes };
}

/** Page file blobs that a page doc of this account uses (any revision, Trash included). */
const USED_BLOBS = "SELECT DISTINCT f.sha256 FROM page_doc_files f JOIN page_docs d ON d.id = f.doc_id WHERE d.account_id = ?";

/** How many stored files an accept would copy: used page doc blobs and agent library files of the old owner. */
export function transferCopyCounts(sql: SqlStorage, from: string): { page_blobs: number; library_files: number } {
  return {
    page_blobs: count(sql, `SELECT COUNT(*) AS n FROM page_blobs WHERE account_id = ? AND sha256 IN (${USED_BLOBS})`, from, from),
    library_files: count(sql, "SELECT COUNT(*) AS n FROM library_files WHERE account_id = ?", from),
  };
}

/** The R2 objects to copy: page doc blobs used by the old owner's page docs, and the old owner's agent library files. */
export function transferObjects(sql: SqlStorage, from: string): { pages: { sha256: string; size: number }[]; library: { path: string; size: number }[] } {
  return {
    pages: sql.exec<{ sha256: string; size: number }>(`SELECT sha256, size FROM page_blobs WHERE account_id = ? AND sha256 IN (${USED_BLOBS})`, from, from).toArray().map((r) => ({ sha256: r.sha256, size: Number(r.size) })),
    library: sql.exec<{ path: string; size: number }>("SELECT path, size FROM library_files WHERE account_id = ?", from).toArray().map((r) => ({ path: r.path, size: Number(r.size) })),
  };
}

export function transferPending(sql: SqlStorage): TransferPending | null {
  const v = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", PENDING).toArray()[0]?.v;
  if (!v) return null;
  try { return JSON.parse(v) as TransferPending; } catch { return null; }
}
export function transferSetPending(sql: SqlStorage, p: TransferPending | null): void {
  if (!p) sql.exec("DELETE FROM meta WHERE k = ?", PENDING);
  else sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", PENDING, JSON.stringify(p));
}
export function transferLog(sql: SqlStorage): TransferRecord[] {
  const v = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", LOG).toArray()[0]?.v;
  try { return v ? JSON.parse(v) as TransferRecord[] : []; } catch { return []; }
}

/** The rewrite. Run inside one transaction (AuthStore.transferApply). Throws on a clash, so nothing changes. */
export function transferApply(sql: SqlStorage, from: string, to: string, toEmail: string, now = Date.now()): TransferRecord {
  const plan = transferPlan(sql, from, to);
  if (plan.clashes.length) throw new Error("transfer_clash");
  sql.exec(`INSERT OR IGNORE INTO page_blobs (account_id, sha256, size) SELECT ?, sha256, size FROM page_blobs WHERE account_id = ? AND sha256 IN (${USED_BLOBS})`, to, from, from);
  for (const t of ACCOUNT_TABLES) sql.exec(`UPDATE ${t} SET account_id = ? WHERE account_id = ?`, to, from);
  for (const t of LIBRARY_TABLES) sql.exec(`UPDATE ${t} SET library_key = ? WHERE library_key = ?`, lib(to), lib(from));
  sql.exec("UPDATE conf_owner SET account_id = ?, email = ? WHERE account_id = ?", to, toEmail, from);
  sql.exec("UPDATE folder_shares SET added_by = ? WHERE added_by = ?", to, from);
  sql.exec("INSERT INTO meta (k, v) VALUES ('workspace_owner', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", to);
  transferSetPending(sql, null);
  const record: TransferRecord = { at: now, from, to, counts: plan.counts, r2: plan.r2 };
  const log = [...transferLog(sql), record].slice(-20);
  sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", LOG, JSON.stringify(log));
  return record;
}
