/**
 * check.mjs — the deterministic veto (P1: scripts decide pass/fail, models only flag).
 *
 *   node gold/scripts/check.mjs [--base REF] [--level quick|standard|full]
 *     [--only slop,openapi,trace,guard,fixer,a11y,tests,bombadil,phase] [--experiments <flags|all>]
 *     [--fail-on error|warn] [--reset-attempts] [--dry-run] [--run ID]
 *
 * Levels: quick = slop,openapi,trace,guard,fixer; standard (default) = quick + a11y,tests;
 * The fixer check judges only the `+` lines of the change set (skipped without --base); the guard
 * check also reports diff.devex-config-touched when the developer surface changed.
 * full = standard + bombadil (+ phase when settings.phase.enabled). --only overrides.
 * The a11y stage drives the candidate: with app.startCommand set, the app check.mjs
 * starts itself on ports.candidate (started before a11y.mjs, stopped when check ends;
 * a port another process holds is an environment error, never a server goldberry did not
 * start); with it null, the app already answering at app.baseUrl.
 * Exit codes: 0 pass, 1 deterministic findings failed, 2 usage/config/environment error,
 * 3 parked (a finding exceeded attempts.max — stop and ask a human).
 *
 * Writes <runDir>/check.json:
 *   { runId, base, level, only, dryRun, checks: [{ id, status, summary, reason?, findings, skipped?, durationMs }],
 *     experiments: [{ flag, variant, checks, findings }], coverage, findings, sources, parked, karat, exitCode }
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import {
  CHECK_IDS,
  CHECK_ORDER,
  EXIT,
  LEVELS,
  AttemptTracker,
  fail,
  failingAt,
  finding,
  finish,
  git,
  karatBreakdown,
  loadManifest,
  log,
  isRuntimePath,
  matchesGlob,
  openRun,
  parseArgs,
  readArtifact,
  resolveExperiments,
  resultLine,
  walkFiles,
} from "./common.mjs";
import { activeRules, lintFile, lintText, markBaseline, projectWaivers } from "./lint/index.mjs";
import { loadTokens } from "./lint/colors.mjs";
import { changedLines } from "./lint/changed-lines.mjs";
import { scanFixer } from "./lint/fixer.mjs";
import { removedSignals } from "./lint/removed.mjs";
import { findMovementIn, hasReducedMotionGuard } from "./lint/motion-rules.mjs";
import { braceBlocks, hasElementCalls, lineIndexer, views, tailwindMajor } from "./lint/util.mjs";
import { runOpenApi } from "./openapi-diff.mjs";
import { runTrace } from "./trace.mjs";
import { devexTouched, runGuard } from "./guard.mjs";
import { runTests, runTestExperiments } from "./tests-runner.mjs";
import { quoteArgs, runBombadil } from "./bombadil.mjs";
import { DiffEnvError, portOf, startApp } from "./serve.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join("gold", "state.json");

const SPEC = {
  name: "check",
  summary: "Runs the deterministic checks and decides pass/fail (guard, fixer, slop, openapi, trace, a11y, tests, bombadil, phase).",
  flags: {
    base: { type: "string", short: "b", meaning: "git ref to compare against (guard, slop baseline, openapi baseline, a11y stage)" },
    level: { type: "string", default: "standard", meaning: "quick | standard (default) | full" },
    only: { type: "string", meaning: `comma list that overrides --level: ${CHECK_IDS.join(",")}` },
    experiments: { type: "string", meaning: "manifest flags re-run per variant (a11y stage + tests), or all" },
    "fail-on": { type: "string", default: "error", meaning: "fail on findings of this severity or higher: error (default) | warn" },
    "reset-attempts": { type: "bool", meaning: "clear gold/state.json before counting (stands for a human decision)" },
    "dry-run": { type: "bool", meaning: "print the a11y/tests/bombadil/phase commands that would be spawned and spawn nothing (exit 0)" },
    run: { type: "string", meaning: "run id to write into (default: GOLDBERRY_RUN_ID, newest open run, or a new run)" },
  },
  examples: ["--base main", "--only slop,openapi", "--only fixer,guard --base main", "--level full --experiments all", "--fail-on warn --base origin/main", "--dry-run --level full"],
};

// --- slop ----------------------------------------------------------------------------------

const isFile = (root, rel) => fs.statSync(path.join(root, rel)).isFile();

/** The slop check: the lint rules over the UI files (changed files only with --base; findings at base are isNew:false). */
function runSlop({ root, settings, base, failOn, rules }) {
  const id = "slop";
  const { include, exclude, includeWithElementCalls: withCalls = [] } = settings.slop;
  // plain script files (.ts, .js) are UI only when they render markup with createElement: the others are never linted
  const rendersMarkup = (file) => hasElementCalls(fs.readFileSync(path.join(root, file), "utf8"));
  const picked = (file) => include.some((g) => matchesGlob(file, g)) || (withCalls.some((g) => matchesGlob(file, g)) && rendersMarkup(file));
  let files;
  if (base) {
    if (!git.isRepo(root)) return { id, status: "skipped", summary: "skipped — not a git repository: --base cannot select the changed files", reason: "not a git repository", findings: [] };
    files = git.changedFiles(root, base).filter((file) => fs.existsSync(path.join(root, file)) && isFile(root, file) && !exclude.some((g) => matchesGlob(file, g)) && picked(file));
  } else {
    const listed = new Set(walkFiles(root, include, exclude));
    const scripts = withCalls.length > 0 ? walkFiles(root, withCalls, exclude).filter((file) => !listed.has(file) && rendersMarkup(file)) : [];
    files = [...listed, ...scripts].sort();
  }

  const tokens = settings.slop.tokensFile ? loadTokens(root, settings.slop.tokensFile) : null;
  const env = { tailwindMajor: tailwindMajor(root) };
  const textOf = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const lines = base ? changedLines(root, base, files) : null;
  // the `+` lines of every changed file may replace a signal: a component moved to a new file carries its label there
  const addedPool = lines ? [...lines.values()].flatMap((entry) => entry.added) : [];
  const findings = [];
  let isNewCount = 0;
  let movement = null;
  let movementFile = null;
  // project waivers (slop.rules overrides with a reason): an `off` rule still runs so the waiver can say what it hides
  const waivers = projectWaivers(settings).map((w) => ({ ...w, findings: 0 }));
  const waiverOf = new Map(waivers.map((w) => [w.rule, w]));
  const hiddenRules = waivers.filter((w) => w.severity === "off" && w.definition).map((w) => w.definition);
  for (const file of files) {
    const text = textOf(file);
    const { findings: found, linted } = lintFile(root, file, settings, rules, tokens, env);
    if (!linted) continue;
    if (hiddenRules.length > 0) for (const hidden of lintFile(root, file, settings, hiddenRules, tokens, env).findings) waiverOf.get(hidden.rule).findings += 1;
    if (base) markBaseline(found, lintText(git.fileAtRef(root, base, file) ?? "", file, settings, rules, tokens, env));
    for (const f of found) {
      const full = finding(f.rule, `${file}:${f.line}`, f.message, { source: f.source ?? "slop", severity: f.severity, file, line: f.line, snippet: f.snippet, fix: f.fix, isNew: f.isNew !== false });
      const waiver = waiverOf.get(f.rule);
      if (waiver) {
        full.waived = waiver.message;
        waiver.findings += 1;
      }
      if (full.isNew) isNewCount += 1;
      findings.push(full);
    }
    // a11y.removed-signal: a `-` line of a changed UI file dropped an accessibility signal with no `+` replacement in the change set
    if (lines) {
      for (const hit of removedSignals(lines.get(file).removed, addedPool)) {
        findings.push(finding("a11y.removed-signal", `${file}:${hit.line}`, `${hit.message} in ${file}`, { source: "a11y", severity: "warn", file, line: hit.line, snippet: hit.snippet, fix: REMOVED_FIX }));
        isNewCount += 1;
      }
    }
    if (!movement) {
      movement = movementIn(text, file, lines ? new Set(lines.get(file).added.map((l) => l.line)) : null);
      movementFile = file;
    }
  }
  // a11y.reduced-motion-absent: one finding per run, on the first movement, when no UI or script file carries the guard
  if (movement && !reducedMotionGuard(root, settings)) {
    findings.push(
      finding("a11y.reduced-motion-absent", "ui:movement", `movement is animated (${movement.what}) and no UI or script file has prefers-reduced-motion, motion-reduce:, motion-safe:, MotionConfig reducedMotion or useReducedMotion`, {
        source: "a11y",
        file: movementFile,
        line: movement.line,
        fix: 'wrap the movement in @media (prefers-reduced-motion: reduce) — or MotionConfig reducedMotion="user" — keeping opacity/colour feedback',
      }),
    );
    isNewCount += 1;
  }
  const changed = base ? ` changed UI file(s) of the changeset` : " file(s)";
  const summary = `${files.length}${changed} linted, ${findings.length} finding(s) (${isNewCount} new)${waivers.length > 0 ? `; ${waivers.length} rule(s) waived by project` : ""}`;
  for (const w of waivers) {
    const effect = w.severity === "off" ? `${w.findings} finding(s) not reported` : `${w.findings} finding(s) lowered from ${w.default} to ${w.severity}`;
    log.info(`${w.rule}: ${w.message} (${effect})`);
  }
  const waived = waivers.map(({ definition, ...w }) => w);
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings, files: files.length, ...(waived.length > 0 ? { waived } : {}) };
}

