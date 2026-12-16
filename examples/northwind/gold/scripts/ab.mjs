/**
 * ab.mjs — the agent-browser driver. The ONLY module that spawns a browser.
 *
 * Every call runs `agent-browser --json --session <name> …` as a child process
 * (no shell, an argument array, a per-command timeout) and reads the one-line
 * JSON answer `{"success":bool,"data":…,"error":…}`. Verified against
 * agent-browser 0.44.0 and 0.45.0 (native Rust CLI, Chrome for Testing 159):
 *
 *   import { launch } from "./ab.mjs";
 *   const browser = await launch({ session: "goldberry-1", cwd: projectRoot });
 *   try {
 *     await browser.setViewport(1440, 900);           // PNG pixels == CSS pixels (scale 1)
 *     const { status, finalUrl } = await browser.open("http://localhost:5173/");
 *     const title = await browser.eval("document.title");
 *   } finally {
 *     await browser.close();                           // never throws
 *   }
 *
 * Facts this file relies on (/tmp/goldberry-research/AGENT-BROWSER.md has them all):
 * - `open` waits for the load event but never reports the HTTP status; the
 *   status comes from `performance.getEntriesByType("navigation")[0].responseStatus`.
 * - `eval --stdin` takes the script on stdin (no quoting), awaits promises and
 *   returns the completion value of the last statement. Top-level `const` and
 *   `await` do not work: pass an expression or an async IIFE.
 * - `console`/`errors` buffers survive navigation and carry no timestamp, so
 *   console errors are collected in the page by an init script (one log per
 *   document, frames forwarding to the top window).
 * - agent-browser abandons an action (a navigation too) after AGENT_BROWSER_DEFAULT_TIMEOUT ms (25000 when
 *   unset; seen raising a 28 s page load to pass with 60000). launch() sets it to `loadTimeoutMs` (goldberry's
 *   page-load timeout, default 60000) and kills a command that runs 10 s longer than that.
 * - A project `agent-browser.json` or the user config can switch the text
 *   output to JSON and screenshots to JPEG, so `--json`, `--screenshot-format png`
 *   and the viewport scale are always passed explicitly.
 * - Lost daemon response (seen about once in 10 stage runs on a loaded machine,
 *   never twice in a row): a command answers `Invalid response: EOF while parsing
 *   a value at line 1 column 0 (… so it was not retried)` because the daemon
 *   closed the connection without answering. When it hits the FIRST command of a
 *   session nothing can be lost, so that command runs once more; later it is a
 *   BrowserEnvError with kind "lost" — the browser may have been relaunched, so
 *   the caller repeats the whole visit from open().
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Oldest agent-browser release with the command set and output formats used here. */
const MIN_VERSION = "0.44.0";

const DEFAULT_TIMEOUT_MS = 30_000;
/** goldberry's page-load timeout when the caller gives none (settings.app.loadTimeoutMs). */
export const DEFAULT_LOAD_TIMEOUT_MS = 60_000;
/** A command may run this much longer than the load timeout before it is killed (agent-browser answers first). */
const COMMAND_MARGIN_MS = 10_000;
const SPAWN_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const STDERR_TAIL = 600;
const ARG_SHOW = 200;
const INSTALL_HINT = "npm install -g agent-browser && agent-browser install";
const UPGRADE_HINT = `npm install -g agent-browser@latest && agent-browser install (goldberry needs ${MIN_VERSION} or newer)`;

/** Window key of the console-error log written by the init script below. */
const CONSOLE_KEY = "__goldberryConsole";

/**
 * Page init script registered with `--init-script` on every command. It runs in
 * every frame before the page's own scripts and collects console.error calls,
 * uncaught exceptions and unhandled rejections of THAT document, so
 * `consoleErrors()` is exactly "since the last navigation".
 */
const CONSOLE_INIT_SCRIPT = `(() => {
  const KEY = ${JSON.stringify(CONSOLE_KEY)};
  const fmt = (value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || String(value);
    try { return JSON.stringify(value) ?? String(value); } catch { return Object.prototype.toString.call(value); }
  };
  let log;
  try { log = (window.top[KEY] ??= []); } catch { log = (window[KEY] ??= []); }
  const original = console.error;
  console.error = function (...args) { try { log.push(args.map(fmt).join(" ")); } catch {} return original.apply(this, args); };
  window.addEventListener("error", (event) => {
    if (event instanceof ErrorEvent) log.push("Uncaught " + (event.error && event.error.stack ? event.error.stack : event.message));
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    log.push("Unhandled rejection " + (reason instanceof Error ? reason.stack || String(reason) : fmt(reason)));
  });
})();`;

