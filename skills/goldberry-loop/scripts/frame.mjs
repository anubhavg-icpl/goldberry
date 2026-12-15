/**
 * frame.mjs — one goldberry frame in one run directory, plus the loop state.
 *
 *   node gold/scripts/frame.mjs [--base REF] [--level quick|standard|full]
 *     [--experiments <flag[,flag]|all>] [--eye] [--skip check,diff,eye,report]
 *     [--reset] [--out PATH] [--dry-run]
 *
 * The stages are child processes next to this file, run in this order with
 * GOLDBERRY_RUN_ID (the frame's run) and GOLDBERRY_FRAME (`<n>/<maxFrames>`):
 *   check.mjs -> diff.mjs -> eye.mjs (only with --eye) -> report.mjs
 * A stage that is not installed is "skipped: <name>.mjs not installed". A stage
 * exiting 2 (environment) or 3 (parked) stops the frame; exit 1 does not.
 * report.mjs still runs after check or diff stopped the frame (unless check
 * wrote no check.json); after eye exited 2 it is skipped. A stage that exits 1
 * without writing its artifact has no evidence for a veto and counts as exit 2.
 * Lines (stderr): the loop header, `loop <loopId> frame <n>/<maxFrames> state=…`,
 * `run <runId> -> <runDir>`, `stage <name>: <exit> (<summary>)`; the last line
 * (stdout) is
 *   VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir> [(no report: <why>)]
 * A frame that ends in ENV-ERROR also runs doctor.mjs (next to this file, with
 * the same --base and --eye) and prints its lines after the stage lines and
 * before the loop line, all on stderr: `<ok|FAIL> <check>: <detail>` per check
 * (node, driver, manifest, app, ready, auth, base, and vision with --eye), a
 * `fix: <what a human does>` after every FAIL, then
 *   doctor: <n> check(s), <m> failing
 * They explain the error and never change the verdict or the exit code.
 * A failing frame that uses the last frame of the loop budget parks the loop
 * (exit 3). The loop state (gold/loop.json) is decided in state.mjs; agents
 * only read it. --dry-run lists the stage commands and touches nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ArtifactError,
  AttemptTracker,
  ConfigError,
  EXIT,
  GitError,
  LEVELS,
  fail,
  loadManifest,
  log,
  newRunId,
  openRun,
  parseArgs,
  readArtifact,
  resolveExperiments,
} from "./common.mjs";
import { loadLoop, newLoop, nextState, saveLoop } from "./state.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGES = ["check", "diff", "eye", "report"];
const VERDICTS = { [EXIT.OK]: "PASS", [EXIT.FAIL]: "FIX", [EXIT.USAGE]: "ENV-ERROR", [EXIT.PARKED]: "PARKED" };
const WORDS = { [EXIT.USAGE]: "environment error", [EXIT.PARKED]: "parked" };
const PARKED = "is parked: a human must decide. After the decision run: node gold/scripts/frame.mjs --reset";
/** doctor.mjs is read-only and answers in well under a second; past this it is killed and the frame goes on. */
const DOCTOR_TIMEOUT_MS = 60_000;

const SPEC = {
  name: "frame",
  summary: "Run one goldberry frame in one run directory (check -> diff -> eye -> report),\nrecord the outcome in gold/loop.json and print the VERDICT line last.",
  flags: {
    base: { type: "string", meaning: "git ref the change is measured against (check, diff)" },
    level: { type: "string", meaning: "quick | standard | full (default standard); passed to check" },
    experiments: { type: "string", meaning: "flag[,flag] or all (every flag in the manifest); passed to check and diff" },
    eye: { type: "bool", meaning: "run the vision review between diff and report" },
    skip: { type: "string", meaning: "comma-separated stages to leave out: check,diff,eye,report" },
    reset: { type: "bool", meaning: "start a new loop and clear gold/state.json (human only: reopens a parked loop)" },
    out: { type: "string", meaning: "also copy the report to PATH" },
    "dry-run": { type: "bool", meaning: "print the stage commands without running them or touching gold/" },
  },
  // The first flag of an example is the one `fail()` shows for that flag's errors.
  examples: [
    "--base main",
    "--eye --base main",
    "--level full --experiments all",
    "--experiments checkout-cta --base main",
    "--skip diff --base main",
    "--reset",
    "--dry-run --base main",
  ],
};

const lineOf = (step) =>
  step.status === "ran"
    ? `stage ${step.name}: ${step.exit} (${step.summary})`
    : `stage ${step.name}: ${step.status === "not-run" ? "not run" : "skipped"} (${step.reason})`;

