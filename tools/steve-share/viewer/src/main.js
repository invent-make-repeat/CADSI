import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// Colorblind-safe palette; each state also has a shape or a text label.
const COLORS = { base: 0x8fa5ba, hover: 0xf0e442, selected: 0xe69f00, measure: 0x7b4bb7, comment: 0x0072b2 };
const STATUS = { current: '\u25CF Current', moved: '\u25C6 Moved', stale: '\u25B2 Stale', unpinned: '\u25CB Not pinned', unchecked: '\u25CB Unchecked' };
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

const state = { groups: [], hidden: new Set(), isolated: null, planes: [{ on: false, flip: false, v: 0 }, { on: false, flip: false, v: 0 }, { on: false, flip: false, v: 0 }], bbox: null, xray: false, data: null, tool: 'select', faces: [], selected: -1, hover: -1, measure: [], edge: null, pending: null, comments: [], me: '' };
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101820);
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
const hemi = new THREE.HemisphereLight(0xffffff, 0x334455, 1.6); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(60, 120, 90); scene.add(sun);
const cad = new THREE.Group(); cad.rotation.x = -Math.PI / 2; scene.add(cad);   // CAD space (Z up) to the viewer's Y up
const overlay = new THREE.Group(); cad.add(overlay);
const raycaster = new THREE.Raycaster();
let radius = 50;

function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
}
function fit() {
  const box = new THREE.Box3().setFromObject(state.root);
  const c = box.getCenter(new THREE.Vector3()); radius = box.getSize(new THREE.Vector3()).length() / 2;
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.9, 0.8, 1.1).normalize().multiplyScalar(radius * 2.6));
  camera.near = radius / 100; camera.far = radius * 40; camera.updateProjectionMatrix(); controls.update();
}

const cadPoint = (world) => cad.worldToLocal(world.clone());
const fmt = (n) => (Math.round(n * 100) / 100).toString();
const mm = (n) => `${fmt(n)} mm`;
const inch = (n) => `${(n / 25.4).toFixed(3)} in`;
const p3 = (p) => new THREE.Vector3(...p);

function paint(i) {
  const m = state.faces[i]; if (!m) return;
  m.material.color.setHex(i === state.selected ? COLORS.selected : i === state.hover ? COLORS.hover : COLORS.base);
}

function mark(position, color, shape) {
  const geo = shape === 'diamond' ? new THREE.OctahedronGeometry(radius * 0.022) : new THREE.BoxGeometry(radius * 0.03, radius * 0.03, radius * 0.03);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false }));
  m.renderOrder = 10; m.position.copy(position); return m;
}

let labels = [];
function addLabel(point, text, kind) {
  const n = el('div', { className: `label ${kind}`, textContent: text }); $('labels').append(n);
  labels.push({ n, point: p3(point) });
}
function placeLabels() {
  const r = canvas.getBoundingClientRect();
  for (const { n, point } of labels) {
    const v = cad.localToWorld(point.clone()).project(camera);
    n.style.display = v.z < 1 ? '' : 'none';
    n.style.left = `${(v.x + 1) / 2 * r.width}px`; n.style.top = `${(1 - v.y) / 2 * r.height}px`;
  }
}

function redrawOverlay() {
  overlay.clear(); $('labels').replaceChildren(); labels = [];
  const pts = state.measure.map((p) => p3(p));
  pts.forEach((p, i) => { overlay.add(mark(p, COLORS.measure, 'square')); addLabel(p, ['A', 'B'][i], 'measure'); });
  if (pts.length === 2) {
    overlay.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: COLORS.measure, depthTest: false })));
    addLabel(pts[0].clone().lerp(pts[1], 0.5).toArray(), mm(pts[0].distanceTo(pts[1])), 'measure');
  }
  if (state.edge != null) {
    const e = state.data.edges[state.edge];
    const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(chunk(e.points), false, 'chordal'), Math.max(8, e.points.length), radius * 0.025, 8), new THREE.MeshBasicMaterial({ color: COLORS.measure, depthTest: false }));
    tube.renderOrder = 9; overlay.add(tube);
    const pts3 = chunk(e.points); addLabel(pts3[Math.floor(pts3.length / 2)].toArray(), e.type === 'circle' ? `\u00D8 ${mm(e.radius * 2)}` : mm(e.length), 'measure');
  }
  state.comments.forEach((c, i) => {
    const at = c.point || nodeCenter(c.node_id); if (!at) return;
    overlay.add(mark(p3(at), COLORS.comment, 'diamond')); addLabel(at, `#${i + 1}`, 'comment');
  });
  if (state.pending) { overlay.add(mark(p3(state.pending), COLORS.comment, 'diamond')); addLabel(state.pending, 'new', 'comment'); }
}
function chunk(flat) { const out = []; for (let i = 0; i < flat.length; i += 3) out.push(new THREE.Vector3(flat[i], flat[i + 1], flat[i + 2])); return out; }
function nodeCenter(id) { const f = state.data.faces.find((x) => x.node === id && x.center); return f ? f.center : null; }

