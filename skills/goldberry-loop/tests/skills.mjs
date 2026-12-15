#!/usr/bin/env node
/**
 * skills.mjs — structure check of the skill pack (plain node + node:assert, no test framework).
 *
 *   node skills/goldberry-loop/tests/skills.mjs [skills-dir]
 *
 * An installer parses every skills/<name>/SKILL.md frontmatter and skips a skill it
 * cannot parse, silently and with exit 0 (skills CLI 1.11.0 installed 7 of the 10 skills
 * that way). lintSkills() holds the rules a skill must meet: the frontmatter and
 * nesting rules (lintSkillText, lintSkillDir), link integrity and orphan references
 * (linkErrors, orphanErrors), sibling skill names (siblingErrors). lintContracts() holds
 * the mirrored values of AGENTS.md "contracts that must stay in sync": the Karat table
 * (README against common.mjs and the skills that state a number) and the exit codes
 * (README, docs/loop.md, loop-protocol.md, reliability.md). fixtures/skills/ and the rule
 * tables below pin every rule with a positive and a negative case; the last step lints the
 * real pack and prints `ok: <n> skills` (the CI skills-lint job runs this file). Exit 0 =
 * all passed.
 * The fixtures are stored as <skill>.md and <skill>.<folder>.<file>.md, never as a
 * SKILL.md (an installer ships that as a skill): they are laid out in a temp dir below.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = process.argv[2] ?? (path.relative(process.cwd(), path.join(HERE, "..", "..")) || ".");
const FIXTURES = path.join(HERE, "fixtures", "skills");

const NAME = /^[a-z0-9-]{1,64}$/;
const MAX_LINES = 250;
const MAX_DESCRIPTION = 1024;
/** Characters a YAML 1.2 plain scalar cannot start with. */
const INDICATORS = "-?:,[]{}#&*!|>'\"%@`\\";

/** Per skill, the folders allowed to nest deeper than one level; every other file is `<folder>/<file>`. */
const DEEP_FOLDERS = { "goldberry-loop": ["scripts", "tests"], "goldberry-standard": ["templates"] };

/** The frontmatter lines of a SKILL.md, or null when it does not open and close with a `---` line. */
function frontmatterOf(text) {
  const lines = text.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  return end === -1 ? null : lines.slice(1, end);
}

/** Why `value` is not a single-line YAML 1.2 plain scalar, or null when it is one. */
function plainScalarProblem(value) {
  if (INDICATORS.includes(value[0])) return `it starts with "${value[0]}"`;
  const colon = value.indexOf(": ");
  if (colon !== -1) return `": " at char ${colon + 1} reads as a new key`;
  if (value.endsWith(":")) return 'it ends with ":"';
  const comment = value.indexOf(" #");
  if (comment !== -1) return `" #" at char ${comment + 1} starts a comment`;
  return null;
}

/** The structure errors of SKILL.md text whose skill folder is `folder`, each `SKILL.md: <rule>`. */
function lintSkillText(text, folder) {
  const errors = [];
  const lines = text.split("\n");
  const count = lines.length - (lines.at(-1) === "" ? 1 : 0);
  if (count > MAX_LINES) errors.push(`SKILL.md: ${count} lines (max ${MAX_LINES})`);
  const frontmatter = frontmatterOf(text);
  if (frontmatter === null) return [...errors, "SKILL.md: no frontmatter"];

  const values = {};
  for (const key of ["name", "description"]) {
    const pattern = new RegExp(`^${key}:(.*)$`);
    const hits = frontmatter.flatMap((line, index) => {
      const match = pattern.exec(line);
      return match ? [{ value: match[1].trim(), next: frontmatter[index + 1] }] : [];
    });
    if (hits.length !== 1) {
      errors.push(hits.length === 0 ? `SKILL.md: frontmatter lacks ${key}:` : `SKILL.md: frontmatter has ${key}: ${hits.length} times`);
    } else if (hits[0].value === "") {
      errors.push(`SKILL.md: frontmatter lacks ${key}:`);
    } else if (/^\s/.test(hits[0].next ?? "")) {
      errors.push(`SKILL.md: ${key} must be a single line`);
    } else {
      values[key] = hits[0].value;
    }
  }

  if (values.name !== undefined) {
    if (!NAME.test(values.name)) errors.push(`SKILL.md: name "${values.name}" must match ${NAME.source}`);
    else if (values.name !== folder) errors.push(`SKILL.md: name "${values.name}" must equal the folder name "${folder}"`);
  }
  const description = values.description;
  if (description !== undefined) {
    if (description.length > MAX_DESCRIPTION) errors.push(`SKILL.md: description is ${description.length} chars (max ${MAX_DESCRIPTION})`);
    if (/[<>]/.test(description)) errors.push('SKILL.md: description contains "<" or ">"');
    const problem = plainScalarProblem(description);
    if (problem) errors.push(`SKILL.md: description is not a YAML plain scalar: ${problem}`);
  }
  return errors;
}

/** Every file under `dir`, relative to it, `prefix` being the path of `dir` so far. */
function filesUnder(dir, prefix = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix + entry.name;
    return entry.isDirectory() ? filesUnder(path.join(dir, entry.name), `${rel}/`) : [rel];
  });
}

// --- links, references and sibling names --------------------------------------------------------------

