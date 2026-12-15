#!/usr/bin/env node
/**
 * Self-test of frame.mjs and state.mjs.
 *
 *   node skills/goldberry-loop/tests/frame.mjs
 *
 * Plain node:assert. Exits 1 when a test fails. The state table is tested
 * against state.mjs directly; everything else runs frame.mjs as a child
 * process in a temp project whose gold/scripts/ holds a copy of the scripts
 * directory without the stage scripts, plus the fake stages from
 * fixtures/frame/scripts (each fake exits with the code that
 * gold/frame-test-plan.json gives it, records its call in
 * gold/frame-test-calls.jsonl and writes the artifact of its stage). After an
 * ENV-ERROR the real doctor.mjs runs (with the fake driver of
 * fixtures/doctor/bin on PATH).
 * The last test runs the real check.mjs and report.mjs next to frame.mjs; it
 * waits up to 40 minutes for them and is skipped when they never appear.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { EXIT } from "../scripts/common.mjs";
import { loadLoop, newLoop, nextState, saveLoop, validateLoop } from "../scripts/state.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..", "scripts");
const FAKES = path.join(HERE, "fixtures", "frame", "scripts");
const STAGES = ["check", "diff", "eye", "report"];
const REAL_STAGES = ["check.mjs", "report.mjs"];
const INTEGRATION_WAIT_MS = 40 * 60 * 1000;
const PARKED_MESSAGE = "is parked: a human must decide. After the decision run: node gold/scripts/frame.mjs --reset";
const EXAMPLE = "Example: node gold/scripts/frame.mjs --base main";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-frame-"));
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

/** A temp project: gold/manifest.json plus gold/scripts/ = the scripts directory without the stage scripts, then the fakes. */
function project({ manifest, plan, fakes = STAGES.map((name) => `${name}.mjs`) } = {}) {
  const root = fs.mkdtempSync(path.join(tmpRoot, "project-"));
  const scripts = path.join(root, "gold", "scripts");
  fs.cpSync(SCRIPTS, scripts, { recursive: true, filter: (src) => !STAGES.includes(path.relative(SCRIPTS, src).replace(/\.mjs$/, "")) });
  for (const name of ["_fake.mjs", ...fakes]) fs.copyFileSync(path.join(FAKES, name), path.join(scripts, name));
  if (manifest !== null) writeJson(path.join(root, "gold", "manifest.json"), { version: 1, settings: {}, ...manifest });
  if (plan) writeJson(path.join(root, "gold", "frame-test-plan.json"), plan);
  return root;
}

/** Runs frame.mjs (the project's copy by default) with cwd = root. `verdict` is the parsed last stdout line, `lines` the stderr lines. */
function frame(root, args = [], { env = {}, script = path.join(root, "gold", "scripts", "frame.mjs") } = {}) {
  const out = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", ...env } });
  const stdout = out.stdout.split("\n").filter(Boolean);
  const m = /^VERDICT: (PASS|FIX|PARKED|ENV-ERROR|DRY-RUN) karat=(\S+) run=(\S+)(.*)$/.exec(stdout.at(-1) ?? "");
  const calls = readText(path.join(root, "gold", "frame-test-calls.jsonl"));
  let loop = readText(path.join(root, "gold", "loop.json"));
  try {
    loop = loop === null ? null : JSON.parse(loop);
  } catch {
    // a broken loop.json is left as text; the frame must refuse it with exit 2
  }
  return {
    code: out.status,
    stdout,
    lines: out.stderr.split("\n").filter(Boolean),
    verdict: m && { verdict: m[1], karat: m[2], run: m[3], note: m[4] },
    loop,
    calls: calls ? calls.trim().split("\n").map((line) => JSON.parse(line)) : [],
  };
}

const stageLines = (r) => r.lines.filter((line) => line.startsWith("stage "));
const ran = (r) => r.calls.map((c) => c.stage);
const lastLineIsVerdict = (r) => assert.ok(r.verdict, `the last stdout line is not a VERDICT line: ${JSON.stringify(r.stdout)}`);
const runIdOf = (r) => path.basename(r.verdict.run);

