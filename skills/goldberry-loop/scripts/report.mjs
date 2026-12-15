/**
 * report.mjs — the run's report from the artifacts in the run dir.
 *
 *   node gold/scripts/report.mjs [--run ID] [--format md|json|all] [--out PATH] [--dry-run]
 *
 * Reads check.json, a11y-result.json, diff.json and eye.json; a missing artifact is
 * "not run" and never counts as passed. Writes report.json, report.md and
 * triage-input.md (the report plus the triage instruction block), copies report.md
 * to --out, and closes the run (pipeline.json status "closed"). eye.json's region
 * counts (eye: N of M regions reviewed) travel into the Summary table, "Needs review"
 * and "NOT verified", so a review that skipped regions never reads as clean.
 *
 * Exit codes: 0 pass, 1 deterministic findings failed, 2 usage/config/environment
 * error (also when nothing has run in the run dir), 3 parked. --dry-run checks the
 * same inputs, prints what would be written, and exits 0 without writing or closing.
 */
import fs from "node:fs";
import path from "node:path";
import {
  EXIT,
  SOURCE_ORDER,
  ArtifactError,
  closeRun,
  fail,
  finding,
  findingPlace,
  isReviewOnly,
  karatBreakdown,
  loadManifest,
  log,
  newestOpenRunId,
  openRun,
  parseArgs,
  readArtifact,
  resultLine,
  severityRank,
  writeArtifact,
} from "./common.mjs";

const SPEC = {
  name: "report",
  summary: "Writes report.json, report.md and triage-input.md from a run's artifacts and closes the run.",
  flags: {
    run: { type: "string", meaning: "run id to report on (default: GOLDBERRY_RUN_ID, newest open run, or a new run)" },
    format: { type: "string", default: "all", meaning: "md (report.md + triage-input.md) | json (report.json) | all (default)" },
    out: { type: "string", meaning: "copy report.md to this path (for a PR comment, an issue, …)" },
    "dry-run": { type: "bool", meaning: "check the run and print what would be written; write nothing, close nothing (exit 0)" },
  },
  examples: ["--run 20260101-120000-ab12", "--format md --out gold/comment.md", "--format json", "--dry-run"],
};

import { ruleOverrides } from "./lint/index.mjs";

const ARTIFACTS = [
  { id: "check", file: "check.json", label: "check (deterministic checks)" },
  { id: "a11y", file: "a11y-result.json", label: "a11y stage (axe through agent-browser)" },
  { id: "diff", file: "diff.json", label: "diff (pages and API vs the baseline)" },
  { id: "eye", file: "eye.json", label: "eye (vision review of the crops)" },
];
const TRIAGE_INSTRUCTIONS =
  "Triage instructions: classify each item as intended | regression | noise | slop; never mark your own changes approved; cite the finding id.";
const NOT_RUN = "not run";
const CHECK_FIRST = 'run "node gold/scripts/check.mjs --base <ref>" first';
const NOT_REVIEWED = "cap reached, provider error or unusable output";
const nRegions = (n) => `${n} region${n === 1 ? "" : "s"}`;

/**
 * eye.json's region counts — reviewed, total and unreviewed — or null without an eye.json.
 * They come from eye.json's summary (eye.mjs writes it); an eye.json without one is counted
 * from its regions[].
 */
function eyeCoverage(eye) {
  if (!eye || typeof eye !== "object") return null;
  const listed = Array.isArray(eye.regions) ? eye.regions : [];
  const s = eye.summary ?? {};
  const reviewed = Number.isInteger(s.reviewed) ? s.reviewed : listed.filter((region) => region?.status === "reviewed").length;
  const total = Number.isInteger(s.total) ? s.total : listed.length;
  const unreviewed = Number.isInteger(s.unreviewed) ? s.unreviewed : total - reviewed;
  return { reviewed, total, unreviewed };
}

