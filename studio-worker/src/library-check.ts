// Agent Design/Part source (STE-47, loosened in STE-53): the hosted CAD SI engine decides what is accepted. The source is
// read as text only here: it is never run, imported or evaluated by the Worker. The hosted CAD build (library-docs.ts
// buildCheck) is the compatibility check: whatever it builds is accepted, with no tighter syntax subset in the Worker.
//
// Refused before the build (nothing is created; every problem listed at once):
//   files   only the file layout the engine itself writes and imports (vendor/upstream_runtime.py _prepare): .py files at
//           lowercase paths up to 3 folders deep (tools/x.py, components/lid.py, params.py; not model.py or steve.py)
//           and lowercase .csv tables beside main.py. A Part or a Design may have them, as in the engine.
//   kind    a document's kind can't change (a Design is a main.py that imports Design from steve; otherwise a Part).
//   links   `from links import *` can't be pinned; every link name must resolve (library-docs.ts).
// After a failed build: buildProblems() turns the engine's message into problems with file, line, code, what and why,
// plus everything a reading of the text can show the engine lacks (modules it doesn't have, members steve doesn't have).
// Those explain a refusal; they never refuse a source the engine builds.
import { scan } from "./library-source";
import { ENGINE_MODULES } from "./engine-modules";
import { COMPONENT_MEMBERS, DESIGN_MEMBERS, MODEL_MEMBERS } from "./steve-api";

export interface Problem { file: string; line: number; code: string; what: string; why: string }
export interface LinkUse { name: string; file: string; line: number; code: string }
export interface Checked { kind: "part" | "design" | null; problems: Problem[]; links: LinkUse[] }

const MEMBERS: Record<string, ReadonlySet<string>> = { Design: DESIGN_MEMBERS, Component: COMPONENT_MEMBERS, Model: MODEL_MEMBERS };
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The engine's own file rule (upstream_runtime._prepare). */
export const ENGINE_PY_FILE = /^(?:[a-z][a-z0-9_]{0,63}\/){0,3}[a-z][a-z0-9_]{0,63}\.py$/;
export const ENGINE_TABLE_FILE = /^[a-z][a-z0-9_]{0,63}\.csv$/;
export const engineFile = (f: string) => (ENGINE_PY_FILE.test(f) && f !== "model.py" && f !== "steve.py" && f !== "main.py") || ENGINE_TABLE_FILE.test(f);

interface Src { file: string; text: string; clean: string; mask: boolean[]; lines: string[] }
const srcOf = (file: string, text: string): Src => { const { clean, inString } = scan(text); return { file, text, clean, mask: inString, lines: text.split("\n") }; };
const lineAt = (src: Src, index: number) => { const line = src.text.slice(0, index).split("\n").length; return { line, code: (src.lines[line - 1] ?? "").trim().slice(0, 200) }; };
const sources = (code: string, files: Record<string, string>) => [srcOf("main.py", code), ...Object.entries(files).filter(([f]) => f.endsWith(".py")).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, t]) => srcOf(f, t))];
const IMPORT = /(?:^|;)[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|(?:[^\n;\\]|\\\n)*)|import[ \t]+((?:[^\n;\\]|\\\n)*))/gm;

interface Imp { src: Src; index: number; module: string | null; names: { name: string; alias: string }[] }
function importsOf(src: Src): Imp[] {
  const out: Imp[] = [];
  for (const m of src.clean.matchAll(IMPORT)) {
    const index = m.index! + m[0].search(/\S/);
    if (src.mask[index]) continue;
    const names = (m[2] ?? m[3] ?? "").replace(/[()\\\n]/g, " ").split(",").map((p) => p.trim()).filter(Boolean)
      .map((p) => { const [name, alias] = p.split(/\s+as\s+/); return { name: name!.trim(), alias: (alias ?? name!).trim() }; });
    out.push({ src, index, module: m[1] ?? null, names });
  }
  return out;
}

