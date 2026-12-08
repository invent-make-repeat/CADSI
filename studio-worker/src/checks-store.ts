// Saved checks (src/checks.ts) kept in the AuthStore's SQLite: one row per document, its checks as a cleaned JSON list.
// Pure SQL helpers with no imports, so auth.ts can call them without a cycle. A check holds a name, what it measures, a
// limit and the latest result (a number with its unit and geometry basis): never geometry, files or exports.

export function checksTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS doc_checks (document_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)");
}

export function checksGet(sql: SqlStorage, documentId: string): { data: string; updated_at: number } | null {
  return sql.exec<{ data: string; updated_at: number }>("SELECT data, updated_at FROM doc_checks WHERE document_id = ?", documentId).toArray()[0] ?? null;
}

export function checksPut(sql: SqlStorage, documentId: string, data: string, by: string, now = Date.now()): void {
  sql.exec("INSERT INTO doc_checks (document_id, data, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(document_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    documentId, data, now, by);
}
