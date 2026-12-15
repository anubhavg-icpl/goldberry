/**
 * Gradient rules: slop.gradient-text, slop.default-gradient.
 */
import { braceBlocks, findColors, findDecls, hueOf } from "./util.mjs";

const GRADIENT_FN = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/g;
/** Tailwind `bg-gradient-to-r` (v3) and `bg-linear-to-r` (v4), also arbitrary `bg-[linear-gradient(…)]`. */
const TW_GRADIENT = /\bbg-(?:(?:gradient|linear)-to-[\w-]+|\[[^\]]*gradient\b)/;
/** Tailwind stops of the AI band: from/via/to-purple, indigo, violet, fuchsia, pink. */
const TW_PURPLE = /-(?:purple|indigo|violet|fuchsia|pink)-\d{2,3}\b/;
const TW_STOP = /\b(?:from|via|to)-(?:purple|indigo|violet|fuchsia|pink|blue|cyan)-\d{2,3}\b/g;

/** HSL hue bands of the CSS stops: the purple/pink band and the blue + cyan pair. */
const PINK_BAND = [228, 335];
const BLUE_BAND = [200, 228];
const CYAN_BAND = [165, 200];
/** The blue and the cyan of the stock pair are two colours, not two shades of one blue (sky-500 next to sky-700 is 2° apart). */
const MIN_HUE_DISTANCE = 12;
const isColour = (hsl) => hsl && hsl.s >= 25 && hsl.l >= 12 && hsl.l <= 92;
const inBand = (h, [from, to]) => h >= from && h <= to;
const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** Hues of the colour stops of one `*-gradient(…)` call. */
function stopHues(call) {
  return findColors(call)
    .map((found) => (found.color ? hueOf(found.color.key) : null))
    .filter(isColour)
    .map((hsl) => hsl.h);
}

export const gradientText = {
  id: "slop.gradient-text",
  severity: "error",
  fix: "use a solid token colour from the type scale (e.g. text-fg) instead of gradient-filled text",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const clip = /\bbg-clip-text\b/.test(text);
        const gradient = TW_GRADIENT.test(text);
        const transparent = /\btext-transparent\b/.test(text);
        if ((clip && (gradient || transparent)) || (transparent && gradient)) {
          const how = clip ? "bg-clip-text" : "text-transparent";
          ctx.emit(line, `gradient-filled text (${how} with ${gradient ? "a gradient background" : "a transparent colour"})`);
        }
      });
    }
    for (const block of braceBlocks(ctx.structure, ctx.code)) {
      const clip = findDecls(block.decls, ["background-clip"]).find((d) => /^text$/i.test(d.value.trim()));
      if (!clip) continue;
      const has = (names, test) => findDecls(block.decls, names).some((d) => test(d.value));
      const gradient = has(["background", "background-image"], (v) => GRADIENT_FN.test(v));
      GRADIENT_FN.lastIndex = 0;
      const transparent = has(["color"], (v) => /^transparent$/i.test(v.trim()));
      if (gradient || transparent) {
        ctx.emit(ctx.lineOf(block.declStart + clip.index), `background-clip: text with ${gradient ? "a gradient background" : "a transparent colour"}`);
      }
    }
  },
};

export const defaultGradient = {
  id: "slop.default-gradient",
  severity: "error",
  fix: "use a flat surface token, or the brand gradient from the tokens file when the brand guide defines one",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const stops = text.match(TW_STOP) ?? [];
        if (stops.some((stop) => TW_PURPLE.test(stop)) || (/\bfrom-blue-\d{2,3}\b/.test(text) && /\bto-cyan-\d{2,3}\b/.test(text))) {
          ctx.emit(line, `stock AI gradient (${stops.slice(0, 3).join(" ")})`);
        }
      });
    }
    for (const m of ctx.structure.matchAll(GRADIENT_FN)) {
      const hues = stopHues(ctx.code.slice(m.index, ctx.closeParen(m.index + m[0].length - 1) + 1));
      const pink = hues.find((h) => inBand(h, PINK_BAND));
      const blue = hues.find((h) => inBand(h, BLUE_BAND));
      const cyan = hues.find((h) => inBand(h, CYAN_BAND) && blue !== undefined && hueDistance(h, blue) >= MIN_HUE_DISTANCE);
      if (pink !== undefined) ctx.emit(ctx.lineOf(m.index), `gradient with a default purple/pink stop (hue ${Math.round(pink)}°)`);
      else if (blue !== undefined && cyan !== undefined) ctx.emit(ctx.lineOf(m.index), `gradient with the default blue-to-cyan stops (hue ${Math.round(blue)}° to ${Math.round(cyan)}°)`);
    }
  },
};

/** One hairline layer `linear-gradient(<colour> 1px, transparent 1px)`: the colour may be a function (`rgba(…)`, `hsl(…)`). */
const GRID_LAYER = /\blinear-gradient\((?:[^()\]]|\([^()\]]*\))*?1px\s*[,_]\s*transparent[_\s]+1px/g;

/** Two hairline `linear-gradient(… 1px, transparent 1px)` layers with a background-size: the graph-paper background (mechanism from pbakaus/impeccable, Apache-2.0). */
export const gridBackground = {
  id: "slop.grid-background",
  severity: "warn",
  fix: "drop the grid lines; use a flat surface token or a real data grid for tabular content",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if ((text.match(GRID_LAYER) ?? []).length >= 2 && /bg-\[\s*size:|\[?\s*background-size\s*:/.test(text)) ctx.emit(line, "grid-line background");
    });
    for (const block of ctx.blocks()) {
      // the gradient may run over several lines; the finding sits on the declaration, not the selector
      const background = findDecls(block.decls, ["background", "background-image"], { multiline: true }).find((d) => (d.value.match(GRID_LAYER) ?? []).length >= 2);
      if (background && findDecls(block.decls, ["background-size"]).length > 0) ctx.emit(ctx.lineOf(block.declStart + background.index), "grid-line background");
    }
  },
};

/** `repeating-*-gradient`: stripes and bars (mechanism from pbakaus/impeccable, Apache-2.0). */
export const repeatingGradient = {
  id: "slop.repeating-gradient",
  severity: "warn",
  fix: "replace the stripes with a flat surface token, or a single gradient when the brand guide defines one",
  scan(ctx) {
    const re = /\brepeating-(?:linear|radial|conic)-gradient\(/;
    ctx.eachCodeLine((line, text) => {
      if (re.test(text)) ctx.emit(line, "repeating gradient (stripes)");
    });
    for (const block of ctx.blocks()) {
      const d = findDecls(block.decls, ["background", "background-image"]).find((d) => re.test(d.value));
      if (d) ctx.emit(ctx.lineOf(block.declStart + d.index), "repeating gradient (stripes)");
    }
  },
};