function hit(event) {
  const r = canvas.getBoundingClientRect();
  raycaster.setFromCamera({ x: ((event.clientX - r.left) / r.width) * 2 - 1, y: -((event.clientY - r.top) / r.height) * 2 + 1 }, camera);
  const found = raycaster.intersectObjects(state.faces, false)[0];
  return found ? { index: state.faces.indexOf(found.object), point: cadPoint(found.point) } : null;
}

function describeNode(id) {
  const n = state.data.nodes[id]; const box = el('div');
  if (!n) return box;
  box.append(el('div', { className: 'node-title', textContent: n.title }),
    el('div', { className: 'muted' }, `${n.type}`, el('span', { className: 'status', textContent: STATUS[n.status] || n.status || '' })));
  if (n.sentence) box.append(el('p', { textContent: n.sentence }));
  if (n.note) box.append(el('div', { className: 'note' }, el('b', { textContent: 'Note: ' }), n.note));
  if (n.fields?.length) { const dl = el('dl'); for (const f of n.fields) dl.append(el('dt', { textContent: f.label }), el('dd', { textContent: f.value })); box.append(dl); }
  box.append(el('a', { className: 'btn', href: `docs/${encodeURIComponent(id)}.html`, target: '_blank', rel: 'noopener', textContent: 'Open full page' }));
  return box;
}

function select(index) {
  const old = state.selected; state.selected = index; paint(old); paint(index);
  const body = $('sel-body'); body.className = ''; body.replaceChildren();
  if (index < 0) { body.className = 'muted'; body.textContent = 'Click a face of the model.'; updateAnchor(); return; }
  const f = state.data.faces[index];
  body.append(el('div', { className: 'muted', textContent: `Face ${index + 1}: ${f.type}, ${fmt(f.area)} mm\u00B2${f.radius ? `, \u00D8 ${mm(f.radius * 2)}` : ''}` }));
  if (f.node) body.append(describeNode(f.node)); else body.append(el('p', { className: 'muted', textContent: 'No docs node covers this face.' }));
  updateAnchor(); if (state.groups.length) buildTree();
}

function setMeasureText() {
  const b = $('measure-body'); b.className = ''; b.replaceChildren();
  if (state.tool === 'distance') {
    if (state.measure.length < 2) { b.className = 'muted'; b.textContent = state.measure.length ? 'Click the second point.' : 'Click two points on the model.'; return; }
    const [a, c] = state.measure.map(p3); const d = c.clone().sub(a);
    b.append(el('div', { className: 'big', textContent: mm(a.distanceTo(c)) }), el('div', { className: 'muted', textContent: inch(a.distanceTo(c)) }),
      el('dl', {}, el('dt', { textContent: 'X' }), el('dd', { textContent: mm(Math.abs(d.x)) }), el('dt', { textContent: 'Y' }), el('dd', { textContent: mm(Math.abs(d.y)) }),
        el('dt', { textContent: 'Z' }), el('dd', { textContent: mm(Math.abs(d.z)) })));
  } else if (state.tool === 'edge') {
    if (state.edge == null) { b.className = 'muted'; b.textContent = 'Click an edge.'; return; }
    const e = state.data.edges[state.edge];
    if (e.type === 'circle') b.append(el('div', { className: 'big', textContent: `\u00D8 ${mm(e.radius * 2)}` }), el('div', { className: 'muted', textContent: `Circle, radius ${mm(e.radius)}, length ${mm(e.length)}` }));
    else b.append(el('div', { className: 'big', textContent: mm(e.length) }), el('div', { className: 'muted', textContent: `${e.type} edge length` }));
  } else { b.className = 'muted'; b.textContent = 'Pick Distance or Edge in the toolbar.'; }
}

