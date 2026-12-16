import { DurableObject } from "cloudflare:workers";
import { configureAllowedDomains, handleAuth, store, webPerson, type AuthEnv, type Person } from "./auth";
import { handleAgentLibrary, handleOwnLibrary, isAgentPath, isOwnLibraryPath } from "./library";
import { SHARE_PATH, scopeFor, canChange, chainOwner, folderTree, handleShares, recordOwner, roleOf, treeChanged, unrestricted, type Scope, type Tree } from "./shares";
import { IMAGE_VERSION } from "./image-version";
import { handlePageView, handleStudioPages, isDocsSiteHtml, isPageViewPath, isStudioPagesPath, rewriteDocsSite, type PagesEnv } from "./pages";
import { handleStudioProducts, isStudioProductsPath, productFolderGuard } from "./products";
import { handleMcp, isMcpPath } from "./mcp";
import { handleMcpOAuth, isMcpOAuthPath } from "./mcp-oauth";
import { COMMENT_PATH, withCommentScope, withWho } from "./comments-who";
import { personAuthor, undoRefused, withAuthor } from "./doc-author";
import { STUDIO_COSTS, STUDIO_LIBRARY_AUDIT, handleRecovery, handleStudioCosts, handleStudioLibraryAudit } from "./private-costs";
import { handleStudioFeedback, isStudioFeedbackPath } from "./feedback";
import { STUDIO_CHECKS, handleStudioChecks } from "./checks";
import { handleOwnerSettings, isOwnerPath } from "./owner-settings";
import { ownerOnlyCadRoute } from "./owner-routes";
import { handleOwnership, isOwnershipPath, type TransferEnv } from "./owner-transfer";
import { publicGuard, sweepGrants } from "./confidential";
import { allFiles } from "./file-list";
import { PROJECT_GRANTS_WEB, PROJECT_SHARE_WEB, handleProjectGrantsWeb, handleProjectShareWeb } from "./project-share";
type ProjectShareEnv = Parameters<typeof handleProjectShareWeb>[1];
import type { LibraryCadEnv } from "./library-cad";
type ShareEnvChecks = Parameters<typeof handleStudioChecks>[1];
export { AuthStore } from "./auth";

interface Env extends AuthEnv {
  CAD: DurableObjectNamespace<CadContainer>;
  ASSETS: Fetcher;
  DATA: R2Bucket;
  XAI_API_KEY_TESTS?: string;   // Grok test runs (src/agent-assistant.ts): unset = the route answers 503 not_configured
  CADSI_RECOVERY_KEY?: string;   // operator recovery of a Confidential Owner: unset (the route is a 404) except during a recovery
}

// cadsi.studio: CAD SI web app (static, served by this Worker without waking anything) + the CAD SI CAD server in a
// wake-on-request container. One gate: the CAD SI session (email + one-time code, src/auth.ts); the agent API takes its
// agent token instead. Cloudflare Access is not used. Nothing that wakes CAD or reads models is reachable without a
// session; without one only the static app and the sign-in screen's own routes answer.
// Folder share (src/shares.ts) decides, per person, which folders and documents they see and may change. Exports that
// take model data off cadsi.studio (STEP, meshes, drawings, archives, published copies, share links) are turned off.
// Lasting storage: R2 (files) + this Durable Object's SQLite (which file has which checksum). The container disk is
// wiped when it sleeps; on a cold start every saved file is written back before the CAD server starts.
const INACTIVITY_MS = 10 * 60 * 1000;
const INSTANCE = "standard-4"; // 4 vCPU, 12 GiB, 20 GB disk
const PREFIX = "cadsi/data/";  // R2 key prefix for the CADSI data folder
const SYNC_AFTER_MS = 90 * 1000; // one extra copy pass after changes (builds finish after their POST returns)
const BUNDLE_KEY = "cadsi/bundle/restore.tgz"; // one gzip tar of the data folder: a cache of what R2 + the Durable Object hold, never the source of truth
const BUNDLE_MIN_FILES = 50;       // fewer files than this restore per file (a tar isn't worth it)
const BUNDLE_SOON_MS = 30 * 1000;  // after a restore that left the bundle out of date, build a fresh one this soon
const RESTORE_CONCURRENCY = 12;    // per-file restore: requests in flight
const RESTORE_BYTES_IN_FLIGHT = 48 * 1024 * 1024; // per-file restore: bytes held in memory at once (the Durable Object has 128 MB)
const IMAGE_RECHECK_MS = 20 * 1000; // a running container of another image: how often to look again (e.g. while a build runs)

