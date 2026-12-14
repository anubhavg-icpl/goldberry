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
const isColour = (hsl) => hsl && hsl.s >= 25 && hsl.l >= 12 && hsl.l <= 92;
const inBand = (h, [from, to]) => h >= from && h <= to;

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
      const cyan = hues.find((h) => inBand(h, CYAN_BAND));
      if (pink !== undefined) ctx.emit(ctx.lineOf(m.index), `gradient with a default purple/pink stop (hue ${Math.round(pink)}°)`);
      else if (blue !== undefined && cyan !== undefined) ctx.emit(ctx.lineOf(m.index), `gradient with the default blue-to-cyan stops (hue ${Math.round(blue)}° to ${Math.round(cyan)}°)`);
    }
  },
};
