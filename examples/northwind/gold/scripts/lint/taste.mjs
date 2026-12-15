/**
 * Low-yield visual mirrors (mechanism from pbakaus/impeccable, Apache-2.0: no text or code copied)
 * and layout-shape rules from emilkowalski/skills break-ui / mobile-native (MIT):
 *   slop.pulsing-dot, slop.oversized-heading, slop.crushed-tracking, slop.side-tab,
 *   slop.aphoristic-cadence, slop.hard-offset-shadow, slop.justified-text,
 *   slop.width-100vw, slop.fixed-viewport-height, slop.img-no-dimensions
 * Tailwind class and plain CSS are both read where both exist.
 */
import { attrValue, customProperties, findDecls, hasAttr, inRegexLiteral, shadowLengths, splitLayers, toPx } from "./util.mjs";

// "It's not X. It's Y." — the two halves may be split by a full stop, a comma, a colon or a dash (never a question mark)
const APHORISM = /It[’']s not\s+[^.!?\n,;:—–]{1,60}[.,;:—–]\s+It[’']s\s+[^.!?]{1,60}[.!?]/g;
const CALLOUT = /\b(?:[\w-]*(?:callout|alert|note|quote|tip|warn|info|message|banner)[\w-]*)\b|blockquote/i;

export const pulsingDot = {
  id: "slop.pulsing-dot",
  severity: "warn",
  fix: "show a status with text or a badge token; a pulsing dot carries no meaning",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/(?<![\w-])animate-(?:ping|pulse)(?![\w-])/.test(text) && /\brounded-full\b/.test(text) && /\b(?:h-2|w-2|size-2)\b/.test(text)) ctx.emit(line, "pulsing dot (animate-ping/pulse on a 8px rounded-full)");
    });
  },
};

/** Largest font size a declaration states: `72px`, `5rem`, or the widest `clamp(2.5rem, 6vw, 5rem)` / `min()` / `max()` argument. */
function fontSizePx(value) {
  const px = toPx(value.replace(/\s*!important$/, ""));
  if (px !== null) return px;
  let best = null;
  for (const arg of value.split(/[,()]/)) {
    const n = toPx(arg.trim());
    if (n !== null && (best === null || n > best)) best = n;
  }
  return best;
}

export const oversizedHeading = {
  id: "slop.oversized-heading",
  severity: "warn",
  fix: "keep h1 within the type scale (text-6xl / 60 px at most); let whitespace and weight carry the hero",
  scan(ctx) {
    for (const tag of ctx.tags("h1")) {
      if (/\btext-[789]xl\b/.test(tag.attrs)) ctx.emit(tag.line, "oversized h1 (text-7xl or larger)");
      for (const m of tag.attrs.matchAll(/\btext-\[([^\]]+)\]|\bfontSize\s*[:=]\s*["'`]?([\d.]+(?:px|rem|em))|\bfont-size\s*:\s*["'`]?([\d.]+(?:px|rem|em))/g)) {
        const stated = m[1] ?? m[2] ?? m[3];
        const px = toPx(stated);
        if (px !== null && px >= 72) ctx.emit(tag.line, `oversized h1 (font size ${stated})`);
      }
    }
    for (const block of ctx.blocks()) {
      if (!/(?:^|[\s,>+~])(?:h1|\.h1)\b/i.test(block.selector)) continue;
      for (const d of findDecls(block.decls, ["font-size"])) {
        const px = fontSizePx(d.value);
        if (px !== null && px >= 72) ctx.emit(ctx.lineOf(block.declStart + d.index), `oversized h1 (font-size ${d.value.trim()})`);
      }
    }
  },
};

/** `letter-spacing` in px (em/rem count as 16 px): -0.05em and tighter is crushed. */
const CRUSHED_PX = -0.8;

export const crushedTracking = {
  id: "slop.crushed-tracking",
  severity: "warn",
  fix: "use the tracking token (-0.025em at most); tighter tracking crushes the letterforms",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/(?<![\w-])tracking-tighter(?![\w-])/.test(text)) return ctx.emit(line, "crushed tracking (tracking-tighter = -0.05em)");
      const m = /\btracking-\[\s*(-?[\d.]+)(em|rem|px)\s*\]/.exec(text);
      const px = m ? toPx(`${m[1]}${m[2]}`) : null;
      if (px !== null && px <= CRUSHED_PX) ctx.emit(line, `crushed tracking (${m[1]}${m[2]})`);
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["letter-spacing"])) {
        const value = d.value.replace(/\s*!important$/, "").trim();
        const m = /^(-?[\d.]+)(em|rem|px)$/.exec(value);
        const px = m ? toPx(`${m[1]}${m[2]}`) : null;
        if (px !== null && px <= CRUSHED_PX) ctx.emit(ctx.lineOf(block.declStart + d.index), `crushed tracking (${value})`);
      }
    }
  },
};

