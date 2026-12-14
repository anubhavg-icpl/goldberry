/**
 * slop.raw-color — hex/rgb()/hsl() literals that are not defined in the tokens file.
 * Active only when settings.slop.tokensFile points at a file (CSS custom properties or JSON).
 */
import fs from "node:fs";
import path from "node:path";
import { findColors } from "./util.mjs";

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
