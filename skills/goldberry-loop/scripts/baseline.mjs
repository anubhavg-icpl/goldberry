/**
 * Baseline and candidate preparation for the diff.
 *
 * Baseline: either a saved capture dir (--baseline DIR, with pages/ and api/ at
 * its top) or a git worktree of the base ref (created once, installCommand run
 * inside it, the baseline app started from it on ports.baseline for every pass).
 * Candidate: the running app at app.baseUrl, or app.startCommand on ports.candidate
 * when nothing listens there yet.
 *
 * Every failure is a DiffEnvError (exit 2). Callers run `cleanup()` in a finally:
 * a failed diff never leaves a worktree or a spawned app behind.
 */
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { git, log } from "./common.mjs";
import { DiffEnvError, httpStatus, joinUrl, portOf, startApp, waitUntilReady, withPort } from "./serve.mjs";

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
export async function prepareCandidate({ root, settings }) {
  const url = settings.app.baseUrl;
  const readyUrl = joinUrl(url, settings.app.readyPath);
  const command = settings.app.startCommand;
  const listening = (await httpStatus(readyUrl)) !== null;
  let app = null;
  if (command && !listening) {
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
  try {
    await waitUntilReady(readyUrl, settings.app.readyTimeoutMs, settings.app.ready);
  } catch (error) {
    if (!(error instanceof DiffEnvError)) throw error;
    throw new DiffEnvError(
      command
        ? `${error.message} (app.startCommand is set, but port ${portOf(url, settings.ports.candidate)} is already busy)`
        : error.message,
    );
  }
  return { kind: "running", url, async stop() {} };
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
