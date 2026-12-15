// Build-reliability helpers for Grok test runs (src/agent-assistant.ts). Pure functions, no I/O, so they are unit-tested directly.
//   lintSource      before a build: feature ids made valid and unique, identical coincident bodies noted (they build as separate solids)
//   buildCheck      after a build: solids, volume, size vs the previous build, features that vanished, extrude sign flips
//   compactMessages keeps the model's context from growing without bound (older tool results and old build code are shortened)
//   shrinkGeometry  keeps one cad_inspect result a sane size
type Json = Record<string, unknown>;

/** Model methods that take a feature id as their first argument (vendor/steve/model.py: every public method that calls _begin/_feature). */
export const FEATURE_METHODS = new Set(["plane", "axis", "sketch", "extrude", "revolve", "fillet", "chamfer", "shell", "box", "cylinder", "hole", "loft", "sweep", "fill",
  "boundary_surface", "thicken", "solidify", "linear_pattern", "circular_pattern", "point_pattern", "mirror", "combine", "split", "boundary_fill", "move", "draft", "sphere",
  "cone", "torus", "wedge", "text", "add", "import_step", "point", "decal"]);
/** Methods that add or remove material: a build that adds one of these and leaves the volume untouched did nothing. */
const SOLID_METHODS = new Set(["extrude", "revolve", "box", "cylinder", "hole", "loft", "sweep", "sphere", "cone", "torus", "wedge", "thicken", "text"]);
const ID_OK = /^[a-z][a-z0-9_]*$/;

export interface Call { method: string; id: string; numeric: boolean; line: number; idStart: number; idEnd: number; args: string }

const lineOf = (code: string, index: number) => { let n = 1; for (let i = 0; i < index; i++) if (code.charCodeAt(i) === 10) n++; return n; };

