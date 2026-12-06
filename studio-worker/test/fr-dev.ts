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
}

export default {
  async fetch(request: Request, env: { CAD: DurableObjectNamespace<CadContainer> }): Promise<Response> {
    const url = new URL(request.url);
    const stub = env.CAD.get(env.CAD.idFromName("test"));
    if (url.pathname === "/__fr/alarm") { await stub.testAlarm(); return Response.json({ ok: true }); }
    if (url.pathname === "/__fr/rows") return Response.json(await stub.testRows());
    if (url.pathname === "/__fr/events") return Response.json(await stub.testEvents());
    if (url.pathname === "/__fr/bundle") return Response.json(await stub.testBundle(url.searchParams.get("op") as "delete" | "garbage" | "head"));
    return stub.fetch(request);
  },
};