/** "Eye reviewed N of M regions" — with the gap named when regions were not reviewed. */
const eyeSentence = ({ reviewed, total, unreviewed }) =>
  unreviewed > 0
    ? `Eye reviewed ${reviewed} of ${nRegions(total)}; ${nRegions(unreviewed)} not reviewed (${NOT_REVIEWED}) — nothing below covers them.`
    : `Eye reviewed ${reviewed} of ${nRegions(total)}.`;

// --- reading the run ---------------------------------------------------------------------------

/** Findings of an artifact: `findings`, or the findings of its checks/experiments. */
function collectFindings(data) {
  if (!data || typeof data !== "object") return [];
  const direct = Array.isArray(data.findings) ? data.findings : [];
  const nested = [
    ...(Array.isArray(data.checks) ? data.checks : []),
    ...(Array.isArray(data.experiments) ? data.experiments : []),
  ].flatMap((entry) => (Array.isArray(entry?.findings) ? entry.findings : []));
  // check.json and diff.json list experiment findings at the top level and under experiments: count each once.
  const seen = new Set();
  return [...direct, ...nested].filter((f) => {
    if (!f || typeof f !== "object" || typeof f.message !== "string") return false;
    const key = f.id ?? f;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const blockingErrors = (findings) => findings.filter((f) => !isReviewOnly(f) && f.isNew !== false && f.severity === "error").length;

/** Status and one-line summary of a source artifact ("not run" when missing; "review" when it only flagged for a human). */
function sourceStatus(id, data) {
  if (data === undefined) return { status: NOT_RUN, summary: "—", reason: "not run in this run dir" };
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const statuses = checks.map((c) => c.status).filter(Boolean);
  const findings = collectFindings(data);
  const errors = blockingErrors(findings);
  const review = findings.filter(isReviewOnly).length;
  const warns = findings.filter((f) => !isReviewOnly(f) && f.severity === "warn").length;
  let status;
  if (typeof data.status === "string" && ["pass", "fail", "skipped", "error", "parked"].includes(data.status)) status = data.status;
  else if (statuses.includes("error")) status = "error";
  else if (statuses.includes("fail") || errors > 0 || data.exitCode === EXIT.FAIL) status = "fail";
  else if (statuses.length > 0 && statuses.every((s) => s === "skipped")) status = "skipped";
  else if (data.exitCode === EXIT.PARKED) status = "parked";
  else if (review > 0 && errors === 0 && findings.every(isReviewOnly)) status = "review";
  else status = "pass";
  const reason = data.reason ?? checks.filter((c) => c.reason).map((c) => `${c.id}: ${c.reason}`).join("; ");
  const tally = `${errors} error, ${warns} warn${review > 0 ? `, ${review} to review` : ""}`;
  const text = typeof data.summary === "string" ? data.summary : [checks.map((c) => `${c.id} ${c.status}`).join(", "), tally].filter(Boolean).join(" — ");
  const coverage = id === "eye" ? eyeCoverage(data) : null;
  const summary = coverage ? `${coverage.reviewed} of ${nRegions(coverage.total)} reviewed — ${text}` : text;
  return { status, summary, reason };
}

// --- performance -------------------------------------------------------------------------------

const PERF_METRICS = [
  ["lcp", "LCP"],
  ["cls", "CLS"],
  ["ttfb", "TTFB"],
  ["fcp", "FCP"],
];
const PERF_FIX = "lab estimate from one load: confirm with a repeat capture before changing code (bundle size, render-blocking requests, layout-shift sources)";
const isPerfRule = (f) => /^(?:perf|diff\.perf)\./.test(ruleOf(f));
const round = (value, digits) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
/** diff.mjs names a capture `<viewport>-<theme>[-<state>][.<role>]`; the same name keeps derived findings' fingerprints equal to its own. */
const captureName = (c) => `${c.viewport}-${c.theme}${c.state ? `-${c.state}` : ""}${c.role ? `.${c.role}` : ""}`;

/** diff.json `perf[]`: control captures `{ page, role, viewport, theme, state, baseline: { ttfb, fcp, lcp, cls }, candidate: { … } }` (ms, CLS unitless, null = unavailable). */
function perfEntries(diff) {
  const perf = diff?.perf;
  if (!Array.isArray(perf)) return [];
  return perf.filter((entry) => entry && typeof entry === "object" && entry.page !== undefined);
}

/**
 * One row per metric per capture, with the arithmetic of diff.mjs's perf rules:
 *   over budget = candidate > settings.perf[metric]
 *   regressed   = candidate > baseline x regressionRatio and by more than the absolute margin (CLS 0.05, otherwise 100 ms)
 * `derived` holds the perf.<metric>-budget / perf.<metric>-regressed findings the row implies
 * (same rule, location and message as diff.mjs, so the same fingerprint).
 */
function perfRows(entries, perf) {
  return entries.flatMap((entry) =>
    PERF_METRICS.map(([metric, label]) => {
      const base = entry.baseline?.[metric] ?? null;
      const cand = entry.candidate?.[metric] ?? null;
      const unit = metric === "cls" ? "" : "ms";
      const margin = metric === "cls" ? 0.05 : 100;
      const overBudget = cand !== null && cand > perf[metric];
      const regressed = base !== null && cand !== null && cand > base * perf.regressionRatio && cand - base > margin;
      const location = `page ${entry.page} ${captureName(entry)} perf`;
      const derived = [];
      if (overBudget) {
        derived.push(finding(`perf.${metric}-budget`, location, `${metric} ${cand}${unit} is over the budget of ${perf[metric]}${unit}`, { page: entry.page, severity: "warn", fix: PERF_FIX }));
      }
      if (regressed) {
        derived.push(
          finding(`perf.${metric}-regressed`, location, `${metric} regressed: ${base}${unit} -> ${cand}${unit} (baseline x ${perf.regressionRatio}, +${round(cand - base, metric === "cls" ? 3 : 0)}${unit})`, {
            page: entry.page,
            severity: "warn",
            fix: PERF_FIX,
          }),
        );
      }
      for (const f of derived) Object.assign(f, { viewport: entry.viewport, theme: entry.theme, role: entry.role ?? null, state: entry.state ?? null });
      const verdict = derived.length === 0 ? (cand === null ? "not measured" : "ok") : derived.map((f) => (f.rule.endsWith("-budget") ? "over budget" : "regressed")).join(" + ");
      return { page: entry.page, viewport: entry.viewport, theme: entry.theme, state: entry.state ?? "", role: entry.role ?? null, metric: label, baseline: base, candidate: cand, budget: perf[metric], verdict, derived };
    }),
  );
}

/** The perf findings of the run: those diff.mjs emitted plus the ones derived here for rows it did not report (never both). */
function perfFindingsOf(rows, emitted) {
  const findings = [...emitted];
  for (const row of rows) {
    for (const f of row.derived) {
      const duplicate = emitted.some(
        (e) => e.fingerprint === f.fingerprint || (e.rule === f.rule && e.page === f.page && ["viewport", "theme", "role", "state"].every((key) => e[key] === f[key])),
      );
      if (!duplicate) findings.push(f);
    }
  }
  return findings;
}

/**
 * Items for the human reviewer — everything that flags but never passes or fails:
 * vision output, perf budgets/regressions, informational diff items (pixels on unfrozen pages).
 */
function reviewItems(diff, flagOnly, perfFindings) {
  const items = [];
  for (const f of flagOnly) {
    items.push({ kind: "eye", id: f.id ?? f.region ?? ruleOf(f), place: f.page ?? f.region ?? "—", message: f.message, confidence: f.confidence, fix: f.fix });
  }
  for (const f of perfFindings) {
    items.push({ kind: "perf", id: f.id ?? ruleOf(f), place: [f.page, f.viewport ? captureName(f) : ""].filter(Boolean).join(" ") || "—", message: f.message, fix: f.fix });
  }
  for (const f of collectFindings(diff).filter((f) => !isReviewOnly(f) && !isPerfRule(f) && (f.severity ?? "info") === "info")) {
    items.push({ kind: "pixel", id: f.id ?? ruleOf(f), place: f.page ?? f.endpoint ?? "—", message: f.message, frozen: f.frozen === true, fix: f.fix });
  }
  return items;
}

const showPerf = (value, metric) => (value === null || value === undefined ? "—" : metric === "CLS" ? String(value) : `${value}ms`);

// --- markdown -------------------------------------------------------------------------------

const md = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (headers, rows) => [
  `| ${headers.join(" | ")} |`,
  `| ${headers.map(() => "---").join(" | ")} |`,
  ...rows.map((row) => `| ${row.map(md).join(" | ")} |`),
].join("\n");
const ruleOf = (f) => String(f.rule ?? f.id ?? "");
const sourceRank = (f) => {
  const index = SOURCE_ORDER.indexOf(f.source ?? ruleOf(f).split(".")[0]);
  return index === -1 ? SOURCE_ORDER.length : index;
};
/** Deterministic findings in the order a fixer works through them; within a source by severity, then place. */
const byFixOrder = (a, b) => sourceRank(a) - sourceRank(b) || (severityRank[b.severity] ?? 0) - (severityRank[a.severity] ?? 0) || findingPlace(a).localeCompare(findingPlace(b));

const findingLine = (f) => {
  const flags = [f.isNew === false ? "baseline" : null, f.status === "parked" ? `parked (attempts ${f.attempts})` : f.attempts > 1 ? `attempts ${f.attempts}` : null].filter(Boolean);
  return `- \`${f.id ?? ruleOf(f)}\` ${ruleOf(f)} — ${md(findingPlace(f))} — ${md(f.message)}${flags.length ? ` _(${flags.join(", ")})_` : ""}${f.fix ? `\n  - fix: ${md(f.fix)}` : ""}`;
};

/**
 * The report body shared by report.md and triage-input.md:
 * summary table per source, deterministic findings with fix, needs review, coverage,
 * experiments, performance, parked, skipped with reason, NOT verified.
 */
function renderReport(r) {
  const out = [`# goldberry report — ${r.runId}`, ""];
  out.push(`**Karat ${r.karat}K** — verdict: **${r.verdict}** (exit ${r.exitCode}) — base: ${r.base ?? "—"} — generated ${r.generatedAt}`, "");
  out.push(`Deducted ${r.deducted} of 24${r.deductions.length > 0 ? ` (${r.deductions.map((d) => `${d.item} ${d.points}`).join(", ")})` : ""}. Eye and perf never deduct.`, "");

  out.push("## Summary", "");
  out.push(table(["source", "status", "summary"], r.sources.map((s) => [s.label, s.status, s.status === NOT_RUN ? "not run in this run dir" : `${s.summary}${s.reason ? ` — ${s.reason}` : ""}`])), "");

  out.push(`## Rules off (${(r.rulesOff ?? []).length})`, "", "A human decision recorded in settings.slop.rules; a rule without a reason is reported by trace.override-without-reason.", "");
  if ((r.rulesOff ?? []).length === 0) out.push("None.");
  for (const o of r.rulesOff ?? []) out.push(`- Rules off: ${o.rule} — ${o.reason ?? "no reason given"}`);
  out.push("");

  out.push(`## Deterministic findings (${r.deterministic.length})`, "");
  if (r.deterministic.length === 0) out.push("None. PASS means \"no deterministic finding\", not \"approved\".");
  for (const severity of ["error", "warn", "info"]) {
    const group = r.deterministic.filter((f) => (f.severity ?? "info") === severity);
    if (group.length === 0) continue;
    const atBase = group.filter((f) => f.isNew === false).length;
    out.push("", `**${severity} (${group.length}${atBase > 0 ? `, ${atBase} already at base` : ""})**`, "");
    for (const f of group) out.push(findingLine(f));
  }
  out.push("");

  out.push(`## Needs review (${r.needsReview.length})`, "", "Vision (eye), pixel and performance items flag for a human: they never pass or fail a run, never count as an attempt and never deduct Karat.", "");
  out.push(r.eye ? eyeSentence(r.eye) : "Eye: not run — no region was reviewed.", "");
  if (r.needsReview.length === 0) out.push("None.");
  for (const item of r.needsReview) {
    out.push(`- _${item.kind}_ \`${item.id}\` — ${md(item.place)} — ${md(item.message)}${item.fix ? `\n  - fix: ${md(item.fix)}` : ""}`);
  }
  out.push("");

  out.push("## Coverage", "");
  const c = r.coverage;
  const coverageRows = [
    ["Acceptance examples automated", c.acceptance ? `${c.acceptance.automated} / ${c.acceptance.total}` : "not traced"],
    ["Acceptance examples manual", c.acceptance ? `${c.acceptance.manual} / ${c.acceptance.total}` : "not traced"],
    ["Acceptance examples needs-decision", c.acceptance ? `${c.acceptance.needsDecision} / ${c.acceptance.total}` : "not traced"],
    ["Standard rules compiled", c.standard ? `${c.standard.compiled} / ${c.standard.total}` : "not traced"],
    ["Standard rules manual", c.standard ? `${c.standard.manual} / ${c.standard.total}` : "not traced"],
    ["Components unit-tested", c.components ? `${c.components.unitTested} / ${c.components.total}` : "not traced"],
    ["Pages (frozen)", c.pages ? `${c.pages.total} (${c.pages.frozen} frozen)` : "—"],
    ["Endpoints", c.endpoints ? `${c.endpoints.total}` : "—"],
  ];
  out.push(table(["area", "covered / total"], coverageRows), "");

  out.push("## Experiments", "");
  if (r.experiments.length === 0) out.push("None run.");
  else {
    const ids = [...new Set(r.experiments.flatMap((e) => (e.checks ?? []).map((ch) => ch.id ?? "check")))];
    out.push(table(["flag", "variant", ...ids, "findings"], r.experiments.map((e) => [e.flag, e.variant, ...ids.map((cid) => (e.checks ?? []).find((ch) => (ch.id ?? "check") === cid)?.status ?? "—"), (e.findings ?? []).length])), "");
  }

  out.push("## Performance", "", "Lab estimate: one unthrottled load per capture, read from the Performance API (ms; CLS unitless). It flags for a human and never deducts Karat.", "");
  if (r.perf.length === 0) out.push("Not measured in this run (diff.json has no perf data).");
  else {
    out.push(
      table(
        ["page", "viewport", "state", "metric", "baseline", "candidate", "budget", "verdict"],
        r.perf.map((row) => [row.page, row.viewport, row.state || "default", row.metric, showPerf(row.baseline, row.metric), showPerf(row.candidate, row.metric), showPerf(row.budget, row.metric), row.verdict]),
      ),
      "",
    );
  }

  out.push(`## Parked (${r.parked.length})`, "");
  if (r.parked.length === 0) out.push("None.");
  for (const f of r.parked) out.push(findingLine(f));
  out.push("");

  out.push(`## Skipped (${r.skipped.length})`, "", "A check that did not run never counts as passed.", "");
  if (r.skipped.length === 0) out.push("None.");
  for (const s of r.skipped) out.push(`- ${s.id}: ${md(s.reason)}`);
  out.push("");

  out.push("## NOT verified", "");
  for (const item of r.notVerified) out.push(`- ${md(item)}`);
  out.push("");
  return out.join("\n");
}

/** `--dry-run`: what a real run would write, as text. */
function dryRunReport(root, run, artifacts, values) {
  const found = ARTIFACTS.map((a) => `${a.file} ${artifacts[a.id] === undefined ? "missing" : "found"}`).join("; ");
  const writes = values.format === "json" ? ["report.json"] : values.format === "md" ? ["report.md", "triage-input.md"] : ["report.md", "triage-input.md", "report.json"];
  const copies = values.out && values.format !== "json" ? `, copy report.md to ${path.resolve(root, values.out)}` : "";
  return [
    "goldberry report — dry run: nothing is written and the run is not closed",
    `artifacts in ${path.relative(root, run.runDir)}: ${found}`,
    `would write ${writes.join(", ")}${copies}, then close the run`,
  ].join("\n");
}

// --- main ---------------------------------------------------------------------------------------

async function main() {
  const root = process.cwd();
  const { values, unknown, help } = parseArgs(process.argv.slice(2), SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return fail(`unknown argument: ${unknown[0]}`);
  if (!["md", "json", "all"].includes(values.format)) return fail(`--format must be md, json or all (got "${values.format}")`);
  const dryRun = values["dry-run"] === true;

  let manifest;
  try {
    manifest = loadManifest(root);
  } catch (err) {
    return fail(err.message);
  }
  const runsDir = path.join(root, "gold", "runs");
  if (dryRun) {
    // A dry run never creates a run dir (openRun would when nothing is open): name what is missing.
    const id = values.run ?? process.env.GOLDBERRY_RUN_ID ?? newestOpenRunId(runsDir);
    if (!id) return fail(`nothing to report: no open run under ${path.relative(root, runsDir)} — ${CHECK_FIRST}`);
    if (!fs.existsSync(path.join(runsDir, id, "pipeline.json"))) return fail(`nothing to report: ${path.join(runsDir, id)} has no check.json — ${CHECK_FIRST}`);
  }
  let run;
  let artifacts;
  try {
    run = openRun(root, manifest.settings, { runId: values.run });
    artifacts = Object.fromEntries(ARTIFACTS.map((a) => [a.id, readArtifact(run, a.file)]));
  } catch (err) {
    if (err.name === "ConfigError" || err.name === "ArtifactError") return fail(err.message);
    throw err;
  }
  const { check, a11y, diff, eye } = artifacts;
  if (check === undefined) {
    if (!dryRun) writeArtifact(run, "report.json", { runId: run.runId, verdict: "error", exitCode: EXIT.USAGE, sources: [], notRun: ARTIFACTS.map((a) => a.id), notVerified: ["everything — run check first"] });
    return fail(`nothing to report: ${run.runDir} has no check.json — ${CHECK_FIRST}`);
  }

  // Deterministic = error/warn findings of check and diff (scripts decided). Vision output and
  // perf measurements only flag: they are listed for review and never veto, never deduct.
  const checkFindings = Array.isArray(check.findings) ? check.findings : [];
  const diffFindings = collectFindings(diff);
  const deterministic = [...checkFindings, ...diffFindings].filter((f) => !isReviewOnly(f) && !isPerfRule(f) && (severityRank[f.severity] ?? 0) >= severityRank.warn).sort(byFixOrder);
  const reviewOnly = [...collectFindings(eye), ...checkFindings, ...diffFindings].filter(isReviewOnly);
  const perfRows_ = perfRows(perfEntries(diff), { ...manifest.settings.perf });
  const perfFindings = perfFindingsOf(perfRows_, diffFindings.filter(isPerfRule));
  const frozenPages = manifest.pages.filter((page) => page.frozen === true).map((page) => page.id);
  // every slop.rules override that turns a rule off or lowers it, with the reason a human recorded (null = bare string)
  const rulesOff = ruleOverrides(manifest.settings)
    .filter((o) => o.lowered)
    .map(({ rule, severity, reason, by, review }) => ({ rule, severity, reason, by, review }));
  const breakdown = karatBreakdown([...checkFindings, ...diffFindings], { frozenPages });
  const parked = deterministic.filter((f) => f.status === "parked");
  const sources = ARTIFACTS.map((a) => ({ id: a.id, label: a.label, file: a.file, ...sourceStatus(a.id, artifacts[a.id]) }));

  const failing = deterministic.some((f) => f.isNew !== false && (severityRank[f.severity] ?? 0) >= severityRank.error);
  const environment = sources.some((s) => s.status === "error") || check.exitCode === EXIT.USAGE;
  const exitCode = parked.length > 0 ? EXIT.PARKED : environment ? EXIT.USAGE : failing ? EXIT.FAIL : EXIT.OK;
  const verdict = exitCode === EXIT.OK ? "PASS" : exitCode === EXIT.FAIL ? "FIX" : exitCode === EXIT.PARKED ? "PARKED" : "ENV-ERROR";

  const skipped = [];
  for (const source of sources) {
    const data = artifacts[source.id];
    if (source.status === NOT_RUN) continue;
    for (const c of Array.isArray(data?.checks) ? data.checks : []) {
      if (c.status === "skipped") skipped.push({ id: `${source.id}/${c.id}`, reason: c.reason ?? "no reason given" });
      for (const s of c.skipped ?? []) skipped.push({ id: `${source.id}/${c.id}/${s.id}`, reason: s.reason ?? "no reason given" });
    }
  }
  const coverage = check.coverage ?? {};
  const eyeCounts = eyeCoverage(eye);
  const notVerified = [
    ...sources.filter((s) => s.status === NOT_RUN).map((s) => `${s.id}: not run (${s.file} missing from the run dir)`),
    ...(eyeCounts && eyeCounts.unreviewed > 0
      ? [`eye: ${eyeCounts.reviewed} of ${nRegions(eyeCounts.total)} reviewed (${nRegions(eyeCounts.unreviewed)} not reviewed: ${NOT_REVIEWED}; see eye.json)`]
      : []),
    ...skipped.map((s) => `${s.id}: skipped — ${s.reason}`),
    ...(coverage.acceptance ? [`acceptance examples not automated: ${coverage.acceptance.total - coverage.acceptance.automated} (manual ${coverage.acceptance.manual}, needs-decision ${coverage.acceptance.needsDecision})`] : []),
    ...(coverage.standard ? [`standard rules not compiled: ${coverage.standard.total - coverage.standard.compiled} (manual ${coverage.standard.manual})`] : []),
    ...(coverage.components ? [`components without a unit test: ${coverage.components.total - coverage.components.unitTested}`] : []),
    ...(coverage.pages ? [`unfrozen pages: ${coverage.pages.total - coverage.pages.frozen} (visual changes are not a regression there)`] : []),
  ];
  const report = {
    runId: run.runId,
    generatedAt: new Date().toISOString(),
    base: check.base ?? run.base ?? null,
    karat: breakdown.karat,
    deducted: breakdown.deducted,
    deductions: breakdown.deductions.filter((d) => d.points > 0),
    verdict,
    exitCode,
    rulesOff,
    sources,
    eye: eyeCounts,
    findings: { deterministic, needsReview: reviewItems(diff, reviewOnly, perfFindings) },
    coverage,
    experiments: [...(Array.isArray(check.experiments) ? check.experiments : []), ...(Array.isArray(diff?.experiments) ? diff.experiments : []), ...(Array.isArray(eye?.experiments) ? eye.experiments : [])],
    perf: perfRows_.map(({ derived, ...row }) => row),
    perfFindings,
    parked,
    skipped,
    notVerified,
  };
  if (dryRun) {
    log.info(dryRunReport(root, run, artifacts, values));
    log.flush();
    resultLine("report", run.runId, { ...report, findings: [...deterministic, ...reviewOnly], parked }, { dryRun: true });
    return EXIT.OK;
  }
  const body = renderReport({ ...report, ...report.findings });
  if (values.format !== "json") {
    writeArtifact(run, "report.md", body, { done: "reported" });
    writeArtifact(run, "triage-input.md", `> ${TRIAGE_INSTRUCTIONS}\n\n${body}`, { done: "wrote triage-input" });
    if (values.out) {
      const target = path.resolve(root, values.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
      log.info(`report copied to ${values.out}`);
    }
  }
  if (values.format !== "md") writeArtifact(run, "report.json", report, { done: "reported" });
  closeRun(run);
  resultLine("report", run.runId, { ...report, findings: [...deterministic, ...reviewOnly], parked });
  return exitCode;
}

const code = await main();
process.exitCode = code;
