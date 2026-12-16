/**
 * Motion rules adopted from emilkowalski/skills review-animations (MIT) and jakubkrehel/skills
 * mobile-native (MIT), restated as deterministic checks:
 *   slop.marquee, slop.bounce-easing (mechanism from pbakaus/impeccable, Apache-2.0, no text copied)
 *   slop.ease-in, slop.slow-ui-animation, slop.scale-zero, slop.animated-shadow
 *   slop.keyframe-toggle, slop.will-change-all, slop.ungated-hover
 * and the movement detector behind a11y.reduced-motion-absent.
 * Tailwind class and plain CSS are both read; `hover:` utilities only under Tailwind < 4 (v4 gates them itself).
 */
import { customProperties, findDecls, gradientCalls, layerDurations, mask, splitStops, toMs, toPx } from "./util.mjs";

/** Movement properties of a11y.reduced-motion-absent (`all` is deliberately absent: a colour hover is not movement). */
const MOVEMENT_PROPS = ["transform", "translate", "scale", "top", "left", "height", "filter"];
const unprefix = (prop) => prop.replace(/^-(?:webkit|moz|ms|o)-/, "").toLowerCase();
/** `transform`, `-webkit-translate-x`, `scale`, `all` … (`all` only for callers that mean it) */
export const isMovement = (prop) => prop === "all" || MOVEMENT_PROPS.some((name) => prop === name || prop.startsWith(`${name}-`));
const firstWord = (layer) => layer.trim().split(/\s+/)[0];
const layers = (value) => value.split(",").map((layer) => layer.trim());
const camelWords = (text) => text.replace(/([a-z\d])([A-Z])/g, "$1 $2");
/** A keyframe name that states its movement (`slide-up`, `zoom-in`, `pop`): an animation whose keyframes are not in the file is judged by it. */
const MOVER_NAME = /(?:^|[-_ ])(?:slide|translate|move|scale|grow|shrink|zoom|pop|bounce|drop|rise|fall|expand|collapse|drift|pan|shift)(?:[-_ ]|$)/i;
const moverName = (name) => MOVER_NAME.test(camelWords(name));

const GUARD = /prefers-reduced-motion|motion-reduce:|motion-safe:|reducedMotion|useReducedMotion/;
/**
 * True when the file carries the reduced-motion guard outside a comment: a CSS media query, a Tailwind
 * `motion-reduce:` / `motion-safe:` variant, framer's `MotionConfig reducedMotion` or a `useReducedMotion`
 * hook (a hook may live in a .ts file that is not a UI file). A comment that only mentions it is not a guard.
 */
export const hasReducedMotionGuard = (text, { jsx = true } = {}) => GUARD.test(mask(text, { markup: jsx }));

const SLOW_OK = /\b(?:modal|dialog|drawer|sheet|toast|overlay|menu)\w*/i;
const LOADER = /\b(?:spin|loader|progress|pulse|shimmer|marquee)\b/i;
const CUBIC = /cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g;
const overshoots = (m) => [2, 4].some((n) => Number(m[n]) < -0.1 || Number(m[n]) > 1.1);
/** [{ name, step, decls }] of the step blocks of every `@keyframes name`. */
function keyframeBlocks(ctx) {
  return ctx
    .blocks()
    .map((block) => {
      const keyframes = [...block.parents, block.selector].find((selector) => /^@keyframes\b/.test(selector));
      if (!keyframes) return null;
      return { name: keyframes.replace(/^@keyframes\s+/, "").split(/\s+/)[0], step: block.selector.trim(), decls: block.decls, declStart: block.declStart };
    })
    .filter(Boolean);
}