export class CadContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private serving: Promise<void> | undefined;
  private syncing: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const container = ctx.container;
    if (container?.running) void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_MS));
  }

  // Overridden only by the local test harness (test/dev.ts), which has no container runtime.
  protected port(): Fetcher { return this.ctx.container!.getTcpPort(8080); }
  protected running(): boolean { return this.ctx.container!.running; }
  protected keepAlive(): Promise<void> { return this.ctx.container!.setInactivityTimeout(INACTIVITY_MS); }
  protected startContainer(): void { this.ctx.container!.start({ image: this.ctx.container!.images.cad, instance: INSTANCE, enableInternet: false }); }
  /** Stops the running container (its disk goes with it; R2 has the files). Never deletes the container application. */
  protected async stopContainer(): Promise<void> {
    const container = this.ctx.container!;
    await container.destroy();
    for (let i = 0; i < 300 && container.running; i++) await scheduler.wait(200);
    if (container.running) throw new Error("the old CAD container did not stop");
  }

  // ---- Image switch: a deploy builds a new CAD image, but a container that is already running (kept awake by open
  // tabs) keeps the image it started with. On connecting to a running container, the Worker reads its image version
  // (/health) and, if it isn't IMAGE_VERSION, replaces it: wait while a build is queued or running, store every changed
  // file in R2, stop it, and let the normal start bring up the new image (which restores the files from R2 first).
  private imageOk = false;
  private imageCheckedAt = 0;
  private writesInFlight = 0; // changing requests already sent on to the container (e.g. a build being submitted)
  private async ensureImage(): Promise<void> {
    if (this.imageOk || !this.running()) return;
    if (Date.now() - this.imageCheckedAt < IMAGE_RECHECK_MS) return;
    this.imageCheckedAt = Date.now();
    let version: string | null = null;
    try {
      const r = await this.port().fetch("http://container/health", { signal: AbortSignal.timeout(3000) });
      if (!r.ok) { await r.body?.cancel(); return; }
      version = (await r.json<{ image_version?: string }>()).image_version ?? null;
    } catch { return; }
    if (version === IMAGE_VERSION) { this.imageOk = true; return; }
    const status = await (await this.port().fetch("http://container/__cadsi/status")).json<{ started: boolean; builds_running?: number }>();
    if (status.started) {
      if (this.writesInFlight > 0) {
        this.log("image-switch-waiting", { running: version ?? "unknown", expected: IMAGE_VERSION, writes_in_flight: this.writesInFlight });
        await this.ctx.storage.setAlarm(Date.now() + IMAGE_RECHECK_MS);
        return;
      }
      let busy = status.builds_running;
      if (busy === undefined) { // older images don't count them: read the build list
        const listed = await (await this.port().fetch("http://container/v1/builds?limit=100")).json<{ builds?: { status?: string }[] }>();
        busy = (listed.builds ?? []).filter((b) => b.status === "queued" || b.status === "running").length;
      }
      if (busy > 0) {
        this.log("image-switch-waiting", { running: version ?? "unknown", expected: IMAGE_VERSION, builds_running: busy });
        await this.ctx.storage.setAlarm(Date.now() + IMAGE_RECHECK_MS);
        return;
      }
      try { await this.sync(); } catch (first) {
        try { await this.sync(); } catch (e) {
          this.log("image-switch-deferred", { reason: "could not store every file first", error: String(e).slice(0, 300), first: String(first).slice(0, 200) });
          await this.ctx.storage.setAlarm(Date.now() + IMAGE_RECHECK_MS);
          return;
        }
      }
    }
    if (status.started) { try { await this.refreshBundle(); } catch (e) { this.log("bundle-failed", String(e).slice(0, 300)); } }
    this.log("image-switch", { from: version ?? "unknown", to: IMAGE_VERSION, stored_first: status.started });
    await this.stopContainer();
    this.cadPhase = "idle";
    this.imageCheckedAt = 0;
  }

  private log(kind: string, detail: unknown) {
    this.ctx.storage.sql.exec("INSERT INTO events (at, kind, detail) VALUES (?, ?, ?)", Date.now(), kind, JSON.stringify(detail).slice(0, 2000));
    this.ctx.storage.sql.exec("DELETE FROM events WHERE at < ?", Date.now() - 7 * 24 * 3600 * 1000);
    console.log(JSON.stringify({ kind, detail }));
  }

  async fetch(request: Request): Promise<Response> {
    const wasRunning = this.running();
    const t0 = Date.now();
    const url = new URL(request.url);
    const diagnostic = url.pathname === "/health" || url.pathname === "/kernel";
    try {
      await this.ready();
      if (!diagnostic) await this.serve();
    } catch (e) {
      this.log("start-failed", String(e));
      return Response.json({ detail: "The CAD server could not start, so nothing was changed. Try again in a minute." }, { status: 503 });
    }
    const readyMs = Date.now() - t0;
    const headers = new Headers(request.headers);
    const mutating = !["GET", "HEAD"].includes(request.method);
    if (mutating) this.writesInFlight++;
    let upstream: Response;
    try {
      upstream = await this.port().fetch(`http://container${url.pathname}${url.search}`, {
        method: request.method, headers, body: mutating ? request.body : undefined,
      });
    } finally { if (mutating) this.writesInFlight--; }
    const out = new Headers(upstream.headers);
    out.set("cache-control", "no-store");
    out.set("x-cadsi-cold-start", wasRunning ? "no" : "yes");
    out.set("x-cadsi-ready-ms", String(readyMs));
    if (mutating && upstream.status < 500) {
      // Saved means saved: copy the changed files to R2 before answering, then once more a little later.
      const body = await upstream.arrayBuffer();
      try {
        const result = await this.sync();
        out.set("x-cadsi-stored", result.skipped ? "partial" : "yes");
      } catch (e) {
        this.log("sync-failed", String(e));
        this.noteSyncFailure(e);
        out.set("x-cadsi-stored", "no");
      }
      await this.ctx.storage.setAlarm(Date.now() + SYNC_AFTER_MS);
      return new Response(body, { status: upstream.status, headers: out });
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  async alarm(): Promise<void> {
    if (!this.running()) return;
    if (!this.imageOk) {
      // A replacement that had to wait (a build was running): try again. A new container starts on the next request.
      this.imageCheckedAt = 0;
      // ready() replaces an older image once nothing is building; then the new one restores the files and starts CAD.
      try { await this.ready(); await this.serve(); } catch (e) { this.log("alarm-image-check-failed", String(e)); }
      if (!this.running()) return;
    }
    try {
      const status = await (await this.port().fetch("http://container/__cadsi/status")).json<{ started: boolean }>();
      if (status.started) {
        await this.sync();
        try { await this.refreshBundle(); } catch (e) { this.log("bundle-failed", String(e).slice(0, 300)); }
      }
    } catch (e) { this.log("alarm-sync-failed", String(e)); this.noteSyncFailure(e); }
  }

  // Container up and answering /health.
  protected ready(): Promise<void> {
    this.starting ??= this.ensureImage().then(() => this.startAndWait()).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async startAndWait(): Promise<void> {
    if (!this.running()) {
      this.startContainer();
      this.imageOk = true; // a container started by this Worker version runs this version's image
    }
    await this.keepAlive();
    let lastError: unknown;
    for (let attempt = 0; attempt < 600; attempt++) { // up to ~2 min for a cold image pull + Python start
      try {
        const r = await this.port().fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await r.body?.cancel();
        if (r.ok) return;
        lastError = new Error(`health ${r.status}`);
      } catch (e) { lastError = e; }
      await scheduler.wait(200);
    }
    throw new Error("CAD container did not become ready on port 8080", { cause: lastError });
  }

  // CAD server started on top of the files restored from R2. Never starts on a partial restore.
  private serve(): Promise<void> {
    this.serving ??= this.restoreAndStart().finally(() => { this.serving = undefined; });
    return this.serving;
  }

  private async restoreAndStart(): Promise<void> {
    const run = async () => {
      const status = await (await this.port().fetch("http://container/__cadsi/status")).json<{ started: boolean }>();
      if (status.started) return;
      this.catalogKeep = undefined;   // decide afresh on every restore
      const rows = this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number }>("SELECT path, sha256, size FROM files").toArray();
      const t0 = Date.now();
      // 1. One request: the bundle (a cache of the same files). Only paths whose checksum matches this list are accepted.
      let todo = rows, bundled = 0, bundleMs = 0, bundleError: string | undefined;
      if (rows.length >= BUNDLE_MIN_FILES) {
        try {
          const done = await this.restoreFromBundle(rows);
          bundled = done.size;
          todo = rows.filter((row) => !done.has(row.path));
        } catch (e) { bundleError = String(e).slice(0, 300); todo = rows; }
        bundleMs = Date.now() - t0;
      }
      // 2. Whatever the bundle didn't cover (missing, changed since, or no bundle): per file, in parallel, from R2.
      await this.restoreFiles(todo);
      const started = await this.port().fetch("http://container/__cadsi/start", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expected: rows.length }),
      });
      if (!started.ok) throw new Error(`start: ${started.status} ${await started.text()}`);
      this.log("restored", { files: rows.length, bundled, per_file: todo.length, bundle_ms: bundleMs, ms: Date.now() - t0, ...(bundleError ? { bundle_error: bundleError } : {}) });
      if (rows.length >= BUNDLE_MIN_FILES) await this.bundleSoonIfStale();
    };
    try {
      await run();
    } catch (e) {
      // The container counts every restored write for its lifetime. A retry (or a second restore after the isolate
      // was reset mid-restore) makes that count larger than this batch, and /__cadsi/start refuses. A new empty
      // container starts the count at zero; the files themselves are in R2.
      const msg = String(e);
      if (!/restored \d+ of \d+ files; not starting/.test(msg)) throw e;
      this.log("restore-retry", { reason: "the container had leftover writes from an earlier restore; starting a fresh one", error: msg.slice(0, 300) });
      await this.stopContainer();
      this.cadPhase = "idle";
      await this.startAndWait();
      await run();
    }
  }

  /** Streams the bundle from R2 into the container's staging folder, then commits only the paths the Durable Object lists
   *  with the same checksum. Returns the paths now in place. Throws (so the caller restores everything per file) on any
   *  problem; a partly committed bundle is harmless because every file is then written again, per file. */
  private async restoreFromBundle(rows: { path: string; sha256: string }[]): Promise<Set<string>> {
    const object = await this.env.DATA.get(BUNDLE_KEY);
    if (!object) return new Set();
    const staged = await this.port().fetch("http://container/__cadsi/bundle-stage", {
      method: "POST", headers: { "content-type": "application/gzip" }, body: object.body,
    });
    if (!staged.ok) throw new Error(`bundle-stage ${staged.status} ${(await staged.text()).slice(0, 200)}`);
    const { files } = await staged.json<{ files: Record<string, string> }>();
    const wanted: Record<string, string> = {};
    for (const row of rows) if (files[row.path] === row.sha256) wanted[row.path] = row.sha256;
    this.catalogKeep = undefined;   // decide afresh on every restore
    if (wanted["catalog.json"] && (await this.catalogRestoreSafe(wanted["catalog.json"])) !== null) delete wanted["catalog.json"];
    const committed = await this.port().fetch("http://container/__cadsi/bundle-commit", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: wanted, cache: true }),
    });
    if (!committed.ok) throw new Error(`bundle-commit ${committed.status} ${(await committed.text()).slice(0, 200)}`);
    const done = new Set((await committed.json<{ committed: string[] }>()).committed);
    for (const path of done) if (wanted[path] === undefined) throw new Error("the container committed a path that was not asked for");
    return done;
  }

  /** Per-file restore from R2 with bounded concurrency and bounded memory. Each file is checked against its saved
   *  checksum by the container; a missing R2 object stops the restore (never starts on a partial restore). */
  private async restoreFiles(rows: { path: string; sha256: string; size: number }[]): Promise<void> {
    let next = 0, failed: unknown;
    let budget = RESTORE_BYTES_IN_FLIGHT;
    const waiting: (() => void)[] = [];
    const take = async (cost: number) => { while (budget < cost && budget < RESTORE_BYTES_IN_FLIGHT) await new Promise<void>((r) => waiting.push(r)); budget -= cost; };
    const give = (cost: number) => { budget += cost; waiting.splice(0).forEach((r) => r()); };
    const worker = async () => {
      while (failed === undefined) {
        const row = rows[next++];
        if (!row) return;
        const cost = Math.min(Math.max(row.size, 1), RESTORE_BYTES_IN_FLIGHT);
        await take(cost);
        try {
          if (failed !== undefined) return;
          const object = await this.env.DATA.get(PREFIX + row.path);
          if (!object) throw new Error(`R2 is missing a saved file (${row.path}); not starting`);
          if (row.path === "catalog.json") {
            const keep = await this.catalogRestoreSafe(row.sha256);
            if (keep !== null) {
              // Write the container's own catalog back to itself: unchanged, but counted as restored so the start check passes.
              const w = await this.port().fetch(`http://container/__cadsi/file?path=catalog.json&sha256=${keep.sha256}`, { method: "PUT", body: keep.bytes, headers: { "content-type": "application/octet-stream" } });
              if (!w.ok) throw new Error(`restore catalog.json (kept the container's copy): ${w.status}`);
              continue;
            }
          }
          const r = await this.port().fetch(`http://container/__cadsi/file?path=${encodeURIComponent(row.path)}&sha256=${row.sha256}`, {
            method: "PUT", body: await object.arrayBuffer(), headers: { "content-type": "application/octet-stream" },
          });
          if (!r.ok) throw new Error(`restore ${row.path}: ${r.status} ${await r.text()}`);
        } catch (e) { failed ??= e; } finally { give(cost); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(RESTORE_CONCURRENCY, rows.length) }, worker));
    if (failed !== undefined) throw failed;
  }

  // ---- Bundle upkeep: after the usual copy to R2, keep one gzip tar of the data folder (and the rebuildable component
  // cache) in R2 for the next cold wake. `bundle_digest` is the digest of the path+checksum list the Durable Object held
  // when the bundle was taken; a restore trusts nothing in the bundle that the list doesn't confirm.
  private bundling: Promise<void> = Promise.resolve();
  private async filesDigest(): Promise<string> {
    const rows = this.ctx.storage.sql.exec<{ path: string; sha256: string }>("SELECT path, sha256 FROM files ORDER BY path").toArray();
    const bytes = new TextEncoder().encode(rows.map((r) => `${r.path}\0${r.sha256}`).join("\n"));
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  private meta(key: string): string | undefined {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value;
  }
  private setMeta(key: string, value: string) {
    this.ctx.storage.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }
  private refreshBundle(): Promise<void> {
    const run = this.bundling.then(() => this.refreshBundleOnce(), () => this.refreshBundleOnce());
    this.bundling = run.catch(() => undefined);
    return run;
  }
  private async refreshBundleOnce(): Promise<void> {
    const digest = await this.filesDigest();
    if (this.meta("bundle_digest") === digest && await this.env.DATA.head(BUNDLE_KEY)) return;
    const t0 = Date.now();
    const r = await this.port().fetch("http://container/__cadsi/bundle");
    const length = Number(r.headers.get("content-length"));
    if (!r.ok || !r.body || !length) { await r.body?.cancel(); throw new Error(`bundle ${r.status}`); }
    const { readable, writable } = new FixedLengthStream(length);
    await Promise.all([r.body.pipeTo(writable), this.env.DATA.put(BUNDLE_KEY, readable, { customMetadata: { files: r.headers.get("x-cadsi-bundle-files") ?? "" } })]);
    this.setMeta("bundle_digest", digest);
    this.log("bundle-built", { files: Number(r.headers.get("x-cadsi-bundle-files")), bytes: length, ms: Date.now() - t0 });
  }
  /** The bundle is out of date (or missing): have the next alarm rebuild it soon, without postponing an earlier alarm. */
  private async bundleSoonIfStale(): Promise<void> {
    try {
      if (this.meta("bundle_digest") === await this.filesDigest() && await this.env.DATA.head(BUNDLE_KEY)) return;
      const alarm = await this.ctx.storage.getAlarm();
      if (!alarm || alarm > Date.now() + BUNDLE_SOON_MS) await this.ctx.storage.setAlarm(Date.now() + BUNDLE_SOON_MS);
    } catch { /* the bundle is only a speed-up */ }
  }

  // Copy what changed in the container's data folder to R2. Serialized. Deletes only what the CAD server removed.
  private sync(): Promise<{ put: number; deleted: number; skipped: number }> {
    const run = this.syncing.then(() => this.syncOnce(), () => this.syncOnce());
    this.syncing = run.catch(() => undefined);
    return run;
  }

  private async syncOnce(): Promise<{ put: number; deleted: number; skipped: number }> {
    const r = await this.port().fetch("http://container/__cadsi/manifest");
    if (!r.ok) throw new Error(`manifest ${r.status}`);
    const manifest = await r.json<{ files: Record<string, [string, number]>; skipped: { path: string; size: number }[] }>();
    // catalog.json can be larger than the container's per-file list limit (32 MiB), so it is then reported under
    // "skipped" instead of "files". It is the catalog: fetch it directly and store it like any other file.
    const catalogSkipped = !manifest.files["catalog.json"] && manifest.skipped.some((s) => s.path === "catalog.json");
    if (!manifest.files["catalog.json"] && !catalogSkipped) throw new Error("no catalog in the container; refusing to sync");
    const known = new Map(this.ctx.storage.sql.exec<{ path: string; sha256: string }>("SELECT path, sha256 FROM files").toArray().map((x) => [x.path, x.sha256]));
    let put = 0, deleted = 0;
    const entries: [string, string | null][] = Object.entries(manifest.files).map(([path, [sha256]]) => [path, sha256] as [string, string | null]);
    if (catalogSkipped) entries.unshift(["catalog.json", null]);   // no listed checksum: hash what is read
    for (const [path, listed] of entries) {
      if (listed !== null && known.get(path) === listed) continue;
      // The file can change between the manifest and the read (a build finishing, a save). Store the bytes that were
      // read with their own checksum, and read again if they still differ from the listed checksum.
      let bytes: ArrayBuffer | null = null, sha256 = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        const file = await this.port().fetch(`http://container/__cadsi/file?path=${encodeURIComponent(path)}`);
        if (!file.ok) { if (file.status === 404) { bytes = null; break; } throw new Error(`read ${path}: ${file.status}`); }
        bytes = await file.arrayBuffer();
        sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (listed === null || sha256 === listed) break;
      }
      if (bytes === null) continue;
      if (known.get(path) === sha256) continue;
      await this.env.DATA.put(PREFIX + path, bytes, { sha256 });
      this.ctx.storage.sql.exec("INSERT INTO files (path, sha256, size, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, updated_at = excluded.updated_at", path, sha256, bytes.byteLength, Date.now());
      put++;
    }
    for (const path of known.keys()) {
      if (path in manifest.files || manifest.skipped.some((s) => s.path === path)) continue;
      await this.env.DATA.delete(PREFIX + path);
      this.ctx.storage.sql.exec("DELETE FROM files WHERE path = ?", path);
      deleted++;
    }
    if (put || deleted || manifest.skipped.length) this.log("synced", { put, deleted, skipped: manifest.skipped });
    this.setMeta("sync_ok_at", String(Date.now()));
    this.setMeta("sync_failed_at", "");
    return { put, deleted, skipped: manifest.skipped.length };
  }

  private noteSyncFailure(e: unknown) {
    try {
      if (!this.meta("sync_failed_at")) this.setMeta("sync_failed_at", String(Date.now()));
      this.setMeta("sync_failed_reason", String(e).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "<email>").slice(0, 200));
    } catch { /* status only */ }
  }

  /** Before the CAD server starts: if the fresh container already holds a catalog.json (its disk was not wiped) whose
   *  content differs from the saved one, keep the container's copy instead of writing the saved one over it, and log it. */
  private catalogKeep?: { sha256: string; bytes: ArrayBuffer } | null;
  private async catalogRestoreSafe(savedSha: string): Promise<{ sha256: string; bytes: ArrayBuffer } | null> {
    if (this.catalogKeep !== undefined) return this.catalogKeep;
    this.catalogKeep = null;
    try {
      const have = await this.port().fetch("http://container/__cadsi/file?path=catalog.json");
      if (!have.ok) { await have.body?.cancel(); return null; }
      const bytes = await have.arrayBuffer();
      const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (sha === savedSha) return null;
      this.catalogKeep = { sha256: sha, bytes };
      this.log("restore-kept-container-catalog", { reason: "the container already had a different catalog.json; the saved copy was not written over it" });
      this.setMeta("restore_kept_catalog_at", String(Date.now()));
      return this.catalogKeep;
    } catch { return null; }
  }

  /** Owner-only storage health for the app's warning banner: whether the last copy to R2 failed. No file contents. */
  async syncHealth(): Promise<{ ok: boolean; failed_since: string | null; last_saved: string | null; reason: string | null; restore_kept_catalog_at: string | null }> {
    const failed = Number(this.meta("sync_failed_at") || 0), ok = Number(this.meta("sync_ok_at") || 0), kept = Number(this.meta("restore_kept_catalog_at") || 0);
    const bad = failed > 0 && failed >= ok;
    return { ok: !bad, failed_since: bad ? new Date(failed).toISOString() : null, last_saved: ok ? new Date(ok).toISOString() : null, reason: bad ? (this.meta("sync_failed_reason") ?? null) : null, restore_kept_catalog_at: kept ? new Date(kept).toISOString() : null };
  }

  // What is stored, for the signed-in owner (no file contents).
  async storage(): Promise<unknown> {
    const totals = this.ctx.storage.sql.exec<{ n: number; bytes: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files").one();
    const events = this.ctx.storage.sql.exec("SELECT at, kind, detail FROM events ORDER BY at DESC LIMIT 20").toArray();
    return { files: totals.n, bytes: totals.bytes, container_running: this.running(), recent: events };
  }

  // Hosted app-start wait (GET /studio/ready never starts the container; POST /studio/ready starts it if needed).
  private cadPhase: "idle" | "starting" | "restoring" | "ready" | "failed" = "idle";
  private cadWakeStartedAt = 0;
  private cadColdStart = false;
  private cadWaking: Promise<void> | undefined;

  /** Current CAD readiness. Must never call ready() or serve(): a listing or a poll must not start the container. */
  async cadReadyStatus(): Promise<CadReadyStatus> {
    if (this.cadPhase === "idle") await this.peekCadStarted();
    return this.cadStatusBody();
  }

  /** Start the CAD server if needed, then return the current status without waiting for the start to finish. */
  async cadWake(): Promise<CadReadyStatus> {
    if (this.cadPhase === "failed") {
      this.cadPhase = "idle";
      this.cadWaking = undefined;
    }
    const current = await this.cadReadyStatus();
    if (current.state === "ready") return current;
    if (!this.cadWaking) {
      this.cadWaking = this.wakeCad().finally(() => { this.cadWaking = undefined; });
      this.ctx.waitUntil(this.cadWaking.catch(() => undefined));
    }
    return this.cadStatusBody();
  }

  private cadStatusBody(): CadReadyStatus {
    const state = this.cadPhase === "idle" ? "asleep" : this.cadPhase;
    return {
      state,
      message: CAD_READY_MESSAGE[state],
      elapsed_ms: this.cadWakeStartedAt ? Date.now() - this.cadWakeStartedAt : 0,
      cold_start: this.cadColdStart,
    };
  }

  /** If the container is already up from an earlier start, notice that without starting anything. */
  private async peekCadStarted(): Promise<void> {
    if (this.cadPhase !== "idle" || !this.running()) return;
    try {
      const r = await this.port().fetch("http://container/__cadsi/status", { signal: AbortSignal.timeout(1000) });
      if (!r.ok) { await r.body?.cancel(); return; }
      const status = await r.json<{ started?: boolean }>();
      if (status.started) this.cadPhase = "ready";
    } catch { /* still asleep as far as this wait is concerned */ }
  }

  private async wakeCad(): Promise<void> {
    this.cadColdStart = !this.running();
    this.cadWakeStartedAt = Date.now();
    this.cadPhase = "starting";
    try {
      await this.bringContainerUp();
      this.cadPhase = "restoring";
      await this.startCadAfterRestore();
      this.cadPhase = "ready";
    } catch (e) {
      this.cadPhase = "failed";
      this.log("start-failed", String(e));
    }
  }

  // Overridable so the local readiness test can simulate a slow or failed start without a container runtime.
  protected bringContainerUp(): Promise<void> { return this.ready(); }
  protected startCadAfterRestore(): Promise<void> { return this.serve(); }
}

