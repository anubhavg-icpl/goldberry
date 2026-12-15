/**
 * trace.mjs — traces the gold standard to what enforces it.
 *
 *   gold/ACCEPTANCE.md   `## AX-001: title` blocks whose last bullet is
 *                        `- Automation: gold/tests/<file>.spec.ts` (a test title must contain the id)
 *                        | `- Automation: manual: <why>`
 *                        | `- Automation: needs-decision: <question> (ask: <role>; recommended: <answer>; why it matters: <line>)`
 *                        and an optional `- Depends: AX-002, AX-003` (tracer-bullet order)
 *   gold/STANDARD.md     rules (INV-/EXP-/DES-/SEC-###) in Invariants, Experience, Design, Security,
 *                        each followed by `- Compiled: …` or `- Manual: …`, and under a rule an optional
 *                        `- Assumes: <statement> - checked by <AX-### | property#name | Manual: <why>>`
 *   gold/DESIGN.md       `## Components` (legacy: `## 4. Component Stylings`) -> H3 components,
 *                        each with a unit-test file under gold/unit/
 *
 *   parseAcceptance(text) / parseStandard(text) / parseComponents(text)   pure parsers

 *   runTrace(root, { failOn, settings? })                                the `trace` check result
 *   trace.acceptance-dependency-cycle (error)  a `Depends:` cycle or an id missing from the file
 *   trace.assumption-unchecked (warn)          an `Assumes:` line without `checked by`
 *   trace.override-without-reason (warn)       a `slop.rules` override that is off or lowered and records no reason
 */
import fs from "node:fs";
import path from "node:path";
import { failingAt, finding } from "./common.mjs";
import { ruleOverrides } from "./lint/index.mjs";
import { containsWords, nameWords } from "./lint/util.mjs";

const SECTION_IDS = { invariants: "INV", experience: "EXP", design: "DES", security: "SEC" };
const TEST_FILE = /^(?:\.\/)?((?:[\w.@-]+\/)*[\w.@-]+\.(?:spec|test)\.[cm]?[jt]sx?)$/;
const UNIT_TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;