const verdictLine = (verdict, karat, runDir, note = "") =>
  `VERDICT: ${verdict} karat=${karat ?? "na"} run=${runDir ?? "na"}${note}`;

/** The Karat score report.mjs wrote, or null without a readable report.json. */
function karatOf(run) {
  let report;
  try {
    report = readArtifact(run, "report.json");
  } catch (err) {
    if (!(err instanceof ArtifactError)) throw err;
    return null;
  }
  return typeof report?.karat === "number" ? report.karat : null;
}

/** The evidence a stage left behind: findings by severity, or the Karat score. */
function summarize(name, run, exit) {
  if (name === "report") {
    const k = karatOf(run);
    return k === null ? "no karat in report.json" : `karat ${k}/24`;
  }
  let data;
  try {
    data = readArtifact(run, `${name}.json`);
  } catch (err) {
    if (!(err instanceof ArtifactError)) throw err;
    return `unreadable ${name}.json`;
  }
  const findings = Array.isArray(data?.findings) ? data.findings : null;
  if (!findings || findings.length === 0) return WORDS[exit] ?? "no findings";
  const count = (pred) => findings.filter(pred).length;
  const parts = [];
  for (const [severity, noun] of [["error", "error"], ["warn", "warning"], ["info", "info"]]) {
    const n = count((f) => f.severity === severity);
    if (n > 0) parts.push(`${n} ${noun}${n === 1 ? "" : "s"}`);
  }
  // eye.json's region counts travel with the stage line: a review that skipped regions never reads as clean.
  const s = name === "eye" ? data.summary : null;
  if (Number.isInteger(s?.reviewed)) {
    const total = Number.isInteger(s.total) ? s.total : (Array.isArray(data.regions) ? data.regions.length : s.reviewed);
    parts.push(`${s.reviewed} of ${total} region(s) reviewed`);
  }
  const parked = count((f) => f.status === "parked");
  if (parked > 0) parts.push(`${parked} parked`);
  const detail = parts.join(", ") || `${findings.length} findings`;
  return exit === EXIT.USAGE ? `${WORDS[exit]}; ${detail}` : detail;
}

/**
 * After an ENV-ERROR: doctor.mjs with the frame's --base and --eye, its lines on
 * stderr (the check lines, then its `doctor: …` summary). It reports, it never
 * decides: a doctor that is missing, killed or broken only says so.
 */
function printDoctor(root, opts, env) {
  const script = path.join(HERE, "doctor.mjs");
  if (!fs.existsSync(script)) {
    log.info("doctor: doctor.mjs is not installed (it would name the cause of the environment error)");
    return;
  }
  const args = [...(opts.base !== undefined ? ["--base", opts.base] : []), ...(opts.eye === true ? ["--eye"] : [])];
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env, timeout: DOCTOR_TIMEOUT_MS });
  // stderr first: doctor's only stdout line is its summary, which belongs last
  `${result.stderr ?? ""}${result.stdout ?? ""}`.split("\n").filter(Boolean).forEach((line) => log.raw(line));
  if (result.error) log.warn(`doctor.mjs did not finish: ${result.error.message}`);
  else if (result.signal !== null) log.warn(`doctor.mjs was killed by ${result.signal}`);
  else if (result.status !== EXIT.OK && result.status !== EXIT.USAGE) log.warn(`doctor.mjs exited ${result.status}: the lines above are all it produced`);
}

/** Runs a stage in the project root; a stage that could not run or was killed is exit 2. */
function spawnStage(step, root, env) {
  const result = spawnSync(process.execPath, [step.script, ...step.args], { cwd: root, stdio: "inherit", env });
  if (result.error) {
    log.warn(`${step.name}.mjs could not be started: ${result.error.message}`);
    return EXIT.USAGE;
  }
  if (result.signal !== null) {
    log.warn(`${step.name}.mjs was killed by ${result.signal}`);
    return EXIT.USAGE;
  }
  return result.status;
}