/** Inline links and images in prose: the target, without its `<…>` wrapper or title. */
const INLINE_LINK = /!?\[(?:[^[\]\\]|\\.|\[[^\[\]]*\])*\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const CODE_SPAN = /(`+)([^`\n]+)\1/g;
const isAbsolute = (target) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target);
const unquote = (target) => target.replace(/^<|>$/g, "");
const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * The lines of `text` with the frontmatter and fenced code blocks blanked and, unless
 * `keepCode`, inline code spans removed: the prose a reader sees, line numbers intact.
 */
function proseLines(text, { keepCode = false } = {}) {
  const lines = text.split("\n");
  const frontmatterEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  let fence = null;
  return lines.map((line, index) => {
    if (frontmatterEnd !== -1 && index <= frontmatterEnd) return "";
    const bar = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      if (bar && bar[1][0] === fence[0] && bar[1].length >= fence.length) fence = null;
      return "";
    }
    if (bar) {
      fence = bar[1];
      return "";
    }
    return keepCode ? line : line.replace(CODE_SPAN, "");
  });
}

/** The GitHub-style anchors of a Markdown file: slugs of its headings (duplicates get `-1`, `-2`, …) and explicit id/name anchors. */
function anchorsOf(text) {
  const anchors = new Set();
  const seen = new Map();
  for (const line of proseLines(text, { keepCode: true })) {
    const heading = /^\s{0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (heading === null || heading[1] === undefined) continue;
    const slug = heading[1]
      .trim()
      .replace(/<[^>]*>/g, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .replace(/ /g, "-");
    const nth = seen.get(slug) ?? 0;
    seen.set(slug, nth + 1);
    anchors.add(nth === 0 ? slug : `${slug}-${nth}`);
  }
  for (const line of proseLines(text)) for (const [, id] of line.matchAll(/\b(?:id|name)\s*=\s*["']([^"']+)["']/g)) anchors.add(id);
  return anchors;
}

/**
 * The link targets of the Markdown file `file` that must resolve: `[{ line, target }]`
 * from inline links, images, reference-style links, and backticked `./` or `../` paths
 * (how the pack's skills point at each other).
 */
function linkTargets(file) {
  const raw = fs.readFileSync(file, "utf8").split("\n");
  const prose = proseLines(raw.join("\n"));
  const definitions = new Map();
  prose.forEach((line) => {
    const definition = /^\s{0,3}\[([^\]]+)\]:\s*(<[^>]*>|\S+)/.exec(line);
    if (definition) definitions.set(definition[1].toLowerCase(), unquote(definition[2]));
  });
  const targets = [];
  const add = (line, target) => {
    if (target !== undefined) targets.push({ line: line + 1, target });
  };
  prose.forEach((line, index) => {
    for (const [, target] of line.matchAll(INLINE_LINK)) add(index, unquote(target));
    for (const [, id] of line.matchAll(/!?\[[^\]\n]+\]\[([^\]\n]*)\]/g)) add(index, definitions.get(id.toLowerCase()));
    for (const [, id] of line.matchAll(/\[([^\]\n]+)\](?![\[(])/g)) add(index, definitions.get(id.toLowerCase()));
    for (const [, , span] of raw[index].matchAll(CODE_SPAN)) {
      const target = span.trim();
      if (/^\.{1,2}\//.test(target) && !/[\s<>{}*…|]/.test(target)) add(index, target);
    }
  });
  return targets;
}

/** The links of the Markdown file `file`, shown as `rel`, that do not resolve: a missing file, or an anchor that is not a heading of its target. */
function linkErrors(file, rel) {
  const anchors = new Map();
  return linkTargets(file).flatMap(({ line, target }) => {
    if (isAbsolute(target)) return [];
    const [rawPath, anchor] = target.split("#");
    const to = rawPath === "" ? file : path.resolve(path.dirname(file), decode(rawPath));
    if (!fs.existsSync(to)) return [`${rel}:${line}: link "${target}" does not resolve`];
    if (anchor === undefined || !fs.statSync(to).isFile()) return [];
    if (!anchors.has(to)) anchors.set(to, anchorsOf(fs.readFileSync(to, "utf8")));
    return anchors.get(to).has(decode(anchor)) ? [] : [`${rel}:${line}: anchor "#${anchor}" is not a heading of ${rawPath === "" ? rel : path.relative(path.dirname(file), to)}`];
  });
}

/** The Markdown files of the skill folder `dir` whose links are checked: SKILL.md and every .md under references/, each relative to the folder. */
function markdownFiles(dir) {
  const references = path.join(dir, "references");
  const files = fs.existsSync(references) ? filesUnder(references).filter((file) => file.endsWith(".md")).map((file) => `references/${file}`) : [];
  return ["SKILL.md", ...files].filter((rel) => fs.existsSync(path.join(dir, rel)));
}

/** The `references/*.md` files of the skill folder `dir` that no other file of the skill names by path or links. */
function orphanErrors(dir) {
  const refs = markdownFiles(dir).filter((rel) => rel !== "SKILL.md");
  const texts = new Map(markdownFiles(dir).map((rel) => [rel, fs.readFileSync(path.join(dir, rel), "utf8")]));
  const named = (ref, other) => {
    const file = path.join(dir, other);
    const absolute = path.join(dir, ref);
    if ([ref, path.relative(path.dirname(file), absolute)].some((p) => texts.get(other).includes(p))) return true;
    return linkTargets(file).some(({ target }) => !isAbsolute(target) && path.resolve(path.dirname(file), decode(target.split("#")[0])) === absolute);
  };
  return refs.filter((ref) => !markdownFiles(dir).some((other) => other !== ref && named(ref, other))).map((ref) => `${ref}: orphan, no other file in this skill names or links it`);
}

/** Backticked `goldberry-<name>` mentions in the Markdown files of the skill folder `dir` that are not one of the pack's `names`. */
function siblingErrors(dir, names) {
  return markdownFiles(dir).flatMap((rel) =>
    fs
      .readFileSync(path.join(dir, rel), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(CODE_SPAN)]
          .flatMap(([, , span]) => [...span.matchAll(/goldberry-[a-z0-9-]+/g)].map((match) => match[0]))
          .filter((name) => !names.includes(name))
          .map((name) => `${rel}:${index + 1}: "${name}" is not a skill in this pack`),
      ),
  );
}