async function test(name, fn) {
  try {
    const skipped = await fn();
    outcomes.push(skipped ?? null);
    console.log(`ok - ${name}${skipped ? ` # SKIP ${skipped}` : ""}`);
  } catch (err) {
    outcomes.push(err);
    console.log(`not ok - ${name}\n${String(err?.stack ?? err).split("\n").map((l) => `    ${l}`).join("\n")}`);
  }
}
const outcomes = [];

// ---------------------------------------------------------------------------
// state.mjs: the transition table
// ---------------------------------------------------------------------------

await test("state table: exit 0 -> done, frameCount unchanged", () => {
  for (const state of ["idle", "fix", "env-error"]) {
    assert.deepEqual(nextState({ state, frameCount: 2 }, 0, 3), { state: "done", frameCount: 2 });
  }
});

await test("state table: exit 1 -> fix, one frame used", () => {
  assert.deepEqual(nextState({ state: "idle", frameCount: 0 }, 1, 3), { state: "fix", frameCount: 1 });
  assert.deepEqual(nextState({ state: "fix", frameCount: 1 }, 1, 3), { state: "fix", frameCount: 2 });
  assert.deepEqual(nextState({ state: "env-error", frameCount: 1 }, 1, 3), { state: "fix", frameCount: 2 });
});

await test("state table: exit 1 on the last frame -> parked (the loop-level guarantee)", () => {
  assert.deepEqual(nextState({ state: "fix", frameCount: 2 }, 1, 3), { state: "parked", frameCount: 3 });
});

await test("state table: exit 2 -> env-error, no frame used", () => {
  for (const state of ["idle", "fix", "env-error"]) {
    assert.deepEqual(nextState({ state, frameCount: 1 }, 2, 3), { state: "env-error", frameCount: 1 });
  }
});

await test("state table: exit 3 (and any unknown code) -> parked from every state", () => {
  for (const state of ["idle", "fix", "env-error"]) {
    assert.deepEqual(nextState({ state, frameCount: 1 }, 3, 3), { state: "parked", frameCount: 1 });
  }
  assert.equal(nextState({ state: "fix", frameCount: 0 }, 9, 3).state, "parked");
});

await test("state file: newLoop, validateLoop, saveLoop/loadLoop round trip", () => {
  const loop = newLoop(3, new Date("2026-12-14T10:00:00.000Z"));
  assert.match(loop.loopId, /^lp-20261214-100000-[0-9a-f]{8}$/);
  assert.deepEqual(Object.keys(loop), ["loopId", "state", "frameCount", "maxFrames", "lastExit", "lastRunId", "lastKarat", "history", "startedAt", "updatedAt"]);
  assert.equal(validateLoop(loop), loop);
  const file = path.join(tmpRoot, "loop-roundtrip", "gold", "loop.json");
  assert.equal(loadLoop(file), null, "no file -> no loop");
  saveLoop(file, { ...loop, state: "fix", frameCount: 1, history: [{ at: loop.updatedAt, runId: "r-1", exit: 1, karat: 21, state: "fix" }] });
  assert.equal(loadLoop(file).history[0].karat, 21);
  for (const broken of [{ ...loop, state: "green" }, { ...loop, frameCount: -1 }, { ...loop, history: "none" }, []]) {
    assert.throws(() => validateLoop(broken), /gold\/loop\.json is invalid/, "a broken loop file is rejected");
  }
  fs.writeFileSync(file, "{not json");
  assert.throws(() => loadLoop(file), /gold\/loop\.json is invalid \(not JSON\)/);
});

// ---------------------------------------------------------------------------
// frame.mjs with the fake stages
// ---------------------------------------------------------------------------

await test("frame: check -> diff -> report in order, eye only with --eye; PASS -> done", () => {
  const root = project();
  const r = frame(root, ["--base", "main", "--level", "quick"]);
  lastLineIsVerdict(r);
  assert.equal(r.code, EXIT.OK);
  assert.deepEqual(ran(r), ["check", "diff", "report"]);
  assert.deepEqual(r.calls.map((c) => c.argv), [["--base", "main", "--level", "quick"], ["--base", "main"], []]);
  assert.deepEqual(r.verdict, { verdict: "PASS", karat: "24", run: path.join(root, "gold", "runs", runIdOf(r)), note: "" });
  assert.deepEqual(stageLines(r), ["stage check: 0 (no findings)", "stage diff: 0 (no findings)", "stage eye: not run (--eye not given)", "stage report: 0 (karat 24/24)"]);
  for (const name of ["check.json", "diff.json", "report.json", "report.md"]) assert.ok(fs.existsSync(path.join(r.verdict.run, name)), `${name} in the run dir`);
  const { loop } = r;
  assert.equal(loop.state, "done");
  assert.equal(loop.frameCount, 0);
  assert.equal(loop.maxFrames, 3);
  assert.equal(loop.lastExit, 0);
  assert.equal(loop.lastRunId, runIdOf(r));
  assert.equal(loop.lastKarat, 24);
  assert.equal(loop.history.length, 1);
  assert.equal(r.lines.at(-1), `loop ${loop.loopId} state=done`);

  const withEye = frame(root, ["--eye"]);
  const eyeCalls = withEye.calls.slice(r.calls.length);
  assert.deepEqual(eyeCalls.map((c) => c.stage), ["check", "diff", "eye", "report"]);
  assert.deepEqual(eyeCalls[2].argv, []);
});

await test("frame: the loop lines come first, then the run line, then one line per stage", () => {
  const root = project({ plan: { check: 1, karat: 21 } });
  const r = frame(root, ["--base", "main"]);
  const m = /^\[goldberry loop (lp-\S+) frame 1\/3\. To finish: VERDICT: PASS from the script, never self-declared\.\]$/.exec(r.lines[0]);
  assert.ok(m, r.lines[0]);
  assert.equal(r.lines[1], `loop ${m[1]} frame 1/3 state=idle`);
  assert.equal(r.lines[2], `run ${runIdOf(r)} -> gold/runs/${runIdOf(r)}`);
  assert.equal(r.lines.at(-2), "stage report: 0 (karat 21/24)");
  assert.equal(r.lines.at(-1), `loop ${m[1]} state=fix: fix the findings in ${r.verdict.run}/report.md, then run again (frame 2/3)`);
  assert.equal(r.lines.some((line) => line.startsWith("VERDICT:")), false, "everything but the VERDICT line is on stderr");
  assert.deepEqual(r.stdout, [`VERDICT: FIX karat=21 run=${r.verdict.run}`], "VERDICT is the only stdout line of the frame itself");
});

await test("frame: every stage gets GOLDBERRY_RUN_ID = the frame's run and GOLDBERRY_FRAME = <n>/<maxFrames>", () => {
  const root = project({ plan: { check: 1, findings: { errors: 2, warnings: 1 }, karat: 21 } });
  const first = frame(root, [], { env: { GOLDBERRY_RUN_ID: "stale-run-from-the-environment" } });
  assert.notEqual(runIdOf(first), "stale-run-from-the-environment", "a frame always opens a new run");
  for (const c of first.calls) {
    assert.equal(c.runId, runIdOf(first));
    assert.equal(c.frame, "1/3");
  }
  assert.equal(first.code, EXIT.FAIL);
  assert.deepEqual(first.verdict, { verdict: "FIX", karat: "21", run: path.join(root, "gold", "runs", runIdOf(first)), note: "" });
  assert.deepEqual(stageLines(first), ["stage check: 1 (2 errors, 1 warning)", "stage diff: 0 (no findings)", "stage eye: not run (--eye not given)", "stage report: 0 (karat 21/24)"]);
  const { loop } = first;
  assert.equal(loop.state, "fix");
  assert.equal(loop.frameCount, 1);
  assert.equal(loop.lastExit, 1);
  assert.equal(loop.lastRunId, runIdOf(first));
  assert.equal(loop.lastKarat, 21);
  assert.deepEqual(Object.keys(loop.history[0]), ["at", "runId", "exit", "karat", "state"]);
  const { at, ...frame1 } = loop.history[0];
  assert.ok(Date.parse(at) >= Date.parse(loop.startedAt));
  assert.deepEqual(frame1, { runId: runIdOf(first), exit: 1, karat: 21, state: "fix" });

  const second = frame(root);
  assert.equal(second.lines[1], `loop ${loop.loopId} frame 2/3 state=fix`);
  for (const c of second.calls.slice(first.calls.length)) assert.equal(c.frame, "2/3");
  assert.equal(second.loop.frameCount, 2);
});

await test("frame: one run directory per frame", () => {
  const root = project({ plan: { check: 1, karat: 22 } });
  const first = frame(root);
  const second = frame(root);
  assert.notEqual(first.verdict.run, second.verdict.run);
  for (const r of [first, second]) {
    assert.equal(readJson(path.join(r.verdict.run, "report.json")).karat, 22, "each run dir holds its own artifacts");
    assert.equal(readJson(path.join(r.verdict.run, "check.json")).findings.length, 0);
  }
  assert.equal(first.calls.length, 3);
  for (const c of second.calls.slice(first.calls.length)) assert.equal(c.runId, runIdOf(second));
  assert.deepEqual(second.loop.history.map((h) => h.runId), [runIdOf(first), runIdOf(second)]);
});

await test("frame: exit 1 does not stop the frame", () => {
  const root = project({ plan: { check: 1, diff: 1, eye: 1, report: 0, karat: 20 } });
  const r = frame(root, ["--eye"]);
  assert.equal(r.code, EXIT.FAIL);
  assert.deepEqual(ran(r), ["check", "diff", "eye", "report"]);
  assert.deepEqual(stageLines(r), ["stage check: 1 (no findings)", "stage diff: 1 (no findings)", "stage eye: 1 (no findings)", "stage report: 0 (karat 20/24)"]);
  assert.equal(r.verdict.verdict, "FIX");
  assert.equal(r.loop.state, "fix");
});

await test("frame: exit 3 in check skips diff and eye, report still runs, state parked", () => {
  const root = project({ plan: { check: 3, findings: { errors: 1 }, karat: 22 } });
  const r = frame(root, ["--eye"]);
  assert.equal(r.code, EXIT.PARKED);
  assert.deepEqual(ran(r), ["check", "report"]);
  assert.deepEqual(stageLines(r), ["stage check: 3 (1 error)", "stage diff: skipped (check exited 3)", "stage eye: skipped (check exited 3)", "stage report: 0 (karat 22/24)"]);
  assert.deepEqual(r.verdict, { verdict: "PARKED", karat: "22", run: path.join(root, "gold", "runs", runIdOf(r)), note: "" });
  assert.equal(r.loop.state, "parked");
  assert.equal(r.loop.frameCount, 0);
  assert.equal(r.lines.at(-1), `loop ${r.loop.loopId} ${PARKED_MESSAGE}`);
});

await test("frame: exit 2 in check skips diff and eye; report still runs when check.json exists; env-error uses no frame", () => {
  const root = project({ plan: { check: 2 } });
  const r = frame(root, ["--eye"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(ran(r), ["check", "report"]);
  assert.deepEqual(stageLines(r), ["stage check: 2 (environment error)", "stage diff: skipped (check exited 2)", "stage eye: skipped (check exited 2)", "stage report: 0 (karat 24/24)"]);
  assert.deepEqual(r.verdict, { verdict: "ENV-ERROR", karat: "24", run: path.join(root, "gold", "runs", runIdOf(r)), note: "" });
  assert.equal(r.loop.state, "env-error");
  assert.equal(r.loop.frameCount, 0);
  assert.equal(r.lines.at(-1), `loop ${r.loop.loopId} state=env-error: fix the environment (not an attempt), then run again (frame 1/3)`);

  writeJson(path.join(root, "gold", "frame-test-plan.json"), {});
  const again = frame(root);
  assert.equal(again.lines[1], `loop ${r.loop.loopId} frame 1/3 state=env-error`, "the same frame number after an environment error");
  assert.equal(again.loop.state, "done");
  assert.deepEqual(again.loop.history.map((h) => [h.exit, h.karat, h.state]), [[2, 24, "env-error"], [0, 24, "done"]]);
});

await test("frame: exit 2 in check without check.json -> no report, karat=na, the verdict line says why", () => {
  const r = frame(project({ plan: { check: 2, checkJson: false } }), ["--skip", "eye"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(ran(r), ["check"]);
  assert.deepEqual(stageLines(r), ["stage check: 2 (environment error)", "stage diff: skipped (check exited 2)", "stage eye: skipped (--skip)", "stage report: skipped (check wrote no check.json)"]);
  assert.deepEqual(r.verdict, { verdict: "ENV-ERROR", karat: "na", run: r.verdict.run, note: " (no report: check wrote no check.json)" });
  assert.equal(r.loop.lastKarat, null);
  assert.equal(r.loop.history[0].karat, null);
  assert.equal(r.loop.state, "env-error");
});

await test("frame: exit 2 in eye stops the frame without a report", () => {
  const r = frame(project({ plan: { eye: 2, karat: 23 } }), ["--eye"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(ran(r), ["check", "diff", "eye"]);
  assert.deepEqual(stageLines(r), ["stage check: 0 (no findings)", "stage diff: 0 (no findings)", "stage eye: 2 (environment error)", "stage report: skipped (eye exited 2)"]);
  assert.deepEqual(r.verdict, { verdict: "ENV-ERROR", karat: "na", run: r.verdict.run, note: " (no report: eye exited 2)" });
  assert.equal(r.loop.state, "env-error");
  assert.equal(r.loop.frameCount, 0);
});

await test("frame: ENV-ERROR runs doctor.mjs with the same --base and --eye and prints its lines; the verdict and the exit code stay", () => {
  const fakeBin = path.join(HERE, "fixtures", "doctor", "bin");
  const root = project({
    manifest: {
      settings: { app: { baseUrl: "http://127.0.0.1:1", startCommand: "node server.js --port {port}" } },
      pages: [{ id: "home", path: "/" }],
    },
    plan: { check: 2 },
  });
  // a repository on main, so that doctor's base check has a commit to resolve
  const git = (...args) =>
    spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/main");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  const env = { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` };

  const r = frame(root, ["--base", "main", "--eye"], { env });
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(r.verdict, { verdict: "ENV-ERROR", karat: "24", run: path.join(root, "gold", "runs", runIdOf(r)), note: "" });
  assert.deepEqual(r.stdout, [`VERDICT: ENV-ERROR karat=24 run=${r.verdict.run}`], "the doctor's summary stays off the frame's stdout");
  assert.deepEqual(ran(r), ["check", "report"]);
  const hint = `loop ${r.loop.loopId} state=env-error: fix the environment (not an attempt), then run again (frame 1/3)`;
  assert.equal(r.lines.at(-1), hint, "the loop line is still the last stderr line");
  const first = r.lines.indexOf("stage report: 0 (karat 24/24)") + 1;
  assert.equal(r.lines[first - 1], "stage report: 0 (karat 24/24)");
  assert.deepEqual(r.lines.slice(first, r.lines.length - 1), [
    `ok node: v${process.versions.node}`,
    `ok driver: ${fakeBin}/agent-browser (agent-browser 0.45.0)`,
    "ok manifest: gold/manifest.json parses: 1 page(s), 0 role(s), 0 endpoint(s)",
    'ok app: nothing answers at http://127.0.0.1:1/; app.startCommand "node server.js --port {port}" is set and starts the app',
    "ok auth: no role has a storageState (every page is visited signed out)",
    `ok base: --base main resolves to commit ${git("rev-parse", "HEAD").stdout.trim().slice(0, 12)}`,
    `ok vision: pi at ${fakeBin}/pi (model zai/glm-5.4)`,
    "doctor: 7 check(s), 0 failing",
  ]);
  assert.equal(r.loop.state, "env-error");
  assert.equal(r.loop.frameCount, 0);

  // a failing check brings its fix line; without --eye there is no vision line; still exit 2
  const broken = frame(root, ["--base", "main"], { env: { ...env, GOLDBERRY_AGENT_BROWSER: "/nonexistent/agent-browser" } });
  assert.equal(broken.code, EXIT.USAGE);
  assert.equal(broken.verdict.verdict, "ENV-ERROR");
  const driver = broken.lines.indexOf("FAIL driver: agent-browser binary not found or not executable: /nonexistent/agent-browser");
  assert.ok(driver !== -1, broken.lines.join("\n"));
  assert.equal(broken.lines[driver + 1], "fix: npm install -g agent-browser && agent-browser install; goldberry never installs it");
  assert.equal(broken.lines[driver + 6], "doctor: 6 check(s), 1 failing");
  assert.equal(broken.lines.some((line) => line.startsWith("ok vision:")), false);
  assert.equal(broken.lines.at(-1), hint);

  // any other verdict runs no doctor
  writeJson(path.join(root, "gold", "frame-test-plan.json"), {});
  const pass = frame(root, ["--base", "main"], { env });
  assert.equal(pass.code, EXIT.OK);
  assert.equal(pass.verdict.verdict, "PASS");
  assert.equal(pass.lines.some((line) => /^(ok|FAIL) \w+: /.test(line) || line.startsWith("doctor:")), false, pass.lines.join("\n"));
});

await test("frame: a stage killed by a signal is an environment error", () => {
  const r = frame(project({ plan: { check: "SIGKILL", checkJson: false } }));
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(r.lines.slice(3, 5), ["warn: check.mjs was killed by SIGKILL", "stage check: 2 (environment error)"]);
  assert.equal(r.verdict.verdict, "ENV-ERROR");
  assert.equal(r.loop.state, "env-error");
  assert.equal(r.loop.frameCount, 0);
});

await test("frame: a stage that exits 1 without writing its artifact is an environment error, not a veto", () => {
  const r = frame(project({ plan: { diff: "crash" } }), ["--eye"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.deepEqual(ran(r), ["check", "diff", "report"]);
  assert.deepEqual(stageLines(r), ["stage check: 0 (no findings)", "stage diff: 2 (environment error)", "stage eye: skipped (diff exited 2)", "stage report: 0 (karat 24/24)"]);
  assert.ok(r.lines.includes("warn: diff.mjs exited 1 without writing diff.json: treated as an environment error"));
  assert.equal(r.verdict.verdict, "ENV-ERROR");
  assert.equal(r.loop.state, "env-error");
  assert.equal(r.loop.frameCount, 0, "no frame used");

  const reportCrash = frame(project({ plan: { report: "crash", check: 1 } }));
  assert.equal(reportCrash.code, EXIT.USAGE);
  assert.equal(reportCrash.verdict.note, " (no report: report.mjs exited 2 without a Karat score)");
  assert.equal(reportCrash.loop.lastKarat, null);
  assert.equal(reportCrash.loop.state, "env-error");
});

await test("loop: fix on the last frame parks; a parked loop refuses until --reset", () => {
  const root = project({ plan: { check: 1, karat: 20 } });
  const first = frame(root);
  const second = frame(root);
  const third = frame(root);
  assert.equal(first.loop.state, "fix");
  assert.equal(first.lines[1], `loop ${first.loop.loopId} frame 1/3 state=idle`);
  assert.equal(second.loop.state, "fix");
  assert.equal(second.lines[1], `loop ${first.loop.loopId} frame 2/3 state=fix`);
  assert.equal(third.code, EXIT.PARKED);
  assert.equal(third.lines[1], `loop ${first.loop.loopId} frame 3/3 state=fix`);
  assert.equal(third.verdict.verdict, "PARKED");
  assert.equal(third.loop.state, "parked");
  assert.equal(third.loop.frameCount, 3);
  assert.equal(third.loop.loopId, first.loop.loopId, "one loop for the three frames");
  assert.equal(third.loop.lastExit, 3, "the frame budget turns the failing last frame into exit 3");
  assert.deepEqual(third.lines.slice(-2), [`frame budget used: 3/3 frames; the last one still exited 1`, `loop ${first.loop.loopId} ${PARKED_MESSAGE}`]);
  assert.deepEqual(third.loop.history.map((h) => [h.exit, h.karat, h.state]), [[1, 20, "fix"], [1, 20, "fix"], [3, 20, "parked"]]);

  const callsFile = path.join(root, "gold", "frame-test-calls.jsonl");
  const before = readText(callsFile);
  const refused = frame(root);
  assert.equal(refused.code, EXIT.PARKED);
  assert.equal(readText(callsFile), before, "no stage ran");
  assert.equal(refused.lines[0], `loop ${first.loop.loopId} ${PARKED_MESSAGE}`);
  assert.deepEqual(refused.verdict, { verdict: "PARKED", karat: "20", run: third.verdict.run, note: "" });
  assert.deepEqual(refused.loop, third.loop, "a refusal changes nothing");

  const stateFile = path.join(root, "gold", "state.json");
  writeJson(stateFile, { attempts: { abc123: { source: "slop", count: 2, firstSeen: "2026-12-14T10:00:00.000Z", lastSeen: "2026-12-14T10:01:00.000Z", status: "parked" } } });
  writeJson(path.join(root, "gold", "frame-test-plan.json"), {});
  const reset = frame(root, ["--reset"]);
  assert.equal(reset.code, EXIT.OK);
  assert.equal(reset.lines[1], `loop ${reset.loop.loopId} frame 1/3 state=idle`);
  assert.notEqual(reset.loop.loopId, first.loop.loopId);
  assert.equal(reset.loop.state, "done");
  assert.equal(reset.loop.frameCount, 0);
  assert.equal(reset.loop.history.length, 1);
  assert.deepEqual(readJson(stateFile), { attempts: {} }, "--reset clears the AttemptTracker");
});

await test("loop: maxFrames = attempts.max + 1, read from the manifest on every run", () => {
  const small = project({ manifest: { settings: { attempts: { max: 1 } } }, plan: { check: 1 } });
  const first = frame(small);
  assert.equal(first.loop.maxFrames, 2);
  assert.equal(first.lines[1], `loop ${first.loop.loopId} frame 1/2 state=idle`);
  assert.equal(first.calls[0].frame, "1/2");
  const second = frame(small);
  assert.equal(second.code, EXIT.PARKED);
  assert.equal(second.loop.state, "parked");
  assert.equal(second.loop.frameCount, 2);

  // attempts.max lowered while a loop is under way: the frame budget is re-read and the loop parks before running.
  const other = project({ plan: { check: 1 } });
  const fix = frame(other);
  assert.equal(fix.loop.state, "fix");
  writeJson(path.join(other, "gold", "manifest.json"), { version: 1, settings: { attempts: { max: 0 } } });
  const guard = frame(other);
  assert.equal(guard.code, EXIT.PARKED);
  assert.equal(guard.calls.length, fix.calls.length, "no stage ran");
  assert.equal(guard.lines[0], `loop ${fix.loop.loopId} ${PARKED_MESSAGE}`);
  assert.equal(guard.loop.state, "parked");
  assert.equal(guard.loop.maxFrames, 1);
});

await test("loop: done + a new run starts a new loop", () => {
  const root = project();
  const first = frame(root);
  const second = frame(root);
  assert.equal(first.loop.state, "done");
  assert.notEqual(second.loop.loopId, first.loop.loopId);
  assert.equal(second.lines[1], `loop ${second.loop.loopId} frame 1/3 state=idle`);
  assert.equal(second.loop.state, "done");
  assert.equal(second.loop.frameCount, 0);
  assert.equal(second.loop.history.length, 1);
});

await test("--experiments all = every manifest flag; none declared or unknown -> exit 2", () => {
  const manifest = { experiments: [{ flag: "new-nav", variants: ["A", "B"], param: "gbxp" }, { flag: "alert-layout", variants: ["A", "B", "C"], param: "gbxp", header: "X-Experiment" }] };
  const r = frame(project({ manifest }), ["--experiments", "all", "--base", "main"]);
  assert.equal(r.code, EXIT.OK);
  assert.deepEqual(r.calls.map((c) => c.argv), [["--base", "main", "--experiments", "new-nav,alert-layout"], ["--base", "main", "--experiments", "new-nav,alert-layout"], []]);
  assert.deepEqual(frame(project({ manifest }), ["--experiments", "alert-layout"]).calls[0].argv, ["--experiments", "alert-layout"]);

  const none = frame(project(), ["--experiments", "all"]);
  assert.equal(none.code, EXIT.USAGE);
  assert.equal(none.lines[0], `error: --experiments all: the manifest lists no experiments Example: node gold/scripts/frame.mjs --experiments checkout-cta --base main`);
  assert.equal(none.calls.length, 0);
  assert.equal(none.loop, null);
  const unknown = frame(project({ manifest }), ["--experiments", "nope"]);
  assert.equal(unknown.code, EXIT.USAGE);
  assert.equal(unknown.lines[0], `error: --experiments: flag "nope" is not in the manifest Example: node gold/scripts/frame.mjs --experiments checkout-cta --base main`);
});

await test("--skip leaves stages out; a bad name or skipping everything is a usage error", () => {
  const root = project({ plan: { diff: 1 } });
  const r = frame(root, ["--skip", "diff, eye"]);
  assert.equal(r.code, EXIT.OK);
  assert.deepEqual(ran(r), ["check", "report"]);
  assert.deepEqual(stageLines(r), ["stage check: 0 (no findings)", "stage diff: skipped (--skip)", "stage eye: skipped (--skip)", "stage report: 0 (karat 24/24)"]);

  const bad = frame(root, ["--skip", "nope"]);
  assert.equal(bad.code, EXIT.USAGE);
  assert.equal(bad.lines[0], `error: --skip accepts check,diff,eye,report (got "nope") Example: node gold/scripts/frame.mjs --skip diff --base main`);
  assert.equal(r.calls.length, bad.calls.length, "nothing ran");

  const all = frame(root, ["--skip", "check,diff,eye,report"]);
  assert.equal(all.code, EXIT.USAGE);
  assert.equal(all.lines[0], `error: no stage would run: check: --skip; diff: --skip; eye: --skip; report: --skip Example: node gold/scripts/frame.mjs --skip diff --base main`);
});

await test("a stage script that is not installed is skipped, not an error", () => {
  const partial = frame(project({ fakes: ["check.mjs", "report.mjs"] }), ["--eye"]);
  assert.equal(partial.code, EXIT.OK);
  assert.deepEqual(stageLines(partial), ["stage check: 0 (no findings)", "stage diff: skipped (diff.mjs not installed)", "stage eye: skipped (eye.mjs not installed)", "stage report: 0 (karat 24/24)"]);

  const noReport = frame(project({ fakes: ["check.mjs", "diff.mjs"] }));
  assert.equal(noReport.code, EXIT.OK);
  assert.deepEqual(noReport.verdict, { verdict: "PASS", karat: "na", run: noReport.verdict.run, note: " (no report: report.mjs not installed)" });
  assert.equal(noReport.loop.lastKarat, null);
});

await test("usage errors end with a correct example and leave the project untouched", () => {
  const root = project();
  const runs = path.join(root, "gold", "runs");
  const level = frame(root, ["--level", "nope"]);
  assert.equal(level.code, EXIT.USAGE);
  assert.equal(level.lines[0], `error: --level must be quick, standard or full (got "nope") Example: node gold/scripts/frame.mjs --level full --experiments all`);

  fs.rmSync(path.join(root, "gold", "manifest.json"));
  const noManifest = frame(root);
  assert.equal(noManifest.code, EXIT.USAGE);
  assert.equal(noManifest.lines[0], `error: manifest not found: gold/manifest.json — copy the goldberry gold/ templates into the project first (or set GOLDBERRY_MANIFEST) ${EXAMPLE}`);

  fs.writeFileSync(path.join(root, "gold", "manifest.json"), '{"version":1,"settings":{}}\n');
  for (const name of STAGES) fs.rmSync(path.join(root, "gold", "scripts", `${name}.mjs`));
  const notInstalled = frame(root);
  assert.equal(notInstalled.code, EXIT.USAGE);
  assert.equal(notInstalled.lines[0], `error: no stage would run: check: check.mjs not installed; diff: diff.mjs not installed; eye: --eye not given; report: report.mjs not installed Example: node gold/scripts/frame.mjs --eye --base main`);

  fs.writeFileSync(path.join(root, "gold", "loop.json"), "{ not json");
  const broken = frame(root);
  assert.equal(broken.code, EXIT.USAGE);
  assert.equal(broken.lines[0], `error: gold/loop.json is invalid (not JSON). Fix it, delete it, or reset it ${EXAMPLE}`);
  assert.equal(readText(path.join(root, "gold", "loop.json")), "{ not json", "the file is left alone");
  assert.equal(fs.existsSync(runs), false, "no run was created");
});

await test("--out PATH goes to the report stage", () => {
  const root = project();
  const r = frame(root, ["--out", "reports/nightly.md"]);
  assert.deepEqual(r.calls.at(-1), { stage: "report", argv: ["--out", "reports/nightly.md"], runId: runIdOf(r), frame: "1/3" });
  assert.equal(readText(path.join(root, "reports", "nightly.md")), "Karat 24/24\n");
});

await test("--help exits 0 with the usage and at least three examples", () => {
  const out = spawnSync(process.execPath, [path.join(SCRIPTS, "frame.mjs"), "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(out.status, EXIT.OK);
  const [first, ...rest] = out.stdout.split("\n");
  assert.equal(first, "Usage: node gold/scripts/frame.mjs [flags]");
  assert.ok(rest.filter((line) => line.startsWith("  node gold/scripts/frame.mjs --")).length >= 3, "at least three examples");
  for (const flag of ["base", "level", "experiments", "eye", "skip", "reset", "out", "dry-run", "help"]) {
    assert.ok(out.stdout.includes(`--${flag} `) || out.stdout.includes(`--${flag},`), `--${flag} is documented`);
  }
  assert.equal(out.stderr, "");
});

await test("an unknown flag or an extra argument exits 2 with the usage", () => {
  const root = project();
  const r = frame(root, ["--bogus", "--base", "main"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.equal(r.lines[0], `error: unknown flag --bogus ${EXAMPLE}`);
  assert.equal(r.lines[1], "Usage: node gold/scripts/frame.mjs [flags]");
  assert.equal(r.loop, null);
  assert.equal(r.calls.length, 0);
  assert.equal(frame(root, ["main"]).lines[0], `error: unexpected argument "main" ${EXAMPLE}`);
});

await test("--dry-run lists the stage commands with the run id, runs nothing and leaves gold/ untouched", () => {
  const note = "dry run: stages are listed, not run; gold/ is not touched";
  const fresh = project({ manifest: { experiments: [{ flag: "new-nav", variants: ["A", "B"], param: "gbxp" }] } });
  const r = frame(fresh, ["--dry-run", "--base", "main", "--level", "quick", "--experiments", "all", "--eye", "--out", "x.md"]);
  assert.equal(r.code, EXIT.OK);
  const scripts = path.join(fresh, "gold", "scripts");
  const id = runIdOf(r);
  assert.equal(r.lines[2], note);
  assert.equal(r.lines[3], `run ${id} -> ${r.verdict.run} (dry run: not created)`);
  assert.deepEqual(stageLines(r), [
    `stage check: dry run (GOLDBERRY_RUN_ID=${id} GOLDBERRY_FRAME=1/3 node ${scripts}/check.mjs --base main --level quick --experiments new-nav)`,
    `stage diff: dry run (GOLDBERRY_RUN_ID=${id} GOLDBERRY_FRAME=1/3 node ${scripts}/diff.mjs --base main --experiments new-nav)`,
    `stage eye: dry run (GOLDBERRY_RUN_ID=${id} GOLDBERRY_FRAME=1/3 node ${scripts}/eye.mjs)`,
    `stage report: dry run (GOLDBERRY_RUN_ID=${id} GOLDBERRY_FRAME=1/3 node ${scripts}/report.mjs --out x.md)`,
  ]);
  assert.deepEqual(r.verdict, { verdict: "DRY-RUN", karat: "na", run: path.join(fresh, "gold", "runs", id), note: " (dry run: nothing was run)" });
  assert.equal(r.calls.length, 0);
  assert.equal(r.loop, null);
  assert.equal(fs.existsSync(path.join(fresh, "gold", "runs")), false);

  const live = project({ manifest: { settings: { attempts: { max: 1 } } }, plan: { check: 1 } });
  const fix = frame(live);
  const loopFile = path.join(live, "gold", "loop.json");
  const before = readText(loopFile);
  const again = frame(live, ["--dry-run"]);
  assert.equal(again.code, EXIT.OK);
  assert.equal(again.lines[1], `loop ${fix.loop.loopId} frame 2/2 state=fix`);
  assert.equal(readText(loopFile), before, "loop.json unchanged");
  assert.equal(again.calls.length, fix.calls.length, "no stage ran");

  const parked = frame(live);
  const parkedBefore = readText(loopFile);
  const parkedDry = frame(live, ["--dry-run"]);
  assert.equal(parkedDry.code, EXIT.PARKED, "a parked loop refuses a dry run like a real one");
  assert.equal(parkedDry.lines[0], `loop ${fix.loop.loopId} ${PARKED_MESSAGE}`);
  assert.equal(readText(loopFile), parkedBefore);

  const stateFile = path.join(live, "gold", "state.json");
  writeJson(stateFile, { attempts: { abc123: { source: "slop", count: 2, firstSeen: "f", lastSeen: "l", status: "parked" } } });
  const stateBefore = readText(stateFile);
  const resetDry = frame(live, ["--dry-run", "--reset"]);
  assert.equal(resetDry.code, EXIT.OK);
  const reopened = /^loop (lp-\S+) frame 1\/2 state=idle$/.exec(resetDry.lines[1]);
  assert.ok(reopened, resetDry.lines[1]);
  assert.notEqual(reopened[1], fix.loop.loopId, "the dry run shows the new loop --reset would start");
  assert.equal(resetDry.lines[2], `${note} (--reset would clear gold/state.json)`);
  assert.equal(readText(stateFile), stateBefore, "--reset is not applied in a dry run");
  assert.equal(readText(loopFile), parkedBefore);
});

// ---------------------------------------------------------------------------
// integration: the real stage scripts
// ---------------------------------------------------------------------------

// diff.mjs needs a served app, so the integration frame leaves it out with --skip.
await test("integration: real check.mjs + report.mjs — a slop fixture gives FIX, its fix gives PASS", async () => {
  const missing = () => REAL_STAGES.filter((name) => !fs.existsSync(path.join(SCRIPTS, name)));
  if (missing().length > 0) {
    console.log(`# waiting up to ${INTEGRATION_WAIT_MS / 60000} min for ${missing().join(", ")} in ${SCRIPTS}`);
    const deadline = Date.now() + INTEGRATION_WAIT_MS;
    while (missing().length > 0 && Date.now() < deadline) await sleep(5000);
  }
  if (missing().length > 0) return `real stages not installed after ${INTEGRATION_WAIT_MS / 60000} min: ${missing().join(", ")}`;

  // A temp git repository: the gold files are committed, the app code changes.
  const root = fs.mkdtempSync(path.join(tmpRoot, "integration-"));
  const git = (...args) =>
    spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/main");
  const gold = path.join(root, "gold");
  fs.mkdirSync(gold, { recursive: true });
  writeJson(path.join(gold, "manifest.json"), { version: 1, settings: {}, roles: [], pages: [], endpoints: [], experiments: [] });
  fs.writeFileSync(path.join(gold, "STANDARD.md"), "# Standard\n\nEvery rule carries a rule id.\n");
  fs.writeFileSync(path.join(gold, "ACCEPTANCE.md"), "# Acceptance examples\n\n## Home page\n\n- GIVEN the home page WHEN it loads THEN the greeting names the signed-in user.\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "gold/runs/\ngold/loop.json\ngold/state.json\n");
  git("add", "-A");
  git("commit", "-q", "-m", "gold: the approved standard");
  // The change under test: app code with a placeholder name (slop.placeholder-name), not committed.
  const src = path.join(root, "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "Greeting.tsx"), 'export function Greeting({ user }: { user: string }) {\n  return <p>Welcome back, John Doe</p>;\n}\n');

  const script = path.join(SCRIPTS, "frame.mjs");
  const args = ["--level", "quick", "--base", "main", "--skip", "diff"];
  const first = frame(root, args, { script });
  lastLineIsVerdict(first);
  assert.equal(first.code, EXIT.FAIL, `a slop finding fails the frame\n${first.lines.join("\n")}`);
  assert.equal(first.verdict.verdict, "FIX");
  assert.ok(Number(first.verdict.karat) < 24, `karat < 24, got ${first.verdict.karat}`);
  assert.ok(fs.existsSync(path.join(first.verdict.run, "report.md")), "report.md in the run dir");
  assert.ok(fs.existsSync(path.join(first.verdict.run, "report.json")), "report.json in the run dir");
  assert.equal(first.loop.state, "fix");
  assert.equal(first.loop.frameCount, 1);
  assert.deepEqual(stageLines(first), ["stage check: 1 (1 error)", "stage diff: skipped (--skip)", "stage eye: not run (--eye not given)", `stage report: 1 (karat ${first.verdict.karat}/24)`]);

  fs.writeFileSync(path.join(src, "Greeting.tsx"), 'export function Greeting({ user }: { user: string }) {\n  return <p>Welcome back, {user}</p>;\n}\n');
  const second = frame(root, args, { script });
  lastLineIsVerdict(second);
  assert.equal(second.code, EXIT.OK, `the fixed fixture passes\n${second.lines.join("\n")}`);
  assert.deepEqual(second.verdict, { verdict: "PASS", karat: "24", run: path.join(root, "gold", "runs", runIdOf(second)), note: "" });
  assert.equal(second.loop.state, "done");
  assert.equal(second.loop.loopId, first.loop.loopId);
  assert.deepEqual(second.loop.history.map((h) => h.karat), [Number(first.verdict.karat), 24]);
  assert.deepEqual(stageLines(second), ["stage check: 0 (no findings)", "stage diff: skipped (--skip)", "stage eye: not run (--eye not given)", "stage report: 0 (karat 24/24)"]);
  assert.equal(readJson(path.join(second.verdict.run, "pipeline.json")).status, "closed", "report closed the run");
});

// ---------------------------------------------------------------------------

const failed = outcomes.filter((o) => o instanceof Error).length;
const skipped = outcomes.filter((o) => typeof o === "string").length;
console.log(`frame self-test: ${outcomes.length - failed - skipped}/${outcomes.length} passed${skipped ? `, ${skipped} skipped` : ""}${failed ? `, ${failed} failed` : ""}`);
fs.rmSync(tmpRoot, { recursive: true, force: true });
process.exitCode = failed.length > 0 ? EXIT.FAIL : EXIT.OK;
