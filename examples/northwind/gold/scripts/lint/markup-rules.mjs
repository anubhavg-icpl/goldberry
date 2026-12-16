/**
 * Source-level accessibility rules adopted from jakubkrehel/skills better-accessibility and
 * mobile-native (MIT), restated:
 *   a11y.click-on-div, a11y.role-without-keyboard, a11y.viewport-zoom-disabled,
 *   a11y.user-select-none-body, a11y.input-font-under-16 (warn), slop.icon-hardcoded-color (warn)
 */
import { attrValue, findDecls, toPx } from "./util.mjs";

/** Click handlers in any framework: React `onClick`, HTML `onclick`, Vue `@click` / `:onClick`, Svelte `on:click`, Angular `(click)`. */
const CLICK = /\b(?:onClick|onclick|:onClick|@click|v-on:click|on:click|\(click\))\s*=/;
const KEY = /\b(?:onKey(?:Down|Up|Press)|onkey(?:down|up|press)|:onKey(?:Down|Up)|@key(?:down|up|press)|on:key(?:down|up|press)|\(key(?:down|up)\))\s*=/;
const SPREAD = /\{\s*\.\.\./;
const NATIVE = /^(?:button|a|input|select|textarea)$/;
const INTERACTIVE_ROLE = /^(?:button|tab|menuitem|menuitemcheckbox|menuitemradio|option|switch|checkbox|link|radio|treeitem)$/;
/** A handler that only stops the event: `(e) => e.stopPropagation()`, `e => e.preventDefault()` */
const STOP_ONLY = /^\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*\{?\s*(?:[\w$]+\.)*(?:stopPropagation|preventDefault)\(\)\s*;?\s*\}?\s*$/;
const QUOTED_ROLE = /["'`](button|tab|menuitem|menuitemcheckbox|menuitemradio|option|switch|checkbox|link|radio|treeitem)["'`]/;
const HANDLER_ATTRS = ["onClick", "onclick", ":onClick", "@click", "v-on:click", "on:click", "(click)"];
const roleOf = (attrs) => (attrValue(attrs, "role") ?? "").trim().replace(/^["'`]|["'`]$/g, "");
const handlerOf = (attrs) => HANDLER_ATTRS.map((name) => attrValue(attrs, name)).find((value) => value !== undefined);
const nameOf = (ctx, tag) => tag.name ?? ctx.structure.slice(tag.start + 1).match(/^\w+/)?.[0] ?? "";

export const clickOnDiv = {
  id: "a11y.click-on-div",
  severity: "error",
  fix: "use a <button> (or add role and an onKeyDown/onKeyUp handler): a div with onClick is not keyboard-operable",
  scan(ctx) {
    for (const tag of [...ctx.tags("div"), ...ctx.tags("span"), ...ctx.tags("li")]) {
      if (!CLICK.test(tag.attrs) || SPREAD.test(tag.attrs)) continue;
      // a backdrop is clickable and hidden on purpose; a wrapper that only stops bubbling has no action of its own
      if (/aria-hidden\s*=\s*(?:"true"|'true'|\{true\}|\{"true"\})/.test(tag.attrs)) continue;
      if (STOP_ONLY.test(handlerOf(tag.attrs) ?? "")) continue;
      if (/\brole\s*=/.test(tag.attrs) || KEY.test(tag.attrs)) continue;
      ctx.emit(tag.line, `<${nameOf(ctx, tag)} onClick> without role or key handler`);
    }
  },
};

export const roleWithoutKeyboard = {
  id: "a11y.role-without-keyboard",
  severity: "error",
  fix: "add onKeyDown (Enter and Space) alongside onClick, or use the native element the role stands for",
  scan(ctx) {
    const tags = ctx.tags("[\\w.]+");
    // tabs are arrow-key navigated by their tablist: the parent's key handler covers them
    const tablistWithKeys = tags.some((tag) => /^tablist$/.test(roleOf(tag.attrs)) && KEY.test(tag.attrs));
    for (const tag of tags) {
      const name = nameOf(ctx, tag);
      if (NATIVE.test(name) || SPREAD.test(tag.attrs)) continue;
      const role = roleOf(tag.attrs);
      if (!INTERACTIVE_ROLE.test(role) && !QUOTED_ROLE.test(role)) continue;
      if (role === "tab" && tablistWithKeys) continue;
      if (CLICK.test(tag.attrs) && !KEY.test(tag.attrs)) ctx.emit(tag.line, `role="${QUOTED_ROLE.exec(role)?.[1] ?? role}" with onClick but no key handler`);
    }
  },
};

// `maximum-scale=1`, `maximum-scale = 1.00`, `maximum-scale=${1}` (a template literal), `user-scalable=0|no`; the Next.js
// viewport export `maximumScale: 1, userScalable: false` (`maximumScale` only inside a `viewport` object: a map or a chart may have a scale of its own)
const ZOOM_DISABLED =
  /\bmaximum-scale\s*=\s*(?:["']|["']?\$\{\s*)?1(?:\.0+)?(?![\d.])|\buser-scalable\s*=\s*["']?(?:0|no)\b|\buserScalable\s*:\s*false\b|\bviewport\s*[:=]\s*\{[^}]*\bmaximumScale\s*:\s*1(?:\.0+)?(?![\d.])/;

export const viewportZoomDisabled = {
  id: "a11y.viewport-zoom-disabled",
  severity: "error",
  fix: 'remove user-scalable=no and maximum-scale=1 from the viewport meta (width=device-width, initial-scale=1 only)',
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      if (ZOOM_DISABLED.test(text)) ctx.emit(line, "viewport meta disables pinch zoom");
    });
  },
};

const GLOBAL = /^(?:body|html|:root|\*)$/;
const USER_SELECT = ["user-select", "-webkit-user-select", "-moz-user-select", "-ms-user-select"];

export const userSelectNoneBody = {
  id: "a11y.user-select-none-body",
  severity: "error",
  fix: "scope user-select: none to the control that needs it (a button label), never body/html/main",
  scan(ctx) {
    for (const tag of [...ctx.tags("body"), ...ctx.tags("main")]) {
      const at = tag.attrs.search(/(?<![\w-])select-none(?![\w-])/);
      if (at !== -1) ctx.emit(tag.call ? tag.line : tag.line + tag.attrs.slice(0, at).split("\n").length - 1, `select-none on <${nameOf(ctx, tag)}>`);
    }
    for (const block of ctx.blocks()) {
      const whole = block.selector.split(",").map((part) => part.trim()).filter(Boolean);
      if (whole.length === 0 || !whole.every((part) => GLOBAL.test(part))) continue;
      const decl = findDecls(block.decls, USER_SELECT).find((d) => /^none\b/.test(d.value.trim()));
      const apply = !decl && new RegExp(`@apply\\s+[^;]*\\bselect-none\\b`).exec(block.decls);
      if (decl) ctx.emit(ctx.lineOf(block.declStart + decl.index), `user-select: none on "${block.selector.trim()}"`);
      else if (apply) ctx.emit(ctx.lineOf(block.declStart + apply.index), `@apply select-none on "${block.selector.trim()}"`);
    }
  },
};

const SMALL_TEXT = /(?<![\w-])text-(?:xs|sm)\b|(?<![\w-])text-\[\s*([\d.]+(?:px|rem|em))\s*\]/g;
const BASE_TEXT = /(?<![\w-])text-(?:base|lg|xl|[2-9]xl)\b/;
const FORM_CONTROL = /^(?:input|textarea|select)(?![\w-])/i;
const NON_TEXT_INPUT = /\btype\s*=\s*["'`]?(?:checkbox|radio|range|submit|button|reset|file|color|hidden|image)\b/i;
/** The last compound selector of each comma part: `.form textarea:focus, input` -> ["textarea:focus", "input"]. */
const compounds = (selector) => selector.split(",").map((part) => part.trim().split(/[\s>+~]+/).filter(Boolean).pop() ?? "");
/** The text form controls a selector styles itself (`input`, `.form textarea`, `input[type="email"]`), in lowercase; not their placeholder (`::`), a button-like type or a class alone. */
const textControls = (selector) =>
  compounds(selector)
    .filter((compound) => FORM_CONTROL.test(compound) && !compound.includes("::") && !NON_TEXT_INPUT.test(compound.replace(/:not\([^)]*\)/g, "")))
    .map((compound) => compound.match(FORM_CONTROL)[0].toLowerCase());

export const inputFontUnder16 = {
  id: "a11y.input-font-under-16",
  severity: "warn",
  fix: "give inputs a 16px font (text-base) or override under @media (pointer: coarse); iOS zooms the page below 16px",
  scan(ctx) {
    for (const tag of [...ctx.tags("input"), ...ctx.tags("textarea"), ...ctx.tags("select")]) {
      if (NON_TEXT_INPUT.test(tag.attrs)) continue;
      const cls = attrValue(tag.attrs, "class") ?? attrValue(tag.attrs, "className") ?? "";
      const small = [...cls.matchAll(SMALL_TEXT)].map((m) => (m[1] ? `${toPx(m[1]) < 16}` : "true")).includes("true");
      if (small && !BASE_TEXT.test(cls)) ctx.emit(tag.line, "input with text under 16px");
    }
    // the element's own size: `input`, `.form textarea`, `input[type="email"]` count; `.field`, `input::placeholder` and `input[type="submit"]` do not
    const blocks = ctx.blocks();
    const coarseBlocks = blocks.filter((block) => block.parents.some((p) => /@media/.test(p) && /pointer\s*:\s*coarse/.test(p)));
    const coarse = new Set(coarseBlocks.flatMap((block) => textControls(block.selector)));
    for (const block of blocks) {
      const elements = textControls(block.selector);
      if (coarseBlocks.includes(block) || elements.length === 0 || elements.every((el) => coarse.has(el))) continue;
      for (const d of findDecls(block.decls, ["font-size"])) {
        const px = toPx(d.value);
        if (px !== null && px < 16) ctx.emit(ctx.lineOf(block.declStart + d.index), `${block.selector.trim().slice(0, 30)} font-size ${d.value.trim()} (under 16px)`);
      }
    }
  },
};

// `fill="#…|rgb(|hsl(|oklch("`, also as a declaration inside `style="fill:#…"`; case-insensitive (Illustrator exports `FILL=`)
const SVG_COLOR = /\b(?:fill|stroke)\s*=\s*(["'])(#[0-9a-fA-F]{3,8}|(?:rgb|hsl|oklch)a?\([^"'']*)\1|\bstyle\s*=\s*(["'])[^"'>]*\b((?:fill|stroke)\s*:\s*(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl|oklch)a?\()[^;"'>]*)/gi;

export const iconHardcodedColor = {
  id: "slop.icon-hardcoded-color",
  severity: "warn",
  fix: "use fill/stroke=\"currentColor\" (or a colour token) so the icon inherits the text colour",
  scan(ctx) {
    for (const tag of ctx.tags("svg")) {
      // a createElement("svg", …) call: its own props and its children, rendered as markup
      const close = tag.call ? -1 : ctx.structure.indexOf("</svg>", tag.end);
      const body = tag.call ? `<svg ${tag.attrs}>${tag.inner}` : ctx.code.slice(tag.start, close === -1 ? tag.end : close);
      const colors = [...body.matchAll(SVG_COLOR)];
      if (colors.length > 0) ctx.emit(tag.call ? tag.line : ctx.lineOf(tag.start + colors[0].index), `hard-coded icon colour (${[...new Set(colors.map((m) => m[2] ?? m[4]))].slice(0, 2).join(", ")})`);
    }
  },
};
