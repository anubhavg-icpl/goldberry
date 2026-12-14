/**
 * App lifecycle for the diff: start the candidate or baseline app from its
 * start command, wait until it answers, stop the whole process tree.
 *
 * Every failure here is a DiffEnvError: the diff maps it to exit 2 with the
 * message `environment error: ...`.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { log } from "./common.mjs";

export class DiffEnvError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = "DiffEnvError";
    /** Installation hint carried from the browser driver error, when there is one. */
    this.hint = hint;
  }
}

const POLL_MS = 250;
const PROBE_TIMEOUT_MS = 2000;
const KILL_GRACE_MS = 5000;
const PORT_CLOSE_MS = 3000;
const OUTPUT_LINES = 30;

/** `baseUrl + path` with the slash normalised (`http://x` + `/ready` -> `http://x/ready`). */
export function joinUrl(base, path) {
  if (!path) return base;
  const trimmed = base.endsWith("/") ? base.slice(0, -1) : base;
  return trimmed + (path.startsWith("/") ? path : `/${path}`);
}

/** Appends a raw query string to a URL, merging with any query the URL already carries. */
export function withQuery(url, query) {
  return query ? `${url}${url.includes("?") ? "&" : "?"}${query}` : url;
}

/** HTTP status of a GET, or null when nothing answers (nothing listening, DNS, timeout, ...). */
export async function httpStatus(url) {
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    await res.body?.cancel();
    return res.status;
  } catch {
    return null;
  }
}

function isPortOpen(port, host) {
  const { promise, resolve } = Promise.withResolvers();
  const socket = net.connect({ port, host });
  socket.once("connect", () => {
    socket.destroy();
    resolve(true);
  });
  socket.once("error", () => resolve(false));
  return promise;
}

/** Port named in a URL, or `fallback` when the URL has none. */
export function portOf(url, fallback) {
  const port = Number(new URL(url).port);
  return port === 0 ? fallback : port;
}

/** Same URL with another port (the baseline app runs beside the candidate). */
export function withPort(url, port) {
  const u = new URL(url);
  u.port = String(port);
  const result = u.toString();
  // keep the configured shape: no trailing slash on a bare origin
  return u.pathname === "/" && !url.endsWith("/") ? result.slice(0, -1) : result;
}

function outputTail(lines) {
  return lines.length === 0 ? "" : `\nlast output:\n${lines.join("\n")}`;
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // ESRCH: the group is already gone
    if (error.code !== "ESRCH") throw error;
  }
}

/** Waits until nothing accepts connections on the port any more; true when it is still open after `timeoutMs`. */
async function portStaysOpen(port, host, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!(await isPortOpen(port, host))) return false;
    if (Date.now() >= deadline) return true;
    await sleep(POLL_MS / 5);
  }
}

/** Kills the spawned process group (shell + children); escalates to SIGKILL after a grace period. */
async function killTree(child) {
  const alive = child.exitCode === null && child.signalCode === null;
  if (alive && child.pid !== undefined) {
    signalGroup(child.pid, "SIGTERM");
    await Promise.race([once(child, "exit"), sleep(KILL_GRACE_MS)]);
    if (child.exitCode === null && child.signalCode === null) signalGroup(child.pid, "SIGKILL");
  }
}

/**
 * Spawns the `{port}`-substituted start command (shell) and polls `readyUrl + readyPath`
 * until it answers 2xx/3xx.
 *
 * @param {{ command: string, port: number, cwd: string, readyUrl: string, readyPath: string,
 *           timeoutMs: number, env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<{ pid: number, url: string, port: number, stop(): Promise<void> }>}
 */
export async function startApp(opts) {
  const { command, port, cwd, readyUrl, readyPath, timeoutMs, env } = opts;
  const url = joinUrl(readyUrl, readyPath);
  const child = spawn(command.replaceAll("{port}", String(port)), {
    shell: true,
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  const lines = [];
  let partial = "";
  const collect = (chunk) => {
    partial += chunk.toString();
    const parts = partial.split("\n");
    partial = parts.pop();
    lines.push(...parts);
    if (lines.length > OUTPUT_LINES) lines.splice(0, lines.length - OUTPUT_LINES);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  let exited = null;
  child.on("exit", (code, signal) => {
    exited = { code, signal };
  });

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exited) {
      throw new DiffEnvError(
        `start command exited early (code ${exited.code ?? exited.signal}): ${command}${outputTail(lines)}`,
      );
    }
    const status = await httpStatus(url);
    if (status !== null && status >= 200 && status < 400) {
      log.info(`app ready at ${url} (pid ${child.pid})`);
      return {
        pid: child.pid,
        url,
        port,
        async stop() {
          await killTree(child);
          const host = new URL(url).hostname;
          if (await portStaysOpen(port, host, PORT_CLOSE_MS)) {
            log.warn(
              `port ${port} is still busy after stopping the app (pid ${child.pid}); another process is listening on it`,
            );
          }
        },
      };
    }
    if (Date.now() >= deadline) {
      await killTree(child);
      throw new DiffEnvError(
        `app did not become ready at ${url} within ${timeoutMs}ms (startCommand: "${command}")${outputTail(lines)}`,
      );
    }
    await sleep(POLL_MS);
  }
}

/** Waits until an already-running app answers 2xx/3xx on `url`; DiffEnvError when it never does. */
export async function waitUntilReady(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await httpStatus(url);
    if (status !== null && status >= 200 && status < 400) return;
    if (Date.now() >= deadline) {
      throw new DiffEnvError(
        `no app is ready at ${url} within ${timeoutMs}ms: set app.startCommand in gold/manifest.json or start the app yourself`,
      );
    }
    await sleep(POLL_MS);
  }
}
