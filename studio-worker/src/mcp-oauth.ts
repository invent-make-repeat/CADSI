// MCP sign-in for Bots: OAuth 2.1 (MCP authorization spec) on cadsi.studio paths, so an MCP client such as a Bot app can
// show a connect card instead of asking for a pasted bearer header.
// - Metadata: /.well-known/oauth-protected-resource (RFC 9728) and /.well-known/oauth-authorization-server (RFC 8414).
// - /mcp/register: dynamic client registration (RFC 7591), public clients only (PKCE, no secret), exact redirect URIs.
// - /mcp/authorize: authorization code + PKCE S256. Uses the CAD SI email-code session (the same sign-in routes and
//   allowlist as the app); then a consent page naming the client (unverified name plus redirect host), Allow or Deny,
//   with a per-request CSRF value bound to the signed-in account.
// - /mcp/token: authorization_code and refresh_token (rotation; a reused refresh token ends the whole grant).
// - /mcp/revoke (RFC 7009): ends the token's whole grant.
// A grant gives what that person's agent token gives (libraries:write on their own library, the agent API's limits,
// source check and exports_off) and only on /mcp (src/mcp.ts). Grants are listed and revoked in Settings → Agent tokens.
// Tokens, codes, pending requests and CSRF values are stored only as HMAC hashes in the AuthStore; none is ever logged.
import { clientIp, escapeHtml, readForm, store, webPerson, AGENT_SCOPE, type AuthEnv } from "./auth";

const PATHS = new Set(["/mcp/register", "/mcp/authorize", "/mcp/token", "/mcp/revoke", "/mcp/signin.js",
  "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/mcp"]);
export const isMcpOAuthPath = (p: string) => PATHS.has(p);
export const resourceOf = (origin: string) => origin + "/mcp";
export const resourceMetadataUrl = (origin: string) => origin + "/.well-known/oauth-protected-resource";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version, accept, mcp-session-id, last-event-id", "access-control-expose-headers": "www-authenticate, mcp-session-id", "access-control-max-age": "600" };
const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };
const json = (body: unknown, status = 200, extra: HeadersInit = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...CORS, ...extra } });
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);
const LIMITS = { register: [30, 3600 * 1000], token: [300, 3600 * 1000] } as const;

export function protectedResourceMetadata(origin: string) {
  return { resource: resourceOf(origin), authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: [AGENT_SCOPE],
    resource_name: "CAD SI Studio", resource_documentation: origin + "/" };
}
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: origin + "/mcp/authorize",
    token_endpoint: origin + "/mcp/token",
    registration_endpoint: origin + "/mcp/register",
    revocation_endpoint: origin + "/mcp/revoke",
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [AGENT_SCOPE],
    authorization_response_iss_parameter_supported: true,
    service_documentation: origin + "/",
  };
}

/** A redirect URI a client may register: https (not this site), http on loopback, or a private-use (reverse-domain) scheme. */
export function redirectUriProblem(raw: unknown, origin: string): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return "Each redirect URI must be text of at most 512 characters.";
  let u: URL;
  try { u = new URL(raw); } catch { return "A redirect URI is not a valid URL."; }
  if (u.hash || raw.includes("#")) return "A redirect URI can't have a fragment.";
  if (u.username || u.password) return "A redirect URI can't carry a user name or password.";
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") {
    if (u.origin === origin) return "A redirect URI can't point at CAD SI itself.";
    return null;
  }
  if (scheme === "http") return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ? null : "Plain http is allowed only on loopback (127.0.0.1, localhost or [::1]).";
  if (["javascript", "data", "file", "vbscript", "blob", "about", "ws", "wss", "ftp", "mailto"].includes(scheme)) return "That redirect URI scheme isn't allowed.";
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+$/.test(scheme) ? null : "A custom redirect scheme must be reverse-domain style (for example com.example.app:/callback).";
}

const cleanName = (raw: unknown) => {
  const s = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 100) : "";
  return s || "Unnamed Bot";
};

async function readJsonBody(request: Request, cap = 16 * 1024): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > cap) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

function back(redirectUri: string, params: Record<string, string | undefined>, origin: string, status = 302): Response {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.searchParams.set(k, v);
  u.searchParams.set("iss", origin);
  return new Response(null, { status, headers: { location: u.toString(), ...NO_STORE, "referrer-policy": "no-referrer" } });
}

