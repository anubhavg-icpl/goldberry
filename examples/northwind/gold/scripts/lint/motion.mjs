/**
 * slop.animated-layout — transitions and keyframes that animate layout properties.
 */
import { findDecls } from "./util.mjs";

const LAYOUT_PROPS = ["width", "height", "top", "left", "right", "bottom", "inset", "margin", "padding", "gap", "border-width"];
const isLayout = (prop) => prop === "all" || LAYOUT_PROPS.some((name) => prop === name || prop.startsWith(`${name}-`));
// the properties a keyframe block may animate as layout: the properties above and their longhands (`margin-left`, `padding-top`, `row-gap`)
const LAYOUT_IN_KEYFRAMES = [...LAYOUT_PROPS, "row-gap", "column-gap"];
const isLayoutLonghand = (prop) => LAYOUT_IN_KEYFRAMES.some((name) => prop === name || prop.startsWith(`${name}-`));
// a declaration at the start of its statement (never a `key: value` inside a value), with its index in the block
const DECLARATION = /(?<![^\s;{])([\w-]+)\s*:/g;
const splitLayers = (value) => value.split(",").map((layer) => layer.trim()).filter(Boolean);

export const animatedLayout = {
  id: "slop.animated-layout",
  severity: "warn",
  fix: "animate transform and opacity only; never width, height, top, left, right, bottom, inset, margin, padding, gap or border-width",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const arbitrary = /\btransition-\[[^\]]*\]/.exec(text)?.[0];
        // `transition-[width,height]` names a comma-separated property list, as in CSS
        const props = arbitrary?.slice("transition-[".length, -1).split(",").map((prop) => prop.trim().replace(/_/g, "-"));
        const layout = /\btransition-all\b/.test(text) ? "transition-all" : props?.some(isLayout) ? arbitrary : null;
        if (layout) ctx.emit(line, `transition of layout properties (${layout})`);
      });
    }
    for (const block of ctx.blocks()) {
      for (const d of findDecls(block.decls, ["transition", "transition-property"])) {
        const props = d.name === "transition" ? splitLayers(d.value).map((layer) => layer.split(/\s+/)[0]) : splitLayers(d.value);
        const layout = props.filter(isLayout);
        if (layout.length > 0) ctx.emit(ctx.lineOf(block.declStart + d.index), `${d.name} animates ${layout.join(", ")}`);
      }
      const keyframes = [...block.parents, block.selector].find((selector) => /^@keyframes\b/.test(selector));
      if (!keyframes) continue;
      const name = keyframes.replace(/^@keyframes\s+/, "").split(/\s+/)[0];
      for (const m of block.decls.matchAll(DECLARATION)) {
        if (isLayoutLonghand(m[1])) ctx.emit(ctx.lineOf(block.declStart + m.index), `keyframes ${name} animates ${m[1]}`);
      }
    }
  },
};