const REMOVED_FIX = "restore the attribute in the same change, or replace it with an equivalent (aria-labelledby for aria-label, a focus ring for outline)";
/** Script files that may carry the reduced-motion guard: a `useReducedMotion` hook lives in a .ts file that is not a UI file. */
const GUARD_SCRIPTS = ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.js", "**/*.jsx", "**/*.mjs", "**/*.cjs", "**/*.vue", "**/*.svelte"];
const GUARD_SKIP = ["**/*.test.*", "**/*.spec.*", "**/*.stories.*", "**/__tests__/**"];
const CSS_FILE = /\.(?:css|scss|sass|less)$/;
const JS_FILE = /\.(?:[cm]?[jt]s|[cm]?jsx)$/;

/** True when a UI file or a script file (ts/tsx/js) carries the reduced-motion guard outside a comment. */
function reducedMotionGuard(root, settings) {
  const { include, exclude } = settings.slop;
  for (const file of new Set([...walkFiles(root, include, exclude), ...walkFiles(root, GUARD_SCRIPTS, [...exclude, ...GUARD_SKIP])])) {
    const ext = path.extname(file).toLowerCase();
    if (hasReducedMotionGuard(fs.readFileSync(path.join(root, file), "utf8"), { jsx: !CSS_FILE.test(ext) && !JS_FILE.test(ext) })) return true;
  }
  return false;
}