/** Tailwind radius utilities on a line, ignoring the `rounded-*-none` resets. */
const roundedTw = (text) => (text.match(/\brounded(?:-[\w-]+)*/g) ?? []).filter((token) => !/-none$/.test(token));

const SIDES = ["left", "right", "inline-start", "inline-end"];
const SHORTHANDS = SIDES.map((side) => `border-${side}`);
const LONGHANDS = SIDES.flatMap((side) => [`border-${side}-width`, `border-${side}-style`]);
const RADII = ["border-radius", "border-start-start-radius", "border-start-end-radius", "border-end-start-radius", "border-end-end-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius"];
const MIN_BAR = 3;
/** A side-border width in px: `4px`, `0.25rem`, or a custom property resolved through the file's `--x: <value>`; null when it is no length the file states. */
function borderWidth(token, vars) {
  for (let n = 0; n < 3 && token.startsWith("var("); n++) token = (vars.get(token.slice(4, -1).trim()) ?? "").trim();
  const m = /^(-?\d*\.?\d+)(px|rem)$/.exec(token);
  return m ? toPx(`${m[1]}${m[2]}`) : null;
}
/** The selector without its last modifier or state class (`.nav-item--active`, `.menu.open` -> `.nav-item`, `.menu`). */
const baseOf = (selector) => selector.trim().replace(/^(.+?)(?:--|\.)[\w-]+$/, "$1");

export const sideTab = {
  id: "slop.side-tab",
  severity: "warn",
  fix: "mark the active item with a background token and a 2 px accent border, not a heavy rounded side bar",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (CALLOUT.test(text)) return;
      const border = /\bborder-[lr]-(?:\d+|\[\s*(\d*\.?\d+)(?:px|rem)?\s*\])/.exec(text);
      const width = Number(border?.[1] ?? border?.[0].match(/\d+/)?.[0]);
      if (border && width >= 3 && roundedTw(text).length > 0) ctx.emit(line, `side tab (${border[0].trim()} border with rounded corners)`);
    });
    const blocks = ctx.blocks();
    const vars = customProperties(ctx);
    // the radius may sit in the rule itself, in another rule with the same selector or in the base rule (a BEM modifier
    // carries the side border, the base the corners); the lookups need a real selector: an empty one (a nested object
    // literal) would match any other
    const roundedBlocks = new Set(blocks.filter((block) => findDecls(block.decls, RADII).some((d) => !/^0\b|^none$/.test(d.value.trim()))));
    const rounded = new Set([...roundedBlocks].map((block) => block.selector.trim()));
    for (const block of blocks) {
      const selector = block.selector.trim();
      const base = baseOf(selector);
      if (CALLOUT.test(selector) || (!roundedBlocks.has(block) && !(selector !== "" && rounded.has(selector)) && !(base !== selector && rounded.has(base)))) continue;
      const at = (index) => ctx.lineOf(block.declStart + index);
      for (const d of findDecls(block.decls, SHORTHANDS)) {
        const m = /^(\S+)\s+solid\b/.exec(d.value.trim());
        const px = m ? borderWidth(m[1], vars) : null;
        if (px !== null && px >= MIN_BAR) ctx.emit(at(d.index), `side tab (${d.name}: ${d.value.trim()} with border-radius)`);
      }
      const longhands = new Map();
      for (const d of findDecls(block.decls, LONGHANDS)) longhands.has(d.name) || longhands.set(d.name, d);
      for (const side of SIDES) {
        const width = longhands.get(`border-${side}-width`);
        const style = longhands.get(`border-${side}-style`);
        const px = width && style && /^solid\b/.test(style.value.trim()) ? borderWidth(width.value, vars) : null;
        if (px !== null && px >= MIN_BAR) ctx.emit(at(width.index), `side tab (${width.name}: ${width.value.trim()} with border-radius)`);
      }
    }
  },
};

export const aphoristicCadence = {
  id: "slop.aphoristic-cadence",
  severity: "warn",
  fix: "say the thing once, plainly; drop the \"It's not X. It's Y.\" rhythm",
  scan(ctx) {
    const hits = [...ctx.code.matchAll(APHORISM)];
    if (hits.length >= 2) ctx.emit(ctx.lineOf(hits[0].index), `"It's not X. It's Y." cadence (${hits.length}x in this file)`);
  },
};