/** The structure errors of one skill folder, each relative to it. */
function lintSkillDir(dir) {
  const folder = path.basename(dir);
  const file = path.join(dir, "SKILL.md");
  if (!fs.existsSync(file)) return ["SKILL.md: missing"];
  const errors = lintSkillText(fs.readFileSync(file, "utf8"), folder);
  const shallow = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !(DEEP_FOLDERS[folder] ?? []).includes(entry.name));
  for (const entry of shallow) {
    for (const rel of filesUnder(path.join(dir, entry.name), `${entry.name}/`)) {
      if (rel.split("/").length > 2) errors.push(`${rel}: more than one level deep`);
    }
  }
  for (const rel of markdownFiles(dir)) errors.push(...linkErrors(path.join(dir, rel), rel));
  errors.push(...orphanErrors(dir));
  return errors;
}

/** Lints every skill folder under `root` (the pack's skills/): { count, errors }, errors prefixed with their path. */
function lintSkills(root) {
  const names = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const errors = names.flatMap((name) => {
    const dir = path.join(root, name);
    return [...lintSkillDir(dir), ...siblingErrors(dir, names)].map((error) => `${root}/${name}/${error}`);
  });
  return { count: names.length, errors: names.length === 0 ? ["no skills found"] : errors };
}

// --- mirrored contracts -------------------------------------------------------------------------------

/** The row label of README "The Karat score" for each karatBreakdown item of common.mjs: the machine name is the contract, the README wording is pinned here. */
const KARAT_LABELS = {
  "new slop errors": "New slop error",
  "a11y serious/critical": "Accessibility serious/critical",
  "openapi breaking": "OpenAPI breaking change",
  "tests failing": "Tests failing",
  guard: "Guard violation (P3)",
  "fixer shortcuts": "Fixer shortcut",
  "frozen-page pixel change / broken page": "Frozen-page pixel change or broken page",
  "exp.parity-failed": "Experiment parity failed",
  "new critical phase findings": "phase new critical finding",
  "parked findings": "Parked finding",
};
/** The karatBreakdown item a clause names by its category word. */
const KARAT_WORDS = [
  [/\bslop\b/i, "new slop errors"],
  [/\b(?:a11y|accessibility)\b/i, "a11y serious/critical"],
  [/openapi/i, "openapi breaking"],
  [/\btests?\b/i, "tests failing"],
  [/\bguard\b/i, "guard"],
  [/\bfixer\b/i, "fixer shortcuts"],
  [/frozen|pixel|broken page/i, "frozen-page pixel change / broken page"],
  [/\b(?:exp|parity|experiment)\b/i, "exp.parity-failed"],
  [/\bphase\b/i, "new critical phase findings"],
  [/\bparked\b/i, "parked findings"],
];
/** What each exit code means, the loop state it leads to, and the wording that states it. */
const EXIT_CODES = { 0: "pass", 1: "veto", 2: "env", 3: "parked" };
const EXIT_STATES = { done: "pass", fix: "veto", "env-error": "env", env_error: "env", parked: "parked" };
const EXIT_WORDS = [
  [/parked/i, "parked"],
  [/usage|environment|config|manifest/i, "env"],
  [/veto|failed/i, "veto"],
  [/^pass\b|no deterministic finding|\bpass(?:es|ed)?\b/i, "pass"],
];
const exitCategory = (meaning) => EXIT_WORDS.find(([word]) => word.test(meaning))?.[1] ?? "unclassified";