/** Line of the `@keyframes <name>` declaration, or null when the name is not declared in this file. */
function keyframesLine(ctx, name) {
  const m = new RegExp(`@keyframes\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).exec(ctx.structure);
  return m ? ctx.lineOf(m.index) : null;
}

/** Lines a block-based scan already reported: the line scan of the same rule skips them (inline styles and blocks never double-report). */
function blockLines(ctx, names, test) {
  const lines = new Set();
  for (const block of ctx.blocks()) {
    for (const d of findDecls(block.decls, names)) {
      if (test(d)) lines.add(ctx.lineOf(block.declStart + d.index));
    }
  }
  return lines;
}

/** [{ declared: every `@keyframes` name, movers: the ones that animate a movement property in any step }] */
function keyframeNames(ctx) {
  const frames = keyframeBlocks(ctx);
  return {
    declared: new Set(frames.map((frame) => frame.name)),
    movers: new Set(frames.filter((frame) => findDecls(frame.decls, MOVEMENT_PROPS).some((d) => isMovement(unprefix(d.name)))).map((frame) => frame.name)),
  };
}

/** Whether a transition value animates a movement property (`var(--x)` is resolved through `vars`). */
function transitionMoves(value, vars) {
  return layers(value).some((layer) => {
    let prop = firstWord(layer);
    for (let n = 0; n < 3 && prop.startsWith("var("); n++) prop = firstWord(vars.get(prop.slice(4, -1).trim()) ?? "") || prop;
    return isMovement(prop === "all" ? "" : unprefix(prop));
  });
}

// Tailwind: a movement transition/animation class (spin/pulse and the tailwindcss-animate in/out/fade are opacity-only; `hover:` variants included)
const TW_MOVEMENT = /(?<![\w-])(?:[\w-]+:)*transition-transform\b|(?<![\w-])transition-\[[^\]]*\b(?:transform|translate|scale|top|left|height|filter)\b|(?<![\w-])(?:[\w-]+:)*animate-(?!(?:spin|pulse|none|in|out|fade-in|fade-out)(?![\w-]))[\w-]+/;
const FRAMER_MOVEMENT = /\b(?:animate|whileHover|whileTap|whileFocus|whileDrag|exit|initial)=\{\{[^}]*\b(?:x|y|scale|rotate|top|left|right|bottom|height|width)\s*:/;
const MOTION_DECLS = ["transition", "transition-property", "animation", "animation-name"];

/**
 * First movement in a file: { line, what } or null (a11y.reduced-motion-absent, check.mjs).
 * With `addedLines` (a Set of line numbers) only those lines count, so a change set is judged by what it adds.
 * Keyframes count through the `animation` that uses them (any step that animates a movement property, or,
 * when the keyframes are not in this file, a name that states the movement such as `slide-up`);
 * `transition: all` is not movement here.
 */
export function findMovementIn(ctx, addedLines = null) {
  const counts = (line) => addedLines === null || addedLines.has(line);
  const { declared, movers } = keyframeNames(ctx);
  const vars = customProperties(ctx);
  const moves = (name, value) =>
    name.startsWith("transition")
      ? transitionMoves(value, vars)
      : value.split(/[\s,]+/).some((tok) => movers.has(tok) || (!declared.has(tok) && !tok.startsWith("var(") && moverName(tok)));
  for (const block of ctx.blocks()) {
    for (const d of findDecls(block.decls, MOTION_DECLS, { multiline: true })) {
      const line = ctx.lineOf(block.declStart + d.index);
      if (!counts(line)) continue;
      if (moves(d.name, d.value)) return { line, what: `${d.name}: ${d.value.slice(0, 40)}` };
    }
  }
  let hit = null;
  const stop = (line, what) => {
    if (!hit) hit = { line, what };
  };
  ctx.eachCodeLine((line, text) => {
    if (hit || !counts(line)) return;
    // a declaration inside a template literal (styled-components) is invisible to the block view
    const decl = /\b(?:transition|transition-property|animation|animation-name)\s*:\s*([^;}]+)/g;
    for (const m of text.matchAll(decl)) {
      if (moves(m[0].split(":")[0].trim(), m[1])) return stop(line, text.trim().slice(0, 40));
    }
    if (FRAMER_MOVEMENT.test(text)) return stop(line, text.trim().slice(0, 40));
    if (TW_MOVEMENT.test(text)) stop(line, text.trim().slice(0, 40));
  });
  return hit;
}

const MARQUEE_NAME = /^(?:marquee(?:-(?:vertical|horizontal|left|right|up|down))?|scroll|scroll-(?:left|right|up|down))$/i;
const isMarquee = (token) => MARQUEE_NAME.test(token);
const TW_MARQUEE = /(?<![\w-])(?:[\w-]+:)*animate-(marquee(?:-(?:vertical|horizontal|left|right|up|down))?|scroll|scroll-(?:left|right|up|down))(?![\w-])/g;

export const marquee = {
  id: "slop.marquee",
  severity: "error",
  fix: "stop the text from moving: show it in a static list or let the user scroll it",
  scan(ctx) {
    const used = new Set();
    ctx.eachCodeLine((line, text) => {
      const hit = [...text.matchAll(TW_MARQUEE)].map((m) => ({ full: m[0], name: m[0].split("animate-").pop() })).find((m) => isMarquee(m.name));
      if (hit) ctx.emit(line, `marquee animation (${hit.full.trim()})`);
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["animation", "animation-name"])) {
        const tok = d.value.split(/[\s,]+/).find(isMarquee);
        if (tok) {
          used.add(tok);
          ctx.emit(ctx.lineOf(block.declStart + d.index), `marquee animation (${tok})`);
        }
      }
    }
    // keyframes declared but never used by an animation declaration: reported once, at the `@keyframes` line
    for (const name of new Set(keyframeBlocks(ctx).map((frame) => frame.name))) {
      if (isMarquee(name) && !used.has(name)) ctx.emit(keyframesLine(ctx, name) ?? 1, `marquee keyframes (@keyframes ${name})`);
    }
  },
};

export const bounceEasing = {
  id: "slop.bounce-easing",
  severity: "warn",
  fix: "use the ease-out token for entrances; keep bounce for a rare, deliberate moment",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/\banimate-(?:\[[^\]]*\bbounce\b[\w\s]*\]|[\w-]*bounce[\w-]*)/.test(text)) return ctx.emit(line, "bounce animation (animate-bounce)");
      const spring = /\bbounce\s*:\s*(\d*\.?\d+)(?![\d.])/.exec(text);
      if (spring && Number(spring[1]) > 0) return ctx.emit(line, `bounce ${spring[1]} in a spring transition`);
      if (/\bease-(?:in|out|in-out)-back\b|\bease-elastic\b|\beasing\s*:\s*["'`][\w-]*elastic/.test(text)) return ctx.emit(line, "back/elastic easing");
      const array = /\bease\s*:\s*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]/.exec(text);
      const over = [...text.matchAll(CUBIC)].find(overshoots) ?? (array && overshoots(array) ? array : null);
      if (over) ctx.emit(line, `overshooting ${over[0].startsWith("ease") ? `ease array (${over.slice(1).join(", ")})` : `cubic-bezier(${over.slice(1).join(", ")})`}`);
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["animation", "animation-name"]).filter((d) => /\bbounce/i.test(d.value))) {
        ctx.emit(ctx.lineOf(block.declStart + d.index), `bounce animation (${d.value.split(/\s+/)[0]})`);
      }
    }
  },
};

