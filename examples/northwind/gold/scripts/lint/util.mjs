/**
 * Scanner helpers shared by the slop/a11y lint rules. Everything here is
 * line-oriented and regex based on purpose: no parser, no dependency.
 *
 * Three views of one file, all with the same length and line structure:
 *   code       comments replaced by spaces (strings intact)      — text rules
 *   structure  comments and string contents replaced by spaces   — braces, tags
 *   text       the file as is                                   — snippets
 */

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
 */
export function findDecls(decls, names) {
  const re = new RegExp(`(^|[\\s;,{])(${cssNames(...names)})\\s*:\\s*(${STRING}|[^;{}\\n]+)`, "gi");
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
const RGB_SOURCE = /\brgba?\(\s*([\d.]+)%?\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*(?:[,/]\s*([\d.]+%?))?\s*\)/;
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
  const channels = [1, 2, 3].map((n) => (m[n].endsWith("%") ? Math.round((Number(m[n]) / 100) * max[n - 1]) : Math.round(Number(m[n]))));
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

/** Index of the `>` closing the tag opened at `start` (quotes and `{}` respected), or -1. */
function tagEnd(structure, start) {
  let quote = "";
  let depth = 0;
  for (let i = start; i < structure.length; i++) {
    const ch = structure[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth <= 0) return i;
  }
  return -1;
}

/**
 * Opening tags `<name …>` in the file: [{ attrs, start, end, line, selfClosing }]
 * (`attrs` is taken from `code`, so attribute values are intact; `end` is the closing `>`).
 */
export function findTags(structure, code, tagName, lineOf) {
  const out = [];
  const re = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
  for (const m of structure.matchAll(re)) {
    const start = m.index + tagName.length + 1;
    const end = tagEnd(structure, start);
    if (end === -1) continue;
    const attrs = code.slice(start, end);
    out.push({ attrs, start: m.index, end, line: lineOf(m.index), selfClosing: /\/\s*$/.test(attrs) });
  }
  return out;
}

export const hasAttr = (attrs, name) => new RegExp(`(^|\\s)${name}\\s*=`).test(attrs);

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
