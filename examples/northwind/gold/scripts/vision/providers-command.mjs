/**
 * A vision provider implemented as a CLI: the first token of an argv template is the executable
 * (resolved on PATH), the rest are its arguments. The process is spawned without a shell; the
 * template is tokenized with a quote-aware tokenizer before placeholders are substituted, so a
 * prompt containing spaces or quotes stays one argv element.
 */
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { accessSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProviderError, VisionEnvError } from "./types.mjs";

/** Placeholders a command template may use. */
export const PLACEHOLDERS = Object.freeze(["promptFile", "prompt", "images", "model"]);

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_STDOUT = 1 << 20;
const MAX_STDERR = 64 << 10;
const KILL_GRACE_MS = 5000;
const IO_GRACE_MS = 500;
const STDERR_TAIL_CHARS = 600;

/**
 * `Promise.withResolvers()` only exists from Node 22 on; this is it for the Node 20 floor, and
 * the single place the executor form is used.
 */
function withResolvers() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Split a command template into argv tokens: whitespace separates tokens, single and double
 * quotes group a token, a backslash escapes the next character outside single quotes.
 * @param {string} template
 * @returns {string[]}
 */
export function tokenize(template) {
  const tokens = [];
  let current = "";
  let started = false;
  let quote = null;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === "\\" && (template[i + 1] === '"' || template[i + 1] === "\\")) {
        current += template[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\") {
      current += i + 1 < template.length ? template[++i] : ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) tokens.push(current);
  return tokens;
}

/**
 * Tokenize a template, then substitute placeholders inside each token. Values are never
 * re-parsed, so a prompt with spaces or quotes stays one argv element. A token that is exactly
 * `{images}` becomes one argv element per image.
 * @param {string} template
 * @param {{ promptFile: string, prompt: string, images: string[], model: string }} vars
 * @returns {string[]}
 */
export function renderArgv(template, vars) {
  const argv = [];
  for (const token of tokenize(template)) {
    if (token === "{images}") {
      argv.push(...vars.images);
      continue;
    }
    let arg = token;
    for (const key of PLACEHOLDERS) {
      const value = vars[key];
      arg = arg.replaceAll(`{${key}}`, Array.isArray(value) ? value.join(" ") : value);
    }
    argv.push(arg);
  }
  return argv;
}

/**
 * Split a template into its executable and argument tokens, rejecting templates that could not
 * deliver a prompt or that reference an unknown placeholder.
 * @param {string} template
 * @param {string} setting  config path, for the error message
 * @returns {{ executable: string, args: string[] }}
 */
export function parseTemplate(template, setting) {
  const invalid = (why) =>
    new VisionEnvError(`${setting} is invalid (${why}); placeholders: ${PLACEHOLDERS.map((p) => `{${p}}`).join(", ")}`);
  const tokens = tokenize(template);
  if (tokens.length === 0) throw invalid("empty command");
  const known = new Set(PLACEHOLDERS.map((p) => `{${p}}`));
  const used = new Set();
  for (const token of tokens) {
    for (const match of token.matchAll(/\{[A-Za-z][A-Za-z0-9_-]*\}/g)) {
      if (!known.has(match[0])) throw invalid(`unknown placeholder ${match[0]}`);
      used.add(match[0]);
    }
  }
  if (!used.has("{prompt}") && !used.has("{promptFile}")) throw invalid("it must pass {prompt} or {promptFile}");
  return { executable: tokens[0], args: tokens.slice(1) };
}

function isExecutableFile(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the executable to spawn: `GOLDBERRY_VISION_BIN` (test seam) overrides the template's
 * executable. A name containing a path separator is used as is; otherwise it is looked up on PATH.
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function resolveBinary(name, env = process.env) {
  const override = env.GOLDBERRY_VISION_BIN?.trim();
  const target = override || name;
  if (target.includes("/")) {
    const file = path.resolve(target);
    return isExecutableFile(file) ? file : null;
  }
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    // An empty PATH entry means the current directory; never run a binary from there.
    if (!dir) continue;
    const file = path.join(dir, target);
    if (isExecutableFile(file)) return file;
  }
  return null;
}

/** The last part of a stream, trimmed, for error messages. */
const tail = (stream) => {
  const text = stream.trim();
  return text.length > STDERR_TAIL_CHARS ? `…${text.slice(-STDERR_TAIL_CHARS)}` : text;
};

/**
 * The last part of stderr, trimmed, for error messages.
 * @param {string} stderr
 * @returns {string}
 */
export function stderrTail(stderr) {
  return tail(stderr);
}