// ---- pages ----
// form-action also governs every redirect after the form's response (Chrome checks each hop), so a list of just the Bot's
// return address still blocks the hand-off when that page bounces on (another host, a custom scheme). The consent page
// therefore sends no form-action at all: its only form posts to /mcp/authorize, there is no script, and every value on
// the page is escaped. formActionFor stays for any page that wants a narrow list.
export function formActionFor(redirectUri: string | undefined): string {
  if (!redirectUri) return "'self'";
  try {
    const u = new URL(redirectUri);
    const src = u.protocol === "https:" || u.protocol === "http:" ? u.origin : u.protocol;
    return /^[A-Za-z][A-Za-z0-9+.-]*:(\/\/[A-Za-z0-9.\-\[\]:]+)?$/.test(src) ? `'self' ${src}` : "'self'";
  } catch { return "'self'"; }
}
function page(title: string, body: string, opts: { status?: number; script?: boolean; formAction?: string } = {}): Response {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; ${opts.script ? `script-src 'nonce-${nonce}'; connect-src 'self'; ` : ""}${opts.formAction === "" ? "" : `form-action ${opts.formAction ?? "'self'"}; `}frame-ancestors 'none'; base-uri 'none'`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style nonce="${nonce}">
body{font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 18px;color:#111;line-height:1.5}
h1{font-size:22px;margin:0 0 12px}.card{border:1px solid #d6d6d6;border-radius:10px;padding:18px}
.who{font-weight:600}.unverified{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;border:1px solid #b45309;color:#7c3a00;background:#fff4e0;font-size:12px;font-weight:600}
.host{font-family:ui-monospace,monospace;font-size:13px;background:#f1f1f1;padding:1px 5px;border-radius:4px}
ul{padding-left:20px}.row{display:flex;gap:10px;margin-top:16px}button,input{font:inherit;padding:8px 14px;border-radius:6px}
button{border:1px solid #888;background:#fff;cursor:pointer}button.allow{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
input{border:1px solid #aaa;width:100%;box-sizing:border-box;margin:6px 0}#msg{min-height:1.5em;color:#1e3a8a}.muted{color:#555;font-size:14px}
</style></head><body>${body}${opts.script ? `<script src="/mcp/signin.js" nonce="${nonce}" defer></script>` : ""}</body></html>`;
  return new Response(html, { status: opts.status ?? 200, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE, "referrer-policy": "no-referrer",
    "x-frame-options": "DENY", "x-content-type-options": "nosniff", "content-security-policy": csp } });
}
const errorPage = (message: string, status = 400) => page("CAD SI: can't connect", `<h1>Can't connect this Bot</h1><div class="card"><p>${escapeHtml(message)}</p><p class="muted">Nothing was shared. Start connecting again from your Bot.</p></div>`, { status });

const clientLine = (p: Record<string, string>) =>
  `<span class="who">${escapeHtml(p.client_name ?? "Unnamed Bot")}</span><span class="unverified" title="CAD SI hasn't checked this name; the app chose it">Unverified</span><br><span class="muted">Returns to <span class="host">${escapeHtml(p.redirect_host ?? "")}</span></span>`;

const SIGNIN_JS = `(function () {
  var f = document.getElementById("email-form"), c = document.getElementById("code-form"), m = document.getElementById("msg"), email = "";
  function post(u, b) { return fetch(u, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); }
  function say(r, j, fallback) { m.textContent = (j && j.message) || (j && j.detail && j.detail.message) || fallback; }
  f.addEventListener("submit", function (e) {
    e.preventDefault(); email = f.elements.email.value.trim(); m.textContent = "Sending a code…";
    post("/v1/auth/email/request", { email: email }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) {
      say(r, j, r.ok ? "Check your email for a code." : "That didn't work. Try again.");
      if (r.ok) { c.hidden = false; c.elements.code.focus(); }
    }); });
  });
  c.addEventListener("submit", function (e) {
    e.preventDefault(); m.textContent = "Checking…";
    post("/v1/auth/email/verify", { email: email, code: c.elements.code.value.trim() }).then(function (r) {
      if (r.ok) { location.reload(); return; }
      return r.json().catch(function () { return {}; }).then(function (j) { say(r, j, "That code didn't work."); });
    });
  });
})();
`;

function signInPage(p: Record<string, string>): Response {
  return page("Sign in to CAD SI", `<h1>Sign in to CAD SI</h1><div class="card"><p>${clientLine(p)}</p>
<p>wants to work on your CAD SI library. Sign in first; you'll choose Allow or Deny next.</p>
<form id="email-form"><label>Email<input name="email" type="email" autocomplete="email" required></label><button type="submit">Send code</button></form>
<form id="code-form" hidden><label>6-digit code<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label><button type="submit">Sign in</button></form>
<p id="msg" role="status"></p></div>`, { script: true, status: 200 });
}

