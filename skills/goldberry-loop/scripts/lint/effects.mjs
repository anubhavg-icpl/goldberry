/**
 * Effect rules: slop.glassmorphism, slop.glow.
 */
import { braceBlocks, findColors, findDecls, gradientCalls, parseColor, shadowLengths, splitLayers, splitStops } from "./util.mjs";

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

/** A glow starts here: a `0 0 <blur>` of 6 px or more. A 1–4 px blur is a hairline or a soft ring (`0 0 0 1px … , 0 0 4px …`), not a glow. */
const MIN_GLOW_BLUR = 6;
/** Shadow layers that spread light: `0 0 <blur>` with a blur of at least MIN_GLOW_BLUR. */
function glowLayer(value) {
  return splitLayers(value).some((layer) => {
    const [x, y, blur] = shadowLengths(layer);
    return x === 0 && y === 0 && blur >= MIN_GLOW_BLUR;
  });
}

/** `shadow-glow`, and an arbitrary `shadow-[0_0_<blur>_…]`; the blur is group 1 and must reach MIN_GLOW_BLUR, as in CSS. */
const TW_GLOW = /\bshadow-glow\b|\b(?:shadow|drop-shadow)-\[\s*0_0_(\d*\.?\d+)(?:px|rem|em)?(?:_|\])/;

export const glow = {
  id: "slop.glow",
  severity: "error",
  fix: "remove the glow; use the elevation token (e.g. shadow-md) when depth is needed",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const m = TW_GLOW.exec(text);
        if (/\bshadow-glow\b/.test(text) || (m && Number(m[1]) >= MIN_GLOW_BLUR)) {
          ctx.emit(line, "glow (a 0 0 shadow with a blur)");
        }
      });
    }
    for (const block of braceBlocks(ctx.structure, ctx.code)) {
      for (const d of findDecls(block.decls, ["box-shadow", "text-shadow"])) {
        // a text glow may sit under an offset legibility shadow: only the blur minimum applies
        const glows = d.name === "text-shadow" ? splitLayers(d.value).some((l) => shadowLengths(l)[2] >= MIN_GLOW_BLUR) : glowLayer(d.value);
        if (glows) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name} with a glow (${d.value.slice(0, 60)})`);
      }
    }
  },
};

const HALO_NAME = /\b(?:[\w-]*-)?(?:blob|halo|glow|orb)\b/i;
const BLUR_OR_BLEND = /\b(?:backdrop-)?blur(?:-[\w\[\]]+)?\b|mix-blend-/;

/** True when the radial `call` fades OUT: its LAST stop is `transparent` or an alpha-0 colour (`rgba(…,0) 70%` counts). */
function fadesOut(call) {
  const stops = splitStops(call.slice(call.indexOf("(") + 1, -1));
  const last = stops[stops.length - 1];
  if (!last) return false;
  if (/^transparent\b/i.test(last)) return true;
  const color = findColors(last)[0]?.color;
  return Boolean(color && color.alpha === 0);
}
/** The radial gradients of `text` that fade out, each inside its own gradient call (a `transparent` stop of a neighbouring layer does not count). */
const fadingRadials = (text) => gradientCalls(text, "radial-gradient").filter((g) => fadesOut(g.call));

/** A radial colour fade used as a blurred glow behind content (mechanism from pbakaus/impeccable, Apache-2.0): a sibling of slop.glow. */
// warn: QA's probes still print a false alarm on benign real code (an `hsl(… / 0)` fade beside a blur), so it cannot veto
export const radialHalo = {
  id: "slop.radial-halo",
  severity: "warn",
  fix: "remove the halo; use a flat surface token and the elevation token for depth",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        if (fadingRadials(text).length > 0 && (BLUR_OR_BLEND.test(text) || HALO_NAME.test(text))) ctx.emit(line, "radial halo (a radial colour fade as a blurred background)");
      });
    }
    for (const block of ctx.blocks()) {
      const background = findDecls(block.decls, ["background", "background-image"]).find((d) => fadingRadials(d.value).length > 0);
      if (!background) continue;
      const blurred = findDecls(block.decls, ["filter", "backdrop-filter"]).some((d) => /\bblur\(/.test(d.value)) || findDecls(block.decls, ["mix-blend-mode"]).length > 0;
      if (blurred || HALO_NAME.test(block.selector)) ctx.emit(ctx.lineOf(block.declStart + background.index), "radial halo (a radial colour fade as a blurred background)");
    }
  },
};
