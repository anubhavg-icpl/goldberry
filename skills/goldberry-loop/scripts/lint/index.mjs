/**
 * lint/index.mjs — the rule registry of the slop/a11y lint and the file-level entry points.
 *
 *   activeRules(settings)                         the rules in force (slop.rules overrides applied)
 *   lintFile(root, rel, rules, tokens)            { findings, linted } for one file
 *   markBaseline(findings, baseFindings)          findings that already existed at base -> isNew:false
 */
import fs from "node:fs";
import path from "node:path";
import { ConfigError, parseRuleOverride, severityRank } from "../common.mjs";
import { braceBlocks, classScopes, findElementCalls, findTags, inRegexLiteral, lineIndexer, tagEnd, tagInner, uiTextSpans, views } from "./util.mjs";
import { defaultGradient, gradientText } from "./gradients.mjs";
import { glassmorphism, glow } from "./effects.mjs";
import { genericHeading, loremIpsum, placeholderName, vagueError } from "./copy.mjs";
import { emojiInUi } from "./emoji.mjs";
import { rawColor } from "./colors.mjs";
import { headingSkip, iconButtonName, imgAlt, outlineNone, placeholderAsLabel, positiveTabindex } from "./markup.mjs";
import { animatedLayout } from "./motion.mjs";
import { aiPalette } from "./colors.mjs";
import { radialHalo } from "./effects.mjs";
import { gridBackground, repeatingGradient } from "./gradients.mjs";
import { areYouSure, buzzword, manualPlural, vagueLabel } from "./copy.mjs";
import { animatedShadow, bounceEasing, easeIn, keyframeToggle, marquee, scaleZero, slowUiAnimation, ungatedHover, willChangeAll } from "./motion-rules.mjs";
import { aphoristicCadence, crushedTracking, fixedViewportHeight, hardOffsetShadow, imgNoDimensions, justifiedText, oversizedHeading, pulsingDot, sideTab, width100vw } from "./taste.mjs";
import { clickOnDiv, iconHardcodedColor, inputFontUnder16, roleWithoutKeyboard, userSelectNoneBody, viewportZoomDisabled } from "./markup-rules.mjs";

/** A `<` that opens a tag: followed by a letter and not preceded by an operand (`a<b`, `f(x)<y`). */
const TAG_OPEN = /(?<![\w$)\].])<[A-Za-z]/g;
const TAG_TEXT = 40;

/**
 * slop.parse-error — a file that cannot be read as written. A file that is not valid UTF-8 is reported
 * by lintFile (no rule ran on it). The scan reports a markup file whose tag never closes — its `>` is
 * missing, or an attribute quote before it is unclosed — once per file, on the line of the `<`. A `<`
 * inside a script (`if (a < b)`), a comment, a string or a regex literal is not a tag. The tag is read from the file text
 * with the file's quote rule: a backslash escapes a quote in JSX/TSX, not in an HTML, Vue or Svelte template.
 */
export const parseError = {
  id: "slop.parse-error",
  severity: "warn",
  fix: "fix the encoding or close the tag (its `>` or the unclosed attribute quote), or exclude the file with settings.slop.exclude",
  scan(ctx) {
    if (ctx.kind === "css") return;
    for (const m of ctx.structure.matchAll(TAG_OPEN)) {
      // the regex check comes second: it only runs for a tag that never closes
      if (tagEnd(ctx.code, m.index + 1, { escapes: ctx.escapes }) !== -1 || inRegexLiteral(ctx, m.index)) continue;
      ctx.emit(ctx.lineOf(m.index), `tag without its closing ">" (unclosed attribute quote?): ${ctx.text.slice(m.index, m.index + TAG_TEXT).split("\n")[0]}`);
      return;
    }
  },
};

export const RULES = [
  parseError,
  gradientText,
  defaultGradient,
  glassmorphism,
  glow,
  placeholderName,
  loremIpsum,
  vagueError,
  genericHeading,
  emojiInUi,
  rawColor,
  headingSkip,
  imgAlt,
  iconButtonName,
  positiveTabindex,
  outlineNone,
  placeholderAsLabel,
  animatedLayout,
  aiPalette,
  radialHalo,
  gridBackground,
  repeatingGradient,
  buzzword,
  vagueLabel,
  areYouSure,
  manualPlural,
  marquee,
  bounceEasing,
  easeIn,
  slowUiAnimation,
  scaleZero,
  animatedShadow,
  keyframeToggle,
  willChangeAll,
  ungatedHover,
  pulsingDot,
  oversizedHeading,
  crushedTracking,
  sideTab,
  aphoristicCadence,
  hardOffsetShadow,
  justifiedText,
  width100vw,
  fixedViewportHeight,
  imgNoDimensions,
  clickOnDiv,
  roleWithoutKeyboard,
  viewportZoomDisabled,
  userSelectNoneBody,
  inputFontUnder16,
  iconHardcodedColor,
];

