/**
 * Effect rules: slop.glassmorphism, slop.glow.
 */
import { braceBlocks, findDecls, parseColor, shadowLengths, splitLayers } from "./util.mjs";

const MAX_ALPHA = 0.3;

/** The first translucent background of a block (alpha <= 0.3), or null. */
function translucentBackground(decls) {
  for (const d of findDecls(decls, ["background", "background-color"])) {
    const color = parseColor(d.value.replace(/\s*!important$/, ""));
    if (color && color.alpha <= MAX_ALPHA) return d;
  }
  return null;
}

export const glassmorphism = {
  id: "slop.glassmorphism",
  severity: "error",
  fix: "use a flat surface token with a 1px border token instead of a blurred translucent panel",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const blur = /\bbackdrop-blur(?:-\w+|\[[^\]]*\])?\b/.test(text);
        const alpha = [...text.matchAll(/\bbg-(?:white|black)\/(\d{1,3})\b/g)].some((m) => Number(m[1]) <= MAX_ALPHA * 100);
        if (blur && alpha) ctx.emit(line, "glassmorphism (backdrop-blur over a translucent background)");
      });
    }
    for (const block of braceBlocks(ctx.structure, ctx.code)) {
      const blur = findDecls(block.decls, ["backdrop-filter"]).find((d) => /\bblur\(/.test(d.value));
      if (!blur) continue;
      const background = translucentBackground(block.decls);
      if (background) {
        ctx.emit(ctx.lineOf(block.declStart + blur.index), `glassmorphism (backdrop-filter: blur over ${background.name}: ${background.value})`);
      }
    }
  },
};

/** Shadow layers that spread light: `0 0 <blur>` with a non-zero blur. */
function glowLayer(value) {
  return splitLayers(value).some((layer) => {
    const [x, y, blur] = shadowLengths(layer);
    return x === 0 && y === 0 && blur > 0;
  });
}

/** `shadow-glow`, and an arbitrary `shadow-[0_0_20px_…]`; the second pattern is the zero-blur ring that is not a glow. */
const TW_GLOW = /\bshadow-glow\b|\b(?:shadow|drop-shadow)-\[\s*0_0_(\d*\.?\d+)(?:px|rem|em)?(?:_|\])/;
const TW_ZERO_BLUR = /\b(?:shadow|drop-shadow)-\[\s*0_0_0*(?:\.0+)?(?:px|rem|em)?(?:_|\])/;

export const glow = {
  id: "slop.glow",
  severity: "error",
  fix: "remove the glow; use the elevation token (e.g. shadow-md) when depth is needed",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        if (/\bshadow-glow\b/.test(text) || (TW_GLOW.test(text) && !TW_ZERO_BLUR.test(text))) {
          ctx.emit(line, "glow (a 0 0 shadow with a blur)");
        }
      });
    }
    for (const block of braceBlocks(ctx.structure, ctx.code)) {
      for (const d of findDecls(block.decls, ["box-shadow", "text-shadow"])) {
        const glows = d.name === "text-shadow" ? splitLayers(d.value).some((l) => shadowLengths(l)[2] > 0) : glowLayer(d.value);
        if (glows) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name} with a glow (${d.value.slice(0, 60)})`);
      }
    }
  },
};