/** The first movement (transition/animation of transform, translate, scale, top, left, height, filter) in a file: { line, what } or null. */
function movementIn(text, file, addedLines) {
  const kind = /\.(?:css|scss|sass|less)$/.test(file) ? "css" : "markup";
  const { code, structure } = views(text, kind);
  const lineOf = lineIndexer(text);
  const codeLines = code.split("\n");
  let blocks = null;
  return findMovementIn({
    code,
    structure,
    lineOf,
    eachCodeLine: (fn) => codeLines.forEach((line, i) => fn(i + 1, line)),
    blocks: () => (blocks ??= braceBlocks(structure, code)),
  }, addedLines);
}

/**
 * The fixer check (fix.* rules): only the lines the change set adds are judged; without --base there is nothing to read.
 */
function runFixer({ root, base, failOn }) {
  const id = "fixer";
  const skipped = (reason) => ({ id, status: "skipped", summary: `skipped — ${reason}`, reason, findings: [], addedLines: 0 });
  if (!base) return skipped("no --base: the fixer check reads the added lines of the change set");
  if (!git.isRepo(root)) return skipped("not a git repository: --base cannot select the changed files");
  const files = git.changedFiles(root, base).filter((file) => !isRuntimePath(file) && fs.existsSync(path.join(root, file)) && isFile(root, file));
  const findings = [];
  let addedLines = 0;
  for (const [file, { added, hunks }] of changedLines(root, base, files)) {
    addedLines += added.length;
    if (added.length === 0 && hunks.length === 0) continue;
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const f of scanFixer({ file, text, added, hunks })) {
      findings.push(finding(f.rule, `${file}:${f.line}`, f.message, { source: "fix", severity: f.severity, file, line: f.line, snippet: f.snippet, fix: f.fix }));
    }
  }
  const summary = `${files.length} changed file(s), ${addedLines} added line(s) scanned, ${findings.length} finding(s)`;
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings, addedLines };
}

// --- a11y stage --------------------------------------------------------------

/**
 * A finding from another script: completed to the FINDING shape (fingerprint/id added when missing).
 */