function runFrame(opts) {
  const { root, dryRun } = opts;
  // A usage error (exit 2) before anything runs; `fail` prints the message with an example.
  const usageError = (message) => ({ exitCode: fail(message), ran: false, stages: [] });
  if (opts.level !== undefined && !Object.hasOwn(LEVELS, opts.level)) {
    return usageError(`--level must be quick, standard or full (got "${opts.level}")`);
  }
  const skipped = String(opts.skip ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = skipped.find((name) => !STAGES.includes(name));
  if (unknown !== undefined) return usageError(`--skip accepts ${STAGES.join(",")} (got "${unknown}")`);

  // loadManifest holds its warnings so that the run line stays the first output.
  const manifest = loadManifest(root);
  const { settings } = manifest;
  const experiments = resolveExperiments(opts.experiments, manifest.experiments).map((e) => e.flag).join(",");
  const maxFrames = settings.attempts.max + 1;
  const goldDir = path.join(root, "gold");
  const loopFile = path.join(goldDir, "loop.json");

  const refuse = (loop) => {
    log.info(`loop ${loop.loopId} ${PARKED}`);
    log.flush();
    const lastRunDir = loop.lastRunId ? path.join(goldDir, "runs", loop.lastRunId) : null;
    const line = verdictLine("PARKED", loop.lastKarat, lastRunDir);
    process.stdout.write(`${line}\n`);
    return { exitCode: EXIT.PARKED, verdict: "PARKED", ran: false, loop, runDir: lastRunDir, karat: loop.lastKarat, stages: [], line };
  };

  let loop = loadLoop(loopFile);
  if (opts.reset === true) {
    loop = newLoop(maxFrames);
    if (!dryRun) AttemptTracker.load(path.join(goldDir, "state.json"), settings.attempts.max).reset();
  } else if (!loop || loop.state === "done") {
    loop = newLoop(maxFrames);
  } else if (loop.state === "parked") {
    return refuse(loop);
  } else {
    loop = { ...loop, maxFrames }; // the manifest is the source of truth
    if (loop.state === "fix" && loop.frameCount >= maxFrames) {
      loop = { ...loop, state: "parked", updatedAt: new Date().toISOString() };
      if (!dryRun) saveLoop(loopFile, loop);
      return refuse(loop);
    }
  }

  const frameNumber = loop.frameCount + 1;
  const frame = `${frameNumber}/${loop.maxFrames}`;
  const base = opts.base !== undefined ? ["--base", opts.base] : [];
  const experimentArgs = experiments ? ["--experiments", experiments] : [];
  const args = {
    check: [...base, ...(opts.level !== undefined ? ["--level", opts.level] : []), ...experimentArgs],
    diff: [...base, ...experimentArgs],
    eye: [],
    report: opts.out !== undefined ? ["--out", opts.out] : [],
  };
  const plan = STAGES.map((name) => {
    if (skipped.includes(name)) return { name, status: "skipped", reason: "--skip" };
    if (name === "eye" && opts.eye !== true) return { name, status: "not-run", reason: "--eye not given" };
    const script = path.join(HERE, `${name}.mjs`);
    if (!fs.existsSync(script)) return { name, status: "skipped", reason: `${name}.mjs not installed` };
    return { name, status: "run", script, args: args[name] };
  });
  if (!plan.some((step) => step.status === "run")) {
    return usageError(`no stage would run: ${plan.map((step) => `${step.name}: ${step.reason}`).join("; ")}`);
  }

  log.flush();
  log.info(`[goldberry loop ${loop.loopId} frame ${frame}. To finish: VERDICT: PASS from the script, never self-declared.]`);
  log.info(`loop ${loop.loopId} frame ${frame} state=${loop.state}`);
  if (dryRun) log.info(`dry run: stages are listed, not run; gold/ is not touched${opts.reset === true ? " (--reset would clear gold/state.json)" : ""}`);

  let run;
  if (dryRun) {
    const runId = newRunId();
    run = { runId, runDir: path.join(goldDir, "runs", runId), root, settings, base: opts.base ?? null };
    log.runLine(`run ${runId} -> ${run.runDir} (dry run: not created)`);
  } else {
    // A frame always gets a new run, even when GOLDBERRY_RUN_ID is set in the environment.
    do run = openRun(root, settings, { runId: newRunId(), base: opts.base });
    while (!run.isNew);
  }

  const env = { ...process.env, GOLDBERRY_RUN_ID: run.runId, GOLDBERRY_FRAME: frame };
  const stages = [];
  let stopped = null;
  // The report still closes the frame after an early exit, unless the evidence
  // is missing (check wrote nothing) or the environment broke at the eye stage.
  const reportBlocked = () => {
    if (stopped.name === "check" && !fs.existsSync(path.join(run.runDir, "check.json"))) return "check wrote no check.json";
    if (stopped.name === "eye" && stopped.exit === EXIT.USAGE) return "eye exited 2";
    return null;
  };
  for (const step of plan) {
    if (step.status !== "run") {
      stages.push(step);
      log.info(lineOf(step));
      continue;
    }
    const blocked = stopped && (step.name === "report" ? reportBlocked() : `${stopped.name} exited ${stopped.exit}`);
    if (blocked) {
      const skippedStep = { name: step.name, status: "skipped", reason: blocked };
      stages.push(skippedStep);
      log.info(lineOf(skippedStep));
      continue;
    }
    if (dryRun) {
      const command = `GOLDBERRY_RUN_ID=${run.runId} GOLDBERRY_FRAME=${frame} node ${step.script} ${step.args.join(" ")}`.trimEnd();
      stages.push({ name: step.name, status: "would-run", command });
      log.info(`stage ${step.name}: dry run (${command})`);
      continue;
    }
    let exit = spawnStage(step, root, env);
    // A veto needs evidence (P1): a stage that exited 1 without writing its artifact crashed.
    if (exit === EXIT.FAIL && !fs.existsSync(path.join(run.runDir, `${step.name}.json`))) {
      log.warn(`${step.name}.mjs exited 1 without writing ${step.name}.json: treated as an environment error`);
      exit = EXIT.USAGE;
    }
    const done = { name: step.name, status: "ran", exit, summary: summarize(step.name, run, exit) };
    stages.push(done);
    log.info(lineOf(done));
    if (exit === EXIT.USAGE || exit === EXIT.PARKED) stopped = { name: step.name, exit };
  }

  if (dryRun) {
    const line = verdictLine("DRY-RUN", null, run.runDir, " (dry run: nothing was run)");
    process.stdout.write(`${line}\n`);
    return { exitCode: EXIT.OK, verdict: "DRY-RUN", ran: false, loop, ...run, karat: null, stages, line };
  }

  const stageExit = Math.max(...stages.filter((step) => step.status === "ran").map((step) => step.exit));
  // The loop budget has the last word: a failing frame that used the last frame parks the loop (exit 3).
  const next = nextState(loop, stageExit, loop.maxFrames);
  const exitCode = next.state === "parked" ? EXIT.PARKED : stageExit;
  const verdict = VERDICTS[exitCode];
  const report = stages.find((step) => step.name === "report");
  const karat = report.status === "ran" ? karatOf(run) : null;
  const at = new Date().toISOString();
  loop = {
    ...loop,
    ...next,
    lastExit: exitCode,
    lastRunId: run.runId,
    lastKarat: karat,
    history: [...loop.history, { at, runId: run.runId, exit: exitCode, karat, state: next.state }],
    updatedAt: at,
  };
  saveLoop(loopFile, loop);
  // The environment broke: doctor names the cause (after the stage lines, before the loop line).
  if (verdict === "ENV-ERROR") printDoctor(root, opts, env);

  const hints = {
    done: `loop ${loop.loopId} state=done`,
    fix: `loop ${loop.loopId} state=fix: fix the findings${fs.existsSync(path.join(run.runDir, "report.md")) ? ` in ${path.join(run.runDir, "report.md")}` : ""}, then run again (frame ${loop.frameCount + 1}/${loop.maxFrames})`,
    "env-error": `loop ${loop.loopId} state=env-error: fix the environment (not an attempt), then run again (frame ${frame})`,
    parked: `loop ${loop.loopId} ${PARKED}`,
  };
  // Why there is no Karat score: the report was skipped, or it ran without producing one.
  const noReport = report.status !== "ran" ? report.reason : karat === null ? `report.mjs exited ${report.exit} without a Karat score` : null;
  if (exitCode !== stageExit) log.info(`frame budget used: ${loop.frameCount}/${loop.maxFrames} frames; the last one still exited ${stageExit}`);
  log.info(hints[loop.state]);
  const line = verdictLine(verdict, karat, run.runDir, noReport ? ` (no report: ${noReport})` : "");
  process.stdout.write(`${line}\n`);
  return { exitCode, verdict, ran: true, loop, ...run, karat, stages, line };
}

async function main(argv = process.argv.slice(2)) {
  const { values, unknown, help } = parseArgs(argv, SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return fail(`unknown argument: ${unknown[0]}`);
  try {
    return runFrame({
      root: process.cwd(),
      base: values.base,
      level: values.level,
      experiments: values.experiments,
      eye: values.eye,
      skip: values.skip,
      reset: values.reset,
      out: values.out,
      dryRun: values["dry-run"],
    }).exitCode;
  } catch (err) {
    if (err instanceof ConfigError || err instanceof ArtifactError || err instanceof GitError) return fail(err.message);
    throw err;
  }
}

const code = await main();
process.exitCode = code;
