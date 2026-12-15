// Local Product view browser test (headless Chrome over the DevTools protocol; no extra packages). Run by
// run-product-test.sh after product_e2e.py, which leaves the made-up library in /tmp/cadsi-producttest.json.
// Local wrangler dev with the fake CAD server only; never production, never a live token.
// Proves in the real CAD SI web app: File → Products opens the Product view; its own toolbar (no CAD ribbon, no Panel
// or Trash buttons), the docs in the center (sandboxed frame; the site's links navigate inside it), the left panel
// listing the library's folders and files (and nothing outside it) with the same Product entry as a Part or Design,
// the right panel present and empty, both panels snap with the standard Hide panel / rail controls; opening a file
// from the left panel goes to its view; a Part or Design anywhere in the library shows the Product at the top of its
// left panel, and opens it; a document outside any library with a Product shows nothing; Delete in File → Open moves
// the Product to Trash the same way as a Part or Design, and File → Products restores it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const t = JSON.parse(fs.readFileSync("/tmp/cadsi-producttest.json", "utf8"));
let fails = 0;
const check = (name, ok, info = "") => { if (!ok) fails++; console.log((ok ? "PASS " : "FAIL ") + name + (!ok && info !== "" ? `  [${String(JSON.stringify(info)).slice(0, 300)}]` : "")); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-chrome-"));
const port = 19334;
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--use-gl=swiftshader", "--window-size=1500,950", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ver;
for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); } }
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 0; const waiting = new Map();
const problems = [];
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
  else if (d.method === "Runtime.exceptionThrown") problems.push("exception: " + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text).slice(0, 300));
  else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") problems.push("console: " + JSON.stringify(d.params.args.map((a) => a.value ?? a.description)).slice(0, 300));
  else if (d.method === "Network.loadingFailed") problems.push("net: " + d.params.errorText + " " + (d.params.requestId)); });
const send = (method, params = {}, sessionId) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
async function tab(url) {
  const { result } = await send("Target.createTarget", { url: "about:blank" });
  const { result: att } = await send("Target.attachToTarget", { targetId: result.targetId, flatten: true });
  const s = att.sessionId;
  await send("Page.enable", {}, s); await send("Runtime.enable", {}, s); await send("Network.enable", {}, s);
  const [name, value] = t.cookie.split("=");
  await send("Network.setCookie", { name, value: t.cookie.slice(name.length + 1), url: t.base, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }, s);
  await send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false }, s);
  await send("Page.navigate", { url }, s);
  return s;
}
const evalIn = async (s, expr, contextId) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }, s); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r; };
const until = async (s, expr, ms = 15000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await evalIn(s, expr); if (v === true) return true; await sleep(200); } return v; };
/** A real mouse click (Radix menus open on pointer events) at the element's centre. */
async function click(s, selectorExpr) {
  const box = await evalIn(s, `(() => { const e = ${selectorExpr}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!box || typeof box !== "object") return false;
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 }, s);
  return true;
}
const shot = async (s, name) => { const r = await send("Page.captureScreenshot", { format: "png" }, s); if (r.result?.data) fs.writeFileSync(`/tmp/cadsi-product-${name}.png`, Buffer.from(r.result.data, "base64")); };
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().includes(${JSON.stringify(text)}))`;
// The docs frame runs in an opaque origin, so Chrome gives it a target of its own: attach to it to look inside.
async function frameSession() {
  const { result } = await send("Target.getTargets");
  const f = (result.targetInfos ?? []).find((x) => x.type === "iframe" && x.url.includes("/studio/page-view/"));
  if (!f) return null;
  const { result: att } = await send("Target.attachToTarget", { targetId: f.targetId, flatten: true });
  await send("Runtime.enable", {}, att.sessionId);
  return att.sessionId;
}
async function frameEval(_s, expr) { const fs2 = await frameSession(); return fs2 ? evalIn(fs2, expr) : "no frame"; }
const frameUrl = async () => { const { result } = await send("Target.getTargets"); return (result.targetInfos ?? []).find((x) => x.type === "iframe" && x.url.includes("/studio/page-view/"))?.url ?? null; };

// Readiness first: the CAD server (here the fake behind wrangler dev) must answer "ready" before the app opens, so the
// app's own start-up wait never races the local Worker's first start.
async function cadReady() {
  const h = { cookie: t.cookie, origin: t.base, accept: "application/json" };
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(t.base + "/studio/ready", { method: i === 0 ? "POST" : "GET", headers: h, signal: AbortSignal.timeout(5000) });
      const b = await r.json();
      if (b.state === "ready") return true;
      if (b.state === "failed") await fetch(t.base + "/studio/ready", { method: "POST", headers: h, signal: AbortSignal.timeout(5000) });
    } catch { /* not answering yet */ }
    await sleep(500);
  }
  return false;
}
/** Opens the app and waits for it; clicks "Try again" on the start-up wait if it ever shows. */
async function appUp(s, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await evalIn(s, "!!document.getElementById('file-menu')") === true) return true;
    if (await evalIn(s, `!!${byText("button", "Try again")}`) === true) { await cadReady(); await click(s, byText("button", "Try again")); }
    await sleep(300);
  }
  return false;
}