/** The rows of the first table under `## <title>`: arrays of trimmed, unbackticked cells, the header and separator rows dropped; null when there is no such section. */
function tableOf(text, title) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .filter((line) => /^\s*\|/.test(line) && !/^\s*\|?\s*:?-{3,}/.test(line))
    .slice(1)
    .map((row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/`/g, "").replace(/\\\|/g, "|")));
}

/** README "The Karat score" rows: { label, deduction, cap, each }, `each` being the number deducted per finding, NaN when the cell states none. */
function karatReadme(readme) {
  const table = tableOf(readme, "The Karat score");
  if (!table) return null;
  return table.map(([label, deduction, cap]) => ({ label, deduction, cap, each: Number(/^(\d+)(?:\s+each)?$/.exec(deduction ?? "")?.[1]) }));
}

/** The { item, each, cap } rows of karatBreakdown, read from the source of common.mjs. */
function karatCode(source) {
  const start = source.indexOf("function karatBreakdown(");
  return source
    .slice(start, source.indexOf("\n}\n", start))
    .split(/\bitem:\s*/)
    .slice(1)
    .map((chunk) => ({
      item: /^"([^"]+)"/.exec(chunk)?.[1],
      each: Number(/[\s,{]each:\s*(\d+)/.exec(chunk)?.[1]),
      cap: Number(/[\s,{]cap:\s*(\d+)/.exec(chunk)?.[1]),
    }));
}

/** The Karat numbers a file states, one per clause that names one category and a number ("2 each", "deduct 4", "max 6"): [{ item, each?, cap? }]. */
function statedKarat(text) {
  const stated = [];
  for (const line of proseLines(text, { keepCode: true })) {
    for (const clause of line.split(/[,;]/)) {
      const items = KARAT_WORDS.filter(([word]) => word.test(clause)).map(([, item]) => item);
      if (items.length !== 1) continue;
      const each = /(\d+)\s+each\b|\bdeduct(?:s|ed)?\s+(\d+)\b/i.exec(clause);
      const cap = /\b(?:max(?:imum)?|cap(?:ped)?(?:\s+at)?|cap\s+of)\s+(\d+)/i.exec(clause);
      if (each !== null || cap !== null) stated.push({ item: items[0], each: each === null ? undefined : Number(each[1] ?? each[2]), cap: cap === null ? undefined : Number(cap[1]) });
    }
  }
  return stated;
}

/** The exit codes a file states and what each leads to: [code, meaning] pairs, the meaning a loop state for docs/loop.md and a phrase for a table. */
function statedExits(text) {
  const stated = [];
  for (const [, , state, code] of text.matchAll(/^\s*([a-z_-]+)\s*-->\s*([a-z_-]+):\s*exit\s+(\d+)\b/gm)) stated.push([Number(code), state]);
  for (const [, exit, next] of tableOf(text, "Transition table") ?? []) if (/^\d+$/.test(exit ?? "")) stated.push([Number(exit), next]);
  for (const [situation, meaning] of tableOf(text, "What to do when…") ?? []) if (/^exit\s+\d+$/.test(situation ?? "")) stated.push([Number(situation.slice(4)), meaning]);
  return stated;
}

/**
 * The mirror errors of the repo at `repo`, the "contracts that must stay in sync" of AGENTS.md:
 * the Karat table (README.md against common.mjs karatBreakdown and the skills that state a
 * number) and the exit codes (README.md, docs/loop.md, loop-protocol.md, reliability.md), each `<file>: <drift>`.
 */
function lintContracts(repo) {
  const errors = [];
  const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const TRIAGE = "skills/goldberry-triage/SKILL.md";
  const RELIABILITY = "skills/goldberry-triage/references/reliability.md";
  const PROTOCOL = "skills/goldberry-loop/references/loop-protocol.md";

  const readme = read("README.md");
  const rows = karatReadme(readme);
  const code = karatCode(read("skills/goldberry-loop/scripts/common.mjs"));
  if (rows === null) errors.push('README.md: no "## The Karat score" table');
  if (code.length === 0) errors.push("skills/goldberry-loop/scripts/common.mjs: karatBreakdown rows not found");
  const labels = new Map(Object.entries(KARAT_LABELS).map(([item, label]) => [item, label.toLowerCase()]));
  for (const { item, each, cap } of code) {
    const label = labels.get(item);
    const row = label === undefined ? undefined : rows?.find((r) => r.label.toLowerCase() === label);
    if (row === undefined) {
      errors.push(`README.md: Karat table has no row "${KARAT_LABELS[item]}" for the common.mjs item "${item}" (${each} each, cap ${cap})`);
      continue;
    }
    if (row.each !== each) errors.push(`README.md: Karat row "${row.label}" deducts ${row.deduction}, common.mjs item "${item}" ${each} each`);
    if (Number(row.cap) !== cap) errors.push(`README.md: Karat row "${row.label}" caps at ${row.cap}, common.mjs item "${item}" at ${cap}`);
  }
  for (const row of rows ?? []) {
    if (row.each > 0 && ![...labels.values()].includes(row.label.toLowerCase())) errors.push(`README.md: Karat row "${row.label}" matches no common.mjs item`);
  }
  for (const rel of [TRIAGE, PROTOCOL]) {
    for (const { item, each, cap } of statedKarat(read(rel))) {
      const source = code.find((row) => row.item === item);
      if (!source) continue;
      if (each !== undefined && each !== source.each) errors.push(`${rel}: "${item}" deducts ${each} each, common.mjs ${source.each}`);
      if (cap !== undefined && cap !== source.cap) errors.push(`${rel}: "${item}" is capped at ${cap}, common.mjs at ${source.cap}`);
    }
  }

  const exitTable = tableOf(readme, "Exit codes");
  if (!exitTable) errors.push('README.md: no "## Exit codes" table');
  const readmeExits = new Map((exitTable ?? []).map(([code, meaning]) => [Number(code), meaning]));
  for (const [code, expected] of Object.entries(EXIT_CODES)) {
    const meaning = readmeExits.get(Number(code));
    if (meaning === undefined) errors.push(`README.md: exit-code table has no row for exit ${code}`);
    else if (exitCategory(meaning) !== expected) errors.push(`README.md: exit ${code} reads "${meaning}" (${exitCategory(meaning)}), the contract says ${expected}`);
  }
  for (const [rel, toCategory] of [
    ["docs/loop.md", (meaning) => EXIT_STATES[meaning] ?? "unclassified"],
    [PROTOCOL, (meaning) => EXIT_STATES[meaning] ?? "unclassified"],
    [RELIABILITY, exitCategory],
  ]) {
    const stated = statedExits(read(rel));
    for (const [code, meaning] of stated) {
      if (!(code in EXIT_CODES)) errors.push(`${rel}: exit ${code} is not one of 0, 1, 2, 3`);
      else if (toCategory(meaning) !== EXIT_CODES[code]) errors.push(`${rel}: exit ${code} reads "${meaning}" (${toCategory(meaning)}), the contract says ${EXIT_CODES[code]}`);
    }
    for (const code of Object.keys(EXIT_CODES)) {
      if (!stated.some(([statedCode]) => String(statedCode) === code)) errors.push(`${rel}: exit ${code} is never stated`);
    }
  }
  return errors;
}

// --- rule tests -----------------------------------------------------------------------------------

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push(true);
  } catch (err) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${String(err?.message ?? err).split("\n").join("\n     ")}`);
  }
}
const GOOD = 'description: Runs the fixture (check, diff, eye, report) with a semicolon; no colon-space pair.';
const NAME_LINE = "name: fixture-skill";
const skill = (lines) => `---\n${lines.join("\n")}\n---\n# fixture-skill\n`;
const withDescription = (text) => skill([NAME_LINE, `description: ${text}`, "license: MIT"]);