const CAD_READY_MESSAGE = {
  asleep: "The CAD server is not running yet.",
  starting: "Starting the CAD server…",
  restoring: "Loading saved models…",
  ready: "The CAD server is ready.",
  failed: "The CAD server could not start. Try again in a minute.",
} as const;

type CadReadyState = keyof typeof CAD_READY_MESSAGE;
type CadReadyStatus = { state: CadReadyState; message: string; elapsed_ms: number; cold_start: boolean };

/** Routes that answer without a CAD SI session: the sign-in screen's own calls. */
const SIGN_IN_PATH = /^\/v1\/auth\/(config|email\/request|email\/verify|session)$/;
const unsigned = () => Response.json({ detail: { code: "unauthenticated", message: "Sign in to continue." } }, { status: 401, headers: { "cache-control": "no-store", "www-authenticate": 'Bearer realm="cadsi"' } });

// Paths that need the CAD server (and so wake the container). Everything else is the static web app.
const CAD_PATH = /^\/(v1\/|openapi\.json$|health$|kernel$)/;
const SCOPED_LISTS = new Set(["/v1/folders", "/v1/files", "/v1/documents", "/v1/trash"]);
const SCOPED_ID = /^\/v1\/(documents|folders|files)\/([^/]+)/;

// Turned off for now: every route that hands model data (or a copy of it) out of cadsi.studio. Viewing stays: the
// preview mesh, topology, drawing and view images the app draws on screen are still served.
const EXPORT_OFF = [
  /^\/v1\/builds\/[^/]+\/(step|print-mesh)$/,                       // STEP file; 3MF/STL meshes
  /^\/v1\/builds\/[^/]+\/(components|body-mesh)(\/|$)/,              // per-component STEP; per-body STL
  /^\/v1\/builds\/[^/]+\/artifacts\/(step|drawings|drawings_pdf|sheet_metal_export|bodies_mesh|blend|animation)$/,
  /^\/v1\/documents\/[^/]+\/(package|share)(\/|$)/,                  // project archive; publish a snapshot (Share)
  /^\/v1\/shares(\/|$)/,                                              // share links (view / STEP / code of a copy)
  /^\/v1\/imports\/[^/]+\/file$/,                                     // the imported STEP file itself
  /^\/v1\/(carbon|rmfg)(\/|$)/,                                        // send to ERP / manufacturer
  /^\/v1\/teams\/.*\/exports(\/|$)/,                                 // team export archives
  /^\/v1\/local\/(git|desktop)(\/|$)/,                                // push to a remote repository; desktop hand-off
];
const exportsOff = () => Response.json({ detail: { code: "exports_off", message: "Exporting from CAD SI is turned off for now. Open and view the model on cadsi.studio." } }, { status: 403, headers: { "cache-control": "no-store" } });
const reviewerRefused = () => Response.json({ detail: { code: "reviewer", message: "You're a Reviewer here, so you can open and view this but not change it." } }, { status: 403, headers: { "cache-control": "no-store" } });
const notFound = (kind: "f" | "d") => Response.json({ detail: kind === "f" ? "Folder not found" : "Document not found" }, { status: 404 });
// Requests by id that only read or view, even though they are POSTs (a Reviewer may make them).
const VIEW_POSTS = /^\/v1\/documents\/[^/]+\/docs\/(build|open)$/;
// A Reviewer may add, reply, resolve, and edit or delete their own comments (the CAD server enforces ownership).
const REVIEWER_COMMENTS = /^\/v1\/documents\/[^/]+\/comments(\/[^/]+)?$/;
const reviewerMayWriteComments = (path: string, method: string) =>
  (method === "POST" || method === "PATCH" || method === "DELETE") && REVIEWER_COMMENTS.test(path);
