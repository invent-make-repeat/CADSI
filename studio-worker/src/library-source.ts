// Reads a CAD SI document's Python source as text, without running it (no CAD server, no build): which components it
// declares, which joints and couplings, and which names it imports from `links`. Everything here is a best-effort reading of
// the source as written (a call whose name is not a plain string literal is reported with name null and the text it used),
// and the API says so wherever it returns one of these. Pure functions, unit-tested in test/library_docs_test.mjs.

/** The text with comments blanked, and a mask of which characters sit inside a string literal. */
export function scan(code: string): { clean: string; inString: boolean[] } {
  const n = code.length, out = code.split(""), mask = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; ) {
    const c = code[i]!;
    if (c === "#") { while (i < n && code[i] !== "\n") { out[i] = " "; i++; } continue; }
    if (c === "'" || c === '"') {
      const triple = code.startsWith(c.repeat(3), i);
      const quote = triple ? c.repeat(3) : c;
      let j = i + quote.length;
      for (; j < n; j++) {
        if (code[j] === "\\") { j++; continue; }
        if (code.startsWith(quote, j)) { j += quote.length; break; }
        if (!triple && code[j] === "\n") break;
      }
      for (let k = i; k < Math.min(j, n); k++) mask[k] = true;
      i = j; continue;
    }
    i++;
  }
  return { clean: out.join(""), inString: mask };
}

/** The top-level arguments of the call whose "(" is at `open` (raw text, trimmed), or null if it never closes. */
function callArgs(text: string, mask: boolean[], open: number): string[] | null {
  const args: string[] = [];
  let depth = 0, start = open + 1;
  for (let i = open; i < text.length; i++) {
    if (mask[i]) continue;
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) { const last = text.slice(start, i).trim(); if (last || args.length) args.push(last); return args; }
    } else if (c === "," && depth === 1) { args.push(text.slice(start, i).trim()); start = i + 1; }
  }
  return null;
}

/** The value of a plain Python string literal argument, else null. */
function literal(arg: string | undefined): string | null {
  if (arg === undefined) return null;
  const m = /^[rRbBuU]?("""|'''|"|')([\s\S]*)\1$/.exec(arg.trim());
  if (!m) return null;
  const body = m[2]!;
  if (m[1]!.length === 1 && new RegExp(`(^|[^\\\\])${m[1]}`).test(body)) return null;   // "a" + "b" is not one literal
  return body.replace(/\\(["'\\])/g, "$1").replace(/\\n/g, "\n");
}

const kwarg = (args: string[], key: string): string | undefined => {
  for (const a of args) { const m = new RegExp(`^${key}\\s*=\\s*([\\s\\S]*)$`).exec(a); if (m) return m[1]!.trim(); }
  return undefined;
};
const positional = (args: string[]) => args.filter((a) => !/^[A-Za-z_]\w*\s*=(?!=)/.test(a));

export interface SourceFile { file: string; code: string }
const sources = (code: string, files: Record<string, string> | undefined): SourceFile[] =>
  [{ file: "main", code }, ...Object.entries(files ?? {}).filter(([f]) => f.endsWith(".py")).map(([file, text]) => ({ file, code: text }))];

export interface ComponentInfo { id: string; name: string | null; file: string }
/** Components declared as `x = Component("id", name="Name")`, in source order. */
export function componentsOf(code: string, files?: Record<string, string>): ComponentInfo[] {
  const out: ComponentInfo[] = [];
  for (const s of sources(code, files)) {
    const { clean, inString } = scan(s.code);
    for (const m of clean.matchAll(/(?<![\w.])Component\s*\(/g)) {
      if (inString[m.index!]) continue;
      const args = callArgs(clean, inString, m.index! + m[0].length - 1);
      const id = literal(positional(args ?? [])[0] ?? kwarg(args ?? [], "id"));
      if (!id) continue;
      out.push({ id, name: literal(kwarg(args ?? [], "name")), file: s.file });
    }
  }
  return out;
}

export interface JointInfo { name: string | null; type: string; parent: string | null; child: string | null; axis: string | null; limits: string | null; file: string; name_expr?: string }
export interface CouplingInfo { name: string | null; gears: string | null; limits: string | null; file: string; name_expr?: string }
/** Joints (`design.revolute("hinge", a, b, axis, limits=...)`, rigid, slider, cylindrical) and couplings (`design.couple`). */
export function jointsOf(code: string, files?: Record<string, string>): { joints: JointInfo[]; couplings: CouplingInfo[] } {
  const joints: JointInfo[] = [], couplings: CouplingInfo[] = [];
  for (const s of sources(code, files)) {
    const { clean, inString } = scan(s.code);
    for (const m of clean.matchAll(/(?<![\w])([A-Za-z_]\w*)\.(rigid|revolute|slider|cylindrical|couple)\s*\(/g)) {
      if (inString[m.index!]) continue;
      const args = callArgs(clean, inString, m.index! + m[0].length - 1);
      if (!args) continue;
      const pos = positional(args);
      const name = literal(pos[0] ?? kwarg(args, "name"));
      const nameExpr = name === null && (pos[0] ?? kwarg(args, "name")) ? { name_expr: (pos[0] ?? kwarg(args, "name"))!.slice(0, 120) } : {};
      if (m[2] === "couple") {
        couplings.push({ name, gears: (pos[1] ?? kwarg(args, "gears") ?? null)?.slice(0, 400) ?? null, limits: kwarg(args, "limits") ?? pos[2] ?? null, file: s.file, ...nameExpr });
      } else {
        joints.push({
          name, type: m[2]!, parent: pos[1] ?? kwarg(args, "parent") ?? null, child: pos[2] ?? kwarg(args, "child") ?? null,
          axis: m[2] === "rigid" ? null : pos[3] ?? kwarg(args, "axis") ?? null, limits: kwarg(args, "limits") ?? (m[2] === "rigid" ? null : pos[4] ?? null), file: s.file, ...nameExpr,
        });
      }
    }
  }
  return { joints, couplings };
}

export interface LinkImport { name: string; files: string[] }
/** Names a document imports from `links` (`from links import a, b as c`, or `links.a` after `import links`). `*` is reported as "*". */
export function linkImports(code: string, files?: Record<string, string>): LinkImport[] {
  const found = new Map<string, Set<string>>();
  const add = (name: string, file: string) => { if (!found.has(name)) found.set(name, new Set()); found.get(name)!.add(file); };
  for (const s of sources(code, files)) {
    const { clean, inString } = scan(s.code);
    for (const m of clean.matchAll(/^[ \t]*from[ \t]+links[ \t]+import[ \t]+(\([^)]*\)|(?:[^\n\\]|\\\n)*)/gm)) {
      if (inString[m.index!]) continue;
      for (const part of m[1]!.replace(/[()\\\n]/g, " ").split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0]!.trim();
        if (name) add(name, s.file);
      }
    }
    if (/^[ \t]*import[ \t]+links\b/m.test(clean)) {
      for (const m of clean.matchAll(/(?<![\w.])links\.([A-Za-z_]\w*)/g)) if (!inString[m.index!]) add(m[1]!, s.file);
    }
  }
  return [...found].map(([name, f]) => ({ name, files: [...f] }));
}
