// Local test harness only (never deployed): the real Durable Object (restore, sync, bundle) with its container port pointed
// at a local Docker container (DEV_CONTAINER_URL), and test-only hooks. No sign-in, no production.
import { CadContainer as Real } from "../src/index";

export class CadContainer extends Real {
  protected port(): Fetcher {
    const base = (this.env as unknown as { DEV_CONTAINER_URL: string }).DEV_CONTAINER_URL;
    return { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace("http://container", base), init) } as unknown as Fetcher;
  }
  protected running(): boolean { return true; }
  protected ready(): Promise<void> { return Promise.resolve(); }
  async testAlarm(): Promise<void> { await this.alarm(); }
  async testRows(): Promise<{ path: string; sha256: string; size: number }[]> {
    return this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number }>("SELECT path, sha256, size FROM files ORDER BY path").toArray();
  }
  async testEvents(): Promise<{ at: number; kind: string; detail: string }[]> {
    return this.ctx.storage.sql.exec<{ at: number; kind: string; detail: string }>("SELECT at, kind, detail FROM events ORDER BY at").toArray();
  }
  async testBundle(op: "delete" | "garbage" | "head"): Promise<unknown> {
    if (op === "delete") await this.env.DATA.delete("cadsi/bundle/restore.tgz");
    if (op === "garbage") await this.env.DATA.put("cadsi/bundle/restore.tgz", new Uint8Array(5000).fill(7));
    const h = await this.env.DATA.head("cadsi/bundle/restore.tgz");
    return h ? { size: h.size } : null;
  }
  async testRPutR2(path: string, text: string): Promise<void> { await this.env.DATA.put("cadsi/data/" + path, text); }
  async testHealth(): Promise<unknown> { return this.syncHealth(); }
  async testSync(): Promise<unknown> { try { const r = await (this as unknown as { sync(): Promise<unknown> }).sync(); return { ok: true, r }; } catch (e) { (this as unknown as { noteSyncFailure(e: unknown): void }).noteSyncFailure(e); return { ok: false, error: String(e) }; } }
  async testR2Get(path: string): Promise<unknown> { const o = await this.env.DATA.get("cadsi/data/" + path); if (!o) return null; const b = await o.arrayBuffer(); return { size: b.byteLength, sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("") }; }
}

export default {
  async fetch(request: Request, env: { CAD: DurableObjectNamespace<CadContainer> }): Promise<Response> {
    const url = new URL(request.url);
    const stub = env.CAD.get(env.CAD.idFromName("test"));
    if (url.pathname === "/__sf/health") return Response.json(await stub.testHealth());
    if (url.pathname === "/__sf/sync") return Response.json(await stub.testSync());
    if (url.pathname === "/__sf/r2") return Response.json(await stub.testR2Get(url.searchParams.get("path") ?? ""));
    if (url.pathname === "/__fr/alarm") { await stub.testAlarm(); return Response.json({ ok: true }); }
    if (url.pathname === "/__fr/rows") return Response.json(await stub.testRows());
    if (url.pathname === "/__fr/events") return Response.json(await stub.testEvents());
    if (url.pathname === "/__fr/bundle") return Response.json(await stub.testBundle(url.searchParams.get("op") as "delete" | "garbage" | "head"));
    return stub.fetch(request);
  },
};