export const RULE_IDS = RULES.map((rule) => rule.id);

const CSS_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"]);
/** Test and story files hold fixture data and assertions, not UI: they are never linted. */
const NOT_UI = /\.(test|spec|stories)\.[cm]?[jt]sx?$/;
const SNIPPET_LENGTH = 160;
const shortId = (ruleId) => ruleId.slice(ruleId.indexOf(".") + 1);

/**
 * Every `slop.rules` override with the rule's declared severity (ConfigError on an unknown rule or an invalid value):
 * [{ rule, severity, reason, by, review, default, lowered, bare, setting? }]. `lowered` is true when the override is
 * off or below the declared severity; `bare` is true for the string form; `reason` is null when none was recorded.
 * `slop.allowEmoji: true` with no override of `slop.emoji-in-ui` is an override in effect too: it turns the rule off and
 * has no slot for a reason (`setting` names the setting).
 */
export function ruleOverrides(settings) {
  const overrides = settings.slop.rules;
  const known = new Set(RULES.flatMap((rule) => [rule.id, shortId(rule.id)]));
  const unknown = Object.keys(overrides).find((key) => !known.has(key));
  if (unknown) throw new ConfigError(`settings.slop.rules: unknown rule "${unknown}" (known: ${RULE_IDS.join(", ")})`);
  const entries = RULES.map((rule) => ({ rule, override: overrides[rule.id] ?? overrides[shortId(rule.id)] }))
    .filter((entry) => entry.override !== undefined)
    .map(({ rule, override }) => {
      const parsed = parseRuleOverride(rule.id, override);
      return {
        rule: rule.id,
        severity: parsed.severity,
        reason: parsed.reason,
        by: parsed.by,
        review: parsed.review,
        default: rule.severity,
        bare: typeof override === "string",
        lowered: parsed.severity === "off" || (severityRank[parsed.severity] ?? 0) < severityRank[rule.severity],
      };
    });
  if (settings.slop.allowEmoji === true && !entries.some((entry) => entry.rule === "slop.emoji-in-ui")) {
    entries.push({ rule: "slop.emoji-in-ui", severity: "off", reason: null, by: null, review: null, default: "error", lowered: true, bare: false, setting: "slop.allowEmoji" });
  }
  return entries;
}

/**
 * Project waivers: every `slop.rules` override that turns a rule off or lowers it AND records a reason, in RULES order:
 * [{ rule, severity, default, reason, by, review, message: "waived by project: <reason>", definition }].
 * `definition` is the rule at its declared severity, so the caller can count what an `off` waiver hides. An override
 * without a reason is not a waiver (trace.override-without-reason reports it).
 */
export function projectWaivers(settings) {
  return ruleOverrides(settings)
    .filter((o) => o.lowered && o.reason !== null && !o.setting)
    .map((o) => ({ rule: o.rule, severity: o.severity, default: o.default, reason: o.reason, by: o.by, review: o.review, message: `waived by project: ${o.reason}`, definition: RULES.find((rule) => rule.id === o.rule) }));
}

/** The rules in force: `slop.rules` overrides (string or object form, full or short id), emoji allowed via slop.allowEmoji, raw-color only with a tokens file. */
export function activeRules(settings) {
  const overrides = settings.slop.rules;
  const known = new Set(RULES.flatMap((rule) => [rule.id, shortId(rule.id)]));
  const unknown = Object.keys(overrides).find((key) => !known.has(key));
  if (unknown) throw new ConfigError(`settings.slop.rules: unknown rule "${unknown}" (known: ${RULE_IDS.join(", ")})`);
  return RULES.flatMap((rule) => {
    const override = overrides[rule.id] ?? overrides[shortId(rule.id)];
    const severity = (override === undefined ? rule.severity : parseRuleOverride(rule.id, override).severity);
    const inactive =
      (rule.id === "slop.emoji-in-ui" && settings.slop.allowEmoji === true && override === undefined) ||
      (rule.id === "slop.raw-color" && !settings.slop.tokensFile);
    return severity === "off" || inactive ? [] : [{ ...rule, severity }];
  });
}

const snippetOf = (line) => (line ?? "").trim().slice(0, SNIPPET_LENGTH);
const normalize = (message) => String(message).replace(/[0-9]/g, "").replace(/\s+/g, " ").trim();

