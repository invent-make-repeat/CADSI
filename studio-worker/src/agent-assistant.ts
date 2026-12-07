// Grok test runs and the geometry summary on the agent API (src/library.ts sends these two paths here).
//
//   GET  /api/v1/agent/library/documents/<id>/geometry[?revision=N][&detail=0]   read-only geometry summary (WAKES CAD)
//   POST /api/v1/agent/library/documents/<id>/assistant  {prompt, conversation_id?, model?}               (WAKES CAD)
//
// The geometry summary is metadata from the build's own geometry.json (solids, volume, area, bounds, face and edge types,
// face/edge centres): no mesh, no BREP or STEP, so exports_off is unchanged. Any agent token, own documents only.
//
// The assistant route runs Grok in this Worker (the CAD container has no internet) against ONE document:
// - only with the assistant:test scope, which only agent tokens can hold (never an MCP sign-in connection);
// - only on this account's own documents whose name starts with "zz-harness-";
// - only when the document's class lets Grok see it (public or internal; unchosen counts as confidential), as in CADSI;
// - per-token rate limit and one run at a time per token (AuthStore.assistantStart);
// - at most MAX_ROUNDS model turns and RUN_MS per prompt;
// - Grok's tools are this agent API itself, called in-process with the same verified token, so every check, the hosted
//   build, exports_off and the Bot author (x-cadsi-author) apply exactly as for the agent's own calls;
// - the xAI key is the Worker secret XAI_API_KEY_TESTS. Without it the route answers 503 not_configured. The key is
//   never logged, echoed or stored anywhere else. No cost tool is offered.
import { store, scopeHasTest, type AuthEnv } from "./auth";
import type { LibraryCadEnv } from "./library-cad";
import { cadClassOf } from "./doc-class";
import { DEFAULT_PROMPT, XAI_CAD_NOTE } from "./assistant-prompt";

export const TEST_PREFIX = "zz-harness-";
const MAX_ROUNDS = 32;          // model requests per prompt (the desktop assistant allows 32 requests and 40 tool calls for Grok)
const MAX_TOOL_CALLS = 40;
const GUIDANCE_MAX = 30_000;
const RUN_MS = 8 * 60 * 1000;
const LEASE_MS = RUN_MS + 60 * 1000;
const PROMPT_MAX = 20_000;
const XAI_URL = "https://api.x.ai/v1/chat/completions";
const DEFAULT_MODEL = "grok-4.20-0309-non-reasoning";
const CONV_ROOT = "cadsi/assistant-tests/";
const CONV_ID = /^conv_[a-z0-9]{20}$/;

export interface AssistantEnv extends LibraryCadEnv { XAI_API_KEY_TESTS?: string; XAI_MODEL_TESTS?: string; DATA: R2Bucket }
export interface Auth { account_id: string; token_id: string; scope: string }
type Json = Record<string, unknown>;
type Forward = (request: Request) => Promise<Response>;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, extra: Json = {}, headers: HeadersInit = {}) => json({ detail: { code, message, ...extra } }, status, headers);
const DOCS = "/api/v1/agent/library/documents/";

export const isAssistantPath = (path: string) => /^\/api\/v1\/agent\/library\/documents\/[0-9a-f-]{36}\/(assistant|geometry)$/.test(path);

const HOSTED_NOTE = "You are CAD SI, the CAD assistant on cadsi.studio. The active document is available via CAD tools. Read cad_read and cad_api_reference before modeling; use the upstream steve API, inspect actual geometry after every build, and never claim a model built without tool evidence. Source files use Studio-compatible Python (main.py, params.py, components/*.py). Exports are turned off here. Do not call other services. A cad_build saves a new revision of this document only when it succeeds; if updated is false the source was identical and nothing changed.";
const BUILD_ERROR_HINT = "Do not guess. If the error names an API call or argument, look up its exact signature with cad_api_reference (class_name and method) before the next cad_build.";
const BUILD_INTENT = /\b(build|make|create|add|model|design|draw|extrude|revolve|cut|hole|fillet|chamfer|follow|tutorial|part|append|put|insert|countersink|counterbore|pattern)\b/i;
const CHANGE_INTENT = /\b(remove|delete|drop|get rid|erase|eliminate|without|fill in|fill up|move|shift|relocate|reposition|resize|enlarge|shrink|replace|swap|instead|change|modify|widen|narrow|bigger|smaller|larger|reduce|increase|decrease|scale|rebuild|redo|start over|from scratch)\b/i;