export const easeIn = {
  id: "slop.ease-in",
  severity: "warn",
  fix: "enter with ease-out (opacity or transform), move with ease-in-out; never ease-in alone on UI",
  scan(ctx) {
    const isEaseIn = (d) => /\bease-in\b(?!-)/.test(d.value) || /cubic-bezier\(\s*0?\.42\s*,\s*0\s*,\s*1\s*,\s*1\s*\)/.test(d.value);
    const names = ["transition", "animation", "transition-timing-function", "animation-timing-function"];
    const reported = blockLines(ctx, names, isEaseIn);
    ctx.eachCodeLine((line, text) => {
      if (!reported.has(line) && /(?<![\w-])ease-in(?![\w-])/.test(text)) ctx.emit(line, "ease-in on a UI transition");
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, names).filter(isEaseIn)) ctx.emit(ctx.lineOf(block.declStart + d.index), `ease-in timing (${d.value.slice(0, 40)})`);
    }
  },
};

const DURATION_DECL = ["transition", "animation", "transition-duration", "animation-duration"];
/** Durations of a Tailwind line: `duration-500`, `duration-[350ms]`, `animate-[pop_400ms_ease-out]`. */
function twDurations(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\w-])(?:[\w-]+:)*(duration|animate)-\[([^\]]*)\]|(?<![\w-])(?:[\w-]+:)*duration-(\d+)(?![\w.])/g)) {
    const value = m[2]?.replace(/_/g, " ") ?? `${m[3]}ms`;
    out.push(...layerDurations(value).filter((n) => n !== null));
  }
  return out;
}