const stripCode = (text) => text.replace(/`/g, "");

// --- ACCEPTANCE.md ----------------------------------------------------------------------

const AX_HEADING = /^#{2,3}\s+(AX-\d+)\s*:\s*(.*?)\s*$/;
const OTHER_HEADING = /^#{1,6}\s/;

/**

 * parseAcceptance(text) -> [{ id, title, line, automation, depends: [{ ids, line }] }]
 * automation = { kind: "test"|"manual"|"needs-decision"|"none"|"unknown", target, reason, line, decider?, recommended?, why? }
 */
export function parseAcceptance(text) {
  const examples = [];
  let current = null;
  text.split("\n").forEach((raw, index) => {
    const line = index + 1;
    const heading = AX_HEADING.exec(raw);
    if (heading) {
      current = { id: heading[1], title: heading[2], line, automation: { kind: "none", target: null, reason: "", line: null }, depends: [] };
      examples.push(current);
      return;
    }
    if (OTHER_HEADING.test(raw)) {
      current = null;
      return;
    }
    if (!current) return;
    const depends = /^\s*-\s*Depends\s*:\s*(.*?)\s*$/i.exec(raw);
    if (depends) {
      const ids = [...depends[1].matchAll(/AX-\d+/g)].map((m) => m[0]);
      if (ids.length > 0) current.depends.push({ ids, line });
      return;
    }
    const automation = /^\s*-\s*Automation\s*:\s*(.*?)\s*$/i.exec(raw);
    if (!automation || current.automation.kind !== "none") return;
    const value = stripCode(automation[1]);
    const test = TEST_FILE.exec(value);
    if (test) current.automation = { kind: "test", target: test[1], reason: "", line };
    else if (/^manual:\s*(.*)$/i.test(value)) current.automation = { kind: "manual", target: null, reason: value.replace(/^manual:\s*/i, ""), line };
    else if (/^needs-decision:\s*(.*)$/i.test(value)) {
      current.automation = { kind: "needs-decision", target: null, reason: value.replace(/^needs-decision:\s*/i, ""), line };
      // `- needs-decision: <question> (ask: <role>; recommended: <answer>; why it matters: <line>)` — forwardable as written
      const full = /^(.*?)\s*\(\s*(?:ask|decider)\s*:\s*([^;]+);\s*recommended\s*:\s*([^;]+);\s*why it matters\s*:\s*(.+?)\s*\)\s*$/.exec(current.automation.reason);
      if (full) Object.assign(current.automation, { decider: full[2].trim(), recommended: full[3].trim(), why: full[4].trim() });
    }
    else current.automation = { kind: "unknown", target: null, reason: value, line };
  });
  return examples;
}

/** True when the test file names `id` in a test title (`test("AX-001 …")`, `it("… AX-001 …")`). */
export function testTitleHasId(text, id) {
  const titles = /\b(?:test|it)(?:\.(?!describe\b)\w+)*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of text.matchAll(titles)) {
    if (new RegExp(`\\b${id}\\b`).test(m[2])) return true;
  }
  return false;
}

// --- STANDARD.md ------------------------------------------------------------------------

const RULE_BULLET = /^-\s+((?:INV|EXP|DES|SEC)-\d+)\s*:\s*(.*)$/;
const STATUS_BULLET = /^\s+-\s+(Compiled|Manual)\s*:\s*(.*?)\s*$/i;
const TOP_LEVEL = /^(?:-\s|\s{0,1}\S)/;

/**
 * parseStandard(text) -> [{ id, section, title, line, status: "compiled"|"manual"|"uncompiled", detail }]
 */
export function parseStandard(text) {
  const rules = [];
  let section = null;
  let current = null;
  const flush = () => {
    if (current) rules.push(current);
    current = null;
  };
  text.split("\n").forEach((raw, index) => {
    const line = index + 1;
    const heading = /^##\s+(.+?)\s*$/.exec(raw);
    if (heading) {
      flush();
      const name = Object.keys(SECTION_IDS).find((key) => new RegExp(`^${key}\\b`, "i").test(heading[1])) ?? null;
      section = name;
      return;
    }
    if (!section) return;
    const bullet = RULE_BULLET.exec(raw);
    if (bullet) {
      flush();
      current = { id: bullet[1], section, title: bullet[2], line, status: "uncompiled", detail: "" };
      return;
    }
    const status = STATUS_BULLET.exec(raw);
    if (status && current && current.status === "uncompiled" && stripCode(status[2])) {
      current.status = status[1].toLowerCase();
      current.detail = stripCode(status[2]);
      return;
    }
    if (raw.trim() !== "" && TOP_LEVEL.test(raw)) flush();
  });
  flush();
  return rules;
}

// --- DESIGN.md --------------------------------------------------------------------------

const COMPONENTS_HEADING = /^##\s+(?:(?:\d+\.\s*)?Components?|(?:\d+\.\s*)?Component\s+Stylings)\s*$/i;

/** parseComponents(text) -> [{ name, line }]: the H3 headings under `## Components` (legacy `## Component Stylings`); null without that section. */
export function parseComponents(text) {
  const components = [];
  let inside = false;
  text.split("\n").forEach((raw, index) => {
    const h2 = /^##\s/.test(raw);
    if (h2) inside = COMPONENTS_HEADING.test(raw);
    if (!inside) return;
    const h3 = /^###\s+(.+?)\s*$/.exec(raw);
    if (h3) components.push({ name: h3[1], line: index + 1 });
  });
  return inside || components.length > 0 ? components : null;
}

/** Unit-test files under gold/unit/: [{ file, words }], or null when the directory does not exist. */
export function unitTestFiles(root) {
  const dir = path.join(root, "gold", "unit");
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
  const files = [];
  const visit = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(child);
      else if (UNIT_TEST_FILE.test(entry.name)) files.push({ file: child, words: nameWords(entry.name.replace(UNIT_TEST_FILE, "")) });
    }
  };
  visit("gold/unit");
  return files.sort((a, b) => a.file.localeCompare(b.file));
}