const NAV_STATUS_JS = `(performance.getEntriesByType("navigation")[0] || {}).responseStatus || null`;
const FONTS_READY_JS = `(async () => {
  await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 10000))]);
  return true;
})()`;

/**
 * The browser driver could not do what was asked: the binary is missing, the
 * browser runtime is not installed, a command failed or a page script threw.
 * `message` names the command line (secrets redacted), the error text, the tail
 * of stderr and, when known, the hint. `kind` is one of
 * "binary" | "driver" | "runtime" | "usage" | "command" | "timeout" | "navigation" | "script" | "lost";
 * `reason` is the bare error text.
 */
export class BrowserEnvError extends Error {
  constructor(message, { hint, kind = "command", command, stderr, reason } = {}) {
    super(hint ? `${message}\nhint: ${hint}` : message);
    this.name = "BrowserEnvError";
    this.hint = hint;
    this.kind = kind;
    this.command = command;
    this.stderr = stderr;
    this.reason = reason ?? message;
  }
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

const SECRET_FLAGS = new Set(["--headers", "--cdp-headers", "--password", "--token", "--api-key", "--proxy"]);

function redactText(text) {
  return String(text)
    .replace(/(\w+:\/\/)[^/\s@]+@/g, "$1***@")
    .replace(/\b(token|key|secret|password|passwd|signature|sig|auth|apikey|api_key|access_token)=([^&\s]+)/gi, "$1=***");
}

/** The command line as shown in errors (secrets replaced by `***`) and the raw secret values to scrub from output. */
function redactCommand(argv) {
  const secrets = [];
  const shown = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (SECRET_FLAGS.has(arg) && argv[i + 1] !== undefined) {
      shown.push(arg, "***");
      secrets.push(argv[i + 1]);
      i += 1;
      continue;
    }
    const text = redactText(arg);
    shown.push(text.length > ARG_SHOW ? `${text.slice(0, ARG_SHOW)}…` : text);
  }
  return { text: shown.join(" "), secrets };
}

function scrub(text, secrets) {
  let out = redactText(text ?? "");
  for (const secret of secrets) if (secret) out = out.split(secret).join("***");
  return out;
}

const tail = (text) => {
  const lines = String(text ?? "").trim().split("\n").filter(Boolean);
  return lines.length === 0 ? "" : lines.slice(-8).join("\n").slice(-STDERR_TAIL);
};

/** What an agent-browser error text means for the user. */
function classify(errorText) {
  const text = String(errorText ?? "");
  if (/Auto-launch failed|Chrome not found|Failed to launch Chrome|Chrome exited early/.test(text)) {
    if (/Missing X server|\$DISPLAY/.test(text)) {
      return { kind: "runtime", hint: "headless: false needs a display on Linux (an X server, or Xvfb which agent-browser starts itself when installed); run with headless: true" };
    }
    if (/shared library|install --with-deps/.test(text)) return { kind: "runtime", hint: "agent-browser install --with-deps" };
    return { kind: "runtime", hint: "agent-browser install" };
  }
  if (/CDP connection failed|Failed to connect to CDP/.test(text)) {
    return { kind: "runtime", hint: "cdp: start the browser with --remote-debugging-port=<port> first, or omit cdp" };
  }
  if (/Invalid session name/.test(text)) {
    return { kind: "usage", hint: 'session names may only contain letters, digits, "-" and "_"' };
  }
  if (/Unknown command|unknown flag|Unexpected argument|unexpected argument/.test(text)) {
    return { kind: "driver", hint: UPGRADE_HINT };
  }
  if (/^Invalid response: EOF/.test(text)) {
    return { kind: "lost", hint: "the agent-browser daemon closed the connection (intermittent on a loaded machine); repeat the visit from open()" };
  }
  if (/timed out|Resource temporarily unavailable|outcome_unknown/.test(text)) {
    return { kind: "timeout", hint: "raise the page-load timeout (settings.app.loadTimeoutMs, GOLDBERRY_LOAD_TIMEOUT_MS or --load-timeout-ms; default 60000), or load a smaller page" };
  }
  if (/^Evaluation error/.test(text)) return { kind: "script" };
  if (/Failed to read state from/.test(text)) {
    return { kind: "usage", hint: "the storage-state file must exist (cookies.save() writes one)" };
  }
  if (/Failed to save screenshot to/.test(text)) {
    return { kind: "usage", hint: "the directory of the screenshot path must exist" };
  }
  if (/^Navigation failed/.test(text)) return { kind: "navigation" };
  return { kind: "command" };
}