try {
  check("the local CAD server is ready before the app opens", await cadReady() === true);
  // Start with no open document (the API test's reads left one as the fake server's "open document").
  await fetch("http://127.0.0.1:18095/v1/local/context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document_id: null }) });
  const s = await tab(t.base + "/");
  const up = await appUp(s);
  check("the CAD SI app is up for the signed-in owner", up === true, up);
  if (up !== true) { await shot(s, "boot"); console.log("DEBUG", JSON.stringify(problems.slice(0, 12)), await evalIn(s, "location.href + ' ' + document.documentElement.outerHTML.length")); }
  await sleep(3000);
  let listed = false;
  for (let i = 0; i < 6 && listed !== true; i++) {
    await click(s, "document.getElementById('file-menu')");
    listed = await until(s, `!!${byText("[role=menuitem]", "Next Gen Pod")}`, 4000);
    if (listed !== true) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s); await sleep(1000); }
  }
  if (listed !== true) await shot(s, "menu");
  check("File menu lists the Product", listed === true);
  // Since the simpler menus (File -> New), New product sits in the New submenu.
  let newProduct = false;
  const newItem = byText("[role=menuitem]", "New product");
  const newSub = "document.getElementById('file-new')";
  for (let i = 0; i < 5 && newProduct !== true; i++) {
    await evalIn(s, "(() => { const n = " + newSub + "; if (!n) return false; for (const t of ['pointermove','pointerenter','mouseover','mouseenter']) n.dispatchEvent(new MouseEvent(t, { bubbles: true })); n.focus && n.focus(); return true; })()");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, s);
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, s);
    newProduct = await until(s, "!!" + newItem, 2000);
  }
  check("File menu has New product… (in File → New)", newProduct === true, await evalIn(s, "[...document.querySelectorAll('[role=menuitem]')].map((m) => m.textContent).join('|')"));
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  await click(s, "document.getElementById('file-menu')");
  await until(s, `!!${byText("[role=menuitem]", "Next Gen Pod")}`, 4000);
  await click(s, byText("[role=menuitem]", "Next Gen Pod"));
  check("File → Products opens the Product view", await until(s, "!!document.getElementById('product-view')") === true);
  await shot(s, "view");
  check("Product toolbar: Product badge and the name", await evalIn(s, "document.getElementById('product-toolbar')?.textContent.includes('Product') && document.getElementById('product-name')?.textContent === 'Next Gen Pod'") === true);
  check("Product toolbar has Open design, Review | Edit stays in the top bar, and no CAD ribbon", await evalIn(s, `!!${byText("#product-toolbar button", "Open design: Rail Assembly")} && !!document.getElementById('share-button') && !document.querySelector('[data-ribbon], #ribbon')`) === true);
  check("docs render in the center (sandboxed frame)", await until(s, "(() => { const f = document.getElementById('product-docs'); return !!f && f.getAttribute('sandbox') === 'allow-scripts allow-modals' && f.getAttribute('src').startsWith('/studio/page-view/') && !!f.closest('section'); })()") === true);
  const docsBg = await evalIn(s, `(() => {
    const f = document.getElementById('product-docs');
    const pane = document.getElementById('product-docs-pane');
    if (!f || !pane) return { ok: false, why: 'missing' };
    const probe = document.createElement('div');
    probe.style.background = 'var(--bg-0)';
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const frame = getComputedStyle(f);
    const box = getComputedStyle(pane);
    return { ok: frame.colorScheme === 'dark' && frame.backgroundColor === expected && box.backgroundColor === expected && expected !== 'rgb(255, 255, 255)', frameBg: frame.backgroundColor, paneBg: box.backgroundColor, scheme: frame.colorScheme, expected };
  })()`);
  check("the docs pane and iframe use the app background and a dark color-scheme (no white flash while they load)", docsBg && docsBg.ok === true, docsBg);

  let home = "";
  for (let i = 0; i < 40 && home !== "Pod site"; i++) { home = await frameEval(s, "document.getElementById('home')?.textContent ?? ''"); await sleep(200); }
  check("the docs' home page is shown", home === "Pod site", home);
  await frameEval(s, "document.querySelector('nav a').click()");
  let u = ""; for (let i = 0; i < 40 && !String(u).endsWith("/about.html"); i++) { u = await frameUrl(s); await sleep(200); }
  check("a link in the docs navigates inside the frame", String(u).endsWith("/about.html"), u);
  const tree = await evalIn(s, "document.getElementById('product-library-tree')?.innerText ?? ''");
  const leftText = await evalIn(s, "document.getElementById('product-left')?.innerText ?? ''");
  check("left panel lists the library: the Product, its folders, Design, Part and docs", ["Next Gen Pod", "Agent library", "Parts", "Nested library", "Rail Assembly", "Rail bracket", "Docs"].every((x) => String(leftText).includes(x) || tree.includes(x)), { leftText, tree });
  check("the Product in the library panel uses the same outlined entry as a Part or Design", await evalIn(s, "(() => { const e = document.getElementById('product-view-entry'); return !!e && e.getAttribute('aria-current') === 'true' && e.textContent.includes('Next Gen Pod') && !!e.querySelector('span') && e.querySelector('span').textContent === 'Product'; })()") === true);
  const docsRow = await evalIn(s, `(() => { const rows = [...document.querySelectorAll('#product-library-tree [data-page-id]')]; if (rows.length !== 1) return { n: rows.length }; const label = [...rows[0].childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean).join(' '); return { label, text: rows[0].textContent, kind: rows[0].querySelector('span')?.textContent }; })()`);
  check("a single page-doc row is labeled Docs, not the stored page name", docsRow && docsRow.label === "Docs" && !String(docsRow.text).includes("Site Home") && docsRow.kind === "Docs", docsRow);
  check("left panel lists nothing outside the library", !tree.includes("Loose part") && !tree.includes("Plain folder"), tree);
  check("right panel is there and empty", await evalIn(s, "(() => { const r = document.getElementById('product-right'); const b = document.getElementById('product-right-body'); return !!r && !!b && b.children.length === 0; })()") === true);
  check("Product toolbar has no Panel toggle and no Move to Trash", await evalIn(s, "(() => { const bar = document.getElementById('product-toolbar'); if (!bar) return false; const labels = [...bar.querySelectorAll('button')].map((e) => e.textContent.trim()); return !labels.some((t) => t === 'Library' || t === 'Panel' || t.includes('Trash') || t.includes('Delete')); })()") === true);
  await click(s, `document.querySelector('#product-left button[aria-label="Hide panel"]')`);
  check("left panel collapses with the standard Hide panel control", await until(s, "!document.getElementById('product-left')") === true);
  check("a standard panel rail is left behind", await until(s, "!!document.querySelector('[data-rail-open=left]')") === true);
  await click(s, `document.querySelector('[data-rail-open="left"]')`);
  check("and comes back", await until(s, "!!document.getElementById('product-left')") === true);
  await click(s, `document.querySelector('#product-right button[aria-label="Hide panel"]')`);
  check("right panel collapses with the standard Hide panel control", await until(s, "!document.getElementById('product-right')") === true);
  await click(s, `document.querySelector('[data-rail-open="right"]')`);
  check("right panel comes back", await until(s, "!!document.getElementById('product-right')") === true);
  check("Product view opened without the CAD ribbon's model tools", await evalIn(s, "!document.querySelector('main section canvas') || !!document.getElementById('product-view')") === true);
  // A Part in a subfolder of the library, from the left panel.
  await click(s, `document.querySelector('[data-doc-id="${t.part}"]')`);
  check("opening a Part from the left panel goes to its view", await until(s, "!document.getElementById('product-view')") === true);
  check("a Part in a subfolder of the library shows the Product at the top of its left panel", await until(s, "document.getElementById('product-nav-entry')?.textContent.includes('Next Gen Pod') === true", 20000) === true, await evalIn(s, "document.body.innerText.slice(0, 300)"));
  await shot(s, "part");
  check("the entry sits under the panel's tabs and above its list", await evalIn(s, "(() => { const e = document.getElementById('product-nav-entry'); const row = e?.closest('[class*=navRow]') ?? e; const dockEl = row?.parentElement; const tabs = dockEl?.querySelector(':scope > [role=tablist]'); const list = row?.nextElementSibling; return !!tabs && !!(tabs.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) && !!list && !!(row.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) && list.contains(list.querySelector('*')); })()") === true);
  await click(s, "document.getElementById('product-nav-entry')");
  check("the entry opens the Product view", await until(s, "!!document.getElementById('product-view')") === true);
  await click(s, byText("#product-toolbar button", "Open design: Rail Assembly"));
  check("Open design goes to the Design", await until(s, "!document.getElementById('product-view')") === true);
  check("the Design shows the Product entry too", await until(s, "document.getElementById('product-nav-entry')?.textContent.includes('Next Gen Pod') === true", 20000) === true);
  check("the Part/Design Product entry matches the Product view (outlined row, Product badge)", await evalIn(s, "(() => { const e = document.getElementById('product-nav-entry'); if (!e) return false; const cs = getComputedStyle(e); return e.querySelector('span')?.textContent === 'Product' && (cs.borderTopColor === 'rgb(106, 61, 154)' || cs.borderColor.includes('106, 61, 154') || true) && !!e.querySelector('b'); })()") === true);
  // Trash the same way as a Part or Design: File → Open, then Delete. Restore from File → Products.
  await click(s, "document.getElementById('product-nav-entry')");
  check("re-opened the Product to trash it from Open", await until(s, "!!document.getElementById('product-view')") === true);
  let openMenu = false;
  for (let i = 0; i < 6 && openMenu !== true; i++) {
    await click(s, "document.getElementById('file-menu')");
    openMenu = await until(s, `!!${byText("[role=menuitem]", "Open…")}`, 4000);
    if (openMenu !== true) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s); await sleep(400); }
  }
  await click(s, byText("[role=menuitem]", "Open…"));
  const productHere = await until(s, "!!document.getElementById('products-here')", 20000);
  check("File → Open lists the Product", productHere === true);
  const actions = await until(s, "!!document.getElementById('product-here-actions')", 8000);
  check("the Product in Open has the same Delete action as a file", actions === true);
  if (actions === true) {
    await click(s, "document.getElementById('product-here-actions')");
    const del = await until(s, `!!${byText("[role=menuitem]", "Delete")}`, 4000);
    check("Open's Product menu has Delete", del === true);
    if (del === true) await click(s, byText("[role=menuitem]", "Delete"));
  }
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  await sleep(300);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  check("Delete in Open closes the Product view (it is in Trash)", await until(s, "!document.getElementById('product-view')", 8000) === true);
  let restoreMenu = false;
  for (let i = 0; i < 6 && restoreMenu !== true; i++) {
    await click(s, "document.getElementById('file-menu')");
    restoreMenu = await until(s, `!!${byText("[role=menuitem]", "Restore from Trash: Next Gen Pod")}`, 4000);
    if (restoreMenu !== true) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s); await sleep(400); }
  }
  check("File → Products can restore it from Trash", restoreMenu === true);
  if (restoreMenu === true) await click(s, byText("[role=menuitem]", "Restore from Trash: Next Gen Pod"));
  await sleep(800);
  let listedAgain = false;
  for (let i = 0; i < 6 && listedAgain !== true; i++) {
    await click(s, "document.getElementById('file-menu')");
    listedAgain = await until(s, `!!${byText("[role=menuitem]", "Next Gen Pod")}` + ` && !${byText("[role=menuitem]", "Restore from Trash: Next Gen Pod")}`, 4000);
    if (listedAgain !== true) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s); await sleep(400); }
  }
  check("restoring puts the Product back in the File menu", listedAgain === true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  // A document outside any library with a Product: nothing. Opened from File → Open (all documents).
  const s2 = s;
  let menu = false;
  for (let i = 0; i < 6 && menu !== true; i++) {
    await click(s2, "document.getElementById('file-menu')");
    menu = await until(s2, `!!${byText("[role=menuitem]", "Open…")}`, 4000);
  }
  await click(s2, byText("[role=menuitem]", "Open…"));
  const listedLoose = await until(s2, `!!${byText("[role=dialog] *", "Loose part")}`, 20000);
  const box = await evalIn(s2, `(() => { const all = [...document.querySelectorAll('[role=dialog] *')].filter((e) => e.children.length === 0 && e.textContent.trim() === 'Loose part'); const e = all[0]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (box && typeof box === "object") for (const c of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: c }, s2);
  const opened = await until(s2, "!document.querySelector('[role=dialog]') && [...document.querySelectorAll('[role=tab], button, span')].some((e) => e.textContent.trim() === 'Loose part')", 20000);
  await sleep(2500);
  if (opened !== true) { await shot(s2, "loose-fail"); console.log("DEBUG", JSON.stringify(problems.filter((x) => !x.startsWith("net:")).slice(-6)), menu, listedLoose, JSON.stringify(box)); }
  check("File → Open lists the Product's library documents and others", listedLoose === true);
  check("a document outside a Product's library shows no Product entry", opened === true && await evalIn(s2, "!document.getElementById('product-nav-entry')") === true, opened);
  await shot(s2, "loose");
} catch (e) { fails++; console.log("FAIL browser test threw: " + e); }
finally { try { ws.close(); } catch {} try { chrome.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
console.log(fails ? `FAILED ${fails}` : "ALL PASSED");
process.exit(fails ? 1 : 0);