function consentPage(handle: string, csrf: string, p: Record<string, string>, email: string): Response {
  return page("Connect a Bot to CAD SI", `<h1>Connect a Bot to CAD SI</h1><div class="card"><p>${clientLine(p)}</p>
<p>wants to work on your CAD SI library as <b>${escapeHtml(email)}</b>. If you allow it, it can:</p>
<ul><li>List and read your library's files, Parts, Designs and docs</li><li>Create Parts and Designs and save new revisions (each one is checked and built)</li><li>Write the docs next to a Part or Design, and page docs</li></ul>
<p class="muted">It can't export model data off cadsi.studio, delete page docs or empty Trash. You can disconnect it at any time in Settings → Agent tokens.</p>
<form method="post" action="/mcp/authorize"><input type="hidden" name="request" value="${escapeHtml(handle)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<div class="row"><button class="allow" type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny">Deny</button></div></form></div>`, { formAction: "" });
}

async function restartOr(env: AuthEnv, handle: string, message: string, status = 302): Promise<Response> {
  const fresh = await store(env).mcpPendingRestart(handle);
  if (!fresh) return errorPage(message, status === 303 ? 403 : 400);
  return new Response(null, { status, headers: { location: "/mcp/authorize?request=" + encodeURIComponent(fresh), ...NO_STORE, "referrer-policy": "no-referrer" } });
}