/** What is checked before the build (see the top of this file). */
export function checkAgentSource(code: string, files: Record<string, string>, wantKind?: string): Checked {
  const problems: Problem[] = [], links: LinkUse[] = [];
  const whole = (file: string, what: string, why: string) => problems.push({ file, line: 0, code: "", what, why });
  for (const file of Object.keys(files).sort()) {
    if (!engineFile(file)) whole(file, "file the engine doesn't read", "The hosted CAD SI engine takes main.py plus .py files at lowercase paths up to 3 folders deep (for example params.py, components/lid.py, tools/rail.py; not model.py or steve.py) and lowercase .csv tables beside main.py. Rename or remove this file.");
  }
  const srcs = sources(code, files);
  let mainDesign = false;
  for (const src of srcs) {
    for (const imp of importsOf(src)) {
      if (imp.module === "steve" && src.file === "main.py" && imp.names.some((n) => n.name === "Design")) mainDesign = true;
      if (src.file === "main.py" && imp.module === null && /(?<![\w.])steve\.Design\s*\(/.test(src.clean)) mainDesign = true;
      if (imp.module === "links") {
        for (const p of imp.names) {
          const at = lineAt(src, imp.index);
          if (p.name === "*") problems.push({ file: src.file, ...at, what: "from links import *", why: "A wildcard can't be pinned to documents: import each link by its alias." });
          else if (IDENT.test(p.name)) links.push({ name: p.name, file: src.file, ...at });
        }
      } else if (imp.module === null && imp.names.some((p) => p.name === "links")) {
        for (const u of src.clean.matchAll(/(?<![\w.])links\.([A-Za-z_]\w*)/g)) if (!src.mask[u.index!]) links.push({ name: u[1]!, file: src.file, ...lineAt(src, u.index!) });
      }
    }
  }
  const read: "part" | "design" = mainDesign ? "design" : "part";
  const kind = (wantKind === "part" || wantKind === "design") ? wantKind : read;
  if (wantKind && (wantKind === "part" || wantKind === "design") && mainDesign && wantKind === "part") {
    whole("main.py", "a Design", "This source creates a Design (it imports Design from steve), but the document is a Part; a document's kind can't change.");
  }
  return { kind, problems, links };
}

/** What a reading of the text shows the hosted engine lacks: imports of modules it doesn't have, steve members that don't exist. */
export function engineDiagnostics(code: string, files: Record<string, string>): Problem[] {
  const out: Problem[] = [];
  const srcs = sources(code, files);
  const local = new Set<string>(["links", "steve", ...Object.keys(files).map((f) => f.split("/")[0]!.replace(/\.py$/, ""))]);
  for (const src of srcs) {
    const ctor = new Map<string, string>();
    for (const imp of importsOf(src)) {
      const mods = imp.module !== null ? [imp.module] : imp.names.map((n) => n.name);
      for (const mod of mods) {
        if (mod.startsWith(".")) continue;
        const top = mod.split(".")[0]!;
        if (top && !local.has(top) && !ENGINE_MODULES.has(top)) out.push({ file: src.file, ...lineAt(src, imp.index), what: `import ${mod}`, why: `The hosted CAD SI engine has no module named ${top}.` });
      }
      if (imp.module === "steve") for (const n of imp.names) if (MEMBERS[n.name]) ctor.set(n.alias, n.name);
    }
    const typed = new Map<string, string>();
    for (const m of src.clean.matchAll(/(?<![\w.])([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\(/g)) {
      const cls = ctor.get(m[2]!);
      if (cls && !src.mask[m.index!]) typed.set(m[1]!, cls);
    }
    for (const [variable, cls] of typed) {
      for (const m of src.clean.matchAll(new RegExp(`(?<![\\w.])${variable}\\.([A-Za-z_]\\w*)`, "g"))) {
        if (src.mask[m.index!] || MEMBERS[cls]!.has(m[1]!) || m[1]!.startsWith("_")) continue;
        out.push({ file: src.file, ...lineAt(src, m.index!), what: `${variable}.${m[1]}`, why: `${m[1]} is not a member of steve's ${cls} in the hosted CAD SI engine.` });
      }
    }
  }
  return out;
}

const SKETCH_CALLS = /(?<![\w])([A-Za-z_]\w*)\.(fix|coincident|horizontal|vertical|parallel|perpendicular|tangent|equal|length|distance|horizontal_distance|vertical_distance|angle|radius|diameter|midpoint|point_on|symmetric|concentric|collinear|constraint|dimension)\s*\(/g;

/**
 * Every problem the engine's refusal points at, with file, line, the code, what it is and why the engine doesn't accept
 * it, plus engineDiagnostics(). `error` is the hosted build's own message (it names no line for most errors, so the
 * places in the source it names are found by reading the text).
 */
export function buildProblems(error: string, code: string, files: Record<string, string>): Problem[] {
  const srcs = sources(code, files);
  const out: Problem[] = [];
  const seen = new Set<string>();
  const add = (p: Problem) => { const k = `${p.file}:${p.line}:${p.what}`; if (!seen.has(k)) { seen.add(k); out.push(p); } };
  const why = `The hosted CAD SI engine stopped with: ${error.trim().slice(0, 600)}`;
  const fileName = (f: string) => (f === "model.py" || f.endsWith("/model.py") ? "main.py" : srcs.find((s) => f === s.file || f.endsWith("/" + s.file))?.file ?? f);
  const occurrences = (re: RegExp, what: (m: RegExpMatchArray) => string) => {
    for (const src of srcs) for (const m of src.clean.matchAll(re)) if (!src.mask[m.index!]) add({ file: src.file, ...lineAt(src, m.index!), what: what(m), why });
  };
  // Traceback frames and SyntaxError locations: "File \"/work/model.py\", line 3" or "(model.py, line 2)".
  for (const m of error.matchAll(/File "([^"]+)", line (\d+)|\(([^(),]+\.py), line (\d+)\)/g)) {
    const file = fileName(m[1] ?? m[3]!), line = Number(m[2] ?? m[4]);
    const src = srcs.find((s) => s.file === file);
    if (!src) continue;
    add({ file, line, code: (src.lines[line - 1] ?? "").trim().slice(0, 200), what: /\(([^(),]+\.py), line/.test(m[0]) ? "syntax error" : "build stopped here", why });
  }
  let x: RegExpMatchArray | null;
  if ((x = /name '([A-Za-z_]\w*)' is not defined/.exec(error))) occurrences(new RegExp(`(?<![\\w.])${x[1]}(?![\\w])`, "g"), () => `${x![1]} (not defined)`);
  if ((x = /has no attribute '([A-Za-z_]\w*)'/.exec(error))) occurrences(new RegExp(`\\.${x[1]}(?![\\w])`, "g"), () => `.${x![1]} (no such attribute)`);
  if ((x = /No module named '([\w.]+)'/.exec(error))) { const mod = x[1]!; occurrences(new RegExp(`^[ \\t]*(?:from[ \\t]+${mod.replace(/\./g, "\\.")}[\\w.]*[ \\t]+import|import[ \\t]+[^\\n]*(?<![\\w.])${mod.replace(/\./g, "\\.")}(?![\\w]))`, "gm"), () => `import ${mod}`); }
  if ((x = /cannot import name '([A-Za-z_]\w*)'/.exec(error))) occurrences(new RegExp(`^[ \\t]*from[ \\t]+[\\w.]+[ \\t]+import[^\\n]*(?<![\\w.])${x[1]}(?![\\w])`, "gm"), () => `import ${x![1]}`);
  // Sketches the engine could not solve: the sketch, then each constraint written in it.
  const sketchNames = new Set<string>();
  for (const m of error.matchAll(/Sketch '([^']+)'|Sketch ([A-Za-z_][\w.-]*) has an error|Sketch ([A-Za-z_][\w.-]*): /g)) sketchNames.add((m[1] ?? m[2] ?? m[3]!).toLowerCase());
  const conflicting = /Conflicting constraints: ([^.]+)\./.exec(error)?.[1];
  if (sketchNames.size) {
    for (const src of srcs) {
      for (const m of src.clean.matchAll(/^([ \t]*)(?:with[ \t]+)?[^\n]*\.sketch\s*\(\s*(?:[^\n]*?)$/gm)) {
        const line = m[0];
        const named = [...line.matchAll(/["']([^"']+)["']/g)].map((q) => q[1]!.toLowerCase());
        if (!named.some((n) => sketchNames.has(n))) continue;
        add({ file: src.file, ...lineAt(src, m.index! + m[1]!.length), what: "sketch the engine could not solve", why });
        const as = /\bas[ \t]+([A-Za-z_]\w*)\s*:/.exec(line)?.[1];
        if (!as) continue;
        const start = m.index! + m[0].length, indent = m[1]!.length;
        let end = src.clean.length;
        for (const l of src.clean.slice(start).matchAll(/\n([ \t]*)\S/g)) { if (l[1]!.length <= indent) { end = start + l.index!; break; } }
        for (const c of src.clean.slice(start, end).matchAll(SKETCH_CALLS)) {
          if (c[1] !== as || src.mask[start + c.index!]) continue;
          add({ file: src.file, ...lineAt(src, start + c.index!), what: `constraint ${c[2]}(...) in that sketch`, why: `${conflicting ? `The engine named conflicting constraints ${conflicting.trim()}; ` : ""}a constraint in this sketch keeps it from solving. ${why}` });
        }
      }
    }
  }
  for (const d of engineDiagnostics(code, files)) add(d);
  if (!out.length) out.push({ file: "main.py", line: 0, code: "", what: "build error", why });
  return out;
}
