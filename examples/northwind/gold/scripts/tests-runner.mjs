/**
 * tests-runner.mjs — runs the project's own assertion runners (P2: the tools judge,
 * goldberry never replaces the project's runner).
 *
 *   runTests(root, settings, { failOn, env, dryRun })            the `tests` check result
 *   runTestExperiments(root, settings, experiments, { control, dryRun })
 *                                                                per-variant re-runs -> exp.* findings
 *
 * Commands run through the shell with cwd = root, stdio inherited, and
 * GOLDBERRY_BASE_URL=settings.app.baseUrl; a variant adds GOLDBERRY_VARIANT,
 * GOLDBERRY_EXPERIMENT_FLAG and GOLDBERRY_EXPERIMENT_VARIANT.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { failingAt, finding, log, variantEnvFor } from "./common.mjs";

const COMMANDS = [
  { id: "playwright", setting: "playwrightCommand", rule: "tests.playwright-failed", label: "Playwright" },
  { id: "unit", setting: "unitCommand", rule: "tests.unit-failed", label: "unit" },
];

/** The `--config <path>` of a command line, when it names a file that does not exist. */
export function missingConfig(root, command) {
  const m = /(?:^|\s)(?:--config|-c)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  if (!m) return null;
  const file = m[1] ?? m[2] ?? m[3];
  return fs.existsSync(path.resolve(root, file)) ? null : file;
}

const describeEnv = (env) => Object.entries(env).map(([key, value]) => `${key}=${value}`).join(" ");

/** Runs one command; returns { exitCode, signal, durationMs }. */
export function spawnCommand(root, command, env) {
  const started = Date.now();
  const result = spawnSync(command, { shell: true, cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  return { exitCode: result.status, signal: result.signal, durationMs: Date.now() - started };
}

/**
 * runTests(root, settings, { failOn, env, dryRun }) -> { id, status, summary, reason?, findings, commands, skipped }
 * A null command is skipped with that reason; a missing --config file is tests.config-missing (not run).
 */
export function runTests(root, settings, { failOn = "error", env = {}, dryRun = false } = {}) {
  const id = "tests";
  const findings = [];
  const commands = [];
  const skipped = [];
  const baseEnv = { GOLDBERRY_BASE_URL: settings.app.baseUrl, ...env };
  let failed = false;

  for (const spec of COMMANDS) {
    const command = settings.tests[spec.setting];
    if (!command) {
      skipped.push({ id: spec.id, reason: `tests.${spec.setting} is null` });
      commands.push({ id: spec.id, command: null, status: "skipped", reason: `tests.${spec.setting} is null` });
      continue;
    }
    if (dryRun) {
      log.info(`dry-run: would run ${spec.label} command: ${command}${describeEnv(env) ? `  (env ${describeEnv(env)})` : ""}`);
      commands.push({ id: spec.id, command, env, status: "skipped", reason: "dry-run" });
      skipped.push({ id: spec.id, reason: "dry-run" });
      continue;
    }
    const config = spec.id === "playwright" ? missingConfig(root, command) : null;
    if (config) {
      failed = true;
      findings.push(
        finding("tests.config-missing", config, `Playwright config ${config} (named by tests.playwrightCommand) does not exist`, {
          fix: "create it from the goldberry template (gold/playwright.config.ts) in a gold-only change, or point tests.playwrightCommand at the real config",
        }),
      );
      commands.push({ id: spec.id, command, status: "fail", reason: `config ${config} missing` });
      continue;
    }
    log.step(`tests: ${command}`);
    const result = spawnCommand(root, command, baseEnv);
    const outcome = result.exitCode === 0 ? "pass" : "fail";
    if (outcome === "fail") {
      failed = true;
      const why = result.signal ? `was killed by ${result.signal}` : `exited with code ${result.exitCode}`;
      findings.push(
        finding(spec.rule, spec.id, `${spec.label} command ${why}`, {
          fix: "read the failing output above: repair locators via goldberry-heal in a gold-only change when the test is wrong, or fix the app when the behaviour regressed — never .skip, .only or .fixme",
        }),
      );
    }
    commands.push({ id: spec.id, command, env, status: outcome, exitCode: result.exitCode, signal: result.signal ?? undefined, durationMs: result.durationMs });
  }

  if (commands.every((c) => c.status === "skipped")) {
    return { id, status: "skipped", summary: `skipped — ${skipped.map((s) => s.reason).join("; ")}`, reason: skipped.map((s) => s.reason).join("; "), findings, commands, skipped };
  }
  const parts = commands.map((c) => {
    if (c.status === "skipped") return `${c.id}: skipped (${c.reason})`;
    const seconds = ((c.durationMs ?? 0) / 1000).toFixed(1);
    return `${c.id}: ${c.status} (${seconds}s)`;
  });
  const status = dryRun ? "skipped" : failed || failingAt(findings, failOn) ? "fail" : "pass";
  return {
    id,
    status,
    summary: `${status === "skipped" ? "skipped — dry-run; " : ""}${parts.join("; ")}`,
    reason: skipped.length > 0 ? skipped.map((s) => `${s.id}: ${s.reason}`).join("; ") : undefined,
    findings,
    commands,
    skipped,
  };
}

/**
 * runTestExperiments(root, settings, experiments, { control, dryRun }) -> { runs, findings }
 * Re-runs the test commands for every variant of every selected flag ("A" is the control):
 *   fails in a variant, passes in the control  -> exp.parity-failed (error)
 *   the control itself fails                   -> exp.control-failed (info, once per flag)
 * `control` is the result of the plain (no variant) run, used when a flag has no "A" variant.
 */
export function runTestExperiments(root, settings, experiments, { control = null, dryRun = false } = {}) {
  const runs = [];
  const findings = [];
  for (const experiment of experiments) {
    const byVariant = new Map();
    for (const variant of experiment.variants) {
      const env = variantEnvFor(experiment, variant);
      const result = runTests(root, settings, { env, dryRun });
      result.summary = `${experiment.flag}:${variant} — ${result.summary}`;
      byVariant.set(variant, result);
      runs.push({ flag: experiment.flag, variant, status: result.status, summary: result.summary, findings: result.findings, skipped: result.skipped });
    }
    const reference = byVariant.get("A") ?? control;
    if (reference?.status === "fail") {
      findings.push(
        finding("exp.control-failed", `${experiment.flag}:A`, `the control of ${experiment.flag} fails the tests; variant results are not comparable`, {
          severity: "info",
          fix: "fix the control once under its own finding; it is not counted again per variant",
        }),
      );
    }
    for (const [variant, result] of byVariant) {
      if (variant === "A" || result.status !== "fail" || reference?.status !== "pass") continue;
      findings.push(
        finding("exp.parity-failed", `${experiment.flag}:${variant}`, `tests fail in variant ${variant} of ${experiment.flag} but pass in the control`, {
          fix: "fix the variant so it reaches parity with the control (missing label, test id or state)",
        }),
      );
    }
  }
  return { runs, findings };
}
