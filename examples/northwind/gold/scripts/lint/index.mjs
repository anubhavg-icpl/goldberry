/**
 * lint/index.mjs — the rule registry of the slop/a11y lint and the file-level entry points.
 *
 *   activeRules(settings)                         the rules in force (slop.rules overrides applied)
 *   lintFile(root, rel, rules, tokens)            { findings, parseError? } for one file
 *   markBaseline(findings, baseFindings)          findings that already existed at base -> isNew:false
 */
import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "../common.mjs";
import { braceBlocks, findTags, lineIndexer, views } from "./util.mjs";
import { defaultGradient, gradientText } from "./gradients.mjs";
import { glassmorphism, glow } from "./effects.mjs";
import { genericHeading, loremIpsum, placeholderName, vagueError } from "./copy.mjs";
import { emojiInUi } from "./emoji.mjs";
import { rawColor } from "./colors.mjs";
import { headingSkip, iconButtonName, imgAlt, outlineNone, placeholderAsLabel, positiveTabindex } from "./markup.mjs";
import { animatedLayout } from "./motion.mjs";

export const RULES = [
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
];

export const RULE_IDS = RULES.map((rule) => rule.id);

const CSS_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"]);
/** Test and story files hold fixture data and assertions, not UI: they are never linted. */
const NOT_UI = /\.(test|spec|stories)\.[cm]?[jt]sx?$/;
const SNIPPET_LENGTH = 160;

/** The rules in force: `slop.rules` overrides (`{ "slop.glow": "off" | "warn" | "error" }`, full or short id), emoji allowed via slop.allowEmoji, raw-color only with a tokens file. */
export function activeRules(settings) {
  const overrides = settings.slop.rules ?? {};
  const byId = new Map(RULES.map((rule) => [rule.id, rule]));
  const shortIds = new Set(RULES.map((rule) => rule.id.slice(rule.id.indexOf(".") + 1)));
  for (const key of Object.keys(overrides)) {
    if (!byId.has(key) && !shortIds.has(key)) {
      throw new ConfigError(`settings.slop.rules: unknown rule "${key}" (known: ${RULE_IDS.join(", ")})`);
    }
  }
  const overrideFor = (rule) => overrides[rule.id] ?? overrides[rule.id.slice(rule.id.indexOf(".") + 1)];
  return RULES.flatMap((rule) => {
    const severity = overrideFor(rule) ?? rule.severity;
    const inactive =
      (rule.id === "slop.emoji-in-ui" && settings.slop.allowEmoji === true && overrideFor(rule) === undefined) ||
      (rule.id === "slop.raw-color" && !settings.slop.tokensFile);
    return severity === "off" || inactive ? [] : [{ ...rule, severity }];
  });
}

const snippetOf = (line) => (line ?? "").trim().slice(0, SNIPPET_LENGTH);
const normalize = (message) => String(message).replace(/[0-9]/g, "").replace(/\s+/g, " ").trim();

const parseErrorFinding = (file, reason) => ({
  rule: "slop.parse-error",
  severity: "warn",
  file,
  line: 1,
  message: `file is not valid UTF-8 (${reason}); no rule ran`,
  snippet: "",
  fix: "fix the encoding, or exclude the file with settings.slop.exclude",
});

/**
 * lintText(text, file, settings, rules, tokens) -> [{ rule, severity, file, line, message, snippet, fix }]
 * sorted by line, then rule id.
 */
export function lintText(text, file, settings, rules, tokens = null) {
  const kind = CSS_EXTENSIONS.has(path.extname(file).toLowerCase()) ? "css" : "markup";
  const { code, structure } = views(text, kind);
  const lineOf = lineIndexer(text);
  const codeLines = code.split("\n");
  const rawLines = text.split("\n");
  let blocks = null;
  const findings = [];
  const ctx = {
    kind,
    text,
    code,
    structure,
    settings,
    tokens,
    lineOf,
    eachCodeLine(fn) {
      codeLines.forEach((line, i) => fn(i + 1, line, rawLines[i]));
    },
    blocks() {
      return (blocks ??= braceBlocks(structure, code));
    },
    tags: (name) => findTags(structure, code, name, lineOf),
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
        findings.push({ rule: rule.id, severity: rule.severity, file, line, message, snippet: snippetOf(rawLines[line - 1]), fix: rule.fix, ...extra });
      },
    });
  }
  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

/**
 * Lints one file under root -> { findings, linted }. A file that is not UTF-8 yields a single
 * slop.parse-error finding; test and story files are not UI and are not linted (`linted: false`).
 */
export function lintFile(root, rel, settings, rules, tokens = null) {
  if (NOT_UI.test(rel)) return { findings: [], linted: false };
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(root, rel)));
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    return { findings: [parseErrorFinding(rel, err.message)], linted: true };
  }
  return { findings: lintText(text, rel, settings, rules, tokens), linted: true };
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