/** The unit-test file whose name contains the component name as whole words ("Data Grid" matches data-grid.test.tsx, not table.test.tsx). */
export const unitTestFor = (component, files) => files.find((f) => containsWords(f.words, nameWords(component)))?.file ?? null;

// --- the check --------------------------------------------------------------------------

const percent = (part, total) => `${part}/${total}`;

/**
 * runTrace(root, { failOn }) -> { id, status, summary, reason?, findings, coverage, skipped }
 * A file that does not exist skips its part (listed in `skipped`); nothing ever counts as verified.
 */
const ASSUMES = /^\s*-\s*Assumes\s*:\s*(.*?)\s*$/i;
const CHECKED_BY = /\bchecked by\s+\S/i;
/** `checked by` wrapped onto its own line after the assumption. */
const CHECKED_BY_LINE = /^\s*-?\s*checked by\s+\S/i;

/**
 * The first dependency cycle through `examples`, following every id of every `Depends:` line:
 * { path: ["AX-1", "AX-2", "AX-1"], line } with `line` = the `Depends:` line that closes the cycle, or null.
 */
export function dependencyCycle(examples) {
  const byId = new Map(examples.map((ax) => [ax.id, ax]));
  const state = new Map();
  const stack = [];
  let found = null;
  const visit = (ax) => {
    if (found) return;
    state.set(ax.id, 1);
    stack.push(ax.id);
    for (const { ids, line } of ax.depends) {
      for (const id of ids) {
        const next = byId.get(id);
        if (!next) continue;
        if (state.get(next.id) === 1) {
          found = { path: [...stack.slice(stack.indexOf(next.id)), next.id], line };
          return;
        }
        if (!state.has(next.id)) visit(next);
        if (found) return;
      }
    }
    stack.pop();
    state.set(ax.id, 2);
  };
  for (const ax of examples) if (!state.has(ax.id)) visit(ax);
  return found;
}

/** trace.acceptance-dependency-cycle findings of the examples: a `Depends:` id missing from the file, then a cycle. */
export function dependencyFindings(examples) {
  const ids = new Set(examples.map((ax) => ax.id));
  const findings = examples.flatMap((ax) =>
    ax.depends.flatMap(({ ids: deps, line }) => {
      const missing = deps.filter((id) => !ids.has(id));
      return missing.length === 0
        ? []
        : [
            finding("trace.acceptance-dependency-cycle", `gold/ACCEPTANCE.md:${line}`, `${ax.id} depends on ${missing.join(", ")}: not in gold/ACCEPTANCE.md`, {
              fix: `correct the id or add the missing example (gold-only change); generation cannot order ${ax.id} without it`,
            }),
          ];
    }),
  );
  const cycle = dependencyCycle(examples);
  if (cycle) {
    findings.push(
      finding("trace.acceptance-dependency-cycle", `gold/ACCEPTANCE.md:${cycle.line}`, `acceptance dependency cycle: ${cycle.path.join(" -> ")}`, {
        fix: "break the cycle: an example depends only on examples that come before it (each is a tracer bullet that passes on its own)",
      }),
    );
  }
  return findings;
}

/**
 * One acceptance example: { count, findings } — which automation kind it is and the findings it raises
 * (trace.acceptance-no-automation, trace.needs-decision, trace.acceptance-unautomated).
 */
