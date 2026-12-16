/**
 * Scanner helpers shared by the slop/a11y lint rules. Everything here is
 * line-oriented and regex based on purpose: no parser, no dependency.
 *
 * Three views of one file, all with the same length and line structure:
 *   code       comments replaced by spaces (strings intact)      — text rules
 *   structure  comments and string contents replaced by spaces   — braces, tags
 *   text       the file as is                                   — snippets
 */
import fs from "node:fs";
import path from "node:path";

const QUOTES = new Set(["'", '"', "`"]);
// In markup, `'` only opens a string after one of these (so "Don't" in JSX text is not a string).
const BEFORE_STRING = /[\s([{:=?,&|;!+\-*%<>~^]/;

/**
 * Replaces comments (and with `strings: true` string contents) with spaces; newlines are kept.
 * `markup` applies the JSX/HTML apostrophe rule to the code view as well.
 */
export function mask(text, { strings = false, markup = false } = {}) {
  const out = text.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let state = "code";
  let quote = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === "code") {
      const opensString =
        QUOTES.has(ch) && (ch !== "'" || !(strings || markup) || i === 0 || BEFORE_STRING.test(text[i - 1]) || text[i - 1] === "\n");
      if (ch === "/" && next === "/" && text[i - 1] !== ":") {
        state = "line";
        blank(i, i + 2);
        i += 2;
      } else if (ch === "/" && next === "*") {
        state = "block";
        blank(i, i + 2);
        i += 2;
      } else if (ch === "<" && text.startsWith("<!--", i)) {
        state = "html";
        blank(i, i + 4);
        i += 4;
      } else if (opensString) {
        state = "string";
        quote = ch;
        i += 1;
      } else i += 1;
    } else if (state === "line") {
      if (ch === "\n") state = "code";
      else blank(i, i + 1);
      i += 1;
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        blank(i, i + 2);
        state = "code";
        i += 2;
      } else {
        blank(i, i + 1);
        i += 1;
      }
    } else if (state === "html") {
      if (text.startsWith("-->", i)) {
        blank(i, i + 3);
        state = "code";
        i += 3;
      } else {
        blank(i, i + 1);
        i += 1;
      }
    } else if (ch === "\\") {
      if (strings) blank(i, i + 2);
      i += 2;
    } else if (ch === quote) {
      state = "code";
      i += 1;
    } else {
      if (strings) blank(i, i + 1);
      i += 1;
    }
  }
  return out.join("");
}

/** The three views of a source file (see the module comment). `kind` is "css" or "markup". */
export function views(text, kind) {
  const markup = kind !== "css";
  return { text, code: mask(text, { markup }), structure: mask(text, { strings: true, markup }) };
}

