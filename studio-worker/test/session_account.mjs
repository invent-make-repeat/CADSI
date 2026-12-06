// Account-id continuity proof (local, node only, no network, no mail). Builds the PREVIOUS auth.ts (backup taken before
// the email-code change: it names the account from the Access JWT email, `accessPerson`) and the CURRENT auth.ts,
// runs both AuthStore classes on node:sqlite, and shows the person the email-code session gives is the same account
// the Access email gave: same id, same single accounts row, library data untouched.
// Run: node test/session_account.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-acct-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const oldBackup = fs.readdirSync(root).find((n) => n.startsWith("src.bak-before-email-only-"));
assert.ok(oldBackup, "backup of the previous src is missing");
const OLD = await bundle(path.join(root, oldBackup, "auth.ts"), "old");
const NEW = await bundle(path.join(root, "src", "auth.ts"), "new");
assert.equal(typeof OLD.accessPerson, "function", "backup should be the Access-email version");
assert.equal(OLD.accessPerson.length >= 1, true);
assert.equal(typeof NEW.accessPerson, "undefined", "current source must not name accounts from Access");

// A Durable Object context backed by a real sqlite file (so the "existing data" can be reopened by the new code).
function ctxFor(file) {
  const db = new DatabaseSync(file);
  return { db, storage: { sql: { exec(sql, ...params) {
    const stmt = db.prepare(sql);
    const returnsRows = /^\s*(select|pragma)/i.test(sql);
    const rows = returnsRows ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } } } };
}
const envFor = (store) => ({ AUTH: { getByName: () => store } });

let n = 0;
const ok = (name) => console.log("ok  " + (++n) + " " + name);
const addresses = ["person-a@example.invalid", "Person.A@Example.INVALID", "  person-a@example.invalid  ", "first.last+tag@sub.example.invalid"];

for (const typed of addresses) {
  const file = path.join(dir, `db-${n}.sqlite`);
  // 1. Today: the account the Access JWT email created.
  const oldCtx = ctxFor(file);
  const oldStore = new OLD.AuthStore(oldCtx, {});
  const viaAccess = await OLD.accessPerson({ email: typed }, envFor(oldStore));
  assert.match(viaAccess.id, /^acct_[0-9a-f]{32}$/);
  // Existing data hung on that account (agent library, CAD documents).
  oldCtx.db.prepare("INSERT INTO library_files (account_id, path, sha256, size, content_type, updated_at, updated_by) VALUES (?, 'Agent parts/a.step', 'x', 1, 'model/step', 1, 't')").run(viaAccess.id);
  oldCtx.db.prepare("INSERT INTO library_cad (account_id, path, document_id, updated_at) VALUES (?, 'Agent parts/a.step', 'doc1', 1)").run(viaAccess.id);
  oldCtx.db.prepare("INSERT INTO library_cad_folder (account_id, folder_id, updated_at) VALUES (?, 'folder1', 1)").run(viaAccess.id);
  oldCtx.db.close();

  // 2. After: the same database opened by the new code; the person signs in with the emailed code.
  const newCtx = ctxFor(file);
  const newStore = new NEW.AuthStore(newCtx, {});
  const email = NEW.normalizeEmail(typed);
  const code = await newStore.newCode(email);
  assert.match(code, /^\d{6}$/);
  const verified = await newStore.verifyCode(email, code);
  assert.ok(verified, "code should verify");
  assert.equal(verified.person.id, viaAccess.id, "session account id must equal the Access-email account id");
  assert.equal(verified.person.email, viaAccess.email);
  assert.equal(verified.person.name, viaAccess.name);
  assert.equal(await NEW.accountIdFor(email), viaAccess.id);
  assert.equal((await newStore.ensureAccount(email)).id, viaAccess.id, "ensureAccount agrees");
  const session = await newStore.lookup(verified.token, "web");
  assert.equal(session.account.id, viaAccess.id, "the session resolves to that account");
  const rows = (table) => newCtx.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE account_id = ?`).get(viaAccess.id).c;
  assert.equal(newCtx.db.prepare("SELECT COUNT(*) AS c FROM accounts").get().c, 1, "no second account was made");
  assert.equal(rows("library_files"), 1); assert.equal(rows("library_cad"), 1); assert.equal(rows("library_cad_folder"), 1);
  assert.equal(newCtx.db.prepare("SELECT folder_id FROM library_cad_folder WHERE account_id = ?").get(viaAccess.id).folder_id, "folder1");
  assert.equal((await newStore.libraryList(viaAccess.id, "", "", 10)).files.length, 1, "agent library still lists");
  newCtx.db.close();
  ok(`${typed.trim() === typed ? typed : JSON.stringify(typed)}: email-code session account id equals the Access-email account id; data kept`);
}

// A different address is a different account (the id is the email, nothing else).
{
  const ctx = ctxFor(path.join(dir, "other.sqlite"));
  const store = new NEW.AuthStore(ctx, {});
  const a = await store.verifyCode("person-a@example.invalid", await store.newCode("person-a@example.invalid"));
  const b = await store.verifyCode("person-b@example.invalid", await store.newCode("person-b@example.invalid"));
  assert.notEqual(a.person.id, b.person.id);
  ok("different addresses give different accounts");
  const code = await store.newCode("person-a@example.invalid");
  assert.equal(await store.verifyCode("person-a@example.invalid", code === "000000" ? "000001" : "000000"), null);
  ok("a wrong code gives no session");
}
fs.rmSync(dir, { recursive: true, force: true });
console.log("\nall passed");