function nearestEdge(point) {
  const p = p3(point); let best = -1, bestD = radius * 0.05;
  state.data.edges.forEach((e, i) => {
    const pts = chunk(e.points);
    for (let k = 0; k + 1 < pts.length; k++) {
      const d = new THREE.Line3(pts[k], pts[k + 1]).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
      if (d < bestD) { bestD = d; best = i; }
    }
  });
  return best;
}

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  const old = state.hover; state.hover = -1; paint(old);
  state.measure = []; state.edge = null; state.pending = null;
  $('hint').textContent = { select: 'Click a face to read its docs.', distance: 'Click two points on the model.', edge: 'Click near an edge.', comment: 'Click the model to pin a comment there.' }[tool];
  setMeasureText(); redrawOverlay(); updateAnchor();
}

let down = null;
canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;   // a drag is an orbit, not a click
  const h = hit(e);
  if (state.tool === 'select') select(h ? h.index : -1);
  else if (!h) return;
  else if (state.tool === 'distance') { state.measure = state.measure.length === 2 ? [h.point.toArray()] : [...state.measure, h.point.toArray()]; setMeasureText(); redrawOverlay(); }
  else if (state.tool === 'edge') { const i = nearestEdge(h.point); state.edge = i < 0 ? null : i; setMeasureText(); redrawOverlay(); }
  else if (state.tool === 'comment') { state.pending = h.point.toArray(); select(h.index); redrawOverlay(); updateAnchor(); $('comment-text').focus(); }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.buttons) return;
  const h = state.tool === 'select' || state.tool === 'comment' ? hit(e) : null; const i = h ? h.index : -1;
  if (i !== state.hover) { const old = state.hover; state.hover = i; paint(old); paint(i); }
});
document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
$('fit').addEventListener('click', fit);