/** 1-based line numbers of every index: `lineStarts` + a binary search. */
export function lineIndexer(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/**
 * Brace blocks of `structure` (CSS rules, but also JS object literals and
 * function bodies in .tsx files), innermost first:
 *   { selector, parents: [selectors], decls, declStart, open, close }
 * `decls` is the block's own declaration text taken from `code` (nested blocks excluded).
 */
export function braceBlocks(structure, code) {
  const out = [];
  const stack = [];
  for (let i = 0; i < structure.length; i++) {
    const ch = structure[i];
    if (ch === "{") {
      let start = i - 1;
      while (start >= 0 && !"}{;".includes(structure[start])) start--;
      const block = { selector: code.slice(start + 1, i).trim(), open: i, close: -1, firstNested: -1 };
      stack.push(block);
      continue;
    }
    if (ch !== "}" || stack.length === 0) continue;
    const block = stack.pop();
    block.close = i;
    const parent = stack[stack.length - 1];
    if (parent && parent.firstNested === -1) parent.firstNested = block.open;
    block.parents = stack.map((b) => b.selector);
    out.push(block);
  }
  for (const block of out) {
    block.declStart = block.open + 1;
    block.declEnd = block.firstNested === -1 ? block.close : block.firstNested;
    block.decls = code.slice(block.declStart, block.declEnd);
  }
  return out;
}

const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
/** `background-clip` -> `background-clip|backgroundClip|WebkitBackgroundClip|…|-webkit-background-clip` */
export function cssNames(...names) {
  const set = new Set();
  for (const name of names) {
    const c = camel(name);
    set.add(name);
    set.add(c);
    set.add(`-webkit-${name}`);
    set.add(`Webkit${c[0].toUpperCase()}${c.slice(1)}`);
    set.add(`webkit${c[0].toUpperCase()}${c.slice(1)}`);
  }
  return [...set].join("|");
}

const STRING = `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`[^\`]*\``;
const unquote = (value) => value.trim().replace(/^(["'`])([\s\S]*)\1$/, "$2");

/**
 * Declarations of the block text whose property is one of `names` (any casing):
 * [{ name, value, index }]. `value` keeps its text (quotes removed); `index` points at the property.
 * `multiline: true` lets a value run over several lines (`transition:\n  transform 200ms`).
 */
const DECL_RES = new Map();
/** The declaration regex of a property list (compiled once per list: findDecls runs hundreds of thousands of times over a large project). */
const declRegex = (names, multiline) => {
  const key = `${multiline}\n${names.join(",")}`;
  let re = DECL_RES.get(key);
  if (!re) DECL_RES.set(key, (re = new RegExp(`(^|[\\s;,{])(${cssNames(...names)})\\s*:\\s*(${STRING}|[^;{}${multiline ? "" : "\\n"}]+)`, "gi")));
  return re;
};

export function findDecls(decls, names, { multiline = false } = {}) {
  const re = declRegex(names, multiline);
  const out = [];
  for (const m of decls.matchAll(re)) out.push({ name: m[2].replace(/(?<!^)[A-Z]/g, "-$&").toLowerCase(), value: unquote(m[3]), index: m.index + m[1].length });
  return out;
}

/** `box-shadow: 0 0 10px red, 0 1px 2px rgba(0,0,0,.2)` -> ["0 0 10px red", "0 1px 2px rgba(0,0,0,.2)"] (top-level commas). */
export function splitLayers(value) {
  const layers = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      layers.push(current);
      current = "";
    } else current += ch;
  }
  layers.push(current);
  return layers.map((layer) => layer.trim()).filter(Boolean);
}

const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em|vw|vh|%)?$/;
/** First lengths of a shadow layer: `0 0 10px red` -> [0, 0, 10] (missing = 0). */
export function shadowLengths(layer) {
  const lengths = [];
  for (const token of layer.split(/\s+/)) {
    const m = LENGTH.exec(token);
    if (m) lengths.push(Number(m[1]));
    else if (lengths.length > 0) break; // first non-length token ends the lengths
  }
  while (lengths.length < 3) lengths.push(0);
  return lengths.slice(0, 3);
}

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// --- colours -------------------------------------------------------------------

const HEX_SOURCE = /(?<![\w&#-])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])/;
const RGB_SOURCE = /\brgba?\(\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*(?:[,/]\s*([\d.]+%?))?\s*\)/;
const HSL_SOURCE = /\bhsla?\(\s*([\d.]+)(?:deg|rad|grad|turn)?\s*[, ]\s*([\d.]+)%?\s*[, ]\s*([\d.]+%?)\s*(?:[,/]\s*([\d.]+%?))?\s*\)/;

const pct = (v, max = 255) => {
  const n = Number(v);
  return v.endsWith("%") ? Math.round((n / 100) * max) : Math.round(n);
};

/** `#abc`, `#aabbcc`, `#aabbccdd`, `rgb()/rgba()`, `hsl()/hsla()` -> { key, alpha } or null. `key` is the colour without alpha. */
export function parseColor(literal) {
  const text = literal.trim().toLowerCase();
  let m = /^#([0-9a-f]+)$/.exec(text);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1;
    return { key: `#${hex.slice(0, 6)}`, alpha };
  }
  m = RGB_SOURCE.exec(text) ?? HSL_SOURCE.exec(text);
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  const fn = text.startsWith("hsl") ? "hsl" : "rgb";
  const max = fn === "hsl" ? [360, 100, 100] : [255, 255, 255];
  const channels = [1, 2, 3].map((n) => (m[n].endsWith("%") ? Math.round((Number(m[n].slice(0, -1)) / 100) * max[n - 1]) : Math.round(Number(m[n]))));
  return { key: `${fn}(${channels.join(",")})`, alpha };
}

/** Colour literals of `text` with their offsets: [{ literal, index, color }]. */
export function findColors(text) {
  const found = [];
  for (const source of [HEX_SOURCE, RGB_SOURCE, HSL_SOURCE]) {
    for (const m of text.matchAll(new RegExp(source, "g"))) found.push({ literal: m[0], index: m.index, color: parseColor(m[0]) });
  }
  return found.sort((a, b) => a.index - b.index);
}

/** Hue in degrees (0..360) and HSL saturation/lightness in percent of a colour key (hex, rgb(), hsl()). */
export function hueOf(key) {
  const hsl = /^hsl\((\d+),(\d+),(\d+)\)$/.exec(key);
  if (hsl) return { h: Number(hsl[1]), s: Number(hsl[2]), l: Number(hsl[3]) };
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(key);
  const m = hex ?? /^rgb\((\d+),(\d+),(\d+)\)$/.exec(key);
  if (!m) return null;
  const [r, g, b] = hex ? [1, 2, 3].map((n) => Number.parseInt(m[n], 16) / 255) : [1, 2, 3].map((n) => Number(m[n]) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: l * 100 };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: s * 100, l: l * 100 };
}

// --- tags ----------------------------------------------------------------------

/**
 * Index of the `>` closing the tag opened at `start` (quotes and `{}` respected), or -1 when the tag never closes.
 * `escapes: false` (HTML, Vue and Svelte templates): a backslash does not escape a quote, so `data-path="C:\"` is a closed value.
 */
export function tagEnd(structure, start, { escapes = true } = {}) {
  let quote = "";
  let depth = 0;
  for (let i = start; i < structure.length; i++) {
    const ch = structure[i];
    if (quote) {
      if (escapes && ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth <= 0) return i;
  }
  return -1;
}

/**
 * Opening tags `<name …>` in the file: [{ name, attrs, start, end, line, selfClosing }]
 * (`attrs` is taken from `code`, so attribute values are intact; `end` is the closing `>`).
 */
export function findTags(structure, code, tagName, lineOf) {
  const out = [];
  const re = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
  for (const m of structure.matchAll(re)) {
    const start = m.index + m[0].length;
    const end = tagEnd(structure, start);
    if (end === -1) continue;
    const attrs = code.slice(start, end);
    out.push({ name: structure.slice(m.index + 1, start), attrs, start: m.index, end, line: lineOf(m.index), selfClosing: /\/\s*$/.test(attrs) });
  }
  return out;
}

// --- React.createElement calls -----------------------------------------------------------------

/** `createElement(` and `React.createElement(` (any receiver but a DOM `document`/`ownerDocument`). */
const CREATE_ELEMENT = /(?<![\w$])(?:([\w$]+)\s*\.\s*)?createElement\s*\(/g;
const DOM_RECEIVER = /^(?:document|ownerDocument|doc)$/;
const CLOSERS = { "(": ")", "[": "]", "{": "}" };

/**
 * Top-level comma-separated parts of structure[from, to): [[start, end)] (strings and comments are blank in
 * `structure`, so a comma or a bracket inside them never counts).
 */
function topLevelParts(structure, from, to) {
  const parts = [];
  const stack = [];
  let start = from;
  for (let i = from; i < to; i++) {
    const ch = structure[i];
    if (CLOSERS[ch]) stack.push(CLOSERS[ch]);
    else if (ch === stack[stack.length - 1]) stack.pop();
    else if (ch === "," && stack.length === 0) {
      parts.push([start, i]);
      start = i + 1;
    }
  }
  parts.push([start, to]);
  return parts.filter(([a, b]) => structure.slice(a, b).trim() !== "");
}

/** Index of the bracket closing the one at `open`, or -1. */
function closingBracket(structure, open) {
  const stack = [];
  for (let i = open; i < structure.length; i++) {
    const ch = structure[i];
    if (CLOSERS[ch]) stack.push(CLOSERS[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    } else if (ch === ")" || ch === "]" || ch === "}") return -1;
  }
  return -1;
}

const trimRange = (text, [a, b]) => {
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [a, b];
};
const STRING_LITERAL = /^(["'`])([\s\S]*)\1$/;

/** A props object literal as JSX attribute text: `{ alt: "A", width: 8, ...rest }` -> `alt="A" width={8} {...rest}`. */
function propsAsAttrs(structure, code, [a, b]) {
  const text = code.slice(a, b);
  if (/^(?:null|undefined|void 0)$/.test(text)) return "";
  if (!(structure[a] === "{" && closingBracket(structure, a) === b - 1)) return `{...${text}}`;
  const attrs = [];
  for (const range of topLevelParts(structure, a + 1, b - 1)) {
    const [s, e] = trimRange(code, range);
    const entry = code.slice(s, e);
    if (entry.startsWith("...")) {
      attrs.push(`{${entry}}`);
      continue;
    }
    // the key ends at the first top-level `:` (a string key keeps its quotes in `code`, its contents blank in `structure`)
    const colon = structure.slice(s, e).search(/:/);
    if (colon === -1) {
      const name = /^[\w$-]+/.exec(entry)?.[0];
      if (name) attrs.push(`${name}={${name}}`); // shorthand `{ alt }` or a method `onClick() {…}`
      continue;
    }
    const key = entry.slice(0, colon).trim().replace(STRING_LITERAL, "$2");
    if (!/^[\w$-]+$/.test(key)) continue; // a computed key `[name]: …` says nothing about a known attribute
    const value = entry.slice(colon + 1).trim();
    const literal = STRING_LITERAL.exec(value);
    if (literal && literal[1] !== "`" && !value.slice(1, -1).includes(literal[1])) attrs.push(`${key}=${literal[1]}${literal[2]}${literal[1]}`);
    else attrs.push(`${key}={${value}}`);
  }
  return attrs.join(" ");
}

/**
 * Every `createElement(type, props, ...children)` call with at least a type and a props argument (a string tag or a
 * component identifier; props an object literal, `null` or an expression read as a spread), as the tag records
 * findTags returns: { name, attrs, start, end, line, selfClosing, inner, call: true }. `attrs` is the props object
 * written as JSX attributes; `inner` is the children written as markup (a string child is text, a nested call a
 * tag, anything else `{…}`), so the rules that read a tag's content read it the same way.
 */
/**
 * True when a script file renders markup through a React-style `createElement(type, props, ...)` call
 * (`document.createElement` is a DOM call and does not count). check.mjs lints a file of
 * settings.slop.includeWithElementCalls (plain .ts/.js) only when this is true.
 */
export function hasElementCalls(text) {
  if (!text.includes("createElement")) return false;
  const { code, structure } = views(text, "ts");
  return findElementCalls(structure, code, () => 0).length > 0;
}

export function findElementCalls(structure, code, lineOf) {
  const calls = new Map();
  for (const m of structure.matchAll(CREATE_ELEMENT)) {
    if (m[1] && DOM_RECEIVER.test(m[1])) continue;
    const open = m.index + m[0].length - 1;
    const close = closingBracket(structure, open);
    if (close === -1) continue;
    const args = topLevelParts(structure, open + 1, close).map((range) => trimRange(code, range));
    if (args.length < 2) continue;
    const typeText = code.slice(...args[0]);
    const name = STRING_LITERAL.exec(typeText)?.[2] ?? (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/.test(typeText) ? typeText : null);
    if (!name || !/^[A-Za-z][\w.:-]*$/.test(name)) continue;
    calls.set(m.index, { name, attrs: propsAsAttrs(structure, code, args[1]), start: m.index, end: close, line: lineOf(m.index), selfClosing: args.length === 2, children: args.slice(2), call: true });
  }
  const byStart = [...calls.values()];
  const render = (call, depth = 0) =>
    call.children
      .map(([a, b]) => {
        const text = code.slice(a, b);
        const nested = byStart.find((other) => other.start >= a && other.start < b && other.end === b - 1);
        if (nested && depth < 50) return `<${nested.name}${nested.attrs ? ` ${nested.attrs}` : ""}>${render(nested, depth + 1)}</${nested.name}>`;
        const literal = STRING_LITERAL.exec(text);
        return literal && literal[1] !== "`" ? literal[2] : `{${text.replace(/[{}]/g, " ")}}`;
      })
      .join("");
  for (const call of byStart) call.inner = render(call);
  return byStart;
}

// --- class expressions -------------------------------------------------------------------------

const CLASS_ATTR = /(?<![\w$-])(?:className|class)\s*=\s*/g;
const CLASS_PROP = /(?<![\w$-])["']?className["']?\s*:\s*/g;
const CLASS_CALL = /(?<![\w$.])(?:cn|clsx|classnames|classNames|cx|twMerge|twJoin|cva)\s*\(/g;

/** End (exclusive) of an object-literal value that starts at `from`: the first top-level `,` or the unmatched closer. */
function valueEnd(structure, from) {
  const stack = [];
  for (let i = from; i < structure.length; i++) {
    const ch = structure[i];
    if (CLOSERS[ch]) stack.push(CLOSERS[ch]);
    else if (stack.length > 0 && ch === stack[stack.length - 1]) stack.pop();
    else if (stack.length === 0 && (ch === "," || ch === ")" || ch === "]" || ch === "}")) return i;
  }
  return structure.length;
}

/**
 * The class expressions of a markup file: [[start, end)] spans that hold the classes of one element — a
 * `className=`/`class=` value (`"…"`, `'…'`, `` `…` `` or `{…}`), a `className: …` entry of a props object (createElement)
 * and a `cn()` / `clsx()` / `classnames()` / `cx()` / `twMerge()` / `cva()` call, whatever lines it spans. Outermost
 * spans only: a `cn()` inside `className={…}` is the same expression.
 */
export function classScopes(structure) {
  const spans = [];
  for (const m of structure.matchAll(CLASS_ATTR)) {
    const at = m.index + m[0].length;
    const ch = structure[at];
    let end = -1;
    if (ch === "{") end = closingBracket(structure, at);
    else if (ch === '"' || ch === "'" || ch === "`") end = structure.indexOf(ch, at + 1);
    if (end !== -1) spans.push([at, end + 1]);
  }
  for (const m of structure.matchAll(CLASS_PROP)) {
    const at = m.index + m[0].length;
    spans.push([at, valueEnd(structure, at)]);
  }
  for (const m of structure.matchAll(CLASS_CALL)) {
    const end = closingBracket(structure, m.index + m[0].length - 1);
    if (end !== -1) spans.push([m.index, end + 1]);
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const outer = [];
  for (const span of spans) if (!outer.some(([a, b]) => span[0] >= a && span[1] <= b)) outer.push(span);
  return outer;
}

/** The class expression around `index` ([start, end)), or null. */
export const scopeAt = (scopes, index) => scopes.find(([a, b]) => index >= a && index < b) ?? null;

/** The markup between a tag and its closing `</name>` (structure view), or null when it never closes; a createElement call gives its rendered children. */
export function tagInner(structure, tag) {
  if (tag.call) return tag.inner;
  const close = structure.indexOf(`</${tag.name}>`, tag.end);
  return close === -1 ? null : structure.slice(tag.end + 1, close);
}

/** `alt="…"`, `alt={…}` and the Svelte shorthand `{alt}` (which is `alt={alt}`). */
export const hasAttr = (attrs, name) => new RegExp(`(^|\\s)(?:${name}\\s*=|\\{${name}\\})`).test(attrs);

/** An opening `/` of a regular-expression literal (`/[}]<img>/`), not a comment, a divide or a JSX close. */
export const IN_REGEX_LITERAL = /(?:^|[^\w\])])\/(?![/*\s])/;
/** True when the tag starting at `index` is spelled inside a regular-expression literal on its line: not markup. */
export const inRegexLiteral = (ctx, index) => IN_REGEX_LITERAL.test(ctx.structure.slice(ctx.code.lastIndexOf("\n", index) + 1, index));

/** Major version of the project's Tailwind (package.json dependency), or null when it is absent or unreadable. */
export function tailwindMajor(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const version = String(pkg.dependencies?.tailwindcss ?? pkg.devDependencies?.tailwindcss ?? "");
    const major = /(?:\^|~|>=|v)?(\d+)/.exec(version);
    return major ? Number(major[1]) : null;
  } catch {
    return null;
  }
}

/** `--x: <value>` custom properties of the file, so `transition: var(--x)` and `border-left-width: var(--x)` resolve. */
export function customProperties(ctx) {
  const vars = new Map();
  for (const block of ctx.blocks()) {
    for (const m of block.decls.matchAll(/(?:^|[\s;])(--[\w-]+)\s*:\s*([^;{}]+)/g)) vars.set(m[1], m[2].trim());
  }
  return vars;
}

/** `16px`, `1rem`, `-0.06em`, `2em` -> px (rem = 16 px, em = 16 px); null for anything else. */
export function toPx(value) {
  const m = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(String(value).trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] === "px" ? 1 : 16);
}

/** `0.3s`, `200ms` -> ms; null for anything else. */
export function toMs(token) {
  const m = /^(\d*\.?\d+)(ms|s)$/.exec(String(token).trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] === "s" ? 1000 : 1);
}

/** Time values of a transition/animation value: the first duration of every comma-separated layer. */
export function layerDurations(value) {
  return value
    .split(",")
    .map((layer) => layer.trim())
    .filter(Boolean)
    .map((layer) => layer.split(/\s+/).map(toMs).find((ms) => ms !== null) ?? null);
}

/** Value of attribute `name` (quotes removed); undefined when absent. */
export function attrValue(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|\\{([^}]*)\\}|(\\S+))`).exec(attrs);
  if (!m) return undefined;
  return m[2] ?? m[3] ?? m[4] ?? m[5];
}

/** Splits a name into words: `DataGrid`, `data-grid`, `z-index layers` -> ["data","grid"], ["data","grid"], ["z","index","layers"]. */
export function nameWords(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** True when `words` contains `part` as a contiguous run of words. */
export const containsWords = (words, part) => {
  if (part.length === 0) return false;
  return words.some((_, i) => part.every((word, j) => words[i + j] === word));
};

// --- gradients and UI text ----------------------------------------------------------------------

/**
 * Gradient calls of `text`: [{ call, args, index }] with balanced parentheses, so a stop may hold
 * `rgba(…)`/`hsl(…)`. `fn` is the function-name source (default: every CSS gradient).
 */
export function gradientCalls(text, fn = "(?:repeating-)?(?:linear|radial|conic)-gradient") {
  const out = [];
  for (const m of text.matchAll(new RegExp(`\\b${fn}\\(`, "g"))) {
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length - 1; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end !== -1) out.push({ call: text.slice(m.index, end + 1), args: text.slice(m.index + m[0].length, end), index: m.index });
  }
  return out;
}

/** Top-level comma parts of a gradient argument list (Tailwind `_` read as a space). */
export function splitStops(args) {
  const stops = [];
  let depth = 0;
  let current = "";
  for (const ch of args.replace(/_/g, " ")) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      stops.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) stops.push(current.trim());
  return stops;
}

/**
 * Spans of `code` (comments masked, strings intact) that reach the UI: string-literal contents and,
 * with `jsx`, JSX/HTML text nodes and quoted attribute values (`title="…"`): [[start, end)).
 * Identifiers, bare attributes and CSS never fall inside a span.
 */
/** Contents of the string literals in code[from, to): [[start, end)); the first opens at `from`. */
function stringSpans(code, from, to, jsx) {
  const spans = [];
  let i = from;
  while (i < to) {
    const ch = code[i];
    if (ch !== '"' && ch !== "`" && !(ch === "'" && (!jsx || i === from || BEFORE_STRING.test(code[i - 1]) || code[i - 1] === "\n"))) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < to && code[j] !== ch) {
      if (code[j] === "\\") j++;
      else if (ch === "`" && code.startsWith("${", j)) {
        let depth = 0;
        for (; j < to; j++) {
          if (code[j] === "{") depth++;
          else if (code[j] === "}" && --depth === 0) break;
        }
      }
      j++;
    }
    spans.push([i + 1, Math.min(j, to)]);
    i = j + 1;
  }
  return spans;
}

export function uiTextSpans(code, { jsx = true } = {}) {
  const spans = [];
  let textStart = -1;
  const flushText = (end) => {
    if (textStart !== -1 && end > textStart) spans.push([textStart, end]);
    textStart = -1;
  };
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"' || ch === "`" || (ch === "'" && (!jsx || i === 0 || BEFORE_STRING.test(code[i - 1]) || code[i - 1] === "\n"))) {
      flushText(i);
      const [from, to] = stringSpans(code, i, code.length, jsx)[0];
      spans.push([from, to]);
      i = to + 1;
      continue;
    }
    if (jsx && ch === "<" && /[A-Za-z/!]/.test(code[i + 1] ?? "")) {
      flushText(i);
      const end = tagEnd(code, i);
      if (end !== -1) {
        // inside the tag, quoted attribute values (`title="…"`) and strings in `{…}` expressions (`onClick={() => confirm("…")}`) reach the UI too
        for (const m of code.slice(i, end + 1).matchAll(/=\s*(?:"([^"]*)"|'([^']*)')/g)) {
          const value = m[1] ?? m[2];
          if (value) spans.push([i + m.index + m[0].length - value.length - 1, i + m.index + m[0].length - 1]);
        }
        for (const m of code.slice(i, end + 1).matchAll(/\{[^{}]*\}/g)) spans.push(...stringSpans(code, i + m.index + 1, i + m.index + m[0].length - 1, jsx));
      }
      // a tag without its closing `>` (an unclosed quote earlier flips the quote parity): step past the `<`, never restart at 0
      i = end === -1 ? i + 1 : end + 1;
      textStart = i;
      continue;
    }
    i++;
  }
  return spans;
}

/** Indexes of the regex matches in `code` that lie inside the UI text spans (see uiTextSpans). */
export const inUiText = (spans, code, re) => [...code.matchAll(re)].filter((m) => spans.some(([from, to]) => m.index >= from && m.index < to));
