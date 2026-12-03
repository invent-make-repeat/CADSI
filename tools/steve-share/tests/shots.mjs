// End-to-end check and screenshots of a published share served at BASE (e.g. wrangler pages dev).
//   PUPPETEER=/path/to/puppeteer-core node shots.mjs http://127.0.0.1:8877 /workspace/steve-share/shots
// Needs Chrome (CHROME env or /usr/bin/google-chrome). Not part of the unittest run.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER || 'puppeteer-core');
const [base, outDir] = [process.argv[2], process.argv[3]];
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 820, deviceScaleFactor: 1 });
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(base + '/', { waitUntil: 'networkidle0' });
await page.waitForSelector('body[data-ready="1"]');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { await wait(300); await page.screenshot({ path: `${outDir}/${name}.png` }); };
const at = (fn, ...args) => page.evaluate((f, a) => window.steveShare[f](...a), fn, args);
const click = async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up(); await wait(150); };
const state = () => page.evaluate(() => ({ sel: window.steveShare.state.selected, comments: window.steveShare.state.comments.length }));

// 1. the model, nothing selected
await shot('1-model');

// 2. a hole wall: face index of 'holes.wall(0)' (orbit to see the hole from above first)
const faces = await page.evaluate(() => window.steveShare.state.data.faces.map((f) => f.ref));
const hole = faces.indexOf('holes.wall(0)'); assert(hole >= 0);
// CAD (x, y, z) is the viewer's (x, z, -y). Look at the hole from the front and above, and click its far wall.
await page.evaluate(() => { const s = window.steveShare; s.camera.position.set(-30, 40, 28); s.controls.target.set(-30, 0, 15); s.controls.update(); });
await wait(200);
const wall = await at('pointScreen', [-30, -12.2, 0]);
await click(wall[0], wall[1]);
let st = await state();
console.log('selected face', st.sel, faces[st.sel]);
assert(await page.$eval('#sel-body', (n) => n.textContent.includes('Loctite')), 'threadlocker note shows for the selected hole');
await shot('2-hole-note');

// 3. distance measure between two hole centres on the top face
await page.click('[data-tool="distance"]'); await page.click('#fit'); await wait(200);
const a = await at('pointScreen', [-30, -7, 3]), b = await at('pointScreen', [30, -7, 3]);
await click(a[0], a[1]); await click(b[0], b[1]);
assert(await page.$eval('#measure-body', (n) => /mm/.test(n.textContent) && n.querySelector('.big')), 'distance is shown');
await shot('3-measure-distance');
// 3b. hole edge diameter
await page.click('[data-tool="edge"]');
const e = await at('pointScreen', [-27, -15, 3]);
await click(e[0], e[1]);
const edgeText = await page.$eval('#measure-body', (n) => n.textContent);
console.log('edge:', edgeText); assert(/6 mm/.test(edgeText));
await shot('4-measure-hole-diameter');

// 4. comments: pin a point, post, and see it listed with the Access identity
await page.click('[data-tool="comment"]');
const c = await at('pointScreen', [20, 10, 3]);
await click(c[0], c[1]);
await page.type('#comment-text', 'Can we countersink this corner hole for the flat-head screw?');
await page.click('#comment-form button[type=submit]'); await wait(600);
await page.click('[data-tool="select"]');
await page.evaluate(() => { const s = window.steveShare; s.state.selected = -1; });
await page.evaluate(() => { const s = window.steveShare; s.camera.position.set(-30, 40, 28); s.controls.target.set(-30, 0, 15); s.controls.update(); });
await wait(200); await click(...await at('pointScreen', [-30, -12.2, 0]));
await page.type('#comment-text', 'Recommend the threadlocker note also name the product grade.');
await page.click('#comment-form button[type=submit]'); await wait(600);
st = await state(); assert.equal(st.comments >= 2, true);
await page.evaluate(() => { const s = window.steveShare; s.camera.position.set(70, 85, 95); s.controls.target.set(0, 0, 0); s.controls.update(); });
await shot('5-comments');
assert.deepEqual(errors, []);
await browser.close();
console.log('ok');
