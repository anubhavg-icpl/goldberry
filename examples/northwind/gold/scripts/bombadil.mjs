/**
 * bombadil.mjs — the Antithesis property-based UI tester (Bombadil) as a check.
 *
 * CLI (verified, 0.8.1): `bombadil browser test [OPTIONS] <ORIGIN> [SPECIFICATION_FILE]`
 * (`test-external` is a subcommand of `browser`, not top-level). It runs forever
 * without `--time-limit`. Exit codes: 0 completed, 2 property violations, anything
 * else an infrastructure error. The trace is a binary file; `bombadil trace <file>
 * --json` prints its states on demand.
 *
 *   BOMBADIL_DEFAULT_ARGS({ url, traceFile, timeLimit, spec })   the default argv (one exported constant)
 *   runBombadil(root, settings, run, { dryRun })                 the `bombadil` check result
 */
import os from "node:os";
import { spawnSync } from "node:child_process";
import { finding, log } from "./common.mjs";

export const BOMBADIL_BINARY = "bombadil";
export const BOMBADIL_PACKAGE = "@antithesishq/bombadil@0.8.1";
/** Platforms with a bundled binary (the npm wrapper prints "unsupported platform" elsewhere). */
export const BOMBADIL_PLATFORMS = new Set(["linux-x64", "linux-arm64", "darwin-arm64"]);
export const BOMBADIL_EXIT = { OK: 0, VIOLATIONS: 2 };
const STDERR_TAIL = 12;

/** The default argv: headless, time-limited, stops at the first violation, trace into the run dir. */
export function BOMBADIL_DEFAULT_ARGS({ url, traceFile, timeLimit, spec }) {
  return ["browser", "test", "--headless", "--time-limit", timeLimit, "--exit-on-violation", "--output-path", traceFile, "--output-path-overwrite", url, spec];
}

const tail = (text) =>
  (text ?? "")
    .trim()
    .split("\n")
    .slice(-STDERR_TAIL)
    .join("\n");

/** Arguments that need shell quoting are shown quoted, so the printed command can be copy-pasted. */
export const quoteArgs = (args) => args.map((arg) => (/[\s"'`$\\]/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");

/**
 * runBombadil(root, settings, run, { dryRun }) -> { id, status, summary, reason?, findings, command }
 * Skipped when disabled, on an unsupported platform, or in a dry run.
 */
export function runBombadil(root, settings, run, { dryRun = false } = {}) {
  const id = "bombadil";
  const config = settings.bombadil;
  const skipped = (reason, findings = []) => ({ id, status: "skipped", summary: `skipped — ${reason}`, reason, findings, command: null });

  if (!config.enabled) return skipped("bombadil.enabled is false");

  const platform = `${os.platform()}-${os.arch()}`;
  if (!BOMBADIL_PLATFORMS.has(platform)) {
    return skipped(`bombadil.unsupported-platform: ${platform} has no Bombadil binary (linux-x64, linux-arm64, darwin-arm64)`, [
      finding("bombadil.unsupported-platform", platform, `Bombadil has no binary for ${platform}`, {
        severity: "warn",
        fix: "run the full level on Linux x64/arm64 or macOS arm64, or keep bombadil.enabled false on this machine",
      }),
    ]);
  }

  const url = settings.app.baseUrl;
  const args = config.args.length > 0 ? [...config.args] : BOMBADIL_DEFAULT_ARGS({ url, traceFile: `${run.runDir}/bombadil.bin`, timeLimit: config.timeLimit, spec: config.spec });
  const command = `${BOMBADIL_BINARY} ${quoteArgs(args)}`;

  if (dryRun) {
    log.info(`dry-run: would check \`${BOMBADIL_BINARY} --version\` and run ${command}`);
    return { ...skipped("dry-run"), command };
  }

  const version = spawnSync(BOMBADIL_BINARY, ["--version"], { cwd: root, encoding: "utf8" });
  if (version.error || version.status !== 0) {
    return {
      id,
      status: "fail",
      summary: "fail — bombadil is not installed",
      findings: [
        finding("bombadil.not-installed", BOMBADIL_BINARY, "the `bombadil` binary is not on PATH (or `bombadil --version` failed)", {
          snippet: tail(version.stderr ?? version.error?.message),
          fix: `install the scoped package (npm i -D ${BOMBADIL_PACKAGE}); the unscoped "bombadil" npm package is an unrelated game engine — see skills/goldberry-generate/references/bombadil.md`,
        }),
      ],
      command,
    };
  }

  log.step(`bombadil: ${command}`);
  const started = Date.now();
  const result = spawnSync(BOMBADIL_BINARY, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "inherit", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status === BOMBADIL_EXIT.OK) return { id, status: "pass", summary: `completed in ${seconds}s with no property violation (trace: ${run.runDir}/bombadil.bin)`, findings: [], command };
  if (result.status === BOMBADIL_EXIT.VIOLATIONS) {
    return {
      id,
      status: "fail",
      summary: `fail — property violations after ${seconds}s`,
      findings: [
        finding("bombadil.violations", url, `Bombadil found property violation(s) on ${url} within ${config.timeLimit}`, {
          fix: `read the trace (\`bombadil trace ${run.runDir}/bombadil.bin --json\`), then fix the app path that violates the property; never narrow the generators to hide it`,
        }),
      ],
      command,
    };
  }
  const why = result.signal ? `was killed by ${result.signal}` : `exited with code ${result.status}`;
  return {
    id,
    status: "fail",
    summary: `fail — Bombadil ${why}`,
    findings: [
      finding("bombadil.failed", url, `Bombadil ${why} (infrastructure error, not a property result)`, {
        snippet: tail(result.stderr),
        fix: "fix the environment it names (Chrome/Chromium on PATH or CHROME, a reachable app, a valid specification file), then rerun",
      }),
    ],
    command,
  };
}