const RULES = [
  ["valid skill", skill([NAME_LINE, GOOD, "license: MIT"]), "fixture-skill", null],
  ["name differs from the folder", skill(["name: other-skill", GOOD]), "fixture-skill", /^SKILL\.md: name "other-skill" must equal the folder name "fixture-skill"$/],
  ["name with an uppercase letter and an underscore", skill(["name: Fixture_Skill", GOOD]), "fixture-skill", /^SKILL\.md: name "Fixture_Skill" must match \^\[a-z0-9-\]\{1,64\}\$$/],
  ["name of 65 chars", skill([`name: ${"a".repeat(65)}`, GOOD]), "a".repeat(65), /^SKILL\.md: name "a+" must match/],
  ["name missing", skill([GOOD]), "fixture-skill", /^SKILL\.md: frontmatter lacks name:$/],
  ["name twice", skill([NAME_LINE, NAME_LINE, GOOD]), "fixture-skill", /^SKILL\.md: frontmatter has name: 2 times$/],
  ["description missing", skill([NAME_LINE, "license: MIT"]), "fixture-skill", /^SKILL\.md: frontmatter lacks description:$/],
  ["description empty, value on the next line", skill([NAME_LINE, "description:", "  runs the fixture"]), "fixture-skill", /^SKILL\.md: frontmatter lacks description:$/],
  ["description continued on the next line", skill([NAME_LINE, "description: runs", "  the fixture"]), "fixture-skill", /^SKILL\.md: description must be a single line$/],
  ["description of 1025 chars", withDescription("a".repeat(1025)), "fixture-skill", /^SKILL\.md: description is 1025 chars \(max 1024\)$/],
  ["description of 1024 chars", withDescription("a".repeat(1024)), "fixture-skill", null],
  ["description with >", withDescription("check -> diff"), "fixture-skill", /^SKILL\.md: description contains "<" or ">"$/],
  ["description with <", withDescription("render <Review />"), "fixture-skill", /^SKILL\.md: description contains "<" or ">"$/],
  ["description starting with an indicator", withDescription('"quoted"'), "fixture-skill", /^SKILL\.md: description is not a YAML plain scalar: it starts with "\""$/],
  ["description with a trailing colon", withDescription("Use when the user says:"), "fixture-skill", /^SKILL\.md: description is not a YAML plain scalar: it ends with ":"$/],
  ["description with a comment", withDescription("runs the fixture # the comment"), "fixture-skill", /^SKILL\.md: description is not a YAML plain scalar: " #" at char 17 starts a comment$/],
  ["no frontmatter", "# fixture-skill\n", "fixture-skill", /^SKILL\.md: no frontmatter$/],
  ["unclosed frontmatter", `---\n${NAME_LINE}\n${GOOD}\n`, "fixture-skill", /^SKILL\.md: no frontmatter$/],
  ["251 lines", `---\n${[NAME_LINE, GOOD, "license: MIT"].join("\n")}\n---\n${"line\n".repeat(246)}`, "fixture-skill", /^SKILL\.md: 251 lines \(max 250\)$/],
  ["250 lines", `---\n${[NAME_LINE, GOOD, "license: MIT"].join("\n")}\n---\n${"line\n".repeat(245)}`, "fixture-skill", null],
];
for (const [name, text, folder, expected] of RULES) {
  test(name, () => {
    const errors = lintSkillText(text, folder).join("\n");
    if (expected === null) assert.equal(errors, "", "no errors");
    else assert.match(errors, expected);
  });
}

// --- fixtures and nesting -------------------------------------------------------------------------

