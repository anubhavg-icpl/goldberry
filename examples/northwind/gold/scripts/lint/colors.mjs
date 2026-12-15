/**
 * slop.raw-color — hex/rgb()/hsl() literals that are not defined in the tokens file.
 * Active only when settings.slop.tokensFile points at a file (CSS custom properties or JSON).
 */
import fs from "node:fs";
import path from "node:path";
import { findColors, findDecls, hueOf } from "./util.mjs";

/** Just before a `#abc` that is not a colour: inside an href/src/id attribute value, or directly inside `url(`. */
const INSIDE_REFERENCE = /(?:href|src|to|id|for|key|path|route|anchor|hash)\s*=\s*["'`][^"'`]*$|url\(\s*["']?$/i;

/** Colour keys defined by the tokens file (hex/rgb()/hsl() literals found anywhere in it). */
export function loadTokens(root, tokensFile) {
  const file = path.resolve(root, tokensFile);
  if (!fs.existsSync(file)) {
    const err = new Error(`slop.tokensFile points at a missing file: ${tokensFile}`);
    err.name = "ConfigError";
    throw err;
  }
  const keys = new Set();
  for (const found of findColors(fs.readFileSync(file, "utf8"))) if (found.color) keys.add(found.color.key);
  return keys;
}

export const rawColor = {
  id: "slop.raw-color",
  severity: "error",
  fix: "use the matching token from the tokens file (propose a new token when none fits)",
  scan(ctx) {
    if (!ctx.tokens) return;
    ctx.eachCodeLine((line, text) => {
      const raw = [];
      for (const found of findColors(text)) {
        if (found.color && !ctx.tokens.has(found.color.key) && !INSIDE_REFERENCE.test(text.slice(Math.max(0, found.index - 24), found.index))) {
          raw.push(found.literal);
        }
      }
      if (raw.length > 0) ctx.emit(line, `raw colour ${raw.slice(0, 3).join(", ")}${raw.length > 3 ? ` (+${raw.length - 3} more)` : ""} not defined in the tokens file`);
    });
  },
};

const AI_TW = /\b(?:text|bg|border|ring|fill|stroke|from|to|via|outline|decoration|shadow|divide|accent|caret)-(?:violet|purple|indigo|fuchsia|pink)-(?:400|500|600|700)\b/g;
/** The stock hex values (#8b5cf6 #7c3aed #a855f7 #6366f1 #d946ef #ec4899) as rgb channels. */
const AI_RGB = [
  [139, 92, 246],
  [124, 58, 237],
  [168, 85, 247],
  [99, 102, 241],
  [217, 70, 239],
  [236, 72, 153],
];
/** `rgb()/rgba()`, `hsl()/hsla()` spellings of the stock colours round to the same paint: 12 per channel. */
const SAME_PAINT = 12;
/** A Tailwind arbitrary value (`text-[#8b5cf6]`, `bg-[rgb(124,58,237)]`). */
const TW_ARBITRARY = /(?<![\w-])(?:text|bg|border|ring|fill|stroke|from|to|via|outline|decoration|shadow|divide|accent|caret)-\[\s*(#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^\[\]]*\))/g;
/** CSS properties that paint text, a surface or a border: a stock colour behind one of them is the palette in use. */
const COLOR_PROPS = ["color", "background", "background-color", "background-image", "border", "border-color", "border-top", "border-right", "border-bottom", "border-left", "outline", "outline-color", "fill", "stroke", "caret", "text-decoration-color"];
/** A colour role before a literal on the same line: `color: #…`, `background: #…`, `border-color: #…` (inline styles, minified CSS). */
const COLOR_ROLE = new RegExp(`(?:^|[\\s{;,(])(?:${COLOR_PROPS.join("|")})\\s*:\\s*[^;{}]*$`, "i");

/** rgb channels of a colour key (`#rrggbb`, `rgb(r,g,b)`, `hsl(h,s%,l%)`), or null. */
function channelsOf(key) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(key);
  if (hex) return [1, 2, 3].map((n) => Number.parseInt(hex[n], 16));
  const rgb = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(key);
  if (rgb) return [1, 2, 3].map((n) => Number(rgb[n]));
  const hsl = /^hsl\(/.test(key) ? hueOf(key) : null;
  if (!hsl) return null;
  const a = (hsl.s / 100) * Math.min(hsl.l / 100, 1 - hsl.l / 100);
  const f = (n) => {
    const k = (n + hsl.h / 30) % 12;
    return hsl.l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}
const isStock = (found) => {
  const channels = found.color && channelsOf(found.color.key);
  return Boolean(channels && AI_RGB.some((stock) => channels.every((v, i) => Math.abs(v - stock[i]) <= SAME_PAINT)));
};

/** The stock AI palette (violet/purple/indigo/fuchsia/pink) used as text, background or border (mechanism from pbakaus/impeccable, Apache-2.0). */
export const aiPalette = {
  id: "slop.ai-palette",
  severity: "error",
  fix: "use the brand or neutral tokens (text-fg, bg-accent); the violet-to-pink palette is the default of every generated UI",
  scan(ctx) {
    const reported = new Set();
    ctx.eachCodeLine((line, text) => {
      const tw = [...new Set(text.match(AI_TW) ?? [])];
      if (tw.length > 0) {
        reported.add(line);
        return ctx.emit(line, `stock AI palette (${tw.slice(0, 2).join(", ")})`);
      }
      for (const m of text.matchAll(TW_ARBITRARY)) {
        const found = findColors(m[1])[0];
        if (found && isStock(found)) {
          reported.add(line);
          return ctx.emit(line, `stock AI palette (${m[0]})`);
        }
      }
      for (const found of findColors(text)) {
        if (isStock(found) && COLOR_ROLE.test(text.slice(Math.max(0, found.index - 40), found.index + found.literal.length))) {
          reported.add(line);
          return ctx.emit(line, `stock AI palette (${found.literal})`);
        }
      }
    });
    // a value that starts on the next line (`color:\n  #8b5cf6`) is invisible to the line scan
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, COLOR_PROPS, { multiline: true })) {
        const found = findColors(d.value).find(isStock);
        if (!found) continue;
        const at = block.declStart + block.decls.indexOf(found.literal, d.index);
        if (!reported.has(ctx.lineOf(at))) ctx.emit(ctx.lineOf(at), `stock AI palette (${found.literal})`);
      }
    }
  },
};