// ---------------------------------------------------------------------------
// Binary
// ---------------------------------------------------------------------------

const isExecutableFile = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Candidate file names of a command on Windows (PATHEXT); elsewhere the command itself. */
function executableNames(command) {
  if (process.platform !== "win32") return [command];
  const exts = (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean);
  return [command, ...exts.map((ext) => (command.toLowerCase().endsWith(ext) ? command : `${command}${ext}`))];
}

/**
 * Absolute path of the agent-browser binary: `binary` (a path, or a command
 * looked up in every PATH entry) when given, else $GOLDBERRY_AGENT_BROWSER,
 * else "agent-browser" on PATH. Relative paths resolve against `cwd`.
 * BrowserEnvError (kind "binary", the install hint) when nothing executable is found.
 */
export function resolveBinary({ binary, cwd } = {}) {
  const wanted = binary || process.env.GOLDBERRY_AGENT_BROWSER || "agent-browser";
  if (wanted.includes(path.sep)) {
    const file = path.resolve(cwd ?? process.cwd(), wanted);
    if (isExecutableFile(file)) return file;
    throw new BrowserEnvError(`agent-browser binary not found or not executable: ${redactText(file)}`, { hint: INSTALL_HINT, kind: "binary" });
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const name of executableNames(wanted)) {
      const file = path.resolve(dir, name);
      if (isExecutableFile(file)) return file;
    }
  }
  throw new BrowserEnvError(`agent-browser not found on PATH (${redactText(wanted)}); set GOLDBERRY_AGENT_BROWSER to its path`, {
    hint: INSTALL_HINT,
    kind: "binary",
  });
}

const parseVersion = (text) => {
  const match = /^agent-browser (\d+)\.(\d+)\.(\d+)/.exec(String(text ?? "").trim());
  return match ? match.slice(1, 4).map(Number) : null;
};
const MIN = parseVersion(`agent-browser ${MIN_VERSION}`);
/** `a < b` for two `[major, minor, patch]` triples. */
function older(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/** `agent-browser --version`: the `[major, minor, patch]` triple, or a BrowserEnvError (kind "driver"). */
export function checkVersion(binary, cwd, env) {
  const result = spawnSync(binary, ["--version"], { cwd, env, encoding: "utf8", shell: false, timeout: SPAWN_TIMEOUT_MS });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.error) {
    const gone = result.error.code === "ENOENT";
    throw new BrowserEnvError(`agent-browser --version could not run (${result.error.message})`, { hint: INSTALL_HINT, kind: gone ? "binary" : "driver" });
  }
  const version = result.status === 0 ? parseVersion(output) : null;
  if (!version) {
    throw new BrowserEnvError(`agent-browser --version answered ${JSON.stringify(output.slice(0, 200))} instead of "agent-browser X.Y.Z"`, { hint: INSTALL_HINT, kind: "driver" });
  }
  if (older(version, MIN)) {
    throw new BrowserEnvError(`agent-browser ${version.join(".")} is too old: goldberry needs ${MIN_VERSION} or newer`, { hint: UPGRADE_HINT, kind: "driver" });
  }
  return version;
}

// ---------------------------------------------------------------------------
// Process
// ---------------------------------------------------------------------------

/**
 * Runs the binary once (no shell) and resolves `{ stdout, stderr, code }`.
 * Rejects with a BrowserEnvError when it cannot start, is killed by the
 * timeout or prints more than MAX_OUTPUT_BYTES. stdout is returned verbatim;
 * stderr is redacted because it ends up in error messages.
 */
