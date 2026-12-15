/**
 * Copy rules: slop.placeholder-name, slop.lorem-ipsum, slop.vague-error, slop.generic-heading.
 * Each fires on text that reaches the UI (string literals, JSX/HTML text); comments are never flagged.
 */
import { escapeRegExp, inUiText } from "./util.mjs";

export const PLACEHOLDER_NAMES = [
  "John Doe",
  "Jane Doe",
  "John Smith",
  "Jane Smith",
  "Sarah Johnson",
  "Alice Johnson",
  "Bob Smith",
  "Example Company",
  "Acme Inc",
  "Acme Corporation",
  "Max Mustermann",
  "Test User",
];

const escape = (s) => escapeRegExp(s);
const bounded = (phrase) => `(?<![\\w$])(${escape(phrase)})(?![\\w$])`;
/** One anchored regex per phrase, compiled once per scan (a per-line compile made placeholder-name the slowest rule). */
const phrasePatterns = (phrases, flags) => phrases.map((phrase) => new RegExp(bounded(phrase), flags));
/** The first phrase, in list order, that occurs on the line with word boundaries on both sides. */
const findPhrase = (text, patterns) => patterns.map((re) => re.exec(text)?.[1]).find(Boolean) ?? null;

export const placeholderName = {
  id: "slop.placeholder-name",
  severity: "error",
  fix: "use a real noun from the spec (a needs-decision when the spec names none)",
  scan(ctx) {
    const phrases = phrasePatterns([...PLACEHOLDER_NAMES, ...(ctx.settings.slop.extraPlaceholders ?? []).map(String)], "");
    ctx.eachCodeLine((line, text) => {
      const hit = findPhrase(text, phrases);
      if (hit) ctx.emit(line, `placeholder name "${hit}"`);
    });
  },
};

const LOREM = /\blorem\s+ipsum\b|\bdolor\s+sit\s+amet\b|\bconsectetur\s+adipiscing\b|\bculpa\s+qui\s+officia\b|\blorem\b/i;

export const loremIpsum = {
  id: "slop.lorem-ipsum",
  severity: "error",
  fix: "replace the filler with real copy from the spec (a needs-decision when the copy is unspecified)",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const m = LOREM.exec(text);
      if (m) ctx.emit(line, `lorem-ipsum filler ("${m[0].trim()}")`);
    });
  },
};

const VAGUE = /\bsomething went wrong\b|\ban error occurred\b|\bunknown error\b/i;

export const vagueError = {
  id: "slop.vague-error",
  severity: "error",
  fix: 'say what failed and what to do next, e.g. "Could not save the report: the title is required."',
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const m = VAGUE.exec(text);
      if (m) ctx.emit(line, `vague error message ("${m[0]}")`);
    });
  },
};

export const GENERIC_HEADINGS = [
  "Welcome to the future of",
  "Unlock the power of",
  "Supercharge your",
  "Seamlessly",
  "Elevate your",
  "Revolutionize",
  "Game-changer",
  "Next-generation",
  "Cutting-edge",
  "In today's fast-paced world",
  "Look no further",
  "Dive into the world of",
  "Harness the power of",
];
// Apostrophes may be typed as ’; hyphens may be spaces.
// The separator is grouped: an ungrouped `-| ` made "Next-generation" the two alternatives `Next-` and ` generation`,
// so `/next-status` and `class="…-next-btn"` were reported as generic copy.
const loose = (phrase) => escape(phrase).replace(/'/g, "['’]").replace(/-/g, "(?:-| )");

export const genericHeading = {
  id: "slop.generic-heading",
  severity: "error",
  fix: 'write copy that names the page content, e.g. "Your open invoices"',
  scan(ctx) {
    const re = new RegExp(`(?<![\\w])(${GENERIC_HEADINGS.map(loose).join("|")})`, "i");
    ctx.eachCodeLine((line, text) => {
      const m = re.exec(text);
      if (m) ctx.emit(line, `generic AI copy ("${m[1]}")`);
    });
  },
};

// `unlock` only in its marketing sense (`unlock unlimited …`): `Unlock record` names an action
const BUZZWORDS = /(?<![\w$])(effortless(?:ly)?|unleash\w*|empower\w*|ever-evolving|seamless|unlock(?:ing|s)?\s+(?:unlimited|instant|next[- ]level|a new))(?![\w$])/gi;
const genericPattern = () => new RegExp(`(?<![\\w])(${GENERIC_HEADINGS.map(loose).join("|")})`, "gi");