function normalizeFinding(raw, fallbackSource) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.fingerprint && raw.id && raw.rule) return { source: fallbackSource, severity: "error", isNew: true, attempts: 0, status: "open", ...raw };
  const normalized = finding(raw.rule ?? `${fallbackSource}.violation`, raw.page ?? raw.endpoint ?? fallbackSource, raw.message ?? String(raw), {
    source: fallbackSource,
    severity: raw.severity ?? "error",
    page: raw.page,
    endpoint: raw.endpoint,
    snippet: raw.snippet,
    fix: raw.fix,
  });
  for (const key of ["impact", "frozen"]) if (raw[key] !== undefined) normalized[key] = raw[key];
  return normalized;
}

/**
 * The a11y stage (a11y.mjs, written by its own lane) runs as a child process with
 * GOLDBERRY_RUN_ID set and writes a11y-result.json into the run dir; its result is merged here.
 */
/**
 * The candidate for the stage that drives the app: with app.startCommand set, the app
 * check.mjs starts itself on ports.candidate (always: startApp refuses a port another
 * process holds with a DiffEnvError, and the app is stopped when the check ends); with it
 * null, the app already answering at app.baseUrl. Resolved once per ctx.
 */
async function ensureApp(ctx) {
  ctx.app ??= (async () => {
    const { root, settings } = ctx;
    const { baseUrl, readyPath } = settings.app;
    if (!settings.app.startCommand) return { stop: async () => {} };
    const app = await startApp({
      command: settings.app.startCommand,
      port: portOf(baseUrl, settings.ports.candidate),
      cwd: root,
      readyUrl: baseUrl,
      readyPath,
      timeoutMs: settings.app.readyTimeoutMs,
      ready: settings.app.ready,
    });
    return app;
  })();
  return ctx.app;
}

/** The a11y child (stdio inherited); { status, signal } when it ends, status 2 when it could not start. */
const spawnStage = (args, root, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit", env });
    child.on("error", (err) => {
      log.warn(`a11y.mjs could not be started: ${err.message}`);
      resolve({ status: EXIT.USAGE, signal: null });
    });
    child.on("close", (status, signal) => resolve({ status, signal }));
  });