const parseErrorFinding = (rule, file, message) => ({ rule: rule.id, severity: rule.severity, file, line: 1, message, snippet: "", fix: rule.fix });

/**
 * lintText(text, file, settings, rules, tokens) -> [{ rule, severity, file, line, message, snippet, fix }]
 * sorted by line, then rule id.
 */
export function lintText(text, file, settings, rules, tokens = null, env = {}) {
  const extension = path.extname(file).toLowerCase();
  const kind = CSS_EXTENSIONS.has(extension) ? "css" : "markup";
  // in an HTML, Vue or Svelte template a backslash is an ordinary character inside an attribute value
  const escapes = kind === "css" || !/\.(?:html|vue|svelte)$/.test(extension);
  const { code, structure } = views(text, kind);
  const lineOf = lineIndexer(text);
  const codeLines = code.split("\n");
  const rawLines = text.split("\n");
  let blocks = null;
  let uiText = null;
  let calls = null;
  let scopes = null;
  const findings = [];
  const ctx = {
    kind,
    escapes,
    text,
    code,
    structure,
    settings,
    tokens,
    env,
    lineOf,
    eachCodeLine(fn) {
      codeLines.forEach((line, i) => fn(i + 1, line, rawLines[i]));
    },
    blocks() {
      return (blocks ??= braceBlocks(structure, code));
    },
    uiText() {
      return (uiText ??= uiTextSpans(code));
    },
    /** The class expressions of a markup file (className values, className props, cn()/clsx() calls): [[start, end)]. */
    classScopes() {
      return (scopes ??= kind === "css" ? [] : classScopes(structure));
    },
    /** Opening tags named `name` (a regex source) in document order: JSX/HTML tags and, in markup files, `createElement(name, props, …)` calls. */
    tags(name) {
      const tags = findTags(structure, code, name, lineOf);
      if (kind === "css") return tags;
      calls ??= findElementCalls(structure, code, lineOf);
      const named = new RegExp(`^(?:${name})$`);
      const fromCalls = calls.filter((call) => named.test(call.name));
      return fromCalls.length === 0 ? tags : [...tags, ...fromCalls].sort((a, b) => a.start - b.start);
    },
    /** The content of a tag up to its closing tag (null when it never closes); a createElement call gives its rendered children. */
    tagInner: (tag) => tagInner(structure, tag),
    closeParen(open) {
      let depth = 0;
      for (let i = open; i < structure.length; i++) {
        if (structure[i] === "(") depth++;
        else if (structure[i] === ")" && --depth === 0) return i;
      }
      return structure.length - 1;
    },
  };
  for (const rule of rules) {
    rule.scan({
      ...ctx,
      emit(line, message, extra = {}) {
        if (findings.some((f) => f.rule === rule.id && f.line === line && f.message === message)) return;
        if (rule.source) extra = { source: rule.source, ...extra };
        findings.push({ rule: rule.id, severity: rule.severity, file, line, message, snippet: snippetOf(rawLines[line - 1]), fix: rule.fix, ...extra });
      },
    });
  }
  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

/**
 * Lints one file under root -> { findings, linted }. A file that is not UTF-8 yields a single
 * slop.parse-error finding (none when that rule is off); test and story files are not UI and are not linted (`linted: false`).
 */
export function lintFile(root, rel, settings, rules, tokens = null, env = {}) {
  if (NOT_UI.test(rel)) return { findings: [], linted: false };
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(root, rel)));
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    const rule = rules.find((r) => r.id === "slop.parse-error");
    return { findings: rule ? [parseErrorFinding(rule, rel, `file is not valid UTF-8 (${err.message}); no rule ran`)] : [], linted: true };
  }
  return { findings: lintText(text, rel, settings, rules, tokens, env), linted: true };
}

/**
 * markBaseline(findings, baseFindings): a finding that already existed at base
 * (same rule, file and normalized message — the line may have moved) becomes
 * isNew:false. Extra occurrences of the same finding count as new.
 */
export function markBaseline(findings, baseFindings) {
  const key = (f) => `${f.rule}|${f.file}|${normalize(f.message)}`;
  const pools = new Map();
  for (const base of baseFindings) pools.set(key(base), [...(pools.get(key(base)) ?? []), base.line]);
  for (const f of findings) f.isNew = true;
  for (const f of [...findings].sort((a, b) => a.line - b.line)) {
    const pool = pools.get(key(f));
    if (!pool || pool.length === 0) continue;
    let nearest = 0;
    pool.forEach((line, i) => {
      if (Math.abs(line - f.line) < Math.abs(pool[nearest] - f.line)) nearest = i;
    });
    pool.splice(nearest, 1);
    f.isNew = false;
  }
  return findings;
}