// <skill>.md and <skill>.<folder>.<file>.md from fixtures/skills/ become <skill>/SKILL.md and <skill>/<folder>/<file>.md.
const pack = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-skills-"));
process.on("exit", () => fs.rmSync(pack, { recursive: true, force: true }));
const write = (file, text = "") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
/** Writes `text` to `file` for the duration of `fn`, then puts back what was there. */
function withFile(file, text, fn) {
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  write(file, text);
  try {
    return fn();
  } finally {
    if (before === null) fs.rmSync(file);
    else write(file, before);
  }
}
const FIXTURE_TREE = path.join(pack, "skills");
for (const file of fs.readdirSync(FIXTURES)) {
  const segments = file.slice(0, -".md".length).split(".");
  const inner = segments.length === 1 ? ["SKILL.md"] : [...segments.slice(1, -1), `${segments.at(-1)}.md`];
  write(path.join(FIXTURE_TREE, segments[0], ...inner), fs.readFileSync(path.join(FIXTURES, file), "utf8"));
}

// Positive fixture (valid skill) must pass; negative fixture (a description with ": ") must fail for that alone.
test("fixtures/skills/valid-skill passes", () => assert.deepEqual(lintSkillDir(path.join(FIXTURE_TREE, "valid-skill")), []));
test("fixtures/skills/colon-description fails on the colon-space alone", () => {
  const errors = lintSkillDir(path.join(FIXTURE_TREE, "colon-description"));
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^SKILL\.md: description is not a YAML plain scalar: ": " at char \d+ reads as a new key$/);
});

// Nesting: references/ one level deep, goldberry-loop's scripts/ and goldberry-standard's templates/ exempt, anything else not.
const NESTING = path.join(pack, "nesting");
for (const name of ["goldberry-check", "goldberry-loop", "goldberry-standard"]) write(path.join(NESTING, name, "SKILL.md"), skill([`name: ${name}`, GOOD]));
write(path.join(NESTING, "goldberry-check", "SKILL.md"), `${skill(["name: goldberry-check", GOOD])}See \`references/rules.md\` and \`references/deep/rules.md\`.\n`);
write(path.join(NESTING, "goldberry-loop", "SKILL.md"), `${skill(["name: goldberry-loop", GOOD])}See \`references/deep/protocol.md\`.\n`);
write(path.join(NESTING, "goldberry-check", "references", "rules.md"));
write(path.join(NESTING, "goldberry-check", "references", "deep", "rules.md"));
write(path.join(NESTING, "goldberry-loop", "scripts", "lint", "rule.mjs"));
write(path.join(NESTING, "goldberry-loop", "references", "deep", "protocol.md"));
write(path.join(NESTING, "goldberry-standard", "templates", "gold", "tests", "visual.spec.ts"));
test("nesting: one level, with the two exempt folders", () =>
  assert.deepEqual(lintSkills(NESTING), { count: 3, errors: [`${NESTING}/goldberry-check/references/deep/rules.md: more than one level deep`, `${NESTING}/goldberry-loop/references/deep/protocol.md: more than one level deep`] }));
test("an empty skills folder is an error", () => assert.deepEqual(lintSkills(fs.mkdtempSync(path.join(pack, "empty-"))), { count: 0, errors: ["no skills found"] }));

// --- links ----------------------------------------------------------------------------------------

// Links: every relative target must exist and every #anchor must be a heading of its target; absolute URLs,
// mailto and anything inside code are not links. The pack's skills point at each other with backticked
// `../<skill>/…` paths, which are checked as links too.
const LINKS = path.join(pack, "links", "skills");
const ONE = path.join(LINKS, "one", "SKILL.md");
const LINKING = [
  "---",
  "name: one",
  GOOD,
  "license: MIT",
  "---",
  "# one",
  "",
  "See [notes](references/notes.md#second-heading), [this file](#one), [site](https://example.com/a), [mail](mailto:a@b.c),",
  "![pic](assets/pic.png), [by reference][notes-def] and `../two/SKILL.md`.",
  "Not links: the code span `[x](references/missing.md)` and the fenced block",
  "```md",
  "[y](#nowhere)",
  "```",
  "",
  "[notes-def]: references/notes.md",
].join("\n");
write(ONE, LINKING);
write(path.join(LINKS, "one", "references", "notes.md"), "# Notes\n\n## Second heading\n\n## What lives in `gold/`\n");
write(path.join(LINKS, "one", "assets", "pic.png"));
write(path.join(LINKS, "two", "SKILL.md"), skill(["name: two", GOOD]));
test("links: relative targets, anchors, images, reference-style links and backticked ../ paths resolve; URLs, mailto and code are skipped", () =>
  assert.deepEqual(linkErrors(ONE, "SKILL.md"), []));
test("links: a relative target that does not exist", () =>
  withFile(ONE, LINKING.replace("references/notes.md#second-heading", "references/missing.md#second-heading"), () =>
    assert.deepEqual(linkErrors(ONE, "SKILL.md"), ['SKILL.md:8: link "references/missing.md#second-heading" does not resolve'])));
test("links: an anchor that is not a heading of its target", () =>
  withFile(ONE, LINKING.replace("#second-heading", "#third-heading"), () =>
    assert.deepEqual(linkErrors(ONE, "SKILL.md"), ['SKILL.md:8: anchor "#third-heading" is not a heading of references/notes.md'])));
test("links: an anchor of the same file that is not a heading", () =>
  withFile(ONE, LINKING.replace("[this file](#one)", "[this file](#nowhere)"), () =>
    assert.deepEqual(linkErrors(ONE, "SKILL.md"), ['SKILL.md:8: anchor "#nowhere" is not a heading of SKILL.md'])));