async function runA11yStage({ root, settings, run, base, experimentsValue, dryRun, ensureApp: candidate }) {
  const id = "a11y";
  const script = path.join(SCRIPTS_DIR, "a11y.mjs");
  if (!fs.existsSync(script)) {
    return { id, status: "skipped", summary: "skipped — a11y.mjs not installed under gold/scripts", reason: "a11y.mjs not installed under gold/scripts", findings: [], experiments: [] };
  }
  const args = [script];
  if (base) args.push("--base", base);
  if (experimentsValue !== undefined) args.push("--experiments", experimentsValue);
  const command = `${process.execPath} ${quoteArgs(args)}`;
  if (dryRun) {
    log.info(`dry-run: would run ${command}  (cwd ${root}, env GOLDBERRY_RUN_ID=${run.runId})`);
    return { id, status: "skipped", summary: "skipped — dry-run", reason: "dry-run", findings: [], experiments: [] };
  }
  log.step(`a11y: ${command}`);
  try {
    await candidate();
  } catch (err) {
    if (!(err instanceof DiffEnvError)) throw err;
    const fix = "do what the message says (fix settings.app.startCommand; a port another process holds is named with that process) and rerun";
    log.warn(`a11y: ${err.message}`);
    return {
      id,
      status: "error",
      summary: `error — ${err.message}`,
      reason: `the candidate could not be started: ${err.message}`,
      envError: true,
      findings: [finding("a11y.runtime.unreachable", "app", err.message, { page: "app", fix })],
      experiments: [],
    };
  }
  const child = await spawnStage(args, root, { ...process.env, GOLDBERRY_RUN_ID: run.runId });
  const artifact = readArtifact(run, "a11y-result.json");
  if (artifact === undefined) {
    const why = child.signal ? `killed by ${child.signal}` : `exit code ${child.status}`;
    const envError = child.status === EXIT.USAGE;
    return {
      id,
      status: envError ? "error" : "fail",
      summary: `a11y.mjs ended without a11y-result.json (${why})`,
      reason: envError ? `a11y.mjs exited with code 2 (${why}); environment error` : undefined,
      envError,
      findings: [
        finding("a11y.stage-crashed", "a11y", `a11y.mjs ended without writing a11y-result.json (${why})`, {
          fix: "run `node gold/scripts/a11y.mjs --base <ref>` alone and fix what it reports (agent-browser on PATH, app reachable, manifest pages)",
        }),
      ],
      experiments: [],
    };
  }
  const stageChecks = Array.isArray(artifact.checks) ? artifact.checks : [];
  const findings = stageChecks.flatMap((c) => (c.findings ?? []).map((f) => normalizeFinding(f, "a11y")).filter(Boolean));
  // Parity findings of a variant sit in `findings` and/or under its `checks` (the contract allows both).
  const seen = new Set();
  const experiments = (Array.isArray(artifact.experiments) ? artifact.experiments : []).map((experiment) => {
    const raws = [...(experiment.findings ?? []), ...(Array.isArray(experiment.checks) ? experiment.checks : []).flatMap((c) => c?.findings ?? [])];
    const normalized = raws.map((raw) => normalizeFinding(raw, "exp")).filter((f) => {
      if (!f) return false;
      const key = `${f.rule}|${f.page ?? ""}|${f.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    findings.push(...normalized);
    return { ...experiment, findings: normalized };
  });
  const statuses = stageChecks.map((c) => c.status);
  let status = "pass";
  let reason;
  let envError = false;
  if (statuses.includes("fail")) status = "fail";
  if (statuses.includes("error")) {
    status = "error";
    envError = true;
    reason = stageChecks.filter((c) => c.reason).map((c) => `${c.id}: ${c.reason}`).join("; ") || "a11y stage reported an error";
  }
  if (statuses.length === 0) {
    status = "error";
    envError = true;
    reason = "a11y-result.json has no checks";
  } else if (!statuses.includes("fail") && !statuses.includes("error") && statuses.every((s) => s === "skipped")) {
    status = "skipped";
    reason = stageChecks.map((c) => `${c.id}: ${c.reason ?? "skipped"}`).join("; ");
  }
  if (child.status === EXIT.USAGE && status !== "fail") {
    status = "error";
    envError = true;
    reason ??= "a11y.mjs exited with code 2 (environment error)";
  } else if (child.status !== EXIT.OK && status === "pass") {
    status = "error";
    envError = true;
    reason = `a11y.mjs ${child.signal ? `was killed by ${child.signal}` : `exited with code ${child.status}`} but reported no failing check`;
  }
  const summary =
    stageChecks.map((c) => `${c.id}: ${c.summary ?? c.status}`).join("; ") ||
    `${findings.length} finding(s)`;
  // pages the stage could not audit (navigation failure, redirect to login, no signed-in state): listed apart from the findings
  const envErrors = Array.isArray(artifact.envErrors) ? artifact.envErrors : stageChecks.flatMap((c) => (Array.isArray(c.envErrors) ? c.envErrors : []));
  return { id, status, summary: summary + (experiments.length > 0 ? `; ${experiments.length} variant run(s)` : ""), reason, envError, findings, experiments, ...(envErrors.length > 0 ? { envErrors } : {}) };
}

// --- phase (optional, vercel-labs/phase scanner) ---------------------------------------------

const PHASE_SEVERITY = { critical: "error", high: "warn", medium: "info", low: "info" };

/** The phase scanner: settings.phase.skillDir, else the usual skill install locations. */
export function findPhaseScanner(root, settings) {
  const scan = (dir) => (dir.endsWith("scan.mjs") ? dir : path.join(dir, "scripts", "scan.mjs"));
  const home = os.homedir();
  const candidates = settings.phase.skillDir
    ? [path.resolve(root, scan(settings.phase.skillDir))]
    : [
        path.join(root, ".agents", "skills", "phase", "scripts", "scan.mjs"),
        path.join(root, ".claude", "skills", "phase", "scripts", "scan.mjs"),
        path.join(home, ".agents", "skills", "phase", "scripts", "scan.mjs"),
        path.join(home, ".claude", "skills", "phase", "scripts", "scan.mjs"),
        path.join(root, ".cursor", "skills", "phase", "scripts", "scan.mjs"),
      ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/** Every fingerprint string in a baseline file, whatever its exact shape. */
function baselineFingerprints(file) {
  const known = new Set();
  if (!fs.existsSync(file)) return known;
  const visit = (node) => {
    if (typeof node === "string") {
      if (/^[0-9a-f]{8,}$/i.test(node)) known.add(node);
    } else if (node && typeof node === "object") for (const value of Object.values(node)) visit(value);
  };
  try {
    visit(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    // an unreadable baseline is the same as none: every finding is new
    known.clear();
  }
  return known;
}

const tail = (text) => (text ?? "").trim().split("\n").slice(-12).join("\n");

/**
 * The phase check: `node <scan.mjs> --json --baseline <file> [--diff <base>] <paths>`, cwd root.
 * New (not in the baseline) critical -> error, new high -> warn, new medium/low -> info;
 * findings already in the baseline are info. Excerpts are untrusted source text (P7).
 */
function runPhase({ root, settings, run, base, requested, dryRun, failOn }) {
  const id = "phase";
  const skipped = (reason, findings = [], command = null) => ({ id, status: "skipped", summary: `skipped — ${reason}`, reason, findings, command });
  if (!settings.phase.enabled && !requested) return skipped("phase.enabled is false");
  const scanner = findPhaseScanner(root, settings);
  if (!scanner) {
    const f = finding("phase.not-installed", "phase", "the phase scanner (scan.mjs) is not installed", {
      fix: "install the skill (a user decision): npx skills add vercel-labs/phase --skill phase — or set settings.phase.skillDir",
    });
    return requested
      ? { id, status: "fail", summary: "fail — phase scanner not installed", findings: [f], command: null }
      : skipped("phase scanner not installed (npx skills add vercel-labs/phase --skill phase)", [f]);
  }
  const paths = settings.phase.paths.filter((p) => fs.existsSync(path.join(root, p)));
  if (paths.length === 0) return skipped(`none of settings.phase.paths (${settings.phase.paths.join(", ")}) exists under the project`);
  const args = [scanner, "--json", "--baseline", settings.phase.baseline, ...(base ? ["--diff", base] : []), ...paths];
  const command = `${process.execPath} ${quoteArgs(args)}`;
  if (dryRun) {
    log.info(`dry-run: would run ${command}  (cwd ${root})`);
    return skipped("dry-run", [], command);
  }
  log.step(`phase: ${command}`);
  const child = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // phase exits 0 (advisory) or 1 (threshold hit); anything else never produced a report.
  if (child.status !== 0 && child.status !== 1) {
    const why = child.signal ? `was killed by ${child.signal}` : `exited with code ${child.status}`;
    return {
      id,
      status: "fail",
      summary: `fail — phase scanner ${why}`,
      findings: [
        finding(
          "phase.failed",
          "phase",
          `the phase scanner ${why} (${child.status === EXIT.USAGE ? "usage error" : "no report"})`,
          { snippet: tail(child.stderr), fix: "run the printed command alone and fix what it reports (settings.phase.baseline/paths, the scanner's --help)" },
        ),
      ],
      command,
    };
  }
  let output;
  try {
    output = JSON.parse(child.stdout || "{}");
  } catch {
    return {
      id,
      status: "fail",
      summary: `fail — phase scanner ${child.signal ? `killed by ${child.signal}` : `exited with code ${child.status}`} without JSON`,
      findings: [finding("phase.failed", "phase", `the phase scanner ${child.signal ? `was killed by ${child.signal}` : `exited with code ${child.status}`} and printed no JSON`, { snippet: tail(child.stderr), fix: "run the printed command alone and fix what it reports" })],
      command,
    };
  }
  const known = baselineFingerprints(path.join(root, settings.phase.baseline));
  const findings = [];
  for (const raw of Array.isArray(output.findings) ? output.findings : []) {
    const signal = String(raw.id ?? raw.signal ?? raw.signalId ?? raw.rule ?? "finding");
    const preExisting = known.has(raw.fingerprint) || raw.isNew === false || raw.new === false || raw.preExisting === true || raw.status === "pre-existing" || raw.status === "preExisting";
    const severity = preExisting ? "info" : PHASE_SEVERITY[String(raw.severity).toLowerCase()] ?? "info";
    const excerpt = raw.excerpt ?? raw.snippet ?? raw.line_text ?? "";
    findings.push(
      finding(`phase.${signal}`, raw.fingerprint ? `phase:${raw.fingerprint}` : `phase:${raw.file ?? ""}:${raw.line ?? 0}:${signal}`, String(raw.why ?? raw.message ?? raw.reason ?? signal), {
        severity,
        file: raw.file,
        line: raw.line,
        snippet: excerpt ? `[untrusted source text] ${String(excerpt).trim().slice(0, 200)}` : undefined,
        fix: raw.use ?? raw.fix ?? `see ${raw.read ?? "the phase reference"} for the fix`,
        isNew: !preExisting,
      }),
    );
  }
  const fresh = findings.filter((f) => f.isNew).length;
  const bySeverity = {};
  for (const f of findings.filter((x) => x.isNew)) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
  const summary = `${fresh} new (${JSON.stringify(bySeverity)}), ${findings.length - fresh} in the baseline, ${output.summary?.filesScanned ?? 0} files scanned`;
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings, command };
}

// --- orchestration ---------------------------------------------------------------------------

const RUNNERS = {
  guard: (ctx) => {
    const result = runGuard(ctx.root, ctx.settings, { base: ctx.base, failOn: ctx.failOn });
    if (ctx.base && result.changeset) {
      const files = [...result.changeset.protected, ...result.changeset.app, ...result.changeset.runtime];
      result.findings.push(...devexTouched(ctx.root, ctx.base, ctx.settings, ctx.manifest.roles, files));
      result.status = failingAt(result.findings, ctx.failOn) ? "fail" : "pass";
    }
    return result;
  },
  fixer: runFixer,
  slop: runSlop,
  openapi: (ctx) => runOpenApi(ctx.root, ctx.settings, { base: ctx.base, failOn: ctx.failOn }),
  trace: (ctx) => runTrace(ctx.root, { failOn: ctx.failOn, settings: ctx.settings }),
  a11y: runA11yStage,
  tests: (ctx) => runTests(ctx.root, ctx.settings, { failOn: ctx.failOn, dryRun: ctx.dryRun }),
  bombadil: (ctx) => runBombadil(ctx.root, ctx.settings, ctx.run, { dryRun: ctx.dryRun }),
  phase: (ctx) => runPhase({ ...ctx, requested: ctx.requested?.includes("phase") ?? false }),
};
const SOURCE_OF = { guard: "guard", fixer: "fix", slop: "slop", openapi: "openapi", trace: "trace", a11y: "a11y", tests: "tests", bombadil: "bombadil", phase: "phase" };
const ENVIRONMENT_ERRORS = new Set(["ConfigError", "GitError", "ArtifactError"]);

async function main() {
  const root = process.cwd();
  const { values, unknown, help } = parseArgs(process.argv.slice(2), SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return fail(`unknown argument: ${unknown[0]}`);
  if (!LEVELS[values.level]) return fail(`--level must be quick, standard or full (got "${values.level}")`);
  if (!["error", "warn"].includes(values["fail-on"])) return fail(`--fail-on must be error or warn (got "${values["fail-on"]}")`);
  const only = values.only === undefined ? null : values.only.split(",").map((s) => s.trim()).filter(Boolean);
  if (only) {
    const bad = only.filter((id) => !CHECK_IDS.includes(id));
    if (bad.length > 0 || only.length === 0) return fail(`--only: unknown check "${bad[0] ?? ""}" (known: ${CHECK_IDS.join(", ")})`);
  }

  let manifest;
  let experiments;
  let rules;
  try {
    manifest = loadManifest(root);
    experiments = resolveExperiments(values.experiments, manifest.experiments);
    rules = activeRules(manifest.settings);
  } catch (err) {
    return fail(err.message);
  }
  const { settings } = manifest;
  const dryRun = values["dry-run"] === true;
  const failOn = values["fail-on"];
  const selected = only ?? (values.level === "full" && settings.phase.enabled ? [...LEVELS.full, "phase"] : LEVELS[values.level]);

  const tracker = AttemptTracker.load(path.join(root, STATE_FILE), settings.attempts.max);
  if (values["reset-attempts"]) tracker.reset();
  let run;
  try {
    run = openRun(root, settings, { runId: values.run, base: values.base });
  } catch (err) {
    return fail(err.message);
  }
  if (dryRun) log.info("dry-run: nothing that spawns a process is run; the static checks run for real");

  const checks = [];
  const experimentsOut = new Map();
  let envError = null;
  let coverage = null;
  let testsResult = null;
  const ctx = { root, settings, manifest, run, base: values.base ?? null, failOn, dryRun, experimentsValue: values.experiments, experiments, rules, requested: only, ensureApp: () => ensureApp(ctx) };
  let data;
  let code;
  try {
    for (const id of CHECK_ORDER.filter((check) => selected.includes(check))) {
      const started = Date.now();
      let result;
      try {
        result = await RUNNERS[id](ctx);
      } catch (err) {
        if (!ENVIRONMENT_ERRORS.has(err.name)) throw err;
        result = { id, status: "error", summary: `error — ${err.message}`, reason: err.message, findings: [] };
      }
      const entry = { id, status: result.status, summary: result.summary, ...(result.reason ? { reason: result.reason } : {}), findings: result.findings ?? [], durationMs: Date.now() - started };
      if (result.skipped?.length) entry.skipped = result.skipped;
      if (result.waived?.length) entry.waived = result.waived;
      if (result.envErrors?.length) entry.envErrors = result.envErrors;
      if (result.command) entry.command = result.command;
      if (result.envError) envError ??= new Error(result.reason ?? `${id} reported an environment error`);
      if (result.status === "error") envError ??= new Error(result.reason ?? `${id} failed to run`);
      if (id === "trace" && result.coverage) coverage = result.coverage;
      if (id === "tests") testsResult = result;
      checks.push(entry);
      if (id === "a11y") {
        for (const experiment of result.experiments ?? []) {
          const key = `${experiment.flag}:${experiment.variant}`;
          const slot = experimentsOut.get(key) ?? { flag: experiment.flag, variant: experiment.variant, checks: [], findings: [] };
          slot.checks.push({ id: "a11y", status: experiment.checks?.[0]?.status ?? "pass", summary: experiment.checks?.[0]?.summary, findings: experiment.findings ?? [] });
          slot.findings.push(...(experiment.findings ?? []));
          experimentsOut.set(key, slot);
        }
      }
    }

    // experiment parity for the tests runner (the a11y stage reports its own parity through a11y-result.json)
    let experimentRuns = [];
    let experimentFindings = [];
    if (experiments.length > 0 && selected.includes("tests")) {
      const outcome = runTestExperiments(root, settings, experiments, { control: testsResult, dryRun });
      experimentRuns = outcome.runs;
      experimentFindings = outcome.findings;
      for (const experiment of outcome.runs) {
        const key = `${experiment.flag}:${experiment.variant}`;
        const slot = experimentsOut.get(key) ?? { flag: experiment.flag, variant: experiment.variant, checks: [], findings: [] };
        slot.checks.push({ id: "tests", status: experiment.status, summary: experiment.summary, findings: experiment.findings });
        slot.findings.push(...experiment.findings);
        experimentsOut.set(key, slot);
      }
      checks.push({
        id: "exp",
        status: failingAt(experimentFindings, failOn) ? "fail" : "pass",
        summary: `${experiments.length} flag(s), ${outcome.runs.length} variant run(s): ${experimentFindings.filter((f) => f.rule === "exp.parity-failed").length} parity failure(s)`,
        findings: experimentFindings,
      });
    }

    const findings = checks.flatMap((check) => (check.status === "skipped" ? [] : check.findings));
    const sources = checks.filter((check) => check.status === "pass" || check.status === "fail").flatMap((check) => (check.id === "exp" ? ["exp"] : [SOURCE_OF[check.id]]));
    // Parity findings also arrive through the a11y stage: "exp" is in scope whenever such a finding was evaluated.
    if (!sources.includes("exp") && findings.some((f) => f.source === "exp")) sources.push("exp");
    if (!sources.includes("diff") && findings.some((f) => f.source === "diff")) sources.push("diff");
    const frozenPages = manifest.pages.filter((page) => page.frozen === true).map((page) => page.id);
    data = {
      runId: run.runId,
      base: run.base,
      level: values.level,
      only,
      dryRun,
      checks,
      experiments: [...experimentsOut.values()],
      coverage: { ...(coverage ?? { acceptance: null, standard: null, components: null }), pages: { total: manifest.pages.length, frozen: frozenPages.length }, endpoints: { total: manifest.endpoints.length } },
      findings,
      sources,
      parked: [],
    };
    code = finish(run, {
      exitCode: envError ? EXIT.USAGE : EXIT.OK,
      artifact: "check.json",
      data,
      tracker,
      sources,
      failOn,
      done: "checked",
      dryRun,
      score: (stamped) => karatBreakdown(stamped, { frozenPages }),
    });
  } finally {
    await ctx.app?.then((app) => app.stop(), () => {});
  }
  resultLine("check", run.runId, data);
  if (envError && !dryRun) log.error(`environment error — ${envError.message}. Fix it and rerun; attempts were not counted.`);
  return code;
}

const code = await main();
process.exitCode = code;
