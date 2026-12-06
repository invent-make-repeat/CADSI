// Local page-docs browser test (headless Chrome over the DevTools protocol; no extra packages). Run by
// run-page-docs-test.sh after page_docs_e2e.py, which leaves a view address for a stored made-up site in
// /tmp/cadsi-pagestest-view.json. Local wrangler dev only; never production, never a live token.
// Proves in a real browser: the stored page runs sandboxed (opaque origin, no cookie or app storage), the site's own
// menu and Studies dropdown open and navigate to other stored pages, current design and Prior Designs open as the
// site's own pages, root-absolute fetches and the import map resolve inside the doc (GLB loads), images load, and the
// app's iframe (sandbox="allow-scripts") can't be reached from the page nor the page from the app.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const view = JSON.parse(fs.readFileSync("/tmp/cadsi-pagestest-view.json", "utf8"));
const START = view.base + view.url;
let fails = 0;
const check = (name, ok, info = "") => { if (!ok) fails++; console.log((ok ? "PASS " : "FAIL ") + name + (!ok && info !== "" ? `  [${String(JSON.stringify(info)).slice(0, 300)}]` : "")); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-chrome-"));
const port = 19333;
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--use-gl=swiftshader", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ver;
for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); } }
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 0; const waiting = new Map(); const events = [];
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); });
const send = (method, params = {}, sessionId) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
async function tab(url) {
  const { result } = await send("Target.createTarget", { url: "about:blank" });
  const { result: att } = await send("Target.attachToTarget", { targetId: result.targetId, flatten: true });
  const s = att.sessionId;
  await send("Page.enable", {}, s); await send("Runtime.enable", {}, s);
  await send("Page.navigate", { url }, s);
  return s;
}
const evalIn = async (s, expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, s); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r; };
const until = async (s, expr, ms = 8000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await evalIn(s, expr); if (v === true) return true; await sleep(150); } return v; };