function traceExample(root, ax) {
  const count = { automated: 0, manual: 0, needsDecision: 0, noAutomation: 0, unautomated: 0 };
  const findings = [];
  const where = `gold/ACCEPTANCE.md:${ax.line}`;
  const kind = ax.automation.kind;
  if (kind === "none") {
    count.noAutomation += 1;
    findings.push(
      finding("trace.acceptance-no-automation", where, `${ax.id} has no "- Automation:" line`, {
        severity: "warn",
        fix: "add `- Automation: gold/tests/<file>.spec.ts` (test title contains the id), `- Automation: manual: <why>` or `- Automation: needs-decision: <question>`",
      }),
    );
  } else if (kind === "manual") count.manual += 1;
  else if (kind === "needs-decision") {
    count.needsDecision += 1;
    const { decider, recommended, why } = ax.automation;
    const forwardable = decider !== undefined;
    findings.push(
      finding("trace.needs-decision", where, forwardable ? `${ax.id} needs a decision: ${ax.automation.reason} (decider: ${decider}; recommended: ${recommended}; why it matters: ${why})` : `${ax.id} needs a decision: ${ax.automation.reason}`, {
        severity: "warn",
        fix: forwardable ? `forward the question to ${decider} as written; the answer replaces needs-decision with a test or manual: in a gold-only change` : "a human answers the question, then replaces needs-decision with a test or manual: in a gold-only change",
      }),
    );
  } else if (kind === "unknown") {
    count.unautomated += 1;
    findings.push(
      finding("trace.acceptance-unautomated", where, `${ax.id} Automation line is neither a test file nor manual:/needs-decision: ("${ax.automation.reason}")`, {
        fix: "point it at gold/tests/<file>.spec.ts, or classify it as manual: <why> / needs-decision: <question>",
      }),
    );
  } else {
    const testFile = fs.existsSync(path.join(root, ax.automation.target)) ? fs.readFileSync(path.join(root, ax.automation.target), "utf8") : null;
    if (testFile !== null && testTitleHasId(testFile, ax.id)) count.automated += 1;
    else {
      count.unautomated += 1;
      const why = testFile === null ? `${ax.automation.target} does not exist` : `no test title in ${ax.automation.target} contains ${ax.id}`;
      findings.push(
        finding("trace.acceptance-unautomated", where, `${ax.id} names ${ax.automation.target} but ${why}`, {
          fix: `the standard owner adds a test titled with ${ax.id} to that file (gold-only change), or reclassifies the example as manual: <why>`,
        }),
      );
  }
}

  return { count, findings };
}
/** trace.component-without-unit-test findings of the DESIGN.md components: { unitTested, findings }. */
function componentCoverage(components, unitFiles) {
  let unitTested = 0;
  const findings = [];
  for (const component of components) {
    const test = unitTestFor(component.name, unitFiles);
    if (test) unitTested += 1;
    else {
      const file = nameWords(component.name).join("-");
      findings.push(
        finding("trace.component-without-unit-test", `gold/DESIGN.md:${component.line}`, `component "${component.name}" has no unit-test file under gold/unit/`, {
          severity: "warn",
          fix: `propose gold/unit/${file}.test.tsx covering every DESIGN.md state to the standard owner (gold-only change); never remove the H3`,
        }),
      );
    }
  }
  return { unitTested, findings };
}