// Mutating requests whose JSON body names a folder or documents; the Worker reads the body to check them.
const BODY_CHECKED = /^\/v1\/(documents|folders|folders\/[^/]+|documents\/[^/]+\/folder|trash|trash\/restore|local\/context)$/;
const FORWARD_DROP = ["cookie", "cf-access-jwt-assertion", "cf-access-authenticated-user-email", "origin", "referer", "host"];

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    configureAllowedDomains(env.ALLOWED_DOMAIN_HASHES);
    const url = new URL(request.url);
    const method = request.method;
    // Agent library API (src/library.ts): agent token only; it answers every path under its prefix itself (401 without a
    // valid token). File routes never reach the CAD server; the document routes reach it only where src/library-docs.ts says so.
    if (isAgentPath(url.pathname)) return handleAgentLibrary(request, env);
    // Remote MCP server for any invited Bot (src/mcp.ts): the same agent token, each tool one agent API call. 401 without a token.
    if (isMcpPath(url.pathname)) return handleMcp(request, env);
    // MCP sign-in (OAuth 2.1 for Bots, src/mcp-oauth.ts): metadata, registration, authorize/consent, token, revoke.
    if (isMcpOAuthPath(url.pathname)) return handleMcpOAuth(request, env);
    if (url.pathname.startsWith("/__cadsi")) return new Response("Not found", { status: 404 });
    // Operator-only recovery of a library's Confidential Owner (src/private-costs.ts): a 404 unless the Worker secret is set.
    if (url.pathname === "/ops/confidential-recovery") return handleRecovery(request, env as unknown as LibraryCadEnv, env.CADSI_RECOVERY_KEY);
    // A stored page doc shown in the app's viewer (src/pages.ts): the signed, short-lived view address is the permission
    // (the sandboxed page runs in an opaque origin and gets no session cookie). Served sandboxed; never the container.
    if (isPageViewPath(url.pathname)) return handlePageView(request, env as unknown as PagesEnv);
    // The one gate: the CAD SI session (cookie from the emailed code). Without it only the static app and the sign-in /
    // desktop-OAuth routes answer; anything that wakes CAD or reads or writes models is 401.
    const person = await webPerson(request, env);
    if (!person && (url.pathname === "/info" || url.pathname === "/storage" || url.pathname === "/studio/ready" || isOwnLibraryPath(url.pathname) || isStudioPagesPath(url.pathname) || isStudioProductsPath(url.pathname) || isStudioFeedbackPath(url.pathname) || SHARE_PATH.test(url.pathname) || STUDIO_COSTS.test(url.pathname) || STUDIO_CHECKS.test(url.pathname)
      || (CAD_PATH.test(url.pathname) && !SIGN_IN_PATH.test(url.pathname)))) return unsigned();
    if (url.pathname === "/info") {
      return Response.json({
        service: "CAD SI on cadsi.studio",
        app: "/ (the CAD SI web app; served without waking the CAD container)",
        endpoints: { "/health": "wakes the CAD container, cheap check", "/kernel": "imports CadQuery/OCP + CADSI modules, builds a test solid", "/v1/*": "CAD SI CAD server (wakes the container)", "/studio/ready": "signed-in app-start wait: GET reports readiness and never starts the container; POST starts it if needed", "/storage": "what is stored in R2" },
        note: "The container sleeps after 10 minutes idle and its disk is wiped; saved models live in R2.",
      });
    }
    if (url.pathname === "/storage" && method === "GET") return Response.json(await env.CAD.getByName("studio").storage());
    // The signed-in person's own agent library, for File → Libraries (src/library.ts): session-verified, read-only,
    // Worker + AuthStore + R2 only, never the container.
    if (isOwnLibraryPath(url.pathname)) return handleOwnLibrary(request, env, person?.id ?? null);
    // Page docs for the signed-in person (src/pages.ts): list, open (a view address), Trash / restore their own.
    if (isStudioPagesPath(url.pathname)) return handleStudioPages(request, env as unknown as PagesEnv, person!);
    // Project share (src/project-share.ts): a Product or Design with every document it links, shared in one action.
    // Never gives confidential cost access; Public only with an explicit confirm. Then the usual grant sweep.
    // Project grants (src/project-share.ts): the owner lists, re-roles or removes the people a project is shared with.
    // Audited; never gives cost access; the role sweep runs inside (a removed person's cost grants end).
    if (PROJECT_GRANTS_WEB.test(url.pathname)) {
      if (!person) return unsigned();
      return handleProjectGrantsWeb(request, env as unknown as ProjectShareEnv, person);
    }
    if (PROJECT_SHARE_WEB.test(url.pathname)) {
      if (!person) return unsigned();
      const res = await handleProjectShareWeb(request, env as unknown as ProjectShareEnv, ctx, person);
      if (method === "POST" && res.ok) await sweepGrants(env as unknown as LibraryCadEnv);
      return res;
    }
    // Products (src/products.ts): the top-level object of a library; list, create, open (its docs), change, Trash.
    if (isStudioProductsPath(url.pathname)) return handleStudioProducts(request, env as unknown as PagesEnv, person!);
    // Feedback (src/feedback.ts): bug reports and enhancement suggestions; the workspace owner approves or declines. Worker + AuthStore only.
    if (isStudioFeedbackPath(url.pathname)) return handleStudioFeedback(request, env, person!);
    // Saved checks (src/checks.ts): Inspect results pinned with a limit, per document. Worker + AuthStore; the role decides writes.
    if (STUDIO_CHECKS.test(url.pathname)) return handleStudioChecks(request, env as unknown as ShareEnvChecks, person!);
    if (isOwnerPath(url.pathname)) return person ? handleOwnerSettings(request, env, person) : unsigned();
    // An ownership offer to this account (src/owner-transfer.ts): see, accept or decline. Only the offered account may act.
    if (isOwnershipPath(url.pathname)) return person ? handleOwnership(request, env as unknown as TransferEnv, person) : unsigned();
    // Folder share (src/shares.ts): who a folder is shared with, and this person's role for a folder or document.
    if (SHARE_PATH.test(url.pathname)) {
      const res = await handleShares(request, env, ctx, person!);
      // Someone who lost every role on a document also loses confidential access there (audited; a re-share doesn't restore it).
      if (method === "PUT" && res.ok) await sweepGrants(env as unknown as LibraryCadEnv);
      return res;
    }
    // Private costs (src/private-costs.ts): Worker + AuthStore only; the CAD server never sees a cost.
    if (STUDIO_COSTS.test(url.pathname)) return handleStudioCosts(request, env as unknown as LibraryCadEnv, person!);
    if (STUDIO_LIBRARY_AUDIT.test(url.pathname)) return person ? handleStudioLibraryAudit(request, env as unknown as LibraryCadEnv, person) : unsigned();
    // Post-sign-in app-start wait (needs the CAD SI session, so the code screen never starts CAD): GET never starts the container (a poll or a listing cannot surprise-wake CAD).
    // POST starts it if needed, same-origin only, and returns immediately; the hosted app waits until it is ready.
    // Owner-only: whether the CAD server's files are being saved to R2 (the app shows a warning banner when not).
    if (url.pathname === "/studio/storage-health" && (method === "GET" || method === "HEAD")) {
      if (!person || (await store(env).workspaceOwnerId()) !== person.id) return Response.json({ detail: { code: "owner_only", message: "Only the workspace owner can see this." } }, { status: 403, headers: { "cache-control": "no-store" } });
      return Response.json(await env.CAD.getByName("studio").syncHealth(), { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/studio/ready") {
      if (method === "GET" || method === "HEAD") {
        const status = await env.CAD.getByName("studio").cadReadyStatus();
        return Response.json(status, { headers: { "cache-control": "no-store" } });
      }
      if (method !== "POST") return new Response("Method not allowed", { status: 405 });
      if (request.headers.get("origin") !== url.origin) return Response.json({ detail: "Cross-site request refused." }, { status: 403 });
      const status = await env.CAD.getByName("studio").cadWake();
      return Response.json(status, { headers: { "cache-control": "no-store" } });
    }
    // Sign-in, session, desktop OAuth and /api/v1 (src/auth.ts): Worker + AuthStore only, never the container.
    // Checked before CAD_PATH because /v1/auth/*, /v1/me and /v1/oauth/* would otherwise go to the container.
    const auth = await handleAuth(request, env, ctx, person);
    if (auth) return auth;
    if (url.pathname.startsWith("/api/v1")) {
      return Response.json({ detail: "Not found." }, { status: 404 });
    }
    // The desktop app's "CAD SI Studio" connection (sign-in to a remote Studio, project download) is not part of hosted
    // CAD SI: here the workspace is the files. The web app doesn't ask; nothing else may start a Studio sign-in from the container.
    if (/^\/v1\/local\/studio(\/|$)/.test(url.pathname)) return Response.json({ detail: "Not found." }, { status: 404 });
    if (CAD_PATH.test(url.pathname)) {
      // Belt and braces: a sign-in route hit with a method handleAuth doesn't answer must not fall through to CAD.
      if (!person) return unsigned();
      // The CAD SI session was checked above, so the CAD server wakes only for a signed-in person.
      // /health and /kernel are owner diagnostics and need the session too.
      if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return new Response("Method not allowed", { status: 405 });
      if ((url.pathname === "/health" || url.pathname === "/kernel") && method !== "GET") return new Response("Method not allowed", { status: 405 });
      // Changes only from the app's own pages: a cross-site form or script can't use the person's session.
      if (method !== "GET" && method !== "HEAD" && request.headers.get("origin") !== url.origin) {
        return Response.json({ detail: "Cross-site request refused." }, { status: 403 });
      }
      if (EXPORT_OFF.some((re) => re.test(url.pathname))) return exportsOff();
      // Workspace settings that moved to Settings → Workspace (owner): refused to anyone but the workspace owner.
      if (ownerOnlyCadRoute(method, url.pathname, method === "PUT" && url.pathname === "/v1/settings" ? await request.clone().text() : null)
        && (await store(env).workspaceOwnerId()) !== person.id) {
        return Response.json({ detail: { code: "owner_only", message: "Only the workspace owner can change this setting." } }, { status: 403, headers: { "cache-control": "no-store" } });
      }
      const headers = new Headers(request.headers);
      for (const name of FORWARD_DROP) headers.delete(name);
      return scopedCad(request, env, person, url, headers);
    }
    if (method !== "GET" && method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    // Hashed /assets/* can be cached. The HTML page names those hashes, so it must not be cached, or a tab kept
    // open (or a cached "/") keeps running an older app that never asks for the agent library.
    const asset = await env.ASSETS.fetch(request);
    const type = asset.headers.get("content-type") ?? "";
    if (!type.includes("text/html")) return asset;
    // A file the build no longer has (an older page asking for a removed hashed file) must be a real 404, not the app page
    // with a 200: the browser then fails loudly and the app's stale-chunk recovery reloads instead of a blank screen.
    if (url.pathname.startsWith("/assets/")) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    const out = new Headers(asset.headers);
    out.set("cache-control", "no-store");
    return new Response(asset.body, { status: asset.status, headers: out });
  },
} satisfies ExportedHandler<Env>;

async function scopedMaterials(request: Request, env: Env, person: Person, url: URL, headers: Headers): Promise<Response> {
  const method = request.method, path = url.pathname;
  headers = new Headers(headers); headers.delete("content-length");   // a body rebuilt here has its own length
  const cad = (init: RequestInit, to = path + url.search) => env.CAD.getByName("studio").fetch(new Request(new URL(to, "https://cadsi.internal"), init));
  const mine = (m: Json) => !m.library || m.library === person.id;
  const notMaterial = () => Response.json({ detail: "Material not found" }, { status: 404 });
  if (method === "GET" && path === "/v1/materials") {
    const response = await cad({ method, headers });
    if (!response.ok) return response;
    const listed = await response.json<{ materials?: Json[] }>();
    const out = new Headers(response.headers); out.delete("content-length");
    return new Response(JSON.stringify({ ...listed, materials: (listed.materials ?? []).filter(mine) }), { status: 200, headers: out });
  }
  if (method === "POST" && path === "/v1/materials") {
    const b = parse(await request.text());
    return cad({ method, headers, body: JSON.stringify({ ...b, library: person.id }) });
  }
  if ((method === "PUT" || method === "DELETE") && /^\/v1\/materials\/[^/]+$/.test(path)) {
    const all = await cad({ method: "GET", headers }, "/v1/materials");
    const found = ((await all.json<{ materials?: Json[] }>()).materials ?? []).find((m) => "/v1/materials/" + encodeURIComponent(String(m.id)) === path || m.id === decodeURIComponent(path.split("/")[3]!));
    if (found && !mine(found)) return notMaterial();
    const body = method === "PUT" ? JSON.stringify({ ...parse(await request.text()), library: found?.library ?? person.id }) : undefined;
    return cad({ method, headers, body });
  }
  return cad({ method, headers, body: method === "GET" || method === "HEAD" ? undefined : request.body });
}

type Json = Record<string, unknown>;
const parse = (text: string): Json => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v as Json : {}; } catch { return {}; } };
const place = (v: unknown): string | null | undefined => (typeof v === "string" ? v : v === null ? null : undefined);