export const slowUiAnimation = {
  id: "slop.slow-ui-animation",
  severity: "warn",
  fix: "keep UI feedback under 300 ms; only modals, drawers, sheets and toasts may take up to 500 ms",
  scan(ctx) {
    const limitFor = (label) => (SLOW_OK.test(camelWords(label)) ? 500 : 300);
    ctx.eachCodeLine((line, text) => {
      const ms = twDurations(text);
      const limit = limitFor(text);
      if (!/\binfinite\b/.test(text) && !LOADER.test(text) && ms.some((n) => n > limit)) ctx.emit(line, `animation longer than ${limit} ms`);
    });
    for (const block of ctx.blocks()) {
      const label = [...block.parents, block.selector].join(" ");
      for (const d of findDecls(block.decls, DURATION_DECL)) {
        if (/\binfinite\b/.test(d.value) || LOADER.test(d.value)) continue;
        const limit = limitFor(label);
        const ms = layerDurations(d.value).filter((n) => n !== null);
        if (ms.some((n) => n > limit)) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name} of ${Math.max(...ms)} ms exceeds the ${limit} ms UI budget`);
      }
    }
  },
};

const SCALE_ZERO = /scale\(\s*0\s*\)|^\s*0\s*(?:!important)?$/;
const TW_SCALE_TOGGLE = /(?<![\w-])scale-0(?![\w.])/;

export const scaleZero = {
  id: "slop.scale-zero",
  severity: "warn",
  fix: "enter from scale(0.95) with opacity 0 instead of scale(0)",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (/\b(?:initial|from|hidden)\s*[:=]\s*\{[^}]*\bscale\s*:\s*0(?![\d.])/.test(text) || /\binitial\s*=\s*["'`]scale-0["'`]/.test(text)) ctx.emit(line, "entrance from scale(0)");
      // a base `scale-0` that a state class opens (`data-[state=open]:scale-100`)
      if (TW_SCALE_TOGGLE.test(text) && /\bscale-(?:100|9\d)\b|data-\[state=/.test(text)) ctx.emit(line, "entrance from scale(0)");
    });
    // the finding sits on the scale(0) declaration, whether the step block is written on one line or several
    for (const frame of keyframeBlocks(ctx)) {
      if (!/^(?:from|0%)$/.test(frame.step)) continue;
      const zero = findDecls(frame.decls, ["transform", "scale"]).find((d) => SCALE_ZERO.test(d.value));
      if (zero) ctx.emit(ctx.lineOf(frame.declStart + zero.index), `keyframes ${frame.name} starts at scale(0)`);
    }
    // a closed state (`transform: scale(0)`) that another rule opens: the class-toggle entrance
    for (const block of ctx.blocks()) {
      if ([...block.parents, block.selector].some((s) => /^@keyframes\b/.test(s))) continue;
      const zero = findDecls(block.decls, ["transform", "scale"]).find((d) => SCALE_ZERO.test(d.value));
      if (!zero) continue;
      const base = block.selector.trim().replace(/::?(?:before|after)$/g, "").trim();
      const opened = ctx.blocks().some((other) => other !== block && other.selector !== base && other.selector.replace(/::?(?:before|after)$/g, "").startsWith(base) && findDecls(other.decls, ["transform", "scale"]).some((d) => /scale\(\s*1(?:\.0+)?\s*\)|^\s*1\s*$/.test(d.value)));
      if (opened) ctx.emit(ctx.lineOf(block.declStart + zero.index), "closed state at scale(0), opened by a state class (entrance from zero)");
    }
  },
};