export function runTrace(root, { failOn = "error", settings = null } = {}) {
  const id = "trace";
  const findings = [];
  const skipped = [];
  const read = (rel) => {
    const file = path.join(root, rel);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  };

  // acceptance
  const coverage = { acceptance: null, standard: null, components: null };
  const acceptanceText = read("gold/ACCEPTANCE.md");
  if (acceptanceText === null) skipped.push({ id: "acceptance", reason: "gold/ACCEPTANCE.md not found" });
  else {
    const examples = parseAcceptance(acceptanceText);
    const count = { automated: 0, manual: 0, needsDecision: 0, noAutomation: 0, unautomated: 0 };
    for (const ax of examples) {
      const part = traceExample(root, ax);
      for (const key of Object.keys(count)) count[key] += part.count[key];
      findings.push(...part.findings);
    }
    findings.push(...dependencyFindings(examples));
    coverage.acceptance = { total: examples.length, ...count };
  }

  // standard
  const standardText = read("gold/STANDARD.md");
  if (standardText === null) skipped.push({ id: "standard", reason: "gold/STANDARD.md not found" });
  else {
    const rules = parseStandard(standardText);
    for (const rule of rules.filter((r) => r.status === "uncompiled")) {
      findings.push(
        finding("trace.standard-uncompiled", `gold/STANDARD.md:${rule.line}`, `${rule.id} is neither Compiled nor Manual`, {
          severity: "warn",
          fix: "the rule's author adds `- Compiled: <test, property or check id>` or `- Manual: <reason>` (a needs-decision until then)",
        }),
      );
    }
    // trace.assumption-unchecked: an `Assumes:` line without `checked by`
    const standardLines = standardText.split("\n");
    standardLines.forEach((raw, index) => {
      const assumes = ASSUMES.exec(raw);
      // `checked by` may sit on the line after the assumption (a wrapped `- checked by …`)
      if (assumes && !CHECKED_BY.test(assumes[1]) && !CHECKED_BY_LINE.test(standardLines[index + 1] ?? "")) {
        findings.push(
          finding("trace.assumption-unchecked", `gold/STANDARD.md:${index + 1}`, `assumption "${assumes[1]}" is not checked by anything`, {
            severity: "warn",
            fix: "end the line with `- checked by <AX-### | property#name | Manual: <why>>`, or delete the assumption",
          }),
        );
      }
    });
    coverage.standard = {
      total: rules.length,
      compiled: rules.filter((r) => r.status === "compiled").length,
      manual: rules.filter((r) => r.status === "manual").length,
      uncompiled: rules.filter((r) => r.status === "uncompiled").length,
    };
  }

  // components
  const designText = read("gold/DESIGN.md");
  const unitFiles = unitTestFiles(root);
  if (designText === null) skipped.push({ id: "components", reason: "gold/DESIGN.md not found" });
  else if (unitFiles === null) skipped.push({ id: "components", reason: "gold/unit does not exist" });
  else {
    const components = parseComponents(designText);
    if (components === null) skipped.push({ id: "components", reason: "gold/DESIGN.md has no `## Components` section" });
    else {
      const covered = componentCoverage(components, unitFiles);
      findings.push(...covered.findings);
      const unitTested = covered.unitTested;
      coverage.components = { total: components.length, unitTested };
    }
  }

  // trace.override-without-reason: an override that turns a rule off or lowers it and records no reason
  if (settings) {
    for (const o of ruleOverrides(settings).filter((entry) => entry.lowered && entry.reason === null)) {
      // the forms say what is missing: a bare string records nothing, an object has the slot for it; a boolean setting (`setting`) has none
      const head = o.setting ? `${o.setting} turns ${o.rule} ${o.severity} (${o.default} by default)` : `slop.rules.${o.rule} is "${o.severity}" (${o.default} by default)`;
      const [how, fix] = o.setting
        ? ["and records no reason", `record the decision as a slop.rules override in the object form with a reason: { "${o.rule}": { "severity": "${o.severity}", "reason": "…", "by": "…" } }`]
        : o.bare
          ? ["as a bare string: no reason is recorded", `write the object form { "severity": "${o.severity}", "reason": "<why>", "by": "<name>", "review": "YYYY-MM" } for ${o.rule} in a gold-only change`]
          : ["as an object without a reason", `add "reason": "<why>" (with "by" and "review") to settings.slop.rules.${o.rule} in a gold-only change`];
      findings.push(
        finding("trace.override-without-reason", `gold/manifest.json:slop.rules.${o.rule}`, `${head} ${how}`, {
          file: "gold/manifest.json",
          severity: "warn",
          fix,
        }),
      );
    }
  }

  const parts = Object.entries(coverage).filter(([, value]) => value !== null);
  if (parts.length === 0) {
    return { id, status: "skipped", summary: "skipped — no gold/ACCEPTANCE.md, gold/STANDARD.md or gold/DESIGN.md", reason: skipped.map((s) => s.reason).join("; "), findings: [], skipped, coverage };
  }
  const describe = {
    acceptance: (c) => `acceptance ${percent(c.automated, c.total)} automated (${c.manual} manual, ${c.needsDecision} needs-decision, ${c.unautomated + c.noAutomation} unautomated)`,
    standard: (c) => `standard ${percent(c.compiled, c.total)} compiled (${c.manual} manual, ${c.uncompiled} unclassified)`,
    components: (c) => `components ${percent(c.unitTested, c.total)} unit-tested`,
  };
  const summary = parts.map(([key, value]) => describe[key](value)).join("; ");
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings, coverage, skipped };
}
