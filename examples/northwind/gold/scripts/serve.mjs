/**
 * App lifecycle for the diff: start the candidate or baseline app from its
 * start command, wait until it is usable, stop the whole process tree.
 *
 * When `app.startCommand` is set goldberry owns the app: every app it tests is
 * one it started itself. The port is bound (node:net) right before the start
 * command runs and released again for it; a port another process holds is a
 * DiffEnvError naming the port and, when the platform's own tools say so, the
 * process holding it. A server that is already listening is never used: a stale
 * build on the same port would be captured with a confident verdict. (With
 * `app.startCommand` null the server the user started is waited for instead.)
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
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { lookup } from "node:dns/promises";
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
/** stop(): how long the port is given to be released after the app is killed. */
const PORT_CLOSE_MS = 5000;
/** assertPortFree(): how long a busy port is given to be released (the previous stage's server may still be shutting down) before it is reported. */
const PORT_RETRY_MS = 3000;
const OWNER_TIMEOUT_MS = 2000;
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

// ---------------------------------------------------------------------------
// the port: bound before the app starts, never shared
// ---------------------------------------------------------------------------

/** Host of a URL as node:net takes it (the brackets of an IPv6 literal removed). */
export function hostOf(url) {
  return new URL(url).hostname.replace(/^\[|\]$/g, "");
}

/** Tries to bind `address:port`; null when it binds (and is closed again at once), else the error. */
function bindOnce(port, address) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (error) => resolve(error));
    server.listen({ port, host: address }, () => server.close(() => resolve(null)));
  });
}

/**
 * Whether an app can start on `port` at `host`: { free: true }, { free: false }
 * when something already listens there (every address `host` resolves to is
 * tried: the readiness check may reach any of them), or { free: false, error }
 * when `host` does not resolve. A bind refused for another reason (EACCES on a
 * privileged port, an address this machine does not have) is no verdict: a
 * connection decides whether something listens anyway.
 */
export async function portStatus(port, host) {
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch (error) {
    return { free: false, error };
  }
  let bindable = false;
  for (const { address } of addresses) {
    const error = await bindOnce(port, address);
    if (!error) bindable = true;
    else if (error.code === "EADDRINUSE") return { free: false };
  }
  return !bindable && (await isPortOpen(port, host)) ? { free: false } : { free: true };
}

/**
 * The process listening on `port`, { pid, name }, as far as the platform's own
 * tools say (`ss -ltnp`, else `lsof`); null when neither is installed or
 * neither names it. Best effort: never an error.
 */
export function portOwner(port) {
  const ss = spawnSync("ss", ["-ltnp"], { encoding: "utf8", timeout: OWNER_TIMEOUT_MS });
  if (!ss.error) {
    for (const line of ss.stdout.split("\n")) {
      const [state, , , local, ...owner] = line.trim().split(/\s+/);
      if (state !== "LISTEN" || local?.slice(local.lastIndexOf(":") + 1) !== String(port)) continue;
      const m = /\("([^"]*)",pid=(\d+)/.exec(owner.join(" "));
      if (m) return { pid: Number(m[2]), name: m[1] };
    }
  }
  const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8", timeout: OWNER_TIMEOUT_MS });
  if (!lsof.error) {
    let pid = null;
    for (const line of lsof.stdout.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("c") && pid !== null) return { pid, name: line.slice(1) };
    }
  }
  return null;
}

/** The refusal of a busy port: the port, who holds it and why goldberry does not use it. PORT_FIX is what a human does about it. */
export const busyPort = (port, owner) =>
  `port ${port} is already in use by ${owner ? `pid ${owner.pid} (${owner.name})` : "another process"}: goldberry starts the app itself when app.startCommand is set, so it never tests a server it did not start`;
export const PORT_FIX = "stop that process, or set app.startCommand to null in gold/manifest.json to test a server you start yourself";

/**
 * DiffEnvError unless an app can start on `port` at `host`. A busy port is given
 * PORT_RETRY_MS to be released before it is reported, naming the port, the
 * process holding it when the platform says so, and the two ways out.
 */
export async function assertPortFree(port, host) {
  const deadline = Date.now() + PORT_RETRY_MS;
  for (;;) {
    const { free, error } = await portStatus(port, host);
    if (error) throw new DiffEnvError(`port ${port} on ${host} cannot be bound for the app: ${error.message}`);
    if (free) return;
    if (Date.now() >= deadline) {
      throw new DiffEnvError(`${busyPort(port, portOwner(port))}. ${PORT_FIX[0].toUpperCase()}${PORT_FIX.slice(1)}.`);
    }
    await sleep(POLL_MS / 5);
  }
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
 * Nothing is started on a port another process holds: assertPortFree (DiffEnvError).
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
  const host = hostOf(url);
  await assertPortFree(port, host);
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

  // stop(), and the timeout path: kill the process tree and wait for the port to be released, so the next stage never sees it lingering
  const stopApp = async () => {
    await killTree(child);
    const deadline = Date.now() + PORT_CLOSE_MS;
    for (;;) {
      const { free, error } = await portStatus(port, host);
      if (free || error) return;
      if (Date.now() >= deadline) {
        log.warn(`port ${port} is still busy ${PORT_CLOSE_MS}ms after stopping the app (pid ${child.pid}); another process is listening on it`);
        return;
      }
      await sleep(POLL_MS / 5);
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
 * This is the app.startCommand null path: the server the user started.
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