test("links: a backticked ../ path to a file that does not exist", () =>
  withFile(ONE, LINKING.replace("`../two/SKILL.md`", "`../three/SKILL.md`"), () =>
    assert.deepEqual(linkErrors(ONE, "SKILL.md"), ['SKILL.md:9: link "../three/SKILL.md" does not resolve'])));

// --- orphan references ----------------------------------------------------------------------------

// No orphan: every references/*.md is named by path or linked from another file of its skill.
const ORPHANS = path.join(pack, "orphans", "skills");
write(path.join(ORPHANS, "one", "SKILL.md"), `${skill(["name: one", GOOD, "license: MIT"])}Start with \`references/a.md\`; \`references/d.md\` is the catalog.\n`);
write(path.join(ORPHANS, "one", "references", "a.md"), "# a\n\nNext: [b](b.md), then the letter c.\n");
write(path.join(ORPHANS, "one", "references", "b.md"), "# b\n");
write(path.join(ORPHANS, "one", "references", "d.md"), "# d\n");
test("orphans: a reference named by path or linked from another file of its skill", () => assert.deepEqual(orphanErrors(path.join(ORPHANS, "one")), []));
test("orphans: a reference no other file of its skill names or links", () => {
  write(path.join(ORPHANS, "one", "references", "c.md"), "# c\n");
  assert.deepEqual(orphanErrors(path.join(ORPHANS, "one")), ["references/c.md: orphan, no other file in this skill names or links it"]);
});

// --- sibling names --------------------------------------------------------------------------------

// Every backticked `goldberry-<name>` (alone or as a path component) must be a folder of the pack; plain prose is not checked.
const SIBLINGS = path.join(pack, "siblings", "skills");
write(
  path.join(SIBLINGS, "goldberry-one", "SKILL.md"),
  `${skill(["name: goldberry-one", GOOD, "license: MIT"])}Hand off to \`goldberry-two\` (\`../goldberry-two/references/x.md\`); goldberry-three without backticks is prose, \`skills/goldberry-one/scripts/\` is a path.\n`,
);
write(path.join(SIBLINGS, "goldberry-two", "SKILL.md"), `${skill(["name: goldberry-two", GOOD, "license: MIT"])}See \`references/x.md\`.\n`);
write(path.join(SIBLINGS, "goldberry-two", "references", "x.md"), "# x\n\nBack to `goldberry-one`.\n");
test("siblings: every backticked goldberry-<name> is a skill of the pack", () => assert.deepEqual(lintSkills(SIBLINGS), { count: 2, errors: [] }));
test("siblings: a backticked goldberry-<name> that is not a skill", () =>
  withFile(path.join(SIBLINGS, "goldberry-two", "references", "x.md"), "# x\n\nMissing: `goldberry-three`.\n", () =>
    assert.deepEqual(lintSkills(SIBLINGS).errors, [`${SIBLINGS}/goldberry-two/references/x.md:3: "goldberry-three" is not a skill in this pack`])));

// --- mirrored contracts ---------------------------------------------------------------------------

// A repo in miniature: README Karat and exit-code tables, a karatBreakdown, a skill that states a number,
// the loop doc's state machine and transition table, and reliability's exit rows.
const SITE = path.join(pack, "site");
const SITE_FILE = (rel) => path.join(SITE, rel);
const KARAT_TABLE = ["| Finding | Deduction | Cap |", "|---|---|---|", "| New slop error | 1 each | 6 |", "| Guard violation (P3) | 6 | 6 |", "| Parked finding | 2 each | 6 |", "| Eye review items | 0 | never deducts |"].join("\n");
const EXIT_TABLE = ["| Code | Meaning | What the agent does |", "|---|---|---|", "| 0 | Pass | Move on. |", "| 1 | Deterministic findings failed (veto) | Fix. |", "| 2 | Usage, manifest or environment error | Fix the environment. |", "| 3 | Parked: attempt cap reached | Stop. |"].join("\n");
const README = `# Fixture\n\n## The Karat score\n\nStart at 24.\n\n${KARAT_TABLE}\n\n## Exit codes\n\n${EXIT_TABLE}\n`;
const COMMON = [
  "export function karatBreakdown(findings = [], opts = {}) {",
  "  const rows = [",
  '    { item: "new slop errors", each: 1, cap: 6, n: 0 },',
  "    {",
  '      item: "guard",',
  "      each: 6,",
  "      cap: 6,",
  "      n: 0,",
  "    },",
  '    { item: "parked findings", each: 2, cap: 6, n: 0 },',
  "  ];",
  "  return rows;",
  "}",
  "",
].join("\n");
const LOOP = [
  "# The loop",
  "",
  "## State machine",
  "",
  "```mermaid",
  "  idle --> done: exit 0",
  "  idle --> fix: exit 1 (frame + 1)",
  "  idle --> env-error: exit 2",
  "  idle --> parked: exit 3",
  "```",
  "",
  "## Transition table",
  "",
  "| State | Exit | Next state | Notes |",
  "|---|---|---|---|",
  "| `idle` | 0 | `done` | First frame passed. |",
  "| `idle` | 1 | `fix` | |",
  "| `idle` | 2 | `env-error` | |",
  "| `idle` | 3 | `parked` | |",
  "| any | stage exits 1 without writing its artifact | `env-error` | Exit 2. |",
  "",
].join("\n");
const RELIABILITY = [
  "# Reliability",
  "",
  "## What to do when…",
  "",
  "| Situation | Meaning | Do |",
  "|---|---|---|",
  "| exit 0 | no deterministic finding | report |",
  "| exit 1 | deterministic findings failed | fix |",
  "| exit 2 | usage/config/environment error | fix the setup |",
  "| exit 3 | parked: attempt cap reached | stop |",
  "| a finding is parked | same as exit 3 | list it |",
  "",
].join("\n");
const TRIAGE = `${skill(["name: goldberry-triage", GOOD, "license: MIT"])}Parked findings deduct 2 each (max 6).\n`;
const PROTOCOL = [
  "# Loop protocol",
  "",
  "```mermaid",
  "  idle --> done: exit 0",
  "  idle --> fix: exit 1 (frameCount++)",
  "  idle --> env_error: exit 2 (no attempt)",
  "  idle --> parked: exit 3",
  "```",
  "",
  "No deduction here: `karat=22K`, karat 23/24, `attempts.max` (2 by default).",
  "",
].join("\n");
write(SITE_FILE("README.md"), README);
write(SITE_FILE("skills/goldberry-loop/scripts/common.mjs"), COMMON);
write(SITE_FILE("skills/goldberry-loop/references/loop-protocol.md"), PROTOCOL);
write(SITE_FILE("skills/goldberry-triage/SKILL.md"), TRIAGE);
write(SITE_FILE("skills/goldberry-triage/references/reliability.md"), RELIABILITY);
write(SITE_FILE("docs/loop.md"), LOOP);
test("contracts: the Karat table, the stated numbers and the exit codes agree everywhere", () => assert.deepEqual(lintContracts(SITE), []));
test("contracts: a README Karat cap that differs from common.mjs", () =>
  withFile(SITE_FILE("README.md"), README.replace("| New slop error | 1 each | 6 |", "| New slop error | 1 each | 5 |"), () =>
    assert.deepEqual(lintContracts(SITE), ['README.md: Karat row "New slop error" caps at 5, common.mjs item "new slop errors" at 6'])));