// a transition that covers box-shadow: named, `all`, or (shorthand) no property at all
const SHADOW_LAYER = (layer) => {
  const first = firstWord(layer);
  return first === "box-shadow" || first === "all" || toMs(first) !== null || /^(?:ease|linear|step|cubic-bezier)/.test(first);
};
// Tailwind: `transition-shadow`, `transition-all`, the bare `transition` (its property list includes box-shadow), `transition-[…box-shadow…]`
const TW_SHADOW_TRANSITION = /(?<![\w-])(?:[\w-]+:)*(transition-shadow|transition-all|transition-\[[^\]]*\bbox-shadow\b[^\]]*\]|transition)(?![\w\[:-])/g;
// a shadow change on an interaction state: `hover:shadow-lg`, `focus-visible:shadow-md`, `group-hover:shadow`, `data-[state=open]:shadow-none`
const TW_STATE_SHADOW =
  /(?<![\w-])(?:[\w-]+:)*(?:hover|focus|focus-visible|focus-within|active|group-hover|group-focus|peer-hover|peer-focus|open|data-\[[^\]]*\]|aria-\[[^\]]*\]):!?shadow(?:-[\w[\]/.#(),%-]+)?(?![\w-])/;
const STATE_SUFFIX = /(?::(?:hover|focus|focus-visible|focus-within|active)|\.(?:open|is-open|active|show|expanded|selected)|\[data-state=[^\]]*\]|\[aria-[\w-]+=[^\]]*\])+$/;
const selectorParts = (selector) => selector.split(",").map((part) => part.trim()).filter(Boolean);

/**
 * slop.animated-shadow: a transition or animation that really animates box-shadow (a repaint on every frame).
 *   - Tailwind: a class expression (className, a className prop, a cn()/clsx() call) or line with `transition-shadow`,
 *     `transition-all`, the bare `transition` or `transition-[…box-shadow…]` AND a shadow utility on an interaction
 *     state (`hover:shadow-*`, `focus-visible:shadow-*`, `active:`, `group-hover:`, `data-[state=…]:`).
 *   - CSS: `transition`/`transition-property` naming box-shadow or all (or a shorthand with no property) AND a state rule
 *     of the same selector (`:hover`, `:focus`, `:focus-visible`, `:active`, `.open`, `[data-state=…]`) that sets box-shadow.
 *   - an `animation` whose `@keyframes` (in the file) declare box-shadow.
 * Colour, border-radius and focus-ring (`ring-*`) transitions are not shadow animations.
 */
