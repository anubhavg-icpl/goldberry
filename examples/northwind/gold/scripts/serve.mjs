/**
 * App lifecycle for the diff: start the candidate or baseline app from its
 * start command, wait until it is usable, stop the whole process tree.
 *
 * "Usable" is an HTTP answer (2xx/3xx) from `app.readyPath` and, when the
 * manifest sets `app.ready.text` or `app.ready.selector`, a page that shows
 * them: the first is looked up in the HTML the server sends, the second is
 * matched in its simple forms `#id`, `.class` and `tag` (there is no browser
 * here). Without the keys an answer is all that is waited for, as before.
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

/** Status and text of a GET (the body read in full), or null when nothing answers or the body cannot be read. */
export async function httpText(url) {
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return { status: res.status, text: await res.text() };
  } catch {
    return null;
  }
}

const answered = (status) => status !== null && status >= 200 && status < 400;

// ---------------------------------------------------------------------------
// app.ready: usable, not only listening
// ---------------------------------------------------------------------------

/** `settings.app.ready` reduced to the keys that are set: `{ text, selector }` (either may be null), or null when neither is. */
export function readyKeys(ready) {
  const text = typeof ready?.text === "string" && ready.text ? ready.text : null;
  const selector = typeof ready?.selector === "string" && ready.selector ? ready.selector : null;
  return text || selector ? { text, selector } : null;
}

// The three selector forms matched in served HTML without a DOM parser: `#id`, `.class`, `tag`.
const SIMPLE_SELECTOR = /^(?:#([\w-]+)|\.([\w-]+)|([a-z][a-z0-9]*))$/i;
const attribute = (name) => new RegExp(`(?<![\\w-])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "g");

/** True for a selector goldberry can match without a browser: `#id`, `.class` or `tag`. */
export const isSimpleSelector = (selector) => SIMPLE_SELECTOR.test(String(selector));

/** True when `html` (a page as served) has the id, the class or the tag a simple selector names. */
export function matchesSimpleSelector(html, selector) {
  const m = SIMPLE_SELECTOR.exec(String(selector));
  if (!m) return false;
  if (m[3]) return new RegExp(`<${m[3]}(?=[\\s/>])`, "i").test(html);
  for (const match of html.matchAll(attribute(m[1] ? "id" : "class"))) {
    const value = match[1] ?? match[2] ?? match[3];
    if (m[1] ? value === m[1] : value.split(/\s+/).includes(m[2])) return true;
  }
  return false;
}

/**
 * What the served `html` still lacks to be the ready page, or null when it is:
 * `app.ready.text "<text>"` when the text is not in the page, `app.ready.selector
 * "<selector>"` when no element matches.
 */
export function readyProblem(html, ready) {
  const keys = readyKeys(ready);
  if (!keys) return null;
  if (keys.text && !html.includes(keys.text)) return `app.ready.text ${JSON.stringify(keys.text)}`;
  if (keys.selector && !matchesSimpleSelector(html, keys.selector)) return `app.ready.selector ${JSON.stringify(keys.selector)}`;
  return null;
}

/** DiffEnvError when `app.ready.selector` is not `#id`, `.class` or `tag`: no other form can be checked here. */
function assertSimpleSelector(ready) {
  const selector = readyKeys(ready)?.selector;
  if (selector && !isSimpleSelector(selector)) {
    throw new DiffEnvError(
      `app.ready.selector ${JSON.stringify(selector)} is not one of the forms goldberry matches in the served HTML (#id, .class or tag): use one of them or remove the key`,
    );
  }
}

/**
 * One readiness probe of `url`: "ready", null (nothing usable answers yet) or
 * the `app.ready.text` / `app.ready.selector` the answering page still lacks.
 */
async function probeReady(url, ready) {
  if (!ready) return answered(await httpStatus(url)) ? "ready" : null;
  const page = await httpText(url);
  if (!page || !answered(page.status)) return null;
  return readyProblem(page.text, ready) ?? "ready";
}

const READY_NOTE = "app.ready is checked in the HTML the server sends at app.readyPath (a client-rendered page will not do)";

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
 * until it answers 2xx/3xx and, when `ready` (settings.app.ready) sets `text` or
 * `selector`, until the page shows them. The app is stopped again when it never does.
 *
 * @param {{ command: string, port: number, cwd: string, readyUrl: string, readyPath: string,
 *           timeoutMs: number, env?: NodeJS.ProcessEnv, ready?: { text?: string|null, selector?: string|null } }} opts
 * @returns {Promise<{ pid: number, url: string, port: number, stop(): Promise<void> }>}
 */
export async function startApp(opts) {
  const { command, port, cwd, readyUrl, readyPath, timeoutMs, env } = opts;
  const ready = readyKeys(opts.ready);
  assertSimpleSelector(ready);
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

  // stop(), and the timeout path: kill the process tree and make sure the port is free again before the caller moves on
  const stopApp = async () => {
    await killTree(child);
    const host = new URL(url).hostname;
    if (await portStaysOpen(port, host, PORT_CLOSE_MS)) {
      log.warn(`port ${port} is still busy after stopping the app (pid ${child.pid}); another process is listening on it`);
    }
  };
  const started = () => ({ pid: child.pid, url, port, stop: stopApp });

  const deadline = Date.now() + timeoutMs;
  let missing = null;
  for (;;) {
    if (exited) {
      throw new DiffEnvError(
        `start command exited early (code ${exited.code ?? exited.signal}): ${command}${outputTail(lines)}`,
      );
    }
    const state = await probeReady(url, ready);
    if (state === "ready") {
      log.info(`app ready at ${url} (pid ${child.pid})`);
      return started();
    }
    if (state) missing = state;
    if (Date.now() >= deadline) {
      await stopApp();
      throw new DiffEnvError(
        missing
          ? `app answered at ${url} but never showed ${missing} within ${timeoutMs}ms (startCommand: "${command}"): ${READY_NOTE}${outputTail(lines)}`
          : `app did not become ready at ${url} within ${timeoutMs}ms (startCommand: "${command}")${outputTail(lines)}`,
      );
    }
    await sleep(POLL_MS);
  }
}

/**
 * Waits until an already-running app is usable on `url`: it answers 2xx/3xx and shows
 * the `ready` keys (settings.app.ready) when any are set; DiffEnvError when it never does.
 */
export async function waitUntilReady(url, timeoutMs, ready) {
  const keys = readyKeys(ready);
  assertSimpleSelector(keys);
  const deadline = Date.now() + timeoutMs;
  let missing = null;
  for (;;) {
    const state = await probeReady(url, keys);
    if (state === "ready") return;
    if (state) missing = state;
    if (Date.now() >= deadline) {
      throw new DiffEnvError(
        missing
          ? `app at ${url} answered but never showed ${missing} within ${timeoutMs}ms: ${READY_NOTE}`
          : `no app is ready at ${url} within ${timeoutMs}ms: set app.startCommand in gold/manifest.json or start the app yourself`,
      );
    }
    await sleep(POLL_MS);
  }
}
