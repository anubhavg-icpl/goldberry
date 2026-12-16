/**
 * Markup rules:
 *   slop.heading-skip, a11y.img-alt, a11y.icon-button-name, a11y.positive-tabindex,
 *   a11y.outline-none, a11y.placeholder-as-label
 */
import { attrValue, findDecls, hasAttr, inRegexLiteral, scopeAt } from "./util.mjs";

export const headingSkip = {
  id: "slop.heading-skip",
  severity: "error",
  fix: "use the next heading level in order (h1 → h2 → h3); style the size with classes",
  scan(ctx) {
    let last = null;
    // JSX/HTML headings and createElement("h3", …) calls, in document order
    for (const tag of ctx.tags("h[1-6]")) {
      const level = Number(tag.name.slice(1));
      if (last !== null && level > last + 1 && level >= 3) {
        ctx.emit(tag.line, `heading skip (h${last} → h${level})`);
      }
      last = level;
    }
  },
};

export const imgAlt = {
  id: "a11y.img-alt",
  severity: "error",
  fix: 'add a meaningful alt, or alt="" for decorative images',
  scan(ctx) {
    for (const tag of ctx.tags("img")) {
      // an <img> spelled inside a regular-expression literal (`/<img [^>]*>/`) is not markup
      if (inRegexLiteral(ctx, tag.start)) continue;
      if (!hasAttr(tag.attrs, "alt")) ctx.emit(tag.line, "<img> without an alt attribute");
    }
  },
};

const NAME_ATTRS = ["aria-label", "aria-labelledby", "title"];
const ICON = /<svg\b|<i\b/;

export const iconButtonName = {
  id: "a11y.icon-button-name",
  severity: "error",
  fix: 'add aria-label naming the action (e.g. aria-label="Close")',
  scan(ctx) {
    for (const tag of ctx.tags("button")) {
      if (tag.selfClosing || NAME_ATTRS.some((name) => hasAttr(tag.attrs, name))) continue;
      const content = ctx.tagInner(tag);
      if (content === null) continue;
      if (!ICON.test(content) || /sr-only|visually-hidden/.test(content)) continue;
      // svg elements are opaque (a <title> inside names them); <i> is unwrapped so its text counts as the label.
      const text = content
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/g, "")
        .replace(/<\/?i\b[^>]*>/g, "")
        .replace(/<[^>]*>/g, "");
      if (/[A-Za-z0-9{]/.test(text)) continue;
      ctx.emit(tag.line, "icon-only button without an accessible name");
    }
  },
};

const TABINDEX = /\btab[iI]ndex\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g;

export const positiveTabindex = {
  id: "a11y.positive-tabindex",
  severity: "error",
  fix: "remove tabIndex (or use tabIndex={0}) so the DOM order decides",
  scan(ctx) {
    const report = (raw, line) => {
      const value = raw.trim();
      if (/^\+?\d+$/.test(value) && Number(value) > 0) ctx.emit(line, `positive tabIndex (${value})`);
    };
    for (const m of ctx.structure.matchAll(TABINDEX)) report(m[1] ?? m[2] ?? m[3] ?? "", ctx.lineOf(m.index));
    // createElement("div", { tabIndex: 2 }): the props object read as attributes
    for (const tag of ctx.tags("[\\w.:-]+").filter((t) => t.call)) {
      for (const m of tag.attrs.matchAll(TABINDEX)) report(m[1] ?? m[2] ?? m[3] ?? "", tag.line);
    }
  },
};

const FOCUS_STYLE = /\bring\b|\bfocus-visible:|\bfocus:/;
const TW_OUTLINE_NONE = /\b(?:[\w-]+:)*outline-none\b/g;
const FOCUS_RULE = /focus/i;
/** A visible focus style in a class expression: `focus-visible:ring*`, `focus-visible:outline*` (not -none), `focus:ring*`. */
const FOCUS_IN_SCOPE = /(?<![\w-])(?:[\w-]+:)*(?:focus-visible:(?:ring|outline(?!-none))|focus:ring)/;

export const outlineNone = {
  id: "a11y.outline-none",
  severity: "warn",
  fix: "keep a visible focus indicator: a focus-visible ring token, or an outline in a :focus rule",
  scan(ctx) {
    if (ctx.kind !== "css") {
      let lineStart = 0;
      ctx.eachCodeLine((line, text) => {
        const at = lineStart;
        lineStart += text.length + 1;
        if (/\boutline\s*:\s*["'`]?(?:none|0)\b/.test(text) && !/\bbox-?shadow\b|\bring\b/.test(text)) {
          ctx.emit(line, 'inline style outline: none without a focus style');
          return;
        }
        const hit = /\boutline-none\b/.exec(text);
        if (!hit) return;
        // `focus:outline-none` alone removes the indicator; a ring or another focus style on the line restores it.
        if (FOCUS_STYLE.test(text.replace(TW_OUTLINE_NONE, ""))) return;
        // … and so does a visible focus style anywhere in the same class expression (another cn()/clsx() argument, the next line)
        const scope = scopeAt(ctx.classScopes(), at + hit.index);
        if (scope && FOCUS_IN_SCOPE.test(ctx.code.slice(scope[0], scope[1]).replace(TW_OUTLINE_NONE, ""))) return;
        ctx.emit(line, "outline-none without a focus style in the same className");
      });
    }
    for (const block of ctx.blocks()) {
      const selectors = [...block.parents, block.selector].join(" ");
      for (const d of findDecls(block.decls, ["outline"]).filter((d) => /^(none|0)\b/.test(d.value.trim()))) {
        if (!FOCUS_RULE.test(selectors)) ctx.emit(ctx.lineOf(block.declStart + d.index), `outline: ${d.value.trim()} without a :focus rule for "${block.selector}"`);
      }
    }
  },
};

const LABEL_ATTRS = ["aria-label", "aria-labelledby", "name"];
// `htmlFor="q"` in JSX/HTML, `htmlFor: "q"` in a createElement props object
const LABELLED_BY = /\b(?:htmlFor|for)\s*[=:]\s*["']([^"']+)["']/g;

export const placeholderAsLabel = {
  id: "a11y.placeholder-as-label",
  severity: "warn",
  fix: "add a visible <label for> or an aria-label; a placeholder is not a label",
  scan(ctx) {
    const labelled = new Set([...ctx.code.matchAll(LABELLED_BY)].map((m) => m[1]));
    for (const tag of ctx.tags("input")) {
      if (!hasAttr(tag.attrs, "placeholder") || LABEL_ATTRS.some((name) => hasAttr(tag.attrs, name))) continue;
      const id = attrValue(tag.attrs, "id");
      if (id && labelled.has(id)) continue;
      const placeholder = attrValue(tag.attrs, "placeholder");
      ctx.emit(tag.line, `input with placeholder "${placeholder ?? ""}" but no label`);
    }
  },
};