export const animatedShadow = {
  id: "slop.animated-shadow",
  severity: "warn",
  fix: "animate transform and opacity only; cross-fade a pseudo-element for a shadow change",
  scan(ctx) {
    if (ctx.kind !== "css") {
      const scopes = ctx.classScopes();
      let lineStart = 0;
      ctx.eachCodeLine((line, text) => {
        const at = lineStart;
        lineStart += text.length + 1;
        for (const m of text.matchAll(TW_SHADOW_TRANSITION)) {
          const scope = scopes.find(([a, b]) => at + m.index >= a && at + m.index < b);
          // the bare word `transition` is a class only inside a class expression (prose says it too)
          if (m[1] === "transition" && !scope) continue;
          const where = scope ? ctx.code.slice(scope[0], scope[1]) : text;
          if (TW_STATE_SHADOW.test(where)) ctx.emit(line, `${m[1]} with a shadow change on hover/focus (box-shadow is animated)`);
        }
      });
    }
    const blocks = ctx.blocks().filter((block) => ![...block.parents, block.selector].some((s) => /^@keyframes\b/.test(s)));
    const stateShadow = new Set();
    for (const block of blocks) {
      if (findDecls(block.decls, ["box-shadow"]).length === 0) continue;
      for (const part of selectorParts(block.selector)) if (STATE_SUFFIX.test(part)) stateShadow.add(part.replace(STATE_SUFFIX, ""));
    }
    for (const block of blocks) {
      if (!selectorParts(block.selector).some((part) => stateShadow.has(part))) continue;
      for (const d of findDecls(block.decls, ["transition", "transition-property"])) {
        const covers = d.name === "transition-property" ? layers(d.value).some((layer) => ["box-shadow", "all"].includes(firstWord(layer))) : layers(d.value).some(SHADOW_LAYER);
        if (covers) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name}: ${d.value.trim().slice(0, 40)} animates box-shadow (a hover/focus rule changes it)`);
      }
    }
    const shadowFrames = new Set(keyframeBlocks(ctx).filter((frame) => findDecls(frame.decls, ["box-shadow"]).length > 0).map((frame) => frame.name));
    if (shadowFrames.size === 0) return;
    for (const block of blocks) {
      for (const d of findDecls(block.decls, ["animation", "animation-name"])) {
        const name = d.value.split(/[\s,]+/).find((token) => shadowFrames.has(token));
        if (name) ctx.emit(ctx.lineOf(block.declStart + d.index), `animation ${name} animates box-shadow (@keyframes ${name})`);
      }
    }
  },
};
const STATE_SELECTOR = /:(?:hover|active|focus|focus-within|focus-visible)\b|\.(?:open|show|is-open|active|visible|opened|expanded|in|collapse)\b|\[data-state=["']?(?:open|open(?:ed)?|visible|active|showing)["']?\]|\[aria-(?:expanded|selected|checked|hidden)=["']?(?:true|false)["']?\]/i;
const TW_STATE_ANIMATE = /(?<![\w-])(?:hover:|group-hover:|focus:|data-\[state=[^\]]*\]:|aria-\[[^\]]*\]:|open:|active:|group-open:)[\w-]*animate-[\w-]+/;

export const keyframeToggle = {
  id: "slop.keyframe-toggle",
  severity: "warn",
  fix: "use a transition (it retargets) or @starting-style for the entrance; never restart keyframes on a toggle",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const hit = TW_STATE_ANIMATE.exec(text);
      if (hit) ctx.emit(line, `animation toggled by a state (${hit[0].trim()})`);
    });
    for (const block of ctx.blocks()) {
      if (!STATE_SELECTOR.test(block.selector)) continue;
      for (const d of findDecls(block.decls, ["animation", "animation-name"])) ctx.emit(ctx.lineOf(block.declStart + d.index), `animation on a state selector (${block.selector.trim().slice(0, 40)})`);
    }
  },
};

export const willChangeAll = {
  id: "slop.will-change-all",
  severity: "warn",
  fix: "name the one property that jumps (will-change: transform) and only after a jump was seen",
  scan(ctx) {
    const isAll = (d) => /^all\b/.test(d.value.trim());
    const reported = blockLines(ctx, ["will-change"], isAll);
    ctx.eachCodeLine((line, text) => {
      if (!reported.has(line) && /\bwill-change-all\b/.test(text)) ctx.emit(line, "will-change: all");
    });
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["will-change"]).filter(isAll)) ctx.emit(ctx.lineOf(block.declStart + d.index), "will-change: all");
    }
  },
};

// a hover that moves or repositions (colour and background hovers are legitimate feedback on every input)
const HOVER_MOVE = ["transform", "translate", "scale", "rotate", "top", "left", "right", "bottom", "inset", "margin", "padding", "background-position"];
const HOVER_MOVE_RE = new RegExp(`^(?:${HOVER_MOVE.join("|")})(?:-|$)`);
const GATED = /@media[^{]*\(\s*(?:hover\s*:\s*hover|any-hover\s*:\s*hover|pointer\s*:\s*fine)\s*\)|@media[^{]*not all and \(pointer\s*:\s*coarse\)/;
const TW_HOVER = /(?<![\w-])(?:[\w-]+:)*hover:(?:!)?(?:scale|translate|-translate|rotate|top|left|right|bottom|inset|margin)[\w.\[\]/%!-]*/g;
const TW_HOVER_ARBITRARY = /(?<![\w-])\[&:hover\]:(?:scale|translate|-translate|rotate|top|left|right|bottom|inset)[\w.\[\]/%!-]*/g;

export const ungatedHover = {
  id: "slop.ungated-hover",
  severity: "warn",
  fix: "wrap hover movement in @media (hover: hover) and (pointer: fine), or drop it on touch layouts",
  scan(ctx) {
    const major = ctx.env?.tailwindMajor ?? null;
    if (ctx.kind !== "css" && major !== null && major < 4) {
      ctx.eachCodeLine((line, text) => {
        const hit = [...text.matchAll(TW_HOVER), ...text.matchAll(TW_HOVER_ARBITRARY)].map((m) => m[0])[0];
        if (hit) ctx.emit(line, `ungated hover movement (${hit}) under Tailwind ${major}`);
      });
    }
    for (const block of ctx.blocks()) {
      if (!/:hover\b/.test(block.selector)) continue;
      if (block.parents.some((p) => GATED.test(p))) continue;
      const moved = findDecls(block.decls, HOVER_MOVE).filter((d) => HOVER_MOVE_RE.test(d.name));
      if (moved.length > 0) ctx.emit(ctx.lineOf(block.declStart + moved[0].index), `:hover moves (${moved.map((d) => d.name).join(", ")}) outside a hover media query`);
    }
  },
};