/**
 * Run the provider binary without a shell and capture its output. On timeout the process gets
 * SIGTERM, then SIGKILL after 5 s. Rejects with a ProviderError on any failure.
 * @param {{ provider: string, bin: string, args: string[], cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv }} opts
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export function runCommand({ provider, bin, args, cwd, timeoutMs, env }) {
  const { promise, resolve, reject } = withResolvers();
  const failure = (kind, message, exitCode = null) =>
    new ProviderError(provider, kind, `vision provider "${provider}" ${message}`, { exitCode, stderrTail: stderrTail(stderr) });
  const child = spawn(bin, args, { cwd, env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let settled = false;
  let exitCode = null;
  let exitSignal = null;
  let killTimer;
  let ioTimer;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
  }, timeoutMs);
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    clearTimeout(killTimer);
    clearTimeout(ioTimer);
    if (timedOut) {
      reject(failure("timeout", `timed out after ${timeoutMs}ms`));
    } else if (exitCode !== 0) {
      const how = exitCode === null ? `was killed by ${exitSignal}` : `exited with code ${exitCode}`;
      // A CLI that reports its errors on stdout (claude --output-format json) still gets its cause into the message.
      const said = stderr.trim() ? stderr : stdout;
      reject(failure("exit", `${how}${said.trim() ? `: ${tail(said)}` : ""}`, exitCode));
    } else {
      resolve({ stdout, stderr });
    }
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (stdout.length + chunk.length <= MAX_STDOUT) stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-MAX_STDERR);
  });
  child.on("error", (err) => {
    settled = true;
    clearTimeout(timer);
    reject(failure("binary-missing", `could not start ${bin}: ${err.message}`));
  });
  child.on("exit", (code, signal) => {
    exitCode = code;
    exitSignal = signal;
    // A helper that inherited our pipes would hold "close" open; give the pipes a short grace.
    ioTimer = setTimeout(finish, IO_GRACE_MS);
  });
  child.on("close", finish);
  return promise;
}

/**
 * Build a provider from its default argv template and the user's override.
 *
 * Placeholders are the same for every provider; what they expand to is not:
 *  - `{promptFile}` and `{images}` get `mention` in front of each path (Pi reads files given as
 *    `@path` arguments; the Claude CLI has no image flag, so it gets `mention: ""`).
 *  - with `imagesInPrompt`, `{prompt}` is the prompt followed by the image paths as text.
 *  - with `parseOutput`, the CLI's stdout is unwrapped first (a JSON envelope around the answer
 *    that also names the model the CLI used).
 *
 * @param {{
 *   name: "pi"|"claude",
 *   model: string,
 *   setting: string,
 *   installHint: string,
 *   command?: string|null,
 *   defaultArgv: string,
 *   mention?: string,
 *   imagesInPrompt?: boolean,
 *   parseOutput?: (stdout: string) => import("./types.mjs").AnalyzeResult,
 * }} spec
 * @returns {import("./types.mjs").VisionProvider & { executable: string, template: string }}
 */
export function createCommandProvider(spec) {
  const template = spec.command?.trim() || spec.defaultArgv;
  const { executable, args } = parseTemplate(template, spec.setting);
  const usesPromptFile = args.some((token) => token.includes("{promptFile}"));
  const mention = spec.mention ?? "";
  return {
    name: spec.name,
    model: spec.model,
    installHint: spec.installHint,
    executable,
    template,
    resolveBinary() {
      return resolveBinary(executable);
    },
    async analyze(req) {
      const bin = resolveBinary(executable);
      if (!bin) {
        const override = process.env.GOLDBERRY_VISION_BIN?.trim();
        const where = override
          ? `not found (GOLDBERRY_VISION_BIN=${override}); unset it or point it at an executable`
          : `not found on PATH; install it with: ${spec.installHint}`;
        throw new ProviderError(spec.name, "binary-missing", `vision provider "${spec.name}": binary "${executable}" ${where}`);
      }
      const dir = usesPromptFile ? await mkdtemp(path.join(tmpdir(), "goldberry-eye-")) : null;
      try {
        const promptFile = dir ? path.join(dir, "prompt.txt") : "";
        if (dir) await writeFile(promptFile, req.prompt, "utf8");
        const images = req.images.map((image) => path.resolve(req.cwd, image));
        const argv = renderArgv(template, {
          promptFile: mention + promptFile,
          prompt: spec.imagesInPrompt ? `${req.prompt}\n\nImages:\n${images.join("\n")}` : req.prompt,
          images: images.map((image) => mention + image),
          model: req.model || spec.model,
        });
        const { stdout, stderr } = await runCommand({
          provider: spec.name,
          bin,
          args: argv.slice(1),
          cwd: req.cwd,
          timeoutMs: req.timeoutMs || DEFAULT_TIMEOUT_MS,
          env: process.env,
        });
        const answer = spec.parseOutput ? spec.parseOutput(stdout) : { text: stdout, model: null };
        if (!answer.text.trim()) {
          throw new ProviderError(
            spec.name,
            "empty-output",
            `vision provider "${spec.name}" printed nothing${stderr.trim() ? ` (stderr: ${stderrTail(stderr)})` : ""}`,
            { stderrTail: stderr },
          );
        }
        return answer;
      } finally {
        // Best effort: a leftover temp dir must never mask the provider's result.
        if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