// ---- comments ----
function updateAnchor() {
  const a = $('anchor'); const f = state.selected >= 0 ? state.data.faces[state.selected] : null;
  a.replaceChildren();
  if (state.pending) a.append('Anchored to the \u25C6 point on the model. ', el('a', { href: '#', textContent: 'use the doc node instead', onclick: (e) => { e.preventDefault(); state.pending = null; redrawOverlay(); updateAnchor(); } }));
  else if (f?.node) a.append(`Anchored to the doc node "${state.data.nodes[f.node].title}". Use Comment in the toolbar to pin a point instead.`);
  else a.append('Select a face (or use Comment in the toolbar to pin a point) to anchor a comment.');
}
function anchorOf() {
  if (state.pending) return { point: state.pending };
  const f = state.selected >= 0 ? state.data.faces[state.selected] : null;
  return f?.node ? { node_id: f.node } : null;
}
function renderComments() {
  const list = $('comment-list'); list.replaceChildren(); $('comment-count').textContent = String(state.comments.length);
  if (!state.comments.length) list.append(el('div', { className: 'muted', textContent: 'No comments on this snapshot yet.' }));
  state.comments.forEach((c, i) => {
    const where = c.point ? el('span', { className: 'pin', textContent: `\u25C6 #${i + 1} point (${c.point.map((v) => fmt(v)).join(', ')})` })
      : el('span', { textContent: `\u00A7 #${i + 1} ${state.data.nodes[c.node_id]?.title || c.node_id}` });
    list.append(el('div', { className: 'comment-item' }, el('div', { className: 'who' }, `${c.author} \u00B7 ${c.created_at.replace('T', ' ').replace('Z', ' UTC')} \u00B7 `, where), el('div', { className: 'body', textContent: c.body })));
  });
  redrawOverlay();
}
async function loadComments() {
  try {
    const res = await fetch(`/api/comments?snapshot=${encodeURIComponent(state.data.snapshot)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const data = await res.json(); state.comments = data.comments; state.me = data.me; $('me').textContent = data.me;
  } catch (err) { $('comment-error').textContent = `Comments unavailable: ${err.message}`; }
  renderComments();
}
$('comment-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('comment-error'); err.textContent = '';
  const anchor = anchorOf(); const body = $('comment-text').value.trim();
  if (!anchor) { err.textContent = 'Pick an anchor first: select a face with a docs node, or pin a point.'; return; }
  if (!body) { err.textContent = 'Write something first.'; return; }
  const res = await fetch('/api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snapshot: state.data.snapshot, body, ...anchor }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { err.textContent = data.error || `Could not post (HTTP ${res.status})`; return; }
  $('comment-text').value = ''; state.pending = null; await loadComments(); updateAnchor();
});


// ---- views, sections, parts tree, x-ray, lighting, image, view link (the Next Gen Pod viewer's set, for one design) ----
const cadDir = (x, y, z) => new THREE.Vector3(x, z, -y);   // CAD (Z up) to the viewer's Y up
const VIEWS = { iso: ['Isometric', [1, -1.2, 0.9]], front: ['Front', [0, -1, 0.001]], back: ['Back', [0, 1, 0.001]], left: ['Left', [-1, 0, 0.001]], right: ['Right', [1, 0, 0.001]], top: ['Top', [0.0001, -0.0008, 1]], bottom: ['Bottom', [0.0001, -0.0008, -1]] };
function setView(id) {
  const d = cadDir(...VIEWS[id][1]).normalize();
  const target = controls.target.clone().copy(state.center);
  camera.position.copy(target).add(d.multiplyScalar(radius * 2.6)); controls.target.copy(target); controls.update();
}
const LIGHTS = { studio: [1.6, 2.2, 0x101820], soft: [2.2, 1.0, 0x16212c], bright: [2.4, 3.0, 0xf4f6f8], dark: [0.9, 1.8, 0x0a0f15] };
function setLight() {
  const L = LIGHTS[$('light').value] || LIGHTS.studio, k = Number($('light-k').value);
  hemi.intensity = L[0] * k; sun.intensity = L[1] * k; scene.background = new THREE.Color(L[2]);
  document.body.classList.toggle('light-scene', L[2] === 0xf4f6f8);
}
function setXray(on) {
  state.xray = on; $('xray').setAttribute('aria-pressed', String(on));
  state.faces.forEach((m, i) => { const m_ = m.material; m_.transparent = on; m_.opacity = on ? (i === state.selected ? 0.9 : 0.32) : 1; m_.depthWrite = !on; m_.needsUpdate = true; });
}
function applyClip() {
  const planes = [];
  state.planes.forEach((p, i) => {
    if (!p.on) return;
    const n = [0, 0, 0]; n[i] = p.flip ? 1 : -1;   // keep the side the slider leaves behind (flip keeps the other)
    const normal = cadDir(...n), at = [0, 0, 0]; at[i] = p.v;
    planes.push(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, cadDir(...at)));
  });
  renderer.clippingPlanes = planes;
}
function buildSections() {
  const body = $('section-body'); body.replaceChildren();
  ['X', 'Y', 'Z'].forEach((ax, i) => {
    const lo = state.bbox.min.getComponent(i), hi = state.bbox.max.getComponent(i), p = state.planes[i];
    if (!p.v) p.v = (lo + hi) / 2;
    const cb = el('input', { type: 'checkbox', id: `sec-${ax}`, checked: p.on, ariaLabel: `Cut along ${ax}` });
    const sl = el('input', { type: 'range', min: lo, max: hi, step: (hi - lo) / 400 || 0.1, value: p.v, ariaLabel: `${ax} position` });
    const fl = el('input', { type: 'checkbox', checked: p.flip, ariaLabel: `Flip the ${ax} cut` });
    const read = el('span', { className: 'mini', textContent: `${fmt(p.v)} mm` });
    const upd = () => { p.on = cb.checked; p.v = Number(sl.value); p.flip = fl.checked; read.textContent = `${fmt(p.v)} mm`; applyClip(); };
    cb.onchange = sl.oninput = fl.onchange = upd;
    body.append(el('div', { className: 'sec' }, el('label', {}, cb, ` ${ax}`), sl, el('label', { className: 'mini', title: 'Flip' }, fl, ' flip')), read);
  });
  applyClip();
}
function groupKey(face) { return (face.ref || '').split('.', 1)[0] || 'other'; }
function buildGroups() {
  const bodies = new Map();
  state.data.faces.forEach((f, i) => {
    const b = f.bodies?.[0] || 'part'; const k = groupKey(f);
    if (!bodies.has(b)) bodies.set(b, new Map());
    const feats = bodies.get(b); if (!feats.has(k)) feats.set(k, []);
    feats.get(k).push(i);
  });
  state.groups = [...bodies].map(([name, feats]) => ({ name, features: [...feats].map(([id, faces]) => ({ id, faces, key: `${name}/${id}` })) }));
}
const hiddenFaces = () => { const out = new Set(); for (const g of state.groups) for (const f of g.features) if (state.hidden.has(f.key)) f.faces.forEach((i) => out.add(i)); return out; };
function applyVisibility() {
  const off = hiddenFaces();
  state.faces.forEach((m, i) => { m.visible = !off.has(i); });
  const lines = [];
  state.data.edges.forEach((e) => { if (e.faces.some((i) => !off.has(i)) || !e.faces.length) { const pts = chunk(e.points); for (let k = 0; k + 1 < pts.length; k++) lines.push(pts[k], pts[k + 1]); } });
  state.edgeLines.geometry.dispose(); state.edgeLines.geometry = new THREE.BufferGeometry().setFromPoints(lines);
  buildTree();
}
function setHidden(key, hide) { hide ? state.hidden.add(key) : state.hidden.delete(key); state.isolated = null; applyVisibility(); }
function isolate(key) {
  if (state.isolated === key) { state.hidden.clear(); state.isolated = null; }
  else { state.hidden.clear(); state.isolated = key; for (const g of state.groups) for (const f of g.features) if (f.key !== key) state.hidden.add(f.key); }
  applyVisibility();
}
function nodeTitle(id) { const n = Object.entries(state.data.nodes).find(([, v]) => v.type === 'feature' && v.anchors?.includes(`feature:${id}`)); return n ? n[1].title : id; }
function buildTree() {
  const ul = $('tree'), q = $('tree-filter').value.trim().toLowerCase(); ul.replaceChildren();
  for (const g of state.groups) {
    const kids = el('ul');
    for (const f of g.features) {
      const label = `${nodeTitle(f.id)} (${f.faces.length} face${f.faces.length > 1 ? 's' : ''})`;
      if (q && !label.toLowerCase().includes(q) && !g.name.toLowerCase().includes(q)) continue;
      const off = state.hidden.has(f.key); const sel = state.selected >= 0 && f.faces.includes(state.selected);
      const name = el('span', { className: `name${sel ? ' on' : ''}`, textContent: label, title: 'Select the first face of this feature', onclick: () => { select(f.faces[0]); } });
      const eye = el('button', { textContent: off ? '\u25CB' : '\u25CF', title: off ? 'Show' : 'Hide', ariaLabel: `${off ? 'Show' : 'Hide'} ${label}`, onclick: () => setHidden(f.key, !off) });
      const iso = el('button', { textContent: state.isolated === f.key ? '\u25A0' : '\u25A1', title: 'Isolate (click again to restore)', ariaLabel: `Isolate ${label}`, onclick: () => isolate(f.key) });
      kids.append(el('li', { className: off ? 'off' : '' }, el('div', { className: 'node' }, eye, iso, name)));
    }
    if (kids.children.length) ul.append(el('li', {}, el('div', { className: 'node' }, el('b', { textContent: `Body: ${g.name}` })), kids));
  }
}
function viewState() {
  const to = (v) => { const c = cadPoint(v.clone()); return c.toArray().map((n) => Math.round(n * 100) / 100); };
  return { p: to(camera.position), t: to(controls.target), h: [...state.hidden], s: state.planes.map((p) => [p.on ? 1 : 0, p.flip ? 1 : 0, Math.round(p.v * 100) / 100]), x: state.xray ? 1 : 0, l: [$('light').value, $('light-k').value] };
}
function applyViewState(s) {
  const from = (a) => cad.localToWorld(new THREE.Vector3(...a));
  camera.position.copy(from(s.p)); controls.target.copy(from(s.t)); controls.update();
  state.hidden = new Set(s.h || []); state.planes.forEach((p, i) => { const a = s.s?.[i]; if (a) { p.on = !!a[0]; p.flip = !!a[1]; p.v = a[2]; } });
  if (s.l) { $('light').value = s.l[0]; $('light-k').value = s.l[1]; setLight(); }
  buildSections(); applyVisibility(); setXray(!!s.x);
}
function wireViewer() {
  Object.entries(VIEWS).forEach(([id, v]) => $('views').append(el('option', { value: id, textContent: v[0] })));
  $('views').onchange = () => setView($('views').value);
  $('spin').onclick = () => { controls.autoRotate = !controls.autoRotate; controls.autoRotateSpeed = 2; $('spin').setAttribute('aria-pressed', String(controls.autoRotate)); };
  $('xray').onclick = () => setXray(!state.xray);
  $('light').onchange = $('light-k').oninput = setLight;
  $('show-all').onclick = () => { state.hidden.clear(); state.isolated = null; applyVisibility(); };
  $('tree-filter').oninput = buildTree;
  $('shot').onclick = () => { renderer.render(scene, camera); const a = el('a', { href: renderer.domElement.toDataURL('image/png'), download: `${state.data.title.replace(/[^A-Za-z0-9._-]+/g, '-')}-${state.data.revision}.png` }); a.click(); };
  $('link').onclick = async () => {
    const hash = '#v=' + btoa(JSON.stringify(viewState())).replace(/=+$/, '');
    history.replaceState(null, '', hash);
    try { await navigator.clipboard.writeText(location.href); $('hint').textContent = 'View link copied.'; } catch { $('hint').textContent = 'View link is in the address bar.'; }
  };
  $('full').onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(); };
  $('panel').onclick = () => { const on = document.querySelector('aside').classList.toggle('hidden'); $('panel').setAttribute('aria-pressed', String(!on)); resize(); };
}

// ---- start ----
async function start() {
  state.data = await (await fetch('viewer-data.json', { cache: 'no-store' })).json();
  $('snapshot').textContent = `snapshot ${state.data.snapshot}`;
  document.title = `${state.data.title} - read-only share`;
  const gltf = await new GLTFLoader().loadAsync('model.glb');
  state.root = gltf.scene; scene.add(gltf.scene);
  const meshes = []; gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  if (meshes.length !== state.data.faces.length) console.warn('face count differs from mesh count', meshes.length, state.data.faces.length);
  meshes.forEach((m) => { m.material = new THREE.MeshStandardMaterial({ color: COLORS.base, roughness: 0.55, metalness: 0.15, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); });
  state.faces = meshes;
  const lines = [];
  for (const e of state.data.edges) { const pts = chunk(e.points); for (let i = 0; i + 1 < pts.length; i++) lines.push(pts[i], pts[i + 1]); }
  state.edgeLines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({ color: 0x1b2a38 })); cad.add(state.edgeLines);
  const all = new THREE.Box3(); state.data.edges.forEach((e) => chunk(e.points).forEach((p) => all.expandByPoint(p))); state.bbox = all;
  resize(); fit(); state.center = controls.target.clone();
  buildGroups(); wireViewer(); buildSections(); buildTree(); setLight(); setTool('select'); select(-1);
  const hv = location.hash.match(/#v=([^&]+)/); if (hv) { try { applyViewState(JSON.parse(atob(hv[1]))); } catch { /* a stale or damaged link: show the default view */ } }
  await loadComments();
  window.steveShare = {   // handles for the screenshot test
    faceScreen(i) { const f = state.data.faces[i]; const v = cad.localToWorld(p3(f.center).clone()).project(camera); const r = canvas.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
    pointScreen(p) { const v = cad.localToWorld(p3(p)).project(camera); const r = canvas.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
    state, camera, controls, fit, setView, applyViewState, viewState, isolate, setHidden, setXray, render: () => renderer.render(scene, camera),
  };
  document.body.dataset.ready = '1';
}
addEventListener('resize', resize);
(function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); placeLabels(); })();
start().catch((err) => { $('hint').textContent = `Could not load the model: ${err.message}`; });