/**
 * One CAD request from a signed-in person, scoped by folder share (src/shares.ts): what they may not see is 404 (the
 * same as an id that doesn't exist) and is left out of every list; a Reviewer's changes are 403. A person's new item
 * (or one they move) somewhere with no recorded owner is recorded as theirs.
 */
async function scopedCad(request: Request, env: Env, person: Person, url: URL, headers: Headers): Promise<Response> {
  const method = request.method, path = url.pathname;
  headers = withWho(headers, path, person);   // who is commenting (src/comments-who.ts); a client-sent header is dropped
  headers = withAuthor(headers, personAuthor(person));   // who made a saved version (src/doc-author.ts); a client-sent header is dropped
  const undo = undoRefused(method, path, request.headers.get("x-cadsi-mode"));   // undoing a Bot change: Edit mode only
  if (undo) return undo;
  const mutating = method !== "GET" && method !== "HEAD";
  // Custom materials belong to the library (account) that made them: a new one is tagged with this person's account, one tagged
  // to another account is never listed or changed here. (Materials made before tagging belong to the workspace and show to all.)
  if (/^\/v1\/materials(\/|$)/.test(path)) return scopedMaterials(request, env, person, url, headers);
  const a: Scope = await scopeFor(env, person);
  const free = unrestricted(a);
  let body: BodyInit | null | undefined = mutating ? request.body : undefined;
  let t: Tree | null = null;
  const tree = async () => (t ??= await folderTree(env));
  let made: { kind: "f" | "d"; at: string | null } | null = null;
  let moved: { kind: "f" | "d"; id: string; to: string | null } | null = null;

  if (!free) {
    // Ask CAD SI and the MCP bridge act on whatever document is open: not for someone who reviews anything (yet).
    if (mutating && a.reviewerAnywhere && /^\/v1\/(assistant|mcp-bridge)(\/|$)/.test(path)) return reviewerRefused();
    // Imports, standard parts, vendor parts and decal images create things that belong to no open document, so they can't be
    // tied to one: a Reviewer of anything doesn't make them.
    if (mutating && a.reviewerAnywhere && /^\/v1\/(imports|standard-parts|vendor-parts|decal-images|libraries|agent-library)(\/|$)/.test(path)) return reviewerRefused();
    const byId = SCOPED_ID.exec(path);
    if (byId) {
      const kind = byId[1] === "folders" ? "f" : "d";
      const role = roleOf(kind, decodeURIComponent(byId[2]!), a, await tree());
      if (!role) return notFound(kind);
      if (COMMENT_PATH.test(path)) {
        // Reviewer, or Review mode (the app sends x-cadsi-mode: edit only in Edit): own comments only, until someone else replies.
        const scope = !canChange(role) || request.headers.get("x-cadsi-mode") !== "edit" ? "own" : "any";
        headers = withCommentScope(headers, path, scope);
      }
      if (mutating && !VIEW_POSTS.test(path) && !reviewerMayWriteComments(path, method) && !canChange(role)) return reviewerRefused();
    }
    if (mutating && BODY_CHECKED.test(path) && method !== "DELETE") {
      const text = await request.text();
      body = text;
      const b = parse(text);
      const target = async (id: string | null | undefined, kind: "f" | "d" = "f") => {
        if (!id) return null;
        const role = roleOf(kind, id, a, await tree());
        if (!role) return notFound(kind);
        if (!canChange(role)) return reviewerRefused();
        return null;
      };
      if (path === "/v1/local/context") {
        const id = place(b.document_id);
        if (id && !roleOf("d", id, a, await tree())) return notFound("d");
      } else if (path === "/v1/trash" || path === "/v1/trash/restore") {
        for (const id of Array.isArray(b.ids) ? b.ids : []) { const refused = await target(String(id), "d"); if (refused) return refused; }
      } else if (method === "POST" && (path === "/v1/documents" || path === "/v1/folders")) {
        const at = place(path === "/v1/folders" ? b.parent_id : b.folder_id) ?? null;
        const refused = await target(at); if (refused) return refused;
        made = { kind: path === "/v1/folders" ? "f" : "d", at };
      } else if (method === "POST" && (/^\/v1\/folders\/[^/]+$/.test(path) && "parent_id" in b || /\/folder$/.test(path))) {
        const to = place(/\/folder$/.test(path) ? b.folder_id : b.parent_id) ?? null;
        const refused = await target(to); if (refused) return refused;
        moved = { kind: /\/folder$/.test(path) ? "d" : "f", id: decodeURIComponent(path.split("/")[3]!), to };
      }
    }
  }

  // A folder change that would leave a Product where it can't be (src/products.ts) is refused before CAD sees it
  // (after the share checks above, so nobody learns about a Product they can't see).
  if (mutating && /^\/v1\/folders\/[^/]+$/.test(path)) {
    const text = typeof body === "string" ? body : method === "DELETE" ? "" : await request.clone().text();
    if (typeof body !== "string" && method !== "DELETE") body = text;
    const productRefused = await productFolderGuard(env as unknown as PagesEnv, method, path, text);
    if (productRefused) return productRefused;
  }
  // A change of class to Public on a document holding confidential data: warn first, then only with the confirm value the
  // warning gave this person (src/confidential.ts publicExposure). Audited either way it crosses Public.
  let classAudit: (() => Promise<void>) | null = null;
  const classPath = /^\/v1\/documents\/([^/]+)\/classification$/.exec(path);
  if (method === "PUT" && classPath) {
    const text = typeof body === "string" ? body : await request.text();
    body = text;
    const guard = await publicGuard(env as unknown as LibraryCadEnv, person, decodeURIComponent(classPath[1]!), text, request.headers.get("x-cadsi-confirm-public"));
    if (guard instanceof Response) return guard;
    classAudit = guard;
  }
  // File › Open (src/file-list.ts): the full file list, paged from /v1/documents, not just the CAD server's newest 100.
  const response = method === "GET" && path === "/v1/files"
    ? await allFiles((p) => env.CAD.getByName("studio").fetch(new Request(new URL(p, "https://cadsi.internal"), { method: "GET", headers })), url.searchParams)
    : await env.CAD.getByName("studio").fetch(new Request(new URL(path + url.search, "https://cadsi.internal"), { method, headers, body }));
  // Design docs pages shown in the app's docs view: add the Download PDF print helper and the docs-place helper, and
  // sandbox the page (no same-origin), so the docs frame never needs allow-same-origin. Only HTML pages that were served.
  if (method === "GET" && isDocsSiteHtml(path)) {
    const docs = await response;
    if (docs.ok && (docs.headers.get("content-type") ?? "").includes("text/html")) return rewriteDocsSite(docs);
    return docs;
  }
  if (classAudit && response.ok) await classAudit();
  if (mutating) {
    if (response.ok && /^\/v1\/(documents|folders|trash)/.test(path)) { treeChanged(); await sweepGrants(env as unknown as LibraryCadEnv); }
    if (free || !response.ok || (!made && !moved)) return response;
    // A new or moved item somewhere with no recorded owner: recorded as this person's.
    const text = await response.text();
    const created = made ? place(parse(text).id) : null;
    if (made && created) await recordOwner(env, made.kind, created, made.at, a, await tree());
    if (moved) await recordOwner(env, moved.kind, moved.id, moved.to, a, await tree());
    return new Response(text, { status: response.status, headers: response.headers });
  }
  const listing = method === "GET" && (SCOPED_LISTS.has(path) || path === "/v1/local/context" || path === "/v1/builds");
  if (free || !listing || !response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return response;
  const listed = await response.json<Json>();
  const tr = await tree();
  const docRole = (id: unknown) => roleOf("d", String(id), a, tr);
  // The CAD server keeps one "open document" session for the whole workspace: don't hand someone a document they
  // may not see (the app would restore it on start).
  if (path === "/v1/local/context" && listed.document_id && !docRole(listed.document_id)) {
    return Response.json({ document: null, document_id: null, build_id: null, selection: [] }, { headers: { "cache-control": "no-store" } });
  }
  const shown = (id: string | null | undefined) => !!id && !!roleOf("f", id, a, tr);
  if (Array.isArray(listed.folders)) {
    const folders = (listed.folders as Json[]).filter((f) => shown(String(f.id)));
    const mine = folders.map((f) => String(f.id)).filter((id) => { const o = chainOwner(id, a, tr); return o ? o === a.me : a.workspaceOwner; });
    const counts = new Map<string, number>((await store(env).folderShareCounts(mine)).map(([id, n]) => [String(id), Number(n)] as [string, number]));
    listed.folders = folders.map((f) => {
      const role = roleOf("f", String(f.id), a, tr);
      const out: Json = { ...f };
      // A shared folder whose parent this person can't see sits at their top level.
      if (f.parent_id && !shown(String(f.parent_id))) out.parent_id = null;
      if (role !== "owner") out.share_role = role;
      if (counts.get(String(f.id))) out.share_count = counts.get(String(f.id));
      return out;
    });
  }
  for (const key of ["files", "documents", "builds"]) {
    const items = listed[key];
    if (!Array.isArray(items)) continue;
    listed[key] = (items as Json[]).filter((d) => (key === "builds" ? !d.document_id || !!docRole(d.document_id) : !!docRole(d.id))).map((d) => {
      if (key === "builds") return d;
      const role = docRole(d.id);
      const out: Json = { ...d };
      if (d.folder_id && !shown(String(d.folder_id))) { out.folder_id = null; out.folder_path = null; }
      if (role !== "owner") out.share_role = role;
      return out;
    });
  }
  const out = new Headers(response.headers);
  out.delete("content-length");
  return new Response(JSON.stringify(listed), { status: response.status, headers: out });
}