function exec(binary, argv, { cwd, env, input, timeoutMs }) {
  const { text, secrets } = redactCommand(argv);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (reason, opts) => finish(reject, new BrowserEnvError(`agent-browser ${text}\n${reason}`, { command: text, reason, ...opts }));
    const timer = setTimeout(() => {
      child?.kill("SIGKILL");
      fail(`timed out after ${timeoutMs}ms and was killed`, { kind: "timeout", hint: "raise timeoutMs, or load a smaller page" });
    }, timeoutMs);
    let child;
    try {
      child = spawn(binary, argv, { cwd, env, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      return fail(`could not start: ${error.message}`, { hint: INSTALL_HINT, kind: "binary" });
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    child.stdout.on("data", (chunk) => {
      outBytes += chunk.length;
      if (outBytes <= MAX_OUTPUT_BYTES) out.push(chunk);
    });
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => fail(`could not start: ${error.message}`, { hint: INSTALL_HINT, kind: "binary" }));
    child.on("close", (code) => {
      const stderr = scrub(Buffer.concat(err).toString("utf8"), secrets);
      if (outBytes > MAX_OUTPUT_BYTES) return fail(`printed more than ${MAX_OUTPUT_BYTES} bytes`, { kind: "command", stderr: tail(stderr) });
      finish(resolve, { stdout: Buffer.concat(out).toString("utf8"), stderr, code });
    });
    child.stdin.on("error", () => {}); // the command failed before reading its script: the exit code reports it
    child.stdin.end(input);
  });
}

// ---------------------------------------------------------------------------
// Snapshot text
// ---------------------------------------------------------------------------