/**
 * Marketing buzzwords in text that reaches the UI — string literals, JSX/HTML text, quoted attribute values —
 * (mechanism from pbakaus/impeccable, Apache-2.0). An identifier (`const unlock = useMutation(…)`), a class name
 * or a CSS file is never copy; a hit that slop.generic-heading already reports is not repeated.
 */
export const buzzword = {
  id: "slop.buzzword",
  severity: "warn",
  fix: 'write what the feature does for the user: "Exports run in about 2 minutes", not "Effortless exports"',
  scan(ctx) {
    if (ctx.kind === "css") return;
    const covered = [...ctx.code.matchAll(genericPattern())].map((m) => [m.index, m.index + m[0].length]);
    const reported = new Set();
    for (const m of inUiText(ctx.uiText(), ctx.code, BUZZWORDS)) {
      const line = ctx.lineOf(m.index);
      if (!reported.has(line) && !covered.some(([from, to]) => m.index >= from && m.index < to)) {
        reported.add(line);
        ctx.emit(line, `buzzword ("${m[1]}")`);
      }
    }
  },
};

/**
 * The whole text of a link or button that names nothing: case-insensitive; `Ok`, `yes` count. `Click here to return`
 * names no destination either (the phrase and a bare `to <verb>`); `Read more about pricing` does, and is copy.
 */
const VAGUE_LABEL = /^(?:(?:click here|here|learn more|read more)(?:\s+to\s+\w+)?|ok|yes|no|more|details|continue)$/i;
/** Native `a`/`button`, or a component whose name ends in button/link/action (`<Button>`, `<IconButton>`, `<NavLink>`). */
const isLabelTag = (name) => /^(?:a|button)$/.test(name) || /(?:button|link|action)$/i.test(name);
const labelTags = (ctx) => [...new Set([...ctx.structure.matchAll(/<([A-Za-z][\w.]*)/g)].map((m) => m[1]))].filter(isLabelTag);
/** The visible text between a tag and its close: expressions and nested tags dropped, `&nbsp;` read as a space, a trailing arrow or period dropped. */
const labeltext = (text) =>
  text
    .replace(/\{[^}]*\}/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\s.→←↑↓›»▸]+$/, "")
    .trim();

// warn: QA's probes still print a false alarm on benign real code (`<Button variant="primary">OK</Button>`), so it cannot veto
export const vagueLabel = {
  id: "slop.vague-label",
  severity: "warn",
  fix: 'name the destination or the action: "Read the billing docs", "Save draft", "Delete project"',
  scan(ctx) {
    if (ctx.kind === "css") return;
    for (const name of labelTags(ctx)) {
      for (const tag of ctx.tags(escapeRegExp(name))) {
        if (tag.selfClosing) continue;
        const close = ctx.structure.indexOf(`</${name}>`, tag.end);
        const text = labeltext(ctx.structure.slice(tag.end + 1, close === -1 ? tag.end : close));
        if (VAGUE_LABEL.test(text)) ctx.emit(tag.line, `vague label "${text}"`);
      }
    }
  },
};

export const areYouSure = {
  id: "slop.are-you-sure",
  severity: "error",
  fix: 'name the action and the object: "Delete project Acme? This cannot be undone."',
  scan(ctx) {
    // a string, JSX/HTML text or attribute value that starts with the words (a sentence that merely contains them is copy)
    for (const [from, to] of ctx.uiText()) {
      if (/^\s*are you sure/i.test(ctx.code.slice(from, to))) ctx.emit(ctx.lineOf(from), '"Are you sure" confirmation');
    }
  },
};

// the ternaries pick the suffix; a quoted noun with `"s"` appended (`"invoice" + "s"`) concatenates it. An identifier
// on the left (`prefix + "s"`) builds a key: whether it holds a count is not visible here
const PLURAL_TERNARY = /\?\s*(["'])s\1\s*:\s*(["'])\2|\?\s*(["'])\3\s*:\s*(["'])s\4/;
const PLURAL_CONCAT = /(["'])([^"'\n]*[A-Za-z])\1\s*\+\s*(["'])s\3|(["'])s\4\s*\+/;

/** A hand-rolled plural (`${n} member${n === 1 ? "" : "s"}`, `"invoice" + "s"`) instead of Intl.PluralRules (from jakubkrehel/skills, MIT). */
export const manualPlural = {
  id: "slop.manual-plural",
  severity: "warn",
  fix: 'use Intl.PluralRules (or the i18n library\'s plural form): `new Intl.PluralRules("en").select(n)`',
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const hit = PLURAL_TERNARY.test(text) ? 'hand-rolled plural (? "s" : "")' : PLURAL_CONCAT.test(text) ? 'hand-rolled plural (+ "s")' : null;
      if (hit) ctx.emit(line, hit);
    });
  },
};