const systemPrompt = (guidance: string | null) => [DEFAULT_PROMPT, HOSTED_NOTE, XAI_CAD_NOTE, ...(guidance ? ["\nExtra guidance for this run:\n" + guidance] : [])].join("\n");

type Face = { type?: string; center?: number[] };
const roundFaces = (g: Json | null) => ((g?.faces ?? []) as Face[]).filter((f) => ["CYLINDER", "CONE", "SPHERE", "TORUS"].includes(String(f.type)) && f.center).map((f) => [String(f.type), f.center![0]!, f.center![1]!] as [string, number, number]);
/** The desktop's edit_warning (cad_service.py): round faces that existed before an edit and are gone after it. */
function editWarning(before: Json | null, after: Json | null): string | null {
  const left = roundFaces(after), missing: [string, number, number][] = [];
  for (const [k, x, y] of roundFaces(before)) {
    const hit = left.findIndex(([k2, a, b]) => k2 === k && Math.abs(a - x) <= 1.5 && Math.abs(b - y) <= 1.5);
    if (hit < 0) missing.push([k, Math.round(x * 10) / 10, Math.round(y * 10) / 10]); else left.splice(hit, 1);
  }
  if (!missing.length || roundFaces(before).length - missing.length <= 0) return null;
  const o = before?.bounds as number[] | undefined, n = after?.bounds as number[] | undefined;
  if (o && n && (Math.abs(o[1]! - o[0]! - (n[1]! - n[0]!)) > 1 || Math.abs(o[3]! - o[2]! - (n[3]! - n[2]!)) > 1)) return null;
  const shown = missing.slice(0, 6).map(([k, x, y]) => `${k.toLowerCase()} at x=${x}, y=${y}`).join(", ") + (missing.length > 6 ? " ..." : "");
  return `EDIT CHECK: ${missing.length} round face(s) (holes, bosses or fillets) that existed before your edit are gone: ${shown}. This is advisory. If the user explicitly asked to remove, move, resize or replace exactly these features, it is expected: keep your change and state in your reply what was removed or changed. If they did not ask for that, you broke the design: go back to the original source (cad_read), keep every existing line, append only the new feature, rebuild and compare cad_inspect again. Never rewrite the document into another style.`;
}

const TOOLS = [
  { type: "function", function: { name: "cad_read", description: "Read the document's current revision and its Python source (main.py code, other files, links).", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "cad_build", description: "Build new source for this document. On success it is saved as a new revision and the reply has the geometry summary; on failure nothing changes and every problem is listed. files: other source files path -> text (params.py, components/<id>.py); omit to keep the current ones.", parameters: { type: "object", properties: { code: { type: "string", description: "Complete new main.py text." }, files: { type: "object", additionalProperties: { type: "string" } }, message: { type: "string", description: "Short revision message." } }, required: ["code"], additionalProperties: false } } },
  { type: "function", function: { name: "cad_inspect", description: "Exact built geometry of the current revision: solids, volume, area, bounds, size, face and edge types, and each face (type, area, center, normal) and edge (type, length, center, radius). With entity: one face or edge by id (face:3) or reference.", parameters: { type: "object", properties: { entity: { type: "string" } }, additionalProperties: false } } },
  { type: "function", function: { name: "cad_api_reference", description: "Exact upstream CAD API signatures and documentation. Classes: Model, Sketch, Component, Design.", parameters: { type: "object", properties: { class_name: { type: "string", enum: ["Model", "Sketch", "Component", "Design"] }, method: { type: "string" } }, additionalProperties: false } } },
];

function cadStub(env: LibraryCadEnv) { return env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> }; }