/** Index of the ")" that closes the "(" at open, skipping strings; -1 when it never closes. */
function closeParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i]!;
    if (c === "#") { while (i < code.length && code[i] !== "\n") i++; continue; }
    if (c === '"' || c === "'") {
      const triple = code.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      i += q.length;
      while (i < code.length && !code.startsWith(q, i)) { if (code[i] === "\\") i++; else if (!triple && code[i] === "\n") break; i++; }
      i += q.length - 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** Every model.<feature method>("id", ...) call in the source (a quoted id, or a bare whole number, which the engine refuses). */
export function scanCalls(code: string): Call[] {
  const out: Call[] = [];
  const re = /\bmodel\s*\.\s*([a-z_]+)\s*\(\s*(?:(["'])([^"'\n]*)\2|(-?\s*\d+(?:\.\d+)?)(?=\s*[,)]))/g;
  for (let m: RegExpExecArray | null; (m = re.exec(code)); ) {
    if (!FEATURE_METHODS.has(m[1]!)) continue;
    const lineStart = code.lastIndexOf("\n", m.index) + 1;
    if (code.slice(lineStart, m.index).includes("#")) continue;             // inside a comment
    const open = code.indexOf("(", m.index + m[0].indexOf("("));
    const end = closeParen(code, open);
    const idStart = m.index + m[0].length - (m[2] ? m[3]!.length + 1 : m[4]!.length), idEnd = m.index + m[0].length - (m[2] ? 1 : 0);
    out.push({ method: m[1]!, id: m[2] ? m[3]! : m[4]!.replace(/\s+/g, ""), numeric: !m[2], line: lineOf(code, m.index), idStart, idEnd,
      args: code.slice(m.index + m[0].length, end < 0 ? code.length : end) });
  }
  return out;
}

/** A valid id (lowercase letters, digits, underscores, starting with a letter) for one the engine would refuse: "hole_-1" -> "hole_neg1", "-3" -> "f_neg3", "Top" -> "top". */
/** A long in-turn edit sometimes loses the closing "result = model.result()" line: put it back when the previous source had it
 *  (or the code builds a Model and assigns no result). Returns the code and whether it was restored. */
export function restoreResultLine(code: string, prevCode: string | null): { code: string; restored: boolean } {
  const has = (c: string) => /^result\s*=/m.test(c);
  if (has(code)) return { code, restored: false };
  const m = /^(\w+)\s*=\s*(?:steve\.)?Model\(/m.exec(code);
  if (!m || !(prevCode ? has(prevCode) : true)) return { code, restored: false };
  return { code: code.replace(/\s*$/, "") + "\nresult = " + m[1] + ".result()\n", restored: true };
}

export function normalizeId(id: string): string {
  let s = id.toLowerCase().replace(/[\u2212\u2013\u2014]/g, "-").replace(/-(?=\d)/g, "neg").replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!s) s = "feature";
  if (!/^[a-z]/.test(s)) s = "f_" + s;
  return s;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordCount = (code: string, id: string) => (code.match(new RegExp("(?<![A-Za-z0-9_-])" + esc(id) + "(?![A-Za-z0-9_-])", "g")) ?? []).length;

export interface Lint { code: string; renamed: { from: string; to: string; line: number; why: string }[]; errors: string[]; notes?: string[] }

export function lintSource(codeIn: string): Lint {
  let code = codeIn;
  const renamed: Lint["renamed"] = [];
  const edits: { start: number; end: number; text: string }[] = [];
  let calls = scanCalls(code);
  const taken = new Set(calls.filter((c) => !c.numeric && ID_OK.test(c.id)).map((c) => c.id));
  const fresh = (base: string) => { let n = 2, t = base; while (taken.has(t)) t = base + "_" + n++; taken.add(t); return t; };
  // 1. ids the engine would refuse (signed numbers, capitals, hyphens, bare numbers): one valid id per bad id.
  const fixed = new Map<string, string>();
  for (const c of calls) {
    if (!c.numeric && ID_OK.test(c.id)) continue;
    const key = c.numeric ? "#" + c.line + ":" + c.id : c.id;
    let to = fixed.get(key);
    if (!to) { to = fresh(normalizeId(c.numeric ? (c.id.startsWith("-") ? "f_neg" + c.id.slice(1) : "f_" + c.id).replace(/\./g, "_") : c.id)); fixed.set(key, to); }
    renamed.push({ from: c.id, to, line: c.line, why: "not a valid feature id (lowercase letters, digits and underscores, starting with a letter)" });
    if (c.numeric) edits.push({ start: c.idStart, end: c.idEnd, text: JSON.stringify(to) });
  }
  const apply = () => { for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end); edits.length = 0; };
  apply();
  for (const [bad, to] of fixed) {            // quoted ids: every mention (the call and later references such as "id.side(...)")
    if (bad.startsWith("#")) continue;
    code = code.replace(new RegExp("(?<![A-Za-z0-9_-])" + esc(bad) + "(?![A-Za-z0-9_-])", "g"), to);
  }
  // 2. the same id used twice: give the later calls their own ids when nothing else refers to the id by name.
  calls = scanCalls(code);
  const byId = new Map<string, Call[]>();
  for (const c of calls) byId.set(c.id, [...(byId.get(c.id) ?? []), c]);
  const errors: string[] = [];
  for (const [id, list] of byId) {
    if (list.length < 2) continue;
    if (wordCount(code, id) === list.length) {
      for (const c of list.slice(1)) { const to = fresh(id); edits.push({ start: c.idStart, end: c.idEnd, text: to }); renamed.push({ from: id, to, line: c.line, why: "the id was used twice" }); }
    } else errors.push("Feature id '" + id + "' is used " + list.length + " times (lines " + list.map((c) => c.line).join(", ") + ") and other lines refer to it by name, so it can't be renamed safely. Give each call its own id and update the references.");
  }
  apply();
  // 3. identical bodies in the same place: the engine keeps them as separate solids of one compound (a body that shares
  //    faces with an earlier one is copied), so they build; they are only reported, never refused.
  const groups = new Map<string, Call[]>();
  for (const c of scanCalls(code)) {
    if (!/\bop\s*=\s*["']new["']/.test(c.args)) continue;
    const key = c.method + "|" + c.args.replace(/\b(?:body|name)\s*=\s*(["'])[^"']*\1/g, "").replace(/\s+/g, "");
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const notes: string[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    notes.push("Features " + list.map((c) => "'" + c.id + "'").join(", ") + " make identical bodies in the same place. They are kept as separate solids (not fused); check the solid count and the total volume in the build result.");
  }
  return { code, renamed, errors, ...(notes.length ? { notes } : {}) };
}

// ---------- after the build ----------
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const solidsOf = (g: Json | null): number | null => (Array.isArray(g?.solids) ? (g!.solids as unknown[]).length : num(g?.solids));
const sizeOf = (g: Json | null): number[] | null => (Array.isArray(g?.size) && (g!.size as unknown[]).length === 3 && (g!.size as unknown[]).every((x) => num(x) !== null) ? (g!.size as number[]) : null);
const idsOf = (g: Json | null): Set<string> => new Set(((g?.features ?? []) as unknown[]).map((f) => (f && typeof f === "object" ? (f as Json).id : null)).filter((x): x is string => typeof x === "string"));
const round = (v: number, n = 4) => Math.round(v * 10 ** n) / 10 ** n;

/** Signed extrude distances by feature id (a literal distance= only). */
function distances(code: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of scanCalls(code)) {
    if (c.method !== "extrude") continue;
    const m = /\bdistance\s*=\s*(-?\s*[\d.]+)/.exec(c.args);
    if (m) out.set(c.id, Number(m[1]!.replace(/\s+/g, "")));
  }
  return out;
}

export interface BuildCheck {
  solids: { before: number | null; after: number | null };
  volume: { before: number | null; after: number | null; change_pct: number | null };
  size: { before: number[] | null; after: number[] | null };
  dropped_features: string[]; extrude_sign_flips: string[]; no_effect: string[]; target_misses: string[];
  warnings: string[];            // everything worth telling the user
  unresolved: string[];          // problems the final reply must not hide (it is told once, then they are added to the reply)
}

/** Targets the user stated in the request: a total volume ("volume 1144.87 mm3") and an overall size ("overall size 21 x 3.7 x 52.3"). */
export interface Targets { volume: number | null; size: number[] | null }
const NUM = "(-?\\d+(?:[.,]\\d+)?)";
export function targetsOf(prompt: string): Targets {
  const p = String(prompt || "");
  const v = new RegExp("\\bvolume\\b[^\\d\\n]{0,40}?" + NUM + "\\s*(?:mm\\s*(?:3|\\^\\s*3|\\u00b3)|cubic\\s+mm|mm3)", "i").exec(p);
  const s = new RegExp("\\b(?:overall\\s+size|bounding\\s+box|overall\\s+dimensions?)\\b[^\\d\\n]{0,20}?" + NUM + "\\s*(?:mm)?\\s*[x\\u00d7]\\s*" + NUM + "\\s*(?:mm)?\\s*[x\\u00d7]\\s*" + NUM, "i").exec(p);
  const n = (t: string | undefined) => Number(String(t).replace(",", "."));
  return { volume: v ? n(v[1]) : null, size: s ? [n(s[1]), n(s[2]), n(s[3])].sort((x, y) => x - y) : null };
}
/** How far the build is from the stated targets; empty when it meets them (volume within 0.01%, sizes within 0.01 mm). */
export function targetMisses(t: Targets, next: Json): string[] {
  const out: string[] = [];
  const v1 = num(next.volume);
  if (t.volume !== null && t.volume > 0 && v1 !== null) {
    const off = ((v1 - t.volume) / t.volume) * 100;
    if (Math.abs(off) > 0.01) out.push("The request states a total volume of " + t.volume + " mm3 but the build is " + round(v1, 4) + " mm3 (" + (off > 0 ? "+" : "") + round(off, 3) + "%). Find the body or feature that is off (a wrong size, depth, or a cut that goes only partway) and fix it, or say plainly that the volume does not match.");
  }
  const sz = sizeOf(next);
  if (t.size && sz && sz.length === 3) {
    const got = [...sz].sort((x, y) => x - y);
    if (got.some((g, i) => Math.abs(g - t.size![i]!) > 0.01)) out.push("The request states an overall size of " + t.size.join(" x ") + " mm but the build is " + got.map((g) => round(g, 4)).join(" x ") + " mm. Fix it, or say plainly that the size does not match.");
  }
  return out;
}

export function buildCheck(prev: Json | null, next: Json, prevCode: string | null, newCode: string, intent: { change: boolean; flip: boolean }, targets?: Targets): BuildCheck {
  const v0 = num(prev?.volume), v1 = num(next.volume), s0 = solidsOf(prev), s1 = solidsOf(next);
  const warnings: string[] = [], unresolved: string[] = [];
  const pct = v0 !== null && v1 !== null && v0 !== 0 ? round(((v1 - v0) / Math.abs(v0)) * 100, 4) : null;
  if (next.empty === true || next.valid === false) { const w = "The build is " + (next.empty === true ? "empty" : "not a valid solid") + "."; warnings.push(w); unresolved.push(w); }
  if (s0 !== null && s1 !== null && s0 !== s1) warnings.push("The solid count changed from " + s0 + " to " + s1 + ".");
  // Features present in the previous build that are gone now (model 76: a build that succeeded but rewrote the source without two earlier holes).
  const prevIds = new Set<string>([...idsOf(prev), ...(prevCode ? scanCalls(prevCode).map((c) => c.id) : [])]);
  const nowIds = new Set<string>([...idsOf(next), ...scanCalls(newCode).map((c) => c.id)]);
  const dropped = [...prevIds].filter((id) => !nowIds.has(id));
  if (dropped.length) {
    const w = "Feature(s) from the previous build are gone: " + dropped.slice(0, 12).join(", ") + (dropped.length > 12 ? " ..." : "") + (intent.change ? " (expected only if the user asked to remove or replace them)." : ". The request did not ask for that: restore them and add only the new feature.");
    warnings.push(w); if (!intent.change) unresolved.push(w);
  }
  // An extrude whose distance changed sign (it now grows the other way).
  const flips: string[] = [];
  if (prevCode) { const d0 = distances(prevCode), d1 = distances(newCode); for (const [id, a] of d0) { const b = d1.get(id); if (b !== undefined && a !== 0 && b !== 0 && Math.sign(a) !== Math.sign(b)) flips.push(id); } }
  if (flips.length) {
    const w = "Extrude " + flips.join(", ") + " changed direction (the distance changed sign). Check it is what the user asked for: the extrude's own direction is the sketch plane's normal, and a negative distance reverses it.";
    warnings.push(w); if (!intent.flip) unresolved.push(w);
  }
  // A feature that adds or removes material was added and the volume did not move at all: it changed nothing.
  const added = scanCalls(newCode).filter((c) => !prevIds.has(c.id) && SOLID_METHODS.has(c.method) && !/\bsuppressed\s*=\s*True/.test(c.args)).map((c) => c.id);
  const noEffect = v0 !== null && v1 !== null && added.length && Math.abs(v1 - v0) <= Math.max(1e-6, Math.abs(v0) * 1e-9) ? added : [];
  if (noEffect.length) { const w = "Feature(s) " + noEffect.join(", ") + " were added but the volume did not change, so they did nothing (a cut on the wrong side or in empty space, a join inside the body)."; warnings.push(w); unresolved.push(w); }
  const misses = targets ? targetMisses(targets, next) : [];
  for (const w of misses) { warnings.push(w); unresolved.push(w); }
  return { solids: { before: s0, after: s1 }, volume: { before: v0, after: v1, change_pct: pct }, size: { before: sizeOf(prev), after: sizeOf(next) },
    dropped_features: dropped, extrude_sign_flips: flips, no_effect: noEffect, target_misses: misses, warnings, unresolved };
}

// ---------- context control ----------
/** Shortens older tool results and old build code in place. Messages from the last keepRecent on, and the system message, are left as they are. */
export function compactMessages(messages: Json[], keepRecent: number, oldMax: number): number {
  const names = new Map<string, string>();
  for (const m of messages) for (const c of ((m.tool_calls ?? []) as { id: string; function: { name: string } }[])) names.set(c.id, c.function.name);
  const cutoff = Math.max(1, messages.length - keepRecent);
  let saved = 0;
  for (let i = 1; i < cutoff; i++) {
    const m = messages[i]!;
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > oldMax) {
      const name = names.get(String(m.tool_call_id)) ?? "tool";
      const stub = name === "cad_read" ? "(older cad_read result removed: call cad_read again for the current source)"
        : name === "cad_inspect" ? m.content.slice(0, Math.min(oldMax, 400)) + "…(older cad_inspect result shortened: call cad_inspect again for the current geometry)"
        : m.content.slice(0, oldMax) + "…(older result shortened)";
      saved += m.content.length - stub.length; m.content = stub;
    } else if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls as { function: { name: string; arguments: string } }[]) {
        if (c.function.arguments.length > 600) {
          let keep: Json = {};
          try { const a = JSON.parse(c.function.arguments) as Json; if (typeof a.message === "string") keep = { message: a.message }; } catch { /* keep nothing */ }
          const stub = JSON.stringify({ ...keep, code: "(older build code removed to save context; cad_read shows the current source)" });
          saved += c.function.arguments.length - stub.length; c.function.arguments = stub;
        }
      }
    }
  }
  return saved;
}

/** One cad_inspect / geometry result that fits: summary fields stay, the face and edge lists are cut to what fits, with the totals. */
export function shrinkGeometry(body: Json, maxChars: number): Json {
  if (JSON.stringify(body).length <= maxChars) return body;
  const out: Json = { ...body };
  for (const k of ["faces", "edges"] as const) {
    const list = body[k];
    if (!Array.isArray(list)) continue;
    out[k + "_total"] = list.length;
    out[k] = list.slice(0, 40);
  }
  out.note = "Long result shortened: faces and edges cut to the first 40 each (see faces_total, edges_total). Use cad_inspect with entity for one face or edge.";
  let s = JSON.stringify(out);
  for (let n = 20; s.length > maxChars && n >= 0; n -= 10) { if (Array.isArray(out.faces)) out.faces = (out.faces as unknown[]).slice(0, n); if (Array.isArray(out.edges)) out.edges = (out.edges as unknown[]).slice(0, n); s = JSON.stringify(out); }
  return out;
}