const TRANSPARENT = /\btransparent\b|rgba?\([^)]*[,/]\s*0(?:\.0+)?%?\s*\)|#[0-9a-f]{3,4}0\b/i;
/** `4px 4px 0 #000`: both offsets >= 3px, no blur, a colour that is not transparent. */
function isHardOffset(layer) {
  const [x, y, blur] = shadowLengths(layer);
  return Math.abs(x) >= 3 && Math.abs(y) >= 3 && blur === 0 && !TRANSPARENT.test(layer);
}
// Tailwind: `shadow-[4px_4px_0_#000]`, `shadow-[0.25rem_0.25rem_0_#000]`, `shadow-[-4px_-4px_0_#000]`
const TW_HARD = /(?<![\w-])(?:drop-)?shadow-\[\s*(-?\d*\.?\d+)(px|rem)?_(-?\d*\.?\d+)(px|rem)?_0(?:px|rem)?(?:_[^\]\s]*)?\]?/g;

export const hardOffsetShadow = {
  id: "slop.hard-offset-shadow",
  severity: "warn",
  fix: "use the elevation token (shadow-md); a hard offset shadow is a neo-brutalist tic",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const hit = [...text.matchAll(TW_HARD)].find((m) => [1, 3].every((n) => (toPx(`${Math.abs(Number(m[n]))}${m[n + 1] ?? "px"}`) ?? 0) >= 3));
      if (hit) ctx.emit(line, `hard offset shadow (${hit[0].trim()})`);
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["box-shadow"])) {
        const layer = splitLayers(d.value).find((l) => !/^\s*inset\b/.test(l) && isHardOffset(l));
        if (layer) ctx.emit(ctx.lineOf(block.declStart + d.index), `hard offset shadow (${layer.trim().slice(0, 40)})`);
      }
    }
  },
};

export const justifiedText = {
  id: "slop.justified-text",
  severity: "warn",
  fix: "left-align body text (text-start); justification rivers the lines",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/(?<![\w-])text-justify(?![\w-])/.test(text)) ctx.emit(line, "justified text (text-justify)");
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["text-align"]).filter((d) => /^justify\b/.test(d.value.trim()))) ctx.emit(ctx.lineOf(block.declStart + d.index), "justified text (text-align: justify)");
    }
  },
};

export const width100vw = {
  id: "slop.width-100vw",
  severity: "warn",
  fix: "use w-full / width: 100%; 100vw includes the scrollbar and overflows",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/(?<![\w-])w-screen(?![\w-])|\bw-\[100vw\]/.test(text)) ctx.emit(line, "width 100vw (w-screen)");
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["width"]).filter((d) => /^100vw\b/i.test(d.value.trim()))) ctx.emit(ctx.lineOf(block.declStart + d.index), "width: 100vw");
    }
  },
};

export const fixedViewportHeight = {
  id: "slop.fixed-viewport-height",
  severity: "warn",
  fix: "use 100dvh for app shells and 100svh for heroes (h-dvh / min-h-svh); 100vh hides the bottom bar on phones",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/(?<![\w-])(?:min-)?h-screen(?![\w-])|(?<![\w-])(?:min-)?h-\[100vh\]/.test(text)) ctx.emit(line, "fixed viewport height (h-screen)");
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["height", "min-height"]).filter((d) => /^100vh\b/i.test(d.value.trim()))) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name}: 100vh`);
    }
  },
};

const NON_TEXT_INPUT = /\btype\s*=\s*["'`]?(?:checkbox|radio|range|submit|button|reset|file|color|hidden|image)\b/i;

export const imgNoDimensions = {
  id: "slop.img-no-dimensions",
  severity: "warn",
  fix: "set width and height (or an aspect-ratio / fill class) on every raster <img> so the box is reserved before it loads",
  scan(ctx) {
    for (const tag of ctx.tags("img")) {
      const src = attrValue(tag.attrs, "src") ?? "";
      if (/\.svg(?:[?#].*)?$/i.test(src)) continue;
      // an <img> spelled inside a regular-expression literal is not markup
      if (inRegexLiteral(ctx, tag.start)) continue;
      const sized = ["width", "height"].every((name) => hasAttr(tag.attrs, name));
      const boxed =
        /\baspect-[\w-]+|\bfill\b|aspect-ratio|\{\s*\.\.\./.test(tag.attrs) ||
        (/(?<![\w-])(?:h-[\w.\[\]/%-]+)(?![\w-])/.test(tag.attrs) && /(?<![\w-])(?:w-[\w.\[\]/%-]+)(?![\w-])/.test(tag.attrs)) ||
        /style\s*=\s*(?:\{[^}]*\b(?:width|height|aspectRatio)\b|["'][^"']*\b(?:width|height|aspect-ratio)\s*:)/.test(tag.attrs);
      if (!sized && !boxed) ctx.emit(tag.line, "raster <img> without width/height or aspect-ratio (layout shift)");
    }
  },
};