async function geometryOf(env: LibraryCadEnv, id: string, revision: number | null, detail: boolean): Promise<{ status: number; body: Json }> {
  const q = new URLSearchParams({ detail: detail ? "1" : "0" });
  if (revision !== null) q.set("revision", String(revision));
  const r = await cadStub(env).fetch(new Request(new URL(`/__cadsi/geometry/${id}?${q}`, "https://cadsi.internal")));
  let body: Json = {};
  try { body = await r.json<Json>(); } catch { /* not JSON */ }
  return { status: r.status, body };
}

/** One in-process agent API call with the caller's own (already verified) token. */
function apiCall(forward: Forward, origin: string, method: string, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers();
  if (body !== undefined) headers.set("content-type", "application/json");
  return forward(new Request(new URL(path, origin), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
}
async function apiJson(forward: Forward, origin: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const r = await apiCall(forward, origin, method, path, body);
  let parsed: Json = {};
  try { parsed = await r.json<Json>(); } catch { /* empty */ }
  return { status: r.status, body: parsed };
}

const clip = (text: string, n = 60_000) => (text.length > n ? text.slice(0, n) + "\n…(truncated)" : text);

export async function handleAgentAssistant(request: Request, env: AssistantEnv, auth: Auth, forward: Forward, ctx?: { now?: () => number }): Promise<Response> {
  const url = new URL(request.url), method = request.method;
  const m = /^\/api\/v1\/agent\/library\/documents\/([0-9a-f-]{36})\/(assistant|geometry)$/.exec(url.pathname)!;
  const id = m[1]!, action = m[2]!;
  const notYours = () => err(404, "not_found", "No such document in your agent library.");
  if (!(await store(env).cadOwnsDocument(auth.account_id, id))) return notYours();

  if (action === "geometry") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
    const rv = url.searchParams.get("revision");
    if (rv !== null && !/^[1-9][0-9]{0,8}$/.test(rv)) return err(400, "invalid_revision", '"revision" must be a positive whole number.');
    const g = await geometryOf(env, id, rv === null ? null : Number(rv), url.searchParams.get("detail") !== "0");
    if (g.status === 404) return err(404, "not_found", "CAD SI has no such document or revision (or it is in Trash).");
    if (g.status >= 400) return err(502, "cad_unavailable", "The CAD server could not summarize this revision. Try again.");
    return json({ ...g.body, woke_cad: true, note: "Geometry metadata only; exports stay off." });
  }

  // ---- Grok test run ----
  if (method !== "POST") return err(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
  if (!scopeHasTest(auth.scope)) return err(403, "missing_scope", "This token can't start Grok test runs. Its owner can allow them for this token on the agent tokens page (assistant:test).");
  let body: Json;
  try { body = await request.json<Json>(); } catch { return err(400, "invalid_json", "Send JSON: {\"prompt\": \"...\"}."); }
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > PROMPT_MAX) return err(400, "invalid_prompt", `"prompt" must be text of 1 to ${PROMPT_MAX} characters.`);
  const convIn = body.conversation_id;
  if (convIn !== undefined && convIn !== null && (typeof convIn !== "string" || !CONV_ID.test(convIn))) return err(400, "invalid_conversation", '"conversation_id" must be one this route returned.');
  const modelIn = body.model;
  if (modelIn !== undefined && (typeof modelIn !== "string" || !/^grok-[a-z0-9.-]{1,60}$/.test(modelIn))) return err(400, "invalid_model", '"model" must be a Grok model id.');

  const guidanceIn = body.guidance;
  if (guidanceIn !== undefined && guidanceIn !== null && (typeof guidanceIn !== "string" || guidanceIn.length > GUIDANCE_MAX)) return err(400, "invalid_guidance", `"guidance" must be text of at most ${GUIDANCE_MAX} characters.`);
  const guidance = typeof guidanceIn === "string" && guidanceIn.trim() ? guidanceIn : null;
  const origin = url.origin;
  const docInfo = await apiJson(forward, origin, "GET", DOCS + id + "?refresh=1");
  const doc = (docInfo.body.document ?? {}) as Json;
  if (docInfo.status === 404 || doc.state === "missing") return notYours();
  if (doc.state === "in_trash") return err(409, "in_trash", "This document is in Trash.");
  if (typeof doc.name !== "string" || !doc.name.startsWith(TEST_PREFIX)) return err(403, "not_a_test_document", `Grok test runs work only on documents whose name starts with "${TEST_PREFIX}".`);
  const cls = await cadClassOf(env, id);
  if (!cls || (cls.classification !== "public" && cls.classification !== "internal") || cls.pending) {
    return err(403, "class_refused", "Grok can't open this document: its class is Confidential or not chosen yet. Set it to Internal or Public first.");
  }
  if (!env.XAI_API_KEY_TESTS) return err(503, "not_configured", "Grok test runs are not configured on this server yet (the Worker secret XAI_API_KEY_TESTS is not set). Nothing was changed.");

  const lease = await store(env).assistantStart(auth.token_id, LEASE_MS);
  if (lease === "rate_limited") return err(429, "rate_limited", "Too many Grok test runs for this token. Try again later.", {}, { "retry-after": "60" });
  if (lease === "busy") return err(409, "busy", "A Grok test run for this token is still going. Wait for it to finish.", {}, { "retry-after": "10" });
  try {
    return await runLoop(env, forward, origin, auth, id, prompt, (convIn as string | undefined) ?? null, (modelIn as string | undefined) ?? env.XAI_MODEL_TESTS ?? DEFAULT_MODEL, ctx?.now ?? Date.now, guidance);
  } catch (e) {
    // Never a bare 500: say what failed (no secrets), so a harness can tell our failure from the model's.
    console.log(JSON.stringify({ kind: "assistant-test-error", name: e instanceof Error ? e.name : "unknown", message: e instanceof Error ? e.message.slice(0, 200) : "" }));
    return err(502, "assistant_failed", "The Grok test run failed inside CAD SI: " + (e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "unknown error"));
  } finally {
    await store(env).assistantEnd(auth.token_id);
  }
}

async function runLoop(env: AssistantEnv, forward: Forward, origin: string, auth: Auth, id: string, prompt: string, convIn: string | null, model: string, now: () => number, guidance: string | null): Promise<Response> {
  const started = now();
  const convId = convIn ?? "conv_" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  const convKey = `${CONV_ROOT}${auth.account_id}/${auth.token_id}/${convId}.json`;
  let history: { document_id: string; turns?: { user: string; assistant: string }[]; messages?: Json[] } = { document_id: id, messages: [] };
  if (convIn) {
    const o = await env.DATA.get(convKey);
    if (!o) return err(404, "no_such_conversation", "No such conversation for this token.");
    history = JSON.parse(await new Response(o.body).text());
    if (history.document_id !== id) return err(409, "other_document", "That conversation belongs to another document.");
  }
  const prior: Json[] = history.messages ?? [];
  const messages: Json[] = [{ role: "system", content: systemPrompt(guidance) }, ...prior];
  const priorLen = messages.length;
  messages.push({ role: "user", content: prompt });

  let nudges = 0;
  let lastFeatureProblems = 0, featureNudged = false;
  const guardOn = !CHANGE_INTENT.test(prompt);
  let before: Json | null = null, beforeTaken = false;
  let lastRead: { revision: number; files: Json } | null = null;
  const builds: Json[] = [];
  const usage = { requests: 0, prompt_tokens: 0, completion_tokens: 0 };
  const buildErrors: string[] = [];
  const toolsUsed: string[] = [];
  let reply = "", status: "done" | "round_limit" | "time_limit" | "model_error" = "done", modelError: string | null = null;

  const readSource = async () => {
    const r = await apiJson(forward, origin, "GET", DOCS + id + "/source");
    if (r.status === 200) lastRead = { revision: Number(r.body.revision), files: ((r.body.source as Json)?.files ?? {}) as Json };
    return r;
  };
  const tool = async (name: string, args: Json): Promise<unknown> => {
    toolsUsed.push(name);
    if (toolsUsed.length > MAX_TOOL_CALLS) return { error: "Tool call limit reached for this prompt. Finish with what you have and say plainly what is done and what is not." };
    if (name === "cad_read") {
      const r = await readSource();
      if (r.status !== 200) return { error: "Could not read the document.", status: r.status, detail: r.body.detail ?? null };
      return { revision: r.body.revision, kind: r.body.kind ?? null, source: r.body.source, links: r.body.links ?? null };
    }
    if (name === "cad_inspect") {
      const g = await geometryOf(env, id, null, true);
      if (g.status !== 200) return { error: "No built geometry to inspect." };
      if (typeof args.entity === "string" && args.entity) {
        const all = [...((g.body.faces ?? []) as Json[]), ...((g.body.edges ?? []) as Json[])];
        const hit = all.find((x) => x.id === args.entity || x.reference === args.entity);
        return hit ? { revision: g.body.revision, units: "mm", ...hit } : { error: "Unknown topology id." };
      }
      return g.body;
    }
    if (name === "cad_api_reference") {
      const q = new URLSearchParams({ class_name: typeof args.class_name === "string" ? args.class_name : "Model" });
      if (typeof args.method === "string" && args.method) q.set("method", args.method);
      const r = await cadStub(env).fetch(new Request(new URL(`/__cadsi/api-reference?${q}`, "https://cadsi.internal")));
      try { return await r.json(); } catch { return { error: "The API reference is not available." }; }
    }
    if (name === "cad_build") {
      if (guardOn && !beforeTaken) { beforeTaken = true; const g0 = await geometryOf(env, id, null, true); before = g0.status === 200 ? g0.body : null; }
      if (typeof args.code !== "string" || !args.code.trim()) return { error: "\"code\" (the complete main.py) is required." };
      if (!lastRead) { const r = await readSource(); if (r.status !== 200) return { error: "Could not read the document before building." }; }
      const files = args.files && typeof args.files === "object" && !Array.isArray(args.files) ? args.files : lastRead!.files;
      const message = typeof args.message === "string" && args.message.trim() ? args.message.trim().slice(0, 200) : "Grok test run";
      const r = await apiJson(forward, origin, "POST", DOCS + id + "/revisions", { expected_revision: lastRead!.revision, source: { code: args.code, files }, message });
      const ok = r.status >= 200 && r.status < 300;
      builds.push({ ok, status: r.status });
      if (!ok) buildErrors.push(JSON.stringify(r.body.detail ?? r.body).slice(0, 1200));
      if (!ok) return { error: "Build refused; nothing changed.", status: r.status, detail: r.body.detail ?? r.body, last_good_model_preserved: true, hint: BUILD_ERROR_HINT };
      if (r.body.updated === false) return { built: true, updated: false, revision: lastRead!.revision, note: "The source is identical to the current revision, so nothing changed. Change the source to make an edit." };
      await readSource();
      const g = await geometryOf(env, id, null, false);
      const out: Json = { built: true, updated: true, revision: lastRead!.revision, geometry: g.body };
      const fp = (g.body.feature_problems ?? []) as Json[];
      lastFeatureProblems = fp.length;
      if (fp.length) {
        // Test route: a feature the engine skipped counts as a FAILED build, so it cannot be missed.
        builds[builds.length - 1]!.ok = false;
        builds[builds.length - 1]!.feature_errors = fp.length;
        buildErrors.push(JSON.stringify({ code: "feature_errors", problems: fp.slice(0, 5) }).slice(0, 1200));
        return { built: false, error: `BUILD FAILED: ${fp.length} feature(s) did not apply and changed nothing. The source was saved as revision ${String(lastRead!.revision)}, but the part is NOT what it says. Fix every problem below (usually a wrong face, edge or feature name), rebuild, and do not reply until a build has no feature_problems.`, feature_problems: fp.slice(0, 20), revision: lastRead!.revision, geometry: g.body, hint: BUILD_ERROR_HINT };
      }
      if (guardOn) {
        const warning = editWarning(before, g.body);
        if (warning) out.edit_warning = warning;
      }
      return out;
    }
    return { error: `Unknown tool ${name.slice(0, 40)}.` };
  };

  for (let round = 0; ; round++) {
    if (round >= MAX_ROUNDS) { status = "round_limit"; break; }
    const left = RUN_MS - (now() - started);
    if (left <= 0) { status = "time_limit"; break; }
    let res: Response;
    try {
      res = await fetch(XAI_URL, { method: "POST", headers: { authorization: "Bearer " + env.XAI_API_KEY_TESTS, "content-type": "application/json" },
        body: JSON.stringify({ model, messages, tools: TOOLS, tool_choice: "auto" }), signal: AbortSignal.timeout(Math.min(left, 180_000)) });
    } catch (e) { status = "model_error"; modelError = e instanceof Error && e.name === "TimeoutError" ? "The model did not answer in time." : "The model could not be reached."; break; }
    void priorLen;
    if (!res.ok) {
      await res.body?.cancel();
      status = "model_error"; modelError = res.status === 401 || res.status === 403 ? "The server's xAI key was refused (check XAI_API_KEY_TESTS)." : `The model answered ${res.status}.`;
      break;
    }
    let outRaw: unknown;
    try { outRaw = await res.json(); } catch { status = "model_error"; modelError = "The model's answer was not readable."; break; }
    const out = outRaw as { usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[] };
    usage.requests++; usage.prompt_tokens += out.usage?.prompt_tokens ?? 0; usage.completion_tokens += out.usage?.completion_tokens ?? 0;
    const msg = out.choices?.[0]?.message ?? {};
    const calls = msg.tool_calls ?? [];
    messages.push({ role: "assistant", content: msg.content ?? "", ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) {
      // A reply with no successful build for a request to build or change something is an unchecked claim: ask for the work once or twice.
      if (!featureNudged && lastFeatureProblems > 0) {
        featureNudged = true;
        messages.push({ role: "user", content: `The last build still has ${lastFeatureProblems} feature(s) that did not apply (feature_problems). Do not say it is done: fix them and rebuild, or say plainly which features are missing.` });
        continue;
      }
      if (nudges < 2 && !builds.some((b) => b.ok) && (CHANGE_INTENT.test(prompt) || BUILD_INTENT.test(prompt))) {
        nudges++;
        messages.push({ role: "user", content: "You have not run a successful cad_build in this conversation turn, so the document has not changed. Do not say it is done. Read the document, build the change with cad_build, check the result with cad_inspect, then reply." });
        continue;
      }
      reply = msg.content ?? ""; break;
    }
    for (const c of calls) {
      let args: Json = {};
      try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* bad args */ }
      let result: unknown;
      try { result = await tool(c.function.name, args); } catch { result = { error: "The tool failed. Try again." }; }
      messages.push({ role: "tool", tool_call_id: c.id, content: clip(JSON.stringify(result)) });
    }
  }

  // Keep the conversation like the desktop does (tool calls and results included), with long results shortened.
  let kept = messages.slice(1).map((m) => (m.role === "tool" && typeof m.content === "string" && m.content.length > 1500 ? { ...m, content: (m.content as string).slice(0, 1500) + "…(shortened)" } : m));
  while (kept.length > 120 || (kept.length && kept[0]!.role !== "user")) kept = kept.slice(1);
  history.messages = kept; delete history.turns;
  await env.DATA.put(convKey, JSON.stringify(history), { httpMetadata: { contentType: "application/json" } });
  const finalDoc = await apiJson(forward, origin, "GET", DOCS + id);
  const g = await geometryOf(env, id, null, false).catch(() => ({ status: 0, body: {} as Json }));
  console.log(JSON.stringify({ kind: "assistant-test-run", status, rounds: toolsUsed.length, builds: builds.length }));
  return json({
    conversation_id: convId, status, ...(modelError ? { error: modelError } : {}), reply, model,
    document_id: id, revision: ((finalDoc.body.document ?? {}) as Json).revision ?? null,
    usage,
    build_errors: buildErrors.slice(-4),
    feature_problems_at_end: lastFeatureProblems,
    build: { attempts: builds.length, succeeded: builds.filter((b) => b.ok).length, last_ok: builds.length ? builds[builds.length - 1]!.ok : null },
    geometry: g.status === 200 ? g.body : null, tools_used: toolsUsed, elapsed_ms: now() - started, author: "bot",
  });
}
