/**
 * Baseline and candidate preparation for the diff.
 *
 * Baseline: either a saved capture dir (--baseline DIR, with pages/ and api/ at
 * its top) or a git worktree of the base ref (created once, installCommand run
 * inside it, the baseline app started from it on ports.baseline for every pass).
 * Remote mode (diff --url, or app.startCommand null): no worktree and no build; the baseline is a saved
 * capture dir (or none, when the run only records one with --save-baseline).
 * Candidate: with app.startCommand set, the app goldberry starts itself on
 * ports.candidate for every pass (startApp refuses a port another process holds:
 * a server goldberry did not start is never used); with app.startCommand null, the
 * running app at app.baseUrl.
 *
 * Every failure is a DiffEnvError (exit 2). Callers run `cleanup()` in a finally:
 * a failed diff never leaves a worktree or a spawned app behind.
 */
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { git, log } from "./common.mjs";
import { DiffEnvError, joinUrl, portOf, startApp, waitUntilReady, withPort } from "./serve.mjs";

/** Directory name of a saved baseline: anything but letters, digits, `.` `_` `-` becomes `-`. */
export function sanitizeRef(ref) {
  return String(ref).replace(/[^A-Za-z0-9._-]+/g, "-");
}

/** Top-level folders a saved capture must have to be usable as `--baseline DIR`. */
const CAPTURE_DIRS = ["pages", "api"];

/** True when `dir` was written by a capture (pages/ and api/ exist). */
export function isCaptureDir(dir) {
  return CAPTURE_DIRS.every((sub) => existsSync(path.join(dir, sub)));
}

/**
 * @returns {Promise<
 *   { kind: "dir", dir: string, url: null, sha: null, cleanup(): Promise<void> } |
 *   { kind: "worktree", dir: string, url: string, sha: string | null,
 *     start(env?): Promise<{pid,url,port,stop()}>, stop(): Promise<void>, cleanup(): Promise<void> }>}
 */
export async function prepareBaseline({ root, settings, baseRef, baselineDir }) {
  if (!baseRef) {
    throw new DiffEnvError("no base ref: pass --base REF or set settings.baseline.ref in gold/manifest.json");
  }
  if (baselineDir) {
    const dir = path.resolve(root, baselineDir);
    if (!isCaptureDir(dir)) {
      throw new DiffEnvError(
        `baseline dir "${baselineDir}" has no ${CAPTURE_DIRS.filter((sub) => !existsSync(path.join(dir, sub))).join(" and ")}/ folder: it must be a capture written by goldberry diff --save-baseline`,
      );
    }
    log.info(`baseline: reusing the saved capture in ${dir}`);
    return { kind: "dir", dir, url: null, sha: null, async cleanup() {} };
  }
  const worktreeDir = path.resolve(root, settings.baseline.worktreeDir);
  if (existsSync(worktreeDir)) {
    throw new DiffEnvError(
      `baseline worktree dir ${settings.baseline.worktreeDir} already exists: remove it (git worktree prune) or change settings.baseline.worktreeDir`,
    );
  }
  const created = git.createWorktree(root, baseRef, worktreeDir);
  if (!created.ok) {
    throw new DiffEnvError(`could not create the baseline worktree for "${baseRef}": ${created.error}`);
  }
  const url = withPort(settings.app.baseUrl, settings.ports.baseline);
  let app = null;
  const handle = {
    kind: "worktree",
    dir: worktreeDir,
    url,
    sha: git.headSha(worktreeDir),
    async start(env) {
      if (!settings.app.startCommand) {
        throw new DiffEnvError(
          "app.startCommand is not set in gold/manifest.json: the baseline build cannot be started (set it, or pass --baseline DIR)",
        );
      }
      app = await startApp({
        command: settings.app.startCommand,
        port: settings.ports.baseline,
        cwd: worktreeDir,
        readyUrl: url,
        readyPath: settings.app.readyPath,
        timeoutMs: settings.app.readyTimeoutMs,
        env,
        ready: settings.app.ready,
      });
      return app;
    },
    async stop() {
      if (app) {
        const running = app;
        app = null;
        await running.stop();
      }
    },
    async cleanup() {
      await handle.stop();
      if (!git.removeWorktree(root, worktreeDir)) {
        log.warn(`could not remove the baseline worktree ${worktreeDir}: run "git worktree remove --force ${worktreeDir}"`);
      }
    },
  };
  try {
    await runInstall(settings.app.installCommand, worktreeDir);
  } catch (error) {
    await handle.cleanup();
    throw error;
  }
  return handle;
}

