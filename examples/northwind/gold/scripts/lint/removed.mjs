/**
 * removed.mjs — a11y.removed-signal (warn), adopted from jakubkrehel/skills interface-review
 * "read the `-` side" (MIT): an accessibility signal removed from a changed UI file with no added
 * line in the change set carrying the same attribute or an equivalent. A diff heuristic that flags
 * for a human; the render-based diff.aria.name-loss stays the veto.
 *
 *   removedSignals(removed, added, file) -> [{ line, message, snippet }]
 *   `removed` / `added` = [{ line, text }] from changed-lines.mjs; `added` is the pool of the `+` lines of
 *   every changed file (a component moved to a new file carries its label there); `line` is the removed
 *   line's number in the file at base, and `file` (the removed lines' file) decides how comments are read.
 */
import { mask } from "./util.mjs";

/** signal -> added-line patterns that replace it (the signal itself always does). */
const EQUIVALENT = {
  "aria-label": /aria-label|aria-labelledby|\bhtmlFor\b|\bfor\s*=|<label\b|\btitle\s*=/,
  "aria-labelledby": /aria-labelledby|aria-label/,
  "aria-describedby": /aria-describedby|aria-errormessage|aria-description/,
  "aria-live": /aria-live|role\s*=\s*["'`]?(?:alert|status|log|marquee)/,
  "alt=": /\balt\s*=|aria-label|aria-labelledby|\btitle\s*=|aria-hidden|role\s*=\s*["'`]?(?:presentation|none)/,
  "<label": /<label\b|\bhtmlFor\b|\bfor\s*=|aria-label|aria-labelledby/,
  htmlFor: /\bhtmlFor\b|\bfor\s*=|aria-label|aria-labelledby/,
  ":focus-visible": /:focus|focus-visible:|focus:|\boutline\b(?!-)|box-shadow|\bring\b/,
  outline: /\boutline\b(?!-)|box-shadow|\bring\b|:focus/,
  tabindex: /tab[iI]ndex\s*=|<[A-Z][\w.]*\b|<(?:button|a|input|select|textarea)\b/,
  "prefers-reduced-motion": /prefers-reduced-motion|motion-reduce:|motion-safe:|reducedMotion|useReducedMotion/,
  "prefers-contrast": /prefers-contrast/,
  "lang=": /\blang\s*=/,
  "dir=": /\bdir\s*=/,
  "overflow-wrap": /overflow-wrap|overflowWrap|word-break|word-wrap/,
  "tabular-nums": /tabular-nums|font-variant-numeric/,
};
/** A removed `role="x"` that a native element now provides. */
const NATIVE_FOR_ROLE = {
  dialog: /<dialog\b/,
  complementary: /<aside\b/,
  img: /<img\b|<svg\b/,
  button: /<(?:button|a|input)\b/,
  link: /<a\b/,
  navigation: /<nav\b/,
  main: /<main\b/,
  banner: /<header\b/,
  contentinfo: /<footer\b/,
  listitem: /<li\b/,
  option: /<option\b/,
  checkbox: /<input[^>]*type=["'`]?checkbox/,
  switch: /<input[^>]*type=["'`]?(?:checkbox|radio)/,
  heading: /<h[1-6]\b/,
  list: /<(?:ul|ol)\b/,
  table: /<table\b/,
  row: /<tr\b/,
  cell: /<td\b/,
  group: /<(?:fieldset|details)\b/,
  search: /<search\b/,
  form: /<form\b/,
  article: /<article\b/,
  region: /<section\b/,
  presentation: /aria-hidden/,
  none: /aria-hidden/,
};
const COMPONENT_OR_NATIVE = /role\s*=|<[A-Z][\w.]*\b|<(?:button|a|input|select|textarea|nav|main|header|footer|section|aside|dialog|ul|ol|li|article|form|fieldset|details|search|h[1-6]|p|img|svg|table|tr|td|option|label)\b/;

const CSS = /\.(?:css|scss|sass|less|vue|svelte)$/;
const HASH_COMMENT = /\.(?:py|rb|sh|ya?ml|toml|cfg|ini)$/;

/** `lang=` / `dir=` only inside a tag: on a `<tag … lang=` line, or as a bare attribute line of a multi-line tag (never a `const lang =`). */
const IN_TAG = (name) => new RegExp(`<[A-Za-z][^<>]*\\s${name}\\s*=|^\\s*${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|\\{[^{}]*\\})\\s*$`);
const SIGNALS = [
  [/aria-label\b/, "aria-label"],
  [/aria-labelledby\b/, "aria-labelledby"],
  [/aria-describedby\b/, "aria-describedby"],
  [/aria-live\b/, "aria-live"],
  [/\brole\s*=/, "role="],
  [/\balt\s*=/, "alt="],
  [/<label\b/, "<label"],
  [/\bhtmlFor\b/, "htmlFor"],
  [/:focus-visible\b/, ":focus-visible"],
  [/\boutline\b(?!-)/, "outline"],
  [/\btab[iI]ndex\s*=/, "tabindex"],
  [/prefers-reduced-motion/, "prefers-reduced-motion"],
  [/prefers-contrast/, "prefers-contrast"],
  [IN_TAG("lang"), "lang="],
  [IN_TAG("dir"), "dir="],
  [/overflow-wrap|\boverflowWrap\b/, "overflow-wrap"],
  // a utility class lives inside a string (`className="tabular-nums"`): read from the comment-free text, not the structure
  [/tabular-nums/, "tabular-nums", "text"],
];
/** A removed `outline: none` / `outline-none` reset removes nothing worth keeping. */
const OUTLINE_RESET = /^\s*outline\s*:\s*(?:none|0)\b|^\s*["'`]?outline-(?:none|\[0)/;
/** A complete element on one line: `<tag …>…</tag>` or `<tag … />`. */
const WHOLE_ELEMENT = /^\s*(?:return\s+)?<([A-Za-z][\w.]*)\b[^<>]*(?:\/>|>.*<\/\1>)\s*;?\s*$/;
/** A line whose element carries visible words: the accessible name a removed aria-label was replaced by. */
const VISIBLE_TEXT = />[^<>{}]*[A-Za-z]{3,}[^<>{}]*<\/[\w.]+>/;

const roleValue = (text) => /\brole\s*=\s*(?:"([^"]*)"|'([^']*)'|\{(?:"([^"]*)"|'([^']*)')\})/.exec(text);
const openedTag = (text) => /^\s*(?:return\s+)?<([A-Za-z][\w.]*)/.exec(text)?.[1];

export function removedSignals(removed, added, file = "") {
  const css = CSS.test(file);
  const findings = [];
  const seen = new Set();
  const addedText = added.map((l) => l.text).join("\n");
  // a `+` comment naming the signal ("// aria-label pending copy") is not a replacement
  const addedCode = maskComments(addedText, file);
  const opened = new Set(added.map((l) => openedTag(l.text)).filter(Boolean));
  for (const { line, text } of removed) {
    if (isComment(text, css, file)) continue;
    // a whole element deleted outright (the change opens no element of that name) removes nothing silently
    const whole = !css && WHOLE_ELEMENT.exec(text);
    if (whole && !opened.has(whole[1])) continue;
    // a signal is markup or CSS, never the content of a JS string (a focus-trap selector mentions `tabindex`)
    const views = { structure: mask(text, { strings: true, markup: !css }), text: mask(text, { markup: !css }) };
    for (const [re, name, view = "structure"] of SIGNALS) {
      if (!re.test(views[view]) || seen.has(name)) continue;
      if (name === "outline" && OUTLINE_RESET.test(text)) continue;
      const role = name === "role=" ? roleValue(text) : null;
      const restored =
        (name !== "lang=" && name !== "dir=" && re.test(addedCode)) ||
        (EQUIVALENT[name] && EQUIVALENT[name].test(addedCode)) ||
        (name === "role=" && (COMPONENT_OR_NATIVE.test(addedCode) || (role && (NATIVE_FOR_ROLE[(role[1] ?? role[2] ?? role[3] ?? role[4])] ?? /^$/).test(addedCode)))) ||
        // an icon button whose name is now its visible text: the same tag, opened on an added line, with words in it
        (name === "aria-label" && added.some((l) => (!whole || openedTag(l.text) === whole[1]) && VISIBLE_TEXT.test(l.text)));
      if (restored) continue;
      seen.add(name);
      findings.push({ line, message: `${name.replace(/=$/, "")} removed with no replacement (was line ${line})${role ? `: role="${role[1] ?? role[2] ?? role[3] ?? role[4]}"` : ""}`, snippet: text.trim().slice(0, 160) });
    }
  }
  return findings;
}

function isComment(text, css, file) {
  if (text.trim() === "") return true;
  if (!css && /^\s*\{?\s*\/[/*]|^\s*\*/.test(text)) return true;
  if (!css && HASH_COMMENT.test(file) && /^\s*#/.test(text)) return true;
  return false;
}

/** The text with comments blanked (JS/JSX/CSS comments; a `#` in CSS is an id selector, not a comment). */
function maskComments(text, file) {
  const block = text.replace(/\/\*[\s\S]*?\*\//g, "");
  if (CSS.test(file)) return block;
  const hashed = HASH_COMMENT.test(file) ? block.replace(/^\s*#.*$/gm, "") : block;
  return hashed.replace(/^\s*\/\/.*$/gm, "");
}
