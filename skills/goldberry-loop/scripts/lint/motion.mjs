/**
 * slop.animated-layout — transitions and keyframes that animate layout properties.
 */
import { findDecls } from "./util.mjs";

const LAYOUT_PROPS = ["width", "height", "top", "left", "right", "bottom", "inset", "margin", "padding", "gap", "border-width"];
const isLayout = (prop) => prop === "all" || LAYOUT_PROPS.some((name) => prop === name || prop.startsWith(`${name}-`));
const splitLayers = (value) => value.split(",").map((layer) => layer.trim()).filter(Boolean);

export const animatedLayout = {
  id: "slop.animated-layout",
  severity: "warn",
  fix: "animate transform and opacity only; never width, height, top, left, right, bottom, inset, margin, padding, gap or border-width",
  scan(ctx) {
    if (ctx.kind !== "css") {
      ctx.eachCodeLine((line, text) => {
        const arbitrary = /\btransition-\[([^\]]*)\]/.exec(text);
        if (/\btransition-all\b/.test(text) || (arbitrary && isLayout(arbitrary[1].replace(/_/g, "-")))) {
          ctx.emit(line, "transition of layout properties (transition-all)");
        }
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
      for (const d of findDecls(block.decls, LAYOUT_PROPS)) {
        const name = keyframes.replace(/^@keyframes\s+/, "").split(/\s+/)[0];
        ctx.emit(ctx.lineOf(block.declStart + d.index), `keyframes ${name} animates ${d.name}`);
      }
    }
  },
};