/** Runs installCommand inside the worktree (inherited stdio); a non-zero exit is a DiffEnvError. */
async function runInstall(command, cwd) {
  if (!command) return;
  log.step(`baseline: ${command} (in ${cwd})`);
  const child = spawn(command, { shell: true, cwd, stdio: "inherit", env: { ...process.env } });
  const [code] = await once(child, "exit");
  if (code !== 0) throw new DiffEnvError(`install command failed with exit code ${code}: ${command}`);
}

/**
 * @returns {Promise<
 *   { kind: "running", url: string, stop(): Promise<void> } |
 *   { kind: "spawned", url: string, start(env?): Promise<{pid,url,port,stop()}>, stop(): Promise<void> }>}
 */
export async function prepareCandidate({ root, settings, url: remoteUrl }) {
  // remote mode (--url): the site at that URL is the candidate; nothing is started, whatever app.startCommand says
  const url = remoteUrl ?? settings.app.baseUrl;
  const command = remoteUrl ? null : settings.app.startCommand;
  let app = null;
  // with a start command goldberry owns the candidate: it is always started (a busy port is startApp's environment error)
  if (command) {
    return {
      kind: "spawned",
      url,
      async start(env) {
        app = await startApp({
          command,
          port: portOf(url, settings.ports.candidate),
          cwd: root,
          readyUrl: url,
          readyPath: settings.app.readyPath,
          timeoutMs: settings.app.readyTimeoutMs,
          env,
          ready: settings.app.ready,
        });
        return app;
      },
      async stop() {
        if (app) {
          const running = app;
          app = null;
          await running.stop();
        }
      },
    };
  }
  // app.startCommand is null: the server the user started is waited for and tested as it runs
  await waitUntilReady(joinUrl(url, settings.app.readyPath), settings.app.readyTimeoutMs, settings.app.ready);
  return { kind: "running", url, async stop() {} };
}

/**
 * Copies the candidate capture of a run (`gold/runs/<id>/`: pages/, api/ and capture*.json, never the run's other
 * artifacts) to `<root>/gold/baselines/<ref>/` and returns the target path. A previous baseline of the same ref is
 * replaced; the run dir must hold a capture (DiffEnvError otherwise).
 */
export function saveRunCapture(runDir, root, baseRef) {
  const captures = existsSync(runDir) ? readdirSync(runDir).filter((name) => /^capture(?:@[^/]+)?\.json$/.test(name)) : [];
  if (!isCaptureDir(runDir) || !captures.includes("capture.json")) {
    throw new DiffEnvError(`${runDir} holds no candidate capture (pages/, api/ and capture.json): run diff.mjs into it first`);
  }
  const target = path.join(root, "gold", "baselines", sanitizeRef(baseRef));
  if (path.resolve(target) === path.resolve(runDir)) throw new DiffEnvError(`the baseline ${target} is the run dir itself`);
  rmSync(target, { recursive: true, force: true });
  for (const sub of CAPTURE_DIRS) cpSync(path.join(runDir, sub), path.join(target, sub), { recursive: true });
  for (const file of captures) cpSync(path.join(runDir, file), path.join(target, file));
  return target;
}

/**
 * Copies a baseline capture to `<root>/gold/baselines/<ref>/` (a previous capture of the
 * same ref is replaced) and returns the target path.
 */
export function saveBaselineDir(sourceDir, root, baseRef) {
  const target = path.join(root, "gold", "baselines", sanitizeRef(baseRef));
  rmSync(target, { recursive: true, force: true });
  cpSync(sourceDir, target, { recursive: true });
  return target;
}
