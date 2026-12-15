#!/usr/bin/env node
/**
 * skills.mjs — structure check of the skill pack (plain node + node:assert, no test framework).
 *
 *   node skills/goldberry-loop/tests/skills.mjs [skills-dir]
 *
 * An installer parses every skills/<name>/SKILL.md frontmatter and skips a skill it
 * cannot parse, silently and with exit 0 (skills CLI 1.11.0 installed 7 of the 10 skills
 * that way). lintSkills() holds the rules a skill must meet; fixtures/skills/ and the
 * rule table below pin them; the last step lints the real pack and prints
 * `ok: <n> skills` (the CI skills-lint job runs this file). Exit 0 = all passed.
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
  return errors;
}

/** Lints every skill folder under `root` (the pack's skills/): { count, errors }, errors prefixed with their path. */
function lintSkills(root) {
  const names = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const errors = names.flatMap((name) => lintSkillDir(path.join(root, name)).map((error) => `${root}/${name}/${error}`));
  return { count: names.length, errors: names.length === 0 ? ["no skills found"] : errors };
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
write(path.join(NESTING, "goldberry-check", "references", "rules.md"));
write(path.join(NESTING, "goldberry-check", "references", "deep", "rules.md"));
write(path.join(NESTING, "goldberry-loop", "scripts", "lint", "rule.mjs"));
write(path.join(NESTING, "goldberry-loop", "references", "deep", "protocol.md"));
write(path.join(NESTING, "goldberry-standard", "templates", "gold", "tests", "visual.spec.ts"));
test("nesting: one level, with the two exempt folders", () =>
  assert.deepEqual(lintSkills(NESTING), { count: 3, errors: [`${NESTING}/goldberry-check/references/deep/rules.md: more than one level deep`, `${NESTING}/goldberry-loop/references/deep/protocol.md: more than one level deep`] }));
test("an empty skills folder is an error", () => assert.deepEqual(lintSkills(fs.mkdtempSync(path.join(pack, "empty-"))), { count: 0, errors: ["no skills found"] }));

// --- the pack -------------------------------------------------------------------------------------

const { count, errors } = lintSkills(SKILLS);
const failed = results.filter((ok) => !ok).length;
for (const error of errors) console.error(error);
console.log(`skills self-test: ${results.length - failed}/${results.length} passed`);
console.log(failed + errors.length === 0 ? `ok: ${count} skills` : `fail: ${count} skills, ${errors.length} error(s), ${failed} rule test(s) failed`);
process.exitCode = failed + errors.length === 0 ? 0 : 1;