// ---- handler ----
export async function handleMcpOAuth(request: Request, env: AuthEnv): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method, origin = url.origin;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (path.startsWith("/.well-known/oauth-protected-resource")) {
    return method === "GET" || method === "HEAD" ? json(protectedResourceMetadata(origin), 200, { "cache-control": "public, max-age=300" }) : json({ error: "method_not_allowed" }, 405);
  }
  if (path.startsWith("/.well-known/oauth-authorization-server")) {
    return method === "GET" || method === "HEAD" ? json(authorizationServerMetadata(origin), 200, { "cache-control": "public, max-age=300" }) : json({ error: "method_not_allowed" }, 405);
  }
  if (path === "/mcp/signin.js") {
    return new Response(SIGNIN_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }

  if (path === "/mcp/register") {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
    if (!(await store(env).hit("mcp-register-ip:" + clientIp(request), ...LIMITS.register))) return oauthError("slow_down", "Too many registrations. Try again later.", 429);
    const body = await readJsonBody(request);
    if (!body) return oauthError("invalid_client_metadata", "Send a JSON body.");
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) return oauthError("invalid_redirect_uri", "redirect_uris must list 1 to 10 URIs.");
    for (const u of uris) { const why = redirectUriProblem(u, origin); if (why) return oauthError("invalid_redirect_uri", why); }
    const grants = body.grant_types === undefined ? ["authorization_code", "refresh_token"] : body.grant_types;
    if (!Array.isArray(grants) || !grants.includes("authorization_code") || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) return oauthError("invalid_client_metadata", "grant_types may be authorization_code and refresh_token.");
    if (body.response_types !== undefined && (!Array.isArray(body.response_types) || body.response_types.some((r) => r !== "code"))) return oauthError("invalid_client_metadata", "response_types may only be code.");
    const client = await store(env).mcpRegister(cleanName(body.client_name), [...new Set(uris as string[])]);
    return json({ client_id: client.client_id, client_id_issued_at: Math.floor(client.created_at / 1000), client_name: client.client_name, redirect_uris: client.redirect_uris,
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: AGENT_SCOPE }, 201);
  }

  if (path === "/mcp/authorize" && method === "GET") {
    const handle = url.searchParams.get("request");
    if (handle !== null) {
      if (!/^mcpr_[A-Za-z0-9_-]{43}$/.test(handle)) return errorPage("This sign-in link isn't valid.");
      const p = await store(env).mcpPendingGet(handle);
      if (!p) return restartOr(env, handle, "This sign-in link is too old. Start connecting again from your Bot.");
      const person = await webPerson(request, env);
      if (!person) return signInPage(p);
      const csrf = await store(env).mcpPendingCsrf(handle, person.id);
      if (!csrf) return restartOr(env, handle, "This sign-in link is too old. Start connecting again from your Bot.");
      return consentPage(handle, csrf, p, person.email);
    }
    const q = url.searchParams;
    for (const k of ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "response_type", "scope", "resource"]) {
      if (q.getAll(k).length > 1) return errorPage(`The request names ${k} more than once.`);
    }
    const client = await store(env).mcpClient(q.get("client_id") ?? "");
    if (!client) return errorPage("This app isn't registered with CAD SI.");
    const asked = q.get("redirect_uri");
    const redirect = asked ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0]! : "");
    if (!client.redirect_uris.includes(redirect)) return errorPage("The return address doesn't match what this app registered.");
    const state = q.get("state") ?? "";
    if (state.length > 500) return errorPage("The request's state is too long.");
    if (q.get("response_type") !== "code") return back(redirect, { error: "unsupported_response_type", error_description: "Only response_type=code is supported.", state }, origin);
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.get("code_challenge") ?? "")) {
      return back(redirect, { error: "invalid_request", error_description: "PKCE with S256 is required.", state }, origin);
    }
    const resource = q.get("resource");
    if (resource !== null && resource.replace(/\/$/, "") !== resourceOf(origin)) return back(redirect, { error: "invalid_target", error_description: "The only resource is " + resourceOf(origin) + ".", state }, origin);
    let host = "";
    try { const u = new URL(redirect); host = u.host || u.protocol; } catch { /* registered URIs always parse */ }
    const handleNew = await store(env).mcpPendingNew({ client_id: client.client_id, client_name: client.client_name, redirect_uri: redirect, redirect_host: host, state, code_challenge: q.get("code_challenge")! });
    return new Response(null, { status: 302, headers: { location: "/mcp/authorize?request=" + encodeURIComponent(handleNew), ...NO_STORE, "referrer-policy": "no-referrer" } });
  }

  if (path === "/mcp/authorize" && method === "POST") {
    // CSRF: same-origin only (or a browser that sends Origin null but marks the form same-origin), plus the page's
    // one-time CSRF value bound to this request and this signed-in account.
    const o = request.headers.get("origin");
    const sameOrigin = o === origin || ((o === null || o === "null") && request.headers.get("sec-fetch-site") === "same-origin");
    if (!sameOrigin) return errorPage("Cross-site request refused.", 403);
    const person = await webPerson(request, env);
    if (!person) return errorPage("Sign in to CAD SI first.", 401);
    const form = await readForm(request);
    const handle = form?.get("request") ?? "", csrf = form?.get("csrf") ?? "", decision = form?.get("decision") ?? "";
    if (!/^mcpr_[A-Za-z0-9_-]{43}$/.test(handle) || !csrf || csrf.length > 100 || (decision !== "allow" && decision !== "deny")) return errorPage("Send the form from the consent page.");
    // A page that expired or was already used starts over on a fresh consent page (it never grants by itself).
    if (!(await store(env).mcpPendingGet(handle))) return restartOr(env, handle, "This consent page expired or was already used, and it is too old to restart. Start connecting again from your Bot.", 303);
    const p = await store(env).mcpPendingTake(handle, person.id, csrf);
    if (!p) return errorPage("This consent page expired or was already used.", 403);
    if (decision === "deny") return back(p.redirect_uri!, { error: "access_denied", error_description: "The person denied access.", state: p.state }, origin, 303);
    const made = await store(env).mcpGrantCode(person.id, { client_id: p.client_id!, client_name: p.client_name!, redirect_uri: p.redirect_uri!, code_challenge: p.code_challenge! });
    if ("error" in made) {
      return made.error === "too_many_grants" ? errorPage("You have too many connected Bots. Disconnect one in Settings → Agent tokens, then try again.", 409)
        : back(p.redirect_uri!, { error: "access_denied", state: p.state }, origin, 303);
    }
    return back(p.redirect_uri!, { code: made.code, state: p.state }, origin, 303);
  }

  if (path === "/mcp/token") {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
    if (!(await store(env).hit("mcp-token-ip:" + clientIp(request), ...LIMITS.token))) return oauthError("slow_down", "Too many requests.", 429);
    let form = await readForm(request);
    if (!form) {   // some clients send JSON; same fields
      const j = await readJsonBody(request);
      if (j) form = new URLSearchParams(Object.entries(j).filter(([, v]) => typeof v === "string") as [string, string][]);
    }
    if (!form) return oauthError("invalid_request", "Send a form-encoded (or JSON) body.");
    const clientId = form.get("client_id") ?? "";
    if (!clientId || !(await store(env).mcpClient(clientId))) return oauthError("invalid_client", "Unknown client.", 401);
    const resource = form.get("resource");
    if (resource !== null && resource.replace(/\/$/, "") !== resourceOf(origin)) return oauthError("invalid_target", "The only resource is " + resourceOf(origin) + ".");
    let result: Record<string, unknown> | { error: string };
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
      if (!form.get("code_verifier")) return oauthError("invalid_request", "code_verifier is required (PKCE).");
      result = (await store(env).mcpExchange(form.get("code") ?? "", clientId, form.get("redirect_uri") ?? "", form.get("code_verifier") ?? "")) as unknown as Record<string, unknown>;
    } else if (grant === "refresh_token") {
      result = (await store(env).mcpRefresh(form.get("refresh_token") ?? "", clientId)) as unknown as Record<string, unknown>;
    } else return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    if ("error" in result) return oauthError(String(result.error), "The code or refresh token is invalid, expired, already used or revoked.");
    return json(result);   // expires_in is the owner's MCP access lifetime (set by the AuthStore)
  }

  if (path === "/mcp/revoke") {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
    const form = await readForm(request);
    const token = form?.get("token") ?? "";
    if (token) await store(env).mcpRevokeToken(token, form?.get("client_id") || null);
    return new Response(null, { status: 200, headers: { ...NO_STORE, ...CORS } });
  }
  return json({ error: "not_found" }, 404);
}
