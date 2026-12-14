/**
 * Copy rules: slop.placeholder-name, slop.lorem-ipsum, slop.vague-error, slop.generic-heading.
 * Each fires on text that reaches the UI (string literals, JSX/HTML text); comments are never flagged.
 */
import { escapeRegExp } from "./util.mjs";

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
/** First match of any phrase on a line, with word boundaries on both sides. */
function findPhrase(text, phrases, flags) {
  for (const phrase of phrases) {
    const m = new RegExp(bounded(phrase), flags).exec(text);
    if (m) return m[1];
  }
  return null;
}

export const placeholderName = {
  id: "slop.placeholder-name",
  severity: "error",
  fix: "use a real noun from the spec (a needs-decision when the spec names none)",
  scan(ctx) {
    const phrases = [...PLACEHOLDER_NAMES, ...(ctx.settings.slop.extraPlaceholders ?? []).map(String)];
    ctx.eachCodeLine((line, text) => {
      const hit = findPhrase(text, phrases, "");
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
const loose = (phrase) => escape(phrase).replace(/'/g, "['’]").replace(/-/g, "-| ");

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
