// Live/local check: a removed hashed file must be a 404 (not the app page with 200), the app page must be no-store, and the page must carry the boot guard.
// Usage: node test/stale_asset_check.mjs [base-url]   (default https://cadsi.studio)
const base = process.argv[2] || "https://cadsi.studio";
let bad = 0;
const check = (ok, msg) => { console.log((ok ? "ok   " : "FAIL ") + msg); if (!ok) bad++; };
const gone = await fetch(base + "/assets/removed-by-a-newer-deploy-abc123.js");
check(gone.status === 404, "missing /assets file is 404 (got " + gone.status + ")");
const home = await fetch(base + "/");
check((home.headers.get("cache-control") || "").includes("no-store"), "/ is no-store");
const html = await home.text();
check(html.includes("cadsi-boot-reload"), "app page has the boot guard");
const m = html.match(/\/assets\/[^"']+\.js/);
if (m) { const a = await fetch(base + m[0]); check(a.status === 200 && (a.headers.get("content-type") || "").includes("javascript"), "current app file is served as JavaScript"); }
process.exit(bad ? 1 : 0);