/** `- role "name"` at the start of a node line; names are quoted like JSON strings. */
const NODE_PREFIX = /^(\s*- [a-zA-Z][\w-]*)(?: "(?:[^"\\]|\\.)*")?/;
/** One `[a=1, ref=e3]` group (quoted values may hold brackets). */
const BRACKET_GROUP = / \[(?:[^\]"]|"[^"]*")*\]/g;

/**
 * Removes the `[ref=eN]` annotations of a snapshot (and the whole bracket
 * group when the ref was its only content) so two runs of the same page diff
 * cleanly. Everything else — indentation, roles, names, states such as
 * `[level=1, checked=true]` and `hint="…"` — is kept.
 */
export function stripSnapshotRefs(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => {
      const prefix = NODE_PREFIX.exec(line);
      const head = prefix ? prefix[0] : "";
      return head + line.slice(head.length).replace(BRACKET_GROUP, (group) => {
        const kept = group
          .slice(2, -1)
          .split(", ")
          .filter((part) => !/^ref=/.test(part));
        return kept.length > 0 ? ` [${kept.join(", ")}]` : "";
      });
    })
    .join("\n");
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * launch({ session, cwd, binary?, headless? = true, cdp?, loadTimeoutMs? = 60000, timeoutMs?, env? }) -> client
 *
 * `loadTimeoutMs` is the page-load timeout: every command runs with AGENT_BROWSER_DEFAULT_TIMEOUT=<loadTimeoutMs>
 * (agent-browser's own action limit), and a command is killed after max(timeoutMs ?? 30000, loadTimeoutMs + 10000) ms.
 *
 * One agent-browser daemon per `session` (letters, digits, "-", "_").
 * `binary` wins over $GOLDBERRY_AGENT_BROWSER, then "agent-browser" on PATH.
 * `env` adds variables for the child process (AGENT_BROWSER_* settings).
 * A missing binary is a BrowserEnvError with the install hint; a missing
 * browser runtime surfaces on the first command with the hint `agent-browser install`.
 */
export async function launch(opts = {}) {
  const { session, cwd = process.cwd(), headless = true, cdp, loadTimeoutMs = DEFAULT_LOAD_TIMEOUT_MS } = opts;
  const timeoutMs = Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, loadTimeoutMs + COMMAND_MARGIN_MS);
  const env = { ...process.env, ...opts.env, AGENT_BROWSER_DEFAULT_TIMEOUT: String(loadTimeoutMs) };
  if (!session) throw new BrowserEnvError("launch needs a session name", { kind: "usage", hint: "session: goldberry-<pid>-<n>" });
  const binary = resolveBinary({ binary: opts.binary, cwd });
  checkVersion(binary, cwd, env);

  // The init script must exist for the whole life of the session: one temp dir per client.
  const initDir = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-ab-"));
  const initScript = path.join(initDir, "console.js");
  fs.writeFileSync(initScript, CONSOLE_INIT_SCRIPT);
  const globalFlags = ["--json", "--session", session, "--headed", String(!headless), "--init-script", initScript, ...(cdp ? ["--cdp", cdp] : [])];

  let warm = false;
  const lostOnFirstCommand = (error) => !warm && error instanceof BrowserEnvError && error.kind === "lost";

  /** One agent-browser command. Resolves `data` of the JSON answer; rejects with a classified BrowserEnvError (a lost daemon response is retried once on the first command). */
  const run = async (args, { input, timeoutMs: limit = timeoutMs } = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const data = await command([...globalFlags, ...args], { input, limit });
        warm = true;
        return data;
      } catch (error) {
        if (attempt > 1 || !lostOnFirstCommand(error)) throw error;
      }
    }
  };

  const command = async (argv, { input, limit }) => {
    const { text, secrets } = redactCommand(argv);
    const fail = (errorText, stderr, extra = {}) =>
      new BrowserEnvError([`agent-browser ${text}`, `failed: ${errorText}`, tail(stderr) ? `stderr: ${tail(stderr)}` : ""].filter(Boolean).join("\n"), {
        ...classify(errorText),
        command: text,
        stderr: tail(stderr),
        reason: errorText,
        ...extra,
      });
    const { stdout, stderr, code } = await exec(binary, argv, { cwd, env, input, timeoutMs: limit });
    let reply;
    try {
      reply = JSON.parse(stdout);
    } catch {
      const errText = scrub(stderr, secrets) || `exit ${code ?? "unknown"} without a JSON answer`;
      throw fail(errText, errText, code === 0 ? { kind: "driver", hint: UPGRADE_HINT } : {});
    }
    if (reply?.success !== true) throw fail(scrub(reply?.error ?? JSON.stringify(reply), secrets), scrub(stderr, secrets));
    return reply.data;
  };

  /** `eval` of a script: the page's JSON result (unrepresentable values such as undefined come back as themselves). */
  const inPage = async (js, limit) => {
    const data = await run(["eval", "--stdin"], { input: js, timeoutMs: limit });
    const unserializable = data?.unserializable;
    if (unserializable === undefined) return data?.result;
    if (unserializable === "undefined") return undefined;
    // NaN, Infinity and -Infinity come back by name; BigInt and -0 have no JSON form and stay null
    return { NaN, Infinity, "-Infinity": -Infinity }[unserializable] ?? null;
  };

  /** The failure of an optional step; a lost daemon response is never optional (the browser may be gone). */
  const optional = (error) => {
    if (error instanceof BrowserEnvError && error.kind === "lost") throw error;
    return null;
  };
  const currentUrl = async () => (await run(["get", "url"]).catch(optional))?.url ?? "";

  return {
    session,
    binary,
    timeoutMs,
    loadTimeoutMs,

    /**
     * Navigates and waits for the load event (`waitUntil: "networkidle"` adds a
     * bounded `wait --load networkidle`). -> `{ status, finalUrl, error? }`:
     * `status` is the main document's HTTP status (null when unknown; 404 and
     * 500 are NOT errors), `error` is set when the navigation itself failed or
     * timed out. A missing driver, a missing browser runtime or a lost daemon
     * response (kind "lost": repeat the whole visit) still throws BrowserEnvError.
     */
    async open(url, { timeoutMs: limit = timeoutMs, waitUntil = "load" } = {}) {
      let nav;
      try {
        nav = await run(["open", "--", url], { timeoutMs: limit });
      } catch (error) {
        if (error.kind !== "navigation" && error.kind !== "timeout") throw error;
        return { status: null, error: error.reason, finalUrl: await currentUrl() };
      }
      // networkidle stays bounded at 30 s whatever the load timeout: polling and sockets never go idle
      if (waitUntil === "networkidle") await run(["wait", "--load", "networkidle", "--timeout", String(Math.min(limit, DEFAULT_TIMEOUT_MS))]).catch(optional);
      const status = await inPage(NAV_STATUS_JS, limit).catch(optional);
      return { status: typeof status === "number" && status > 0 ? status : null, finalUrl: (await currentUrl()) || nav?.url || url };
    },

    /** Viewport in CSS pixels; scale 1 keeps screenshot pixels equal to CSS pixels. Kept across navigations. */
    async setViewport(width, height) {
      await run(["set", "viewport", String(width), String(height), "1"]);
    },

    /** Emulates `prefers-color-scheme` ("light" or "dark") for the session; applies to later navigations too. */
    async setColorScheme(theme) {
      await run(["set", "media", theme]);
    },

    /** Runs a JS expression or async IIFE in the page and returns its JSON result. A script error throws BrowserEnvError (kind "script"). */
    eval: (js) => inPage(js),

    /** Same as `eval` with the script read from a file (e.g. axe.min.js). */
    async evalFile(file) {
      const script = path.resolve(cwd, file);
      let source;
      try {
        source = await fs.promises.readFile(script, "utf8");
      } catch (error) {
        throw new BrowserEnvError(`script file "${redactText(script)}" could not be read: ${error.message}`, { kind: "usage", hint: "the script file must exist and be readable" });
      }
      return inPage(source);
    },

    /** PNG at scale 1; `fullPage` captures viewport width x document height. Resolves the absolute path. */
    async screenshot({ path: file, fullPage = false } = {}) {
      const target = path.resolve(cwd, file);
      await run(["screenshot", "--screenshot-format", "png", ...(fullPage ? ["--full"] : []), "--", target]);
      return target;
    },

    /** Accessibility tree, one node per line (`- role "name" [attrs]`), refs stripped so two runs diff cleanly. */
    async snapshot({ interactive = false } = {}) {
      return stripSnapshotRefs((await run(["snapshot", ...(interactive ? ["-i"] : [])]))?.snapshot ?? "").replace(/\n+$/, "");
    },

    /** console.error calls, uncaught exceptions and unhandled rejections of the current document (since the last open). */
    async consoleErrors() {
      const log = await inPage(`globalThis.${CONSOLE_KEY} ?? []`);
      return Array.isArray(log) ? log.map(String) : [];
    },

    /** Waits for document.fonts.ready (10 s at most), then `ms` of quiet time. */
    async settle(ms) {
      await inPage(FONTS_READY_JS);
      await sleep(ms);
    },

    cookies: {
      /** Restores cookies and localStorage from a storage-state file (as `save` writes it). Call before the first `open`. */
      async load(file) {
        await run(["state", "load", "--", path.resolve(cwd, file)]);
      },
      /** Writes the session's cookies and localStorage to a storage-state file (overwrites). */
      async save(file) {
        await run(["state", "save", "--", path.resolve(cwd, file)]);
      },
    },

    /** Runs agent-browser's own axe audit (`a11y --json`) on the current page: { axeVersion, counts, violations, incomplete }. */
    async a11y() {
      return run(["a11y"]);
    },

    /** Closes the session's browser (an attached `cdp` browser keeps running). Never throws. */
    async close() {
      try {
        await exec(binary, [...globalFlags, "close"], { cwd, env, timeoutMs });
      } catch {
        // best effort: the daemon also exits by itself after an idle hour
      }
      fs.rmSync(initDir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// axe-core
// ---------------------------------------------------------------------------

/** Failing nodes kept per rule, and the length of each node's HTML snippet. */
const AXE_NODE_CAP = 25;
const AXE_HTML_CAP = 300;

const trimViolation = (violation) => ({
  id: violation.id,
  impact: violation.impact ?? null,
  help: violation.help ?? "",
  helpUrl: violation.helpUrl ?? "",
  nodeCount: violation.nodeCount ?? violation.nodes?.length ?? 0,
  nodes: (violation.nodes ?? []).slice(0, AXE_NODE_CAP).map((node) => ({
    target: node.target ?? [],
    html: String(node.html ?? "").slice(0, AXE_HTML_CAP),
    failureSummary: node.failureSummary ?? "",
  })),
});

/** Evaluated after axe was injected; trims the result before it crosses the process boundary. */
const AXE_RUN_JS = `(async () => {
  const result = await axe.run(document, {});
  return {
    version: axe.version,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, nodeCount: v.nodes.length, nodes: v.nodes })),
  };
})()`;

/**
 * runAxe(client, axePath?) -> Promise<{ source: "project" | "agent-browser", axeVersion, violations }>
 * audits the current page. With `axePath` (node_modules/axe-core/axe.min.js of
 * the project) it injects that file with `evalFile` and runs `axe.run(document)`;
 * without, it uses agent-browser's own `a11y` command and its vendored axe-core
 * (at most 10 nodes per rule). Violations: { id, impact, help, helpUrl, nodeCount, nodes }.
 */
export async function runAxe(client, axePath = null) {
  if (axePath) {
    await client.evalFile(axePath);
    const { version, violations } = await client.eval(AXE_RUN_JS);
    return { source: "project", axeVersion: version ?? null, violations: violations.map(trimViolation) };
  }
  const data = await client.a11y();
  return { source: "agent-browser", axeVersion: data.axeVersion ?? null, violations: (data.violations ?? []).map(trimViolation) };
}