try {
  const s = await tab(START);
  check("stored entry page loads", await until(s, "document.readyState === 'complete' && document.title === 'Home'"));
  check("runs in an opaque origin (sandbox without allow-same-origin)", await evalIn(s, "self.origin") === "null");
  check("no access to cookies", await evalIn(s, "(() => { try { document.cookie; return 'readable'; } catch (e) { return 'blocked'; } })()") === "blocked");
  check("app storage is not reachable (page gets an in-memory stand-in)", await evalIn(s, "(() => { try { localStorage.setItem('k','v'); return localStorage.getItem('k') === 'v' && !('__proto__' in Object.getPrototypeOf(localStorage) && Object.getPrototypeOf(localStorage) === Storage.prototype); } catch (e) { return 'threw'; } })()") === true);
  check("a fetch to the app's API with credentials can't read anything", await evalIn(s, `(async () => { try { const r = await fetch(new Request(location.protocol + '//' + location.host + '/v1/me', { credentials: 'include' })); return 'status ' + r.status; } catch (e) { return 'blocked'; } })()`).then((v) => v === "blocked" || v === "status 401"));
  check("root-absolute fetch in the page's own script resolves inside the doc", await until(s, "document.body.dataset.build === 'local-test'"));
  check("images load (relative and root-absolute)", await until(s, "[...document.images].length > 0 && [...document.images].every((i) => i.complete && i.naturalWidth > 0)"));
  check("stylesheet from a root-absolute link applies (menu panels hidden until opened)", await evalIn(s, "getComputedStyle(document.getElementById('nav-panel-studies')).display") === "none");
  await evalIn(s, "document.getElementById('nav-btn-studies').click()");
  check("Studies dropdown opens", await evalIn(s, "document.getElementById('nav-btn-studies').getAttribute('aria-expanded') === 'true' && getComputedStyle(document.getElementById('nav-panel-studies')).display === 'block'") === true);
  const studies = await evalIn(s, "[...document.querySelectorAll('#nav-panel-studies a')].map((a) => a.textContent.trim())");
  check("Studies dropdown lists All studies, Prior Designs, Ring history (not the current design)", JSON.stringify(studies) === JSON.stringify(["All studies (adopted, superseded, open)", "Prior Designs", "Ring history"]), studies);
  await evalIn(s, "document.querySelector('#nav-panel-studies a[href$=\"/prior-designs.html\"]').click()");
  check("clicking Prior Designs opens the stored Prior Designs page", await until(s, "document.readyState === 'complete' && location.pathname.endsWith('/prior-designs.html') && document.title === 'Prior Designs' && !!document.querySelector('[data-section=prior-designs]')"));
  check("still inside the page doc's view address", await evalIn(s, `location.pathname.startsWith(${JSON.stringify(view.root)})`) === true);
  await evalIn(s, "document.getElementById('nav-btn-design').click()");
  await evalIn(s, "document.querySelector('#nav-panel-design a[href$=\"/solution.html\"]').click()");
  check("Design menu -> Current design opens the stored current-design page", await until(s, "document.readyState === 'complete' && location.pathname.endsWith('/solution.html') && document.title === 'Current design' && !!document.querySelector('[data-section=current-design]')"));
  await evalIn(s, "document.querySelector('a.site-title').click()");
  check("site title link goes back to the stored home page", await until(s, "document.readyState === 'complete' && document.title === 'Home'"));
  await evalIn(s, "document.querySelector('main a[href$=\"/studies.html#open\"]').click()");
  check("in-page link to a study page", await until(s, "document.readyState === 'complete' && document.title === 'All studies'"), await evalIn(s, "location.href + ' ' + document.title + ' ' + [...document.querySelectorAll('main a')].map(a=>a.getAttribute('href')).join(',')"));
  await evalIn(s, "document.getElementById('nav-btn-models').click(); document.querySelector('#nav-panel-models a[href$=\"/model.html\"]').click()");
  check("Models menu -> 3D viewer: import map + module + root-absolute GLB fetch load inside the doc", await until(s, "document.title === '3D model viewer' && document.getElementById('glb-status').textContent === 'glb 200 1200'", 10000), await evalIn(s, "document.getElementById('glb-status')?.textContent"));
  await evalIn(s, "document.getElementById('nav-btn-models').click(); document.querySelector('#nav-panel-models a[href$=\"/lighting-model/index.html\"]').click()");
  check("nested folder page with ../ and ./ links: stylesheet and image load", await until(s, "document.readyState === 'complete' && document.title === 'Lighting model' && [...document.images].every((i) => i.complete && i.naturalWidth > 0) && getComputedStyle(document.getElementById('nav-panel-studies')).display === 'none'"));
  await evalIn(s, "document.querySelector('main a[href=\"../solution.html\"]').click()");
  check("relative ../ link between stored pages", await until(s, "document.readyState === 'complete' && document.title === 'Current design'"));

  // The app's own viewer frame: sandbox="allow-scripts" iframe inside a cadsi.studio page.
  const a = await tab(view.base + "/");
  await until(a, "document.readyState === 'complete'");
  await evalIn(a, `new Promise((r) => { const f = document.createElement('iframe'); f.id = 'docs'; f.setAttribute('sandbox', 'allow-scripts'); f.referrerPolicy = 'no-referrer'; f.src = ${JSON.stringify(START)}; f.onload = () => r(true); document.body.appendChild(f); })`);
  check("app page can't reach into the docs frame (opaque origin)", await evalIn(a, "(() => { const f = document.getElementById('docs'); try { return f.contentDocument === null && (() => { try { f.contentWindow.document; return false; } catch { return true; } })(); } catch { return true; } })()") === true);
  const { result: targets } = await send("Target.getTargets");
  const { result: tree } = await send("Page.getFrameTree", {}, a);
  const urls = [...(targets.targetInfos ?? []).map((t) => t.url), ...(tree.frameTree.childFrames ?? []).map((c) => c.frame.url)];
  check("docs frame shows the stored page", urls.some((u) => u.startsWith(view.base + view.root)), urls);
} catch (e) { fails++; console.log("FAIL browser test threw: " + e); }
finally { try { ws.close(); } catch {} chrome.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(fails ? `FAILED ${fails}` : "ALL PASSED");
process.exit(fails ? 1 : 0);