test("contracts: a common.mjs deduction that differs from the README", () =>
  withFile(SITE_FILE("skills/goldberry-loop/scripts/common.mjs"), COMMON.replace('item: "new slop errors", each: 1', 'item: "new slop errors", each: 2'), () =>
    assert.deepEqual(lintContracts(SITE), ['README.md: Karat row "New slop error" deducts 1 each, common.mjs item "new slop errors" 2 each'])));
test("contracts: a common.mjs item without a README row", () =>
  withFile(SITE_FILE("README.md"), README.replace("| Parked finding | 2 each | 6 |\n", ""), () =>
    assert.deepEqual(lintContracts(SITE), ['README.md: Karat table has no row "Parked finding" for the common.mjs item "parked findings" (2 each, cap 6)'])));
test("contracts: a number a skill states that differs from common.mjs", () =>
  withFile(SITE_FILE("skills/goldberry-triage/SKILL.md"), TRIAGE.replace("2 each (max 6)", "3 each"), () =>
    assert.deepEqual(lintContracts(SITE), ['skills/goldberry-triage/SKILL.md: "parked findings" deducts 3 each, common.mjs 2'])));
test("contracts: a README exit code with the wrong meaning", () =>
  withFile(SITE_FILE("README.md"), README.replace("| 1 | Deterministic findings failed (veto) |", "| 1 | Pass |"), () =>
    assert.deepEqual(lintContracts(SITE), ['README.md: exit 1 reads "Pass" (pass), the contract says veto'])));
test("contracts: the loop doc leading an exit code to the wrong state", () =>
  withFile(SITE_FILE("docs/loop.md"), LOOP.replace("idle --> env-error: exit 2", "idle --> parked: exit 2"), () =>
    assert.deepEqual(lintContracts(SITE), ['docs/loop.md: exit 2 reads "parked" (parked), the contract says env'])));
test("contracts: a file that never states one of the exit codes", () =>
  withFile(SITE_FILE("skills/goldberry-triage/references/reliability.md"), RELIABILITY.replace("| exit 3 | parked: attempt cap reached | stop |\n", ""), () =>
    assert.deepEqual(lintContracts(SITE), ["skills/goldberry-triage/references/reliability.md: exit 3 is never stated"])));

// --- the pack -------------------------------------------------------------------------------------

const { count, errors } = lintSkills(SKILLS);
const repo = path.dirname(path.resolve(SKILLS));
// The contracts belong to the repository; an installed copy of the pack (no README.md above it) has none to mirror.
if (fs.existsSync(path.join(repo, "README.md"))) {
  const shown = (error) => {
    const file = path.join(repo, error);
    const rel = path.relative(process.cwd(), file);
    return rel.startsWith("..") ? file : rel;
  };
  errors.push(...lintContracts(repo).map(shown));
}
else console.error(`contracts not checked: no README.md at ${repo}`);
const failed = results.filter((ok) => !ok).length;
for (const error of errors) console.error(error);
console.log(`skills self-test: ${results.length - failed}/${results.length} passed`);
console.log(failed + errors.length === 0 ? `ok: ${count} skills` : `fail: ${count} skills, ${errors.length} error(s), ${failed} rule test(s) failed`);
process.exitCode = failed + errors.length === 0 ? 0 : 1;
