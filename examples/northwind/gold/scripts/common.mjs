/**
 * common.mjs — shared primitives for every goldberry script.
 *
 * Zero-dependency Node (>= 20) ESM. The entry pattern of every script:
 *
 *   const { values, unknown } = parseArgs(process.argv.slice(2), SPEC);
 *   if (unknown.length) return fail(`unknown argument: ${unknown[0]}`);
 *   const run = openRun(root, settings, { runId: values.run, base: values.base });
 *   ...
 *   return finish(run, { artifact: "x.json", data, tracker, sources, failOn });
 *
 * and the file ends with `const code = await main(); process.exitCode = code;`.
 *
 * Exit codes: 0 pass, 1 deterministic findings failed (veto), 2 usage/config/
 * environment error, 3 parked (attempt cap reached; a human is required).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2, PARKED: 3 };

export const LEVELS = {
  quick: ["slop", "openapi", "trace", "guard", "fixer"],
  standard: ["slop", "openapi", "trace", "guard", "fixer", "a11y", "tests"],
  full: ["slop", "openapi", "trace", "guard", "fixer", "a11y", "tests", "bombadil"],
};
/** Every finding source a check can produce. */
export const SOURCES = ["slop", "a11y", "openapi", "trace", "guard", "fix", "tests", "bombadil", "phase", "exp"];
/** Report order of the sources: the order a fixer works through the findings. */
export const SOURCE_ORDER = ["guard", "fix", "openapi", "trace", "a11y", "slop", "tests", "bombadil", "phase", "diff", "exp", "eye"];
export const CHECK_IDS = ["slop", "openapi", "trace", "guard", "fixer", "a11y", "tests", "bombadil", "phase"];
/** Execution order of the checks (guard first: a mixed changeset invalidates the run; fixer reads the same changeset). */
export const CHECK_ORDER = ["guard", "fixer", "slop", "openapi", "trace", "a11y", "tests", "bombadil", "phase"];
/** Sources that only flag for a human reviewer (P1): their findings never fail a run, never count as attempts and never deduct. */
export const REVIEW_ONLY_SOURCES = ["eye"];
export const isReviewOnly = (f) => REVIEW_ONLY_SOURCES.includes(f?.source ?? "") || String(f?.rule ?? "").startsWith("eye.");
/** Files goldberry itself writes at run time; never "app code" for the guard check. */
export const RUNTIME_PATHS = ["gold/runs/**", "gold/worktrees/**", "gold/state.json", "gold/loop.json", "gold/auth/**"];

export const DEFAULT_SETTINGS = {
  app: {
    baseUrl: "http://localhost:5173",
    startCommand: null,
    installCommand: null,
    readyPath: "/",
    readyTimeoutMs: 60000,
    loadTimeoutMs: 60000,
    loginPath: null,
    settleMs: 500,
    ready: { text: null, selector: null },
  },
  ports: { candidate: 5173, baseline: 3100 },
  baseline: { ref: "main", worktreeDir: "gold/worktrees" },
  browser: { binary: "agent-browser" },
  capture: {
    viewports: [
      { name: "desktop", width: 1440, height: 900 },
      { name: "tablet", width: 1024, height: 768 },
      { name: "mobile", width: 390, height: 844 },
    ],
    themes: ["light"],
    themeAttribute: null,
    ignore: { apiFields: ["**.createdAt", "**.updatedAt", "**.requestId", "**.traceId"], pagePaths: [] },
    pixelThreshold: 0.1,
    minRegionArea: 16,
    breakpoints: [],
  },
  perf: { lcp: 2500, cls: 0.1, ttfb: 800, fcp: 1800, regressionRatio: 1.25 },
  vision: {
    primary: { provider: "pi", model: "zai/glm-5.4", command: null, timeoutMs: 120000 },
    second: null,
    consensus: "both-flag",
    maxRegions: 20,
  },
  slop: {
    include: ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.html", "**/*.css", "**/*.scss"],
    // linted only when the file renders markup with a React-style createElement(type, props) call
    includeWithElementCalls: ["**/*.ts", "**/*.mts", "**/*.js", "**/*.mjs"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/build/**", "gold/**"],
    tokensFile: null,
    allowEmoji: false,
    extraPlaceholders: [],
    rules: {},
  },
  openapi: { candidate: null, baseline: null },
  tests: { playwrightCommand: "npx playwright test --config gold/playwright.config.ts", unitCommand: null },
  bombadil: { enabled: false, timeLimit: "5m", spec: "gold/properties.ts", args: [] },
  phase: { enabled: false, skillDir: null, baseline: "phase-baseline.json", paths: ["src"] },
  safeHosts: [],
  protected: [
    "gold/tests/**",
    "gold/unit/**",
    "gold/ACCEPTANCE.md",
    "gold/STANDARD.md",
    "gold/DESIGN.md",
    "gold/copy.md",
    "gold/manifest.json",
    "gold/properties.ts",
    "gold/playwright.config.ts",
    "gold/baselines/a11y-known.json",
  ],
  attempts: { max: 2 },
  diff: { worstCase: false },
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

/** A run artifact exists but cannot be read (invalid JSON, wrong shape). */
export class ArtifactError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArtifactError";
  }
}

/** `git` failed for a reason other than "not a repository" (bad ref, no git binary). */
export class GitError extends Error {
  constructor(message) {
    super(message);
    this.name = "GitError";
  }
}

// ---------------------------------------------------------------------------
// Logging (stderr, ANSI unless NO_COLOR)
// ---------------------------------------------------------------------------

const C = {
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  cyan: "\x1b[36m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};
const useColor = () => !process.env.NO_COLOR;
const paint = (code, text) => (useColor() ? `${code}${text}${C.reset}` : text);
const write = (line) => process.stderr.write(`${line}\n`);

// Lines logged before the `run <id> -> <dir>` line wait here so that the run
// line stays the first line of every script (manifest warnings, for instance).
let held = null;

export const log = {
  /** A line exactly as given. */
  raw(line) {
    if (held) held.push(line);
    else write(line);
  },
  info(message) {
    log.raw(message);
  },
  warn(message) {
    log.raw(paint(C.yellow, `warn: ${message}`));
  },
  error(message) {
    log.raw(paint(C.red, `error: ${message}`));
  },
  step(message) {
    log.raw(paint(C.cyan, `▸ ${message}`));
  },
  /** Start holding lines so the run line can be printed first. */
  hold() {
    if (!held) held = [];
  },
  /** Print everything that was held. */
  flush() {
    const pending = held;
    held = null;
    for (const l of pending ?? []) write(l);
  },
  /** Print the run line, then everything that was held. */
  runLine(line) {
    write(line);
    log.flush();
  },
};

export const color = {
  status(status) {
    if (status === "pass") return paint(C.green, status);
    if (status === "fail" || status === "error") return paint(C.red, status);
    if (status === "skipped" || status === "parked") return paint(C.yellow, status);
    return paint(C.dim, status);
  },
  bold: (text) => paint(C.bold, text),
  dim: (text) => paint(C.dim, text),
  red: (text) => paint(C.red, text),
  yellow: (text) => paint(C.yellow, text),
  green: (text) => paint(C.green, text),
};

// The last parseArgs() call: gives `fail()` a correct invocation to show, and
// remembers when parseArgs already printed the error and the usage.
let lastParse = null;
let usageErrorPrinted = false;

/**
 * Prints `error: <message> Example: <correct command>` and returns EXIT.USAGE
 * (`return fail(...)`). Right after parseArgs reported a problem itself the
 * message is already on screen (error line + usage), so only the code is returned.
 */
export function fail(message) {
  if (usageErrorPrinted) usageErrorPrinted = false;
  else write(paint(C.red, `error: ${message}${exampleFor(message)}`));
  log.flush();
  return EXIT.USAGE;
}

/** ` Example: <invocation>` — the example that uses a flag named in the message, else the first one. */
function exampleFor(message) {
  if (!lastParse) return "";
  const text = String(message);
  const hit = lastParse.examples.find((example) => example.includes("--") && text.includes(example.split(" ").find((tok) => tok.startsWith("--"))));
  const example = hit ?? lastParse.examples[0];
  return example ? ` Example: ${example}` : "";
}

/** Left-aligned text table; `rows[0]` is the header row. */
export function renderTable(rows) {
  const widths = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, plainLength(String(cell ?? "")))));
  return rows.map((row) => row.map((cell, i) => pad(String(cell ?? ""), widths[i])).join("  ").trimEnd());
}

/** Prints a table to stderr with a bold header row (`rows[0]`). */
export function printTable(rows) {
  renderTable(rows).forEach((line, r) => log.raw(r === 0 ? color.bold(line) : line));
}

/**
 * usage(name, summary, spec, examples) -> the help text of a script:
 * the one-line summary, the flags table (flag, type, default, meaning — a
 * `-h, --help` row is always present) and at least three example invocations
 * `node gold/scripts/<name>.mjs …`. Missing examples are derived from the flags.
 */
export function usage(name, summary, spec = {}, examples = []) {
  const script = `node gold/scripts/${name}.mjs`;
  const flags = { ...(spec.flags ?? {}) };
  if (!flags.help) flags.help = { type: "bool", short: "h", meaning: "show this help and exit" };
  const lines = [`${color.bold("Usage:")} ${script} [flags]`, ""];
  if (summary) lines.push(...String(summary).split("\n"), "");
  lines.push(color.bold("Flags:"));
  const table = [["flag", "type", "default", "meaning"]];
  for (const [flag, def] of Object.entries(flags)) {
    table.push([def.short ? `-${def.short}, --${flag}` : `    --${flag}`, def.type, def.default === undefined ? "" : JSON.stringify(def.default), def.meaning ?? def.description ?? ""]);
  }
  lines.push(...renderTable(table), "", color.bold("Examples:"));
  for (const example of exampleList(script, spec, examples)) lines.push(`  ${example}`);
  lines.push("", color.bold("Exit codes:"), "  0 pass   1 deterministic findings failed (veto)   2 usage/config/environment error   3 parked (human required)");
  return lines.join("\n");
}

const ANSI = /\x1b\[[0-9;]*m/g;
const plainLength = (text) => text.replace(ANSI, "").length;
function pad(text, width) {
  const gap = width - plainLength(text);
  return gap > 0 ? `${text}${" ".repeat(gap)}` : text;
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

/**
 * parseArgs(argv, spec) with spec = { flags: { name: { type: "string"|"bool"|"int", short?, default? } }, positional? }
 * -> { values, positional, unknown }.
 *
 * Accepts `--name value`, `--name=value`, `-n value`, `-n=value` and combined
 * bool shorts (`-ab`). Problems (unknown flags, a missing or malformed value,
 * extra positionals) are listed in `unknown`; the caller exits 2 on any of them.
 */
export function parseArgs(argv, spec) {
  const flags = { ...(spec?.flags ?? {}) };
  const maxPositional = spec?.positional ?? 0;
  const values = {};
  const shorts = new Map();
  if (!flags.help) flags.help = { type: "bool", short: "h" };
  for (const [name, def] of Object.entries(flags)) {
    if (!["string", "bool", "int"].includes(def.type)) {
      throw new TypeError(`parseArgs: flag --${name} has unsupported type ${JSON.stringify(def.type)}`);
    }
    values[name] = def.default ?? (def.type === "bool" ? false : undefined);
    if (def.short !== undefined) shorts.set(def.short, { name, def });
  }
  const positional = [];
  const unknown = [];
  const looksLikeValue = (tok) => tok !== undefined && (!tok.startsWith("-") || /^-\d+$/.test(tok));
  lastParse = null;
  usageErrorPrinted = false;

  const store = (name, def, raw, token) => {
    if (def.type === "bool") {
      if (raw === "true") values[name] = true;
      else if (raw === "false") values[name] = false;
      else unknown.push(`${token} expects true or false (got "${raw}")`);
      return;
    }
    if (def.type === "int" && !/^[+-]?\d+$/.test(raw)) {
      unknown.push(`${token} expects an integer (got "${raw}")`);
      return;
    }
    values[name] = def.type === "int" ? Number(raw) : raw;
  };

  let i = 0;
  let positionalOnly = false;
  while (i < argv.length) {
    const tok = argv[i];
    if (positionalOnly) {
      collectPositional(tok);
      i += 1;
      continue;
    }
    if (tok === "--") {
      positionalOnly = true;
      i += 1;
      continue;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const name = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
      const def = flags[name];
      if (!def) {
        unknown.push(tok);
        i += 1;
        if (eq === -1 && looksLikeValue(argv[i]) && !flags[argv[i]]) i += 1;
        continue;
      }
      if (def.type === "bool") {
        store(name, def, eq === -1 ? "true" : tok.slice(eq + 1), `--${name}`);
        i += 1;
        continue;
      }
      if (eq !== -1) store(name, def, tok.slice(eq + 1), `--${name}`);
      else if (looksLikeValue(argv[i + 1])) {
        store(name, def, argv[i + 1], `--${name}`);
        i += 1;
      } else unknown.push(`--${name} needs a value`);
      i += 1;
      continue;
    }
    if (tok.startsWith("-") && tok.length > 1) {
      let rest = tok.slice(1);
      let matched = false;
      while (rest) {
        const hit = shorts.get(rest[0]);
        if (!hit) break;
        matched = true;
        rest = rest.slice(1);
        const token = `-${hit.def.short}`;
        if (hit.def.type === "bool") {
          if (!rest || rest.startsWith("=")) {
            store(hit.name, hit.def, rest ? rest.slice(1) || "true" : "true", token);
            rest = "";
          } else values[hit.name] = true;
          continue;
        }
        const raw = rest.startsWith("=") ? rest.slice(1) : rest || argv[i + 1];
        if (!rest) i += 1;
        store(hit.name, hit.def, raw, token);
        rest = "";
      }
      if (matched) {
        i += 1;
        continue;
      }
    }
    collectPositional(tok);
    i += 1;
  }

  function collectPositional(tok) {
    if (positional.length < maxPositional) positional.push(tok);
    else unknown.push(`unexpected argument "${tok}"`);
  }
  const scriptName = path.basename(process.argv[1] ?? "script.mjs").replace(/\.mjs$/, "");
  lastParse = { examples: exampleList(`node gold/scripts/${spec.name ?? scriptName}.mjs`, spec, spec.examples) };
  if (values.help === true) {
    process.stdout.write(`${usage(spec.name ?? scriptName, spec.summary, spec, spec.examples)}\n`);
    return { values, positional, unknown: [], help: true };
  }
  if (unknown.length > 0) {
    const first = unknown[0];
    usageErrorPrinted = true;
    write(paint(C.red, `error: ${/^--?[\w-]+$/.test(first) ? `unknown flag ${first}` : first}${exampleFor(first)}`));
    write(usage(spec.name ?? scriptName, spec.summary, spec, spec.examples));
    log.flush();
  }
  return { values, positional, unknown, help: false };
}

/** Example invocations (`node gold/scripts/<name>.mjs …`), at least three: missing ones are derived from the flags. */
function exampleList(script, spec, examples = []) {
  const list = (examples ?? []).map((example) => (String(example).startsWith("node ") ? String(example) : `${script} ${example}`.trim()));
  for (const [flag, def] of Object.entries(spec.flags ?? {})) {
    if (list.length >= 3) break;
    list.push(def.type === "bool" ? `${script} --${flag}` : `${script} --${flag} <${def.type === "int" ? "n" : flag}>`);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

const MANIFEST_KEYS = ["version", "settings", "roles", "pages", "endpoints", "experiments"];
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const show = (v) => JSON.stringify(v) ?? String(v);

/** `<root>/gold/manifest.json` unless GOLDBERRY_MANIFEST points elsewhere. */
export function manifestPath(root) {
  return path.resolve(root, process.env.GOLDBERRY_MANIFEST || "gold/manifest.json");
}

/**
 * loadManifest(root) -> { settings, roles, pages, endpoints, experiments, path, warnings }.
 * `settings` is DEFAULT_SETTINGS deep-merged with the file (objects merge, arrays
 * and scalars replace, default key order first). Unknown keys are warned about;
 * invalid values throw ConfigError (exit 2).
 */
export function loadManifest(root) {
  log.hold();
  const file = manifestPath(root);
  const shownToRoot = path.relative(root, file);
  const shown = shownToRoot && !shownToRoot.startsWith("..") ? shownToRoot : file;
  if (!fs.existsSync(file)) {
    throw new ConfigError(`manifest not found: ${shown} — copy the goldberry gold/ templates into the project first (or set GOLDBERRY_MANIFEST)`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new ConfigError(`manifest is not valid JSON: ${shown}: ${err.message}`);
  }
  if (!isPlainObject(raw)) throw new ConfigError(`manifest must be a JSON object: ${shown}`);
  if (raw.version !== undefined && raw.version !== 1) {
    throw new ConfigError(`manifest version ${show(raw.version)} is not supported (expected 1): ${shown}`);
  }
  const warnings = [];
  for (const key of Object.keys(raw)) {
    if (!MANIFEST_KEYS.includes(key)) warnings.push(`unknown manifest key "${key}" in ${shown}`);
  }
  const settings = deepMerge(DEFAULT_SETTINGS, raw.settings ?? {}, ["settings"], warnings, shown);
  validateSettings(settings, shown);

  const list = (key, check) => {
    const items = raw[key] ?? [];
    if (!Array.isArray(items)) throw new ConfigError(`manifest ${key} must be an array (got ${show(items)}) in ${shown}`);
    items.forEach((item, n) => {
      if (!isPlainObject(item)) throw new ConfigError(`manifest ${key}[${n}] must be an object in ${shown}`);
      check(item, `${key}[${n}]`, shown);
    });
    return items;
  };
  const need = (item, field, where) => {
    if (item[field] === undefined || item[field] === null || item[field] === "") {
      throw new ConfigError(`manifest ${where}.${field} is required in ${shown}`);
    }
  };
  const roles = list("roles", (item, where) => {
    need(item, "id", where);
    if (item.storageState !== undefined && typeof item.storageState !== "string") {
      throw new ConfigError(`manifest ${where}.storageState must be a string in ${shown}`);
    }
  });
  const pages = list("pages", (item, where) => {
    need(item, "id", where);
    need(item, "path", where);
    if (item.frozen !== undefined && typeof item.frozen !== "boolean") {
      throw new ConfigError(`manifest ${where}.frozen must be true or false in ${shown}`);
    }
    // mask: live regions diff ignores (a clock, a counter): CSS selectors or { x, y, width, height } in page pixels
    if (item.mask !== undefined) {
      if (!Array.isArray(item.mask)) throw new ConfigError(`manifest ${where}.mask must be an array of CSS selectors or { x, y, width, height } regions in ${shown}`);
      item.mask.forEach((entry, n) => {
        const region = isPlainObject(entry) && ["x", "y", "width", "height"].every((k) => Number.isFinite(entry[k]) && entry[k] >= 0) && entry.width > 0 && entry.height > 0;
        if (!(typeof entry === "string" && entry.trim()) && !region) throw new ConfigError(`manifest ${where}.mask[${n}] must be a CSS selector or { x, y, width, height } (got ${show(entry)}) in ${shown}`);
      });
    }
  });
  const endpoints = list("endpoints", (item, where) => {
    need(item, "id", where);
    need(item, "method", where);
    need(item, "path", where);
    if (!/^[A-Z]+$/.test(item.method)) throw new ConfigError(`manifest ${where}.method must be an upper-case HTTP method in ${shown}`);
  });
  const experiments = list("experiments", (item, where) => {
    need(item, "flag", where);
    need(item, "param", where);
    if (!Array.isArray(item.variants) || item.variants.length === 0 || item.variants.some((v) => typeof v !== "string" || !v)) {
      throw new ConfigError(`manifest ${where}.variants must be a non-empty array of strings in ${shown}`);
    }
  });
  for (const warning of warnings) log.warn(warning);
  return { settings, roles, pages, endpoints, experiments, path: file, warnings };
}

function deepMerge(base, extra, trail, warnings, file) {
  const out = {};
  if (!isPlainObject(extra)) return extra;
  for (const key of Object.keys(base)) {
    const bv = base[key];
    const ev = extra[key];
    if (isPlainObject(bv) && Object.keys(bv).length > 0) {
      out[key] = ev === undefined ? bv : deepMerge(bv, ev, [...trail, key], warnings, file);
    } else if (isPlainObject(bv)) {
      // An empty default (`slop.rules: {}`) is a free-form map: any keys are fine.
      out[key] = isPlainObject(ev) ? { ...ev } : {};
    } else out[key] = ev === undefined ? bv : ev;
  }
  for (const key of Object.keys(extra)) {
    if (!(key in base)) {
      out[key] = extra[key];
      warnings.push(`unknown setting "${[...trail, key].join(".")}" in ${file}`);
    }
  }
  return out;
}

/** String settings that may also be null (the check they configure is then skipped). */
const NULLABLE_STRINGS = new Set([
  ".app.startCommand",
  ".app.installCommand",
  ".app.loginPath",
  ".app.ready.text",
  ".app.ready.selector",
  ".capture.themeAttribute",
  ".vision.primary.command",
  ".openapi.candidate",
  ".openapi.baseline",
  ".tests.playwrightCommand",
  ".tests.unitCommand",
  ".phase.skillDir",
]);

function validateSettings(settings, file) {
  const bad = (where, expectation, got) => new ConfigError(`manifest settings${where.startsWith(".") ? "" : "."}${where} must be ${expectation} (got ${show(got)}) in ${file}`);
  const walk = (value, def, where) => {
    if (def === null || (value === null && NULLABLE_STRINGS.has(where))) return; // free slot
    if (Array.isArray(def)) {
      if (!Array.isArray(value)) throw bad(where, "an array", value);
      if (def[0] === undefined) return; // an empty default is a free-form list (capture.breakpoints is checked below)
      const sample = def[0];
      if (sample === undefined) {
        value.forEach((v, n) => {
          if (typeof v !== "string") throw bad(`${where}[${n}]`, "a string", v);
        });
      } else if (isPlainObject(sample)) {
        value.forEach((v, n) => {
          if (!isPlainObject(v)) throw bad(`${where}[${n}]`, "an object", v);
          for (const k of Object.keys(v)) if (!(k in sample)) log.warn(`unknown setting "${where}[${n}].${k}" in ${file}`);
          walk(v, sample, `${where}[${n}]`);
        });
      } else value.forEach((v, n) => walk(v, sample, `${where}[${n}]`));
      return;
    }
    if (isPlainObject(def)) {
      if (!isPlainObject(value)) throw bad(where, "an object", value);
      if (Object.keys(def).length === 0) return;
      for (const key of Object.keys(def)) walk(value[key], def[key], `${where}.${key}`);
      return;
    }
    if (typeof value !== typeof def || (typeof def === "number" && !Number.isFinite(value))) {
      throw bad(where, `a ${typeof def}`, value);
    }
  };
  walk(settings, DEFAULT_SETTINGS, "");
  const s = settings;
  if (!Number.isInteger(s.attempts.max) || s.attempts.max < 0) throw bad("attempts.max", "an integer >= 0", s.attempts.max);
  if (!Number.isInteger(s.app.loadTimeoutMs) || s.app.loadTimeoutMs <= 0) throw bad("app.loadTimeoutMs", "a positive integer (milliseconds)", s.app.loadTimeoutMs);
  for (const v of s.capture.viewports) {
    if (!Number.isInteger(v.width) || v.width <= 0) throw bad("capture.viewports.width", "a positive integer", v.width);
    if (!Number.isInteger(v.height) || v.height <= 0) throw bad("capture.viewports.height", "a positive integer", v.height);
  }
  if (!["both-flag", "any-flag"].includes(s.vision.consensus)) {
    throw bad("vision.consensus", '"both-flag" or "any-flag"', s.vision.consensus);
  }
  if (!["pi", "claude"].includes(s.vision.primary.provider)) {
    throw bad("vision.primary.provider", '"pi" or "claude"', s.vision.primary.provider);
  }
  if (!Number.isInteger(s.vision.maxRegions) || s.vision.maxRegions < 1) {
    throw bad("vision.maxRegions", "a positive integer", s.vision.maxRegions);
  }
  if (s.slop.tokensFile !== null && typeof s.slop.tokensFile !== "string") throw bad("slop.tokensFile", "a path or null", s.slop.tokensFile);
  if (s.slop.allowEmoji !== true && s.slop.allowEmoji !== false) throw bad("slop.allowEmoji", "true or false", s.slop.allowEmoji);
  if (s.phase.skillDir !== null && typeof s.phase.skillDir !== "string") throw bad("phase.skillDir", "a path or null", s.phase.skillDir);
  if (typeof s.phase.baseline !== "string" || !s.phase.baseline) throw bad("phase.baseline", "a file name", s.phase.baseline);
  if (s.bombadil.enabled !== true && s.bombadil.enabled !== false) throw bad("bombadil.enabled", "true or false", s.bombadil.enabled);
  if (!/^\d+\s*(?:s|m|h|d)$/.test(s.bombadil.timeLimit)) throw bad("bombadil.timeLimit", 'a duration like "5m"', s.bombadil.timeLimit);
  if (typeof s.bombadil.spec !== "string" || !s.bombadil.spec) throw bad("bombadil.spec", "a file name", s.bombadil.spec);
  if (!s.capture.breakpoints.every((n) => Number.isInteger(n) && n > 0)) throw bad("capture.breakpoints", "an array of positive integers", s.capture.breakpoints);
  for (const key of ["text", "selector"]) {
    const value = s.app.ready[key];
    if (value !== null && typeof value !== "string") throw bad(`app.ready.${key}`, "a string or null", value);
  }
  for (const [rule, value] of Object.entries(s.slop.rules)) parseRuleOverride(rule, value, file);
}

/**
 * The page-load timeout of the browser scripts (diff capture, a11y): `--load-timeout-ms` (flag) wins over
 * $GOLDBERRY_LOAD_TIMEOUT_MS, which wins over settings.app.loadTimeoutMs (default 60000). -> { ms, from }.
 * ab.mjs hands it to agent-browser as AGENT_BROWSER_DEFAULT_TIMEOUT (its own action limit, 25 s by default).
 */
export function resolveLoadTimeout(settings, flagValue, env = process.env) {
  const parse = (value, where) => {
    const ms = Number(value);
    if (!/^\d+$/.test(String(value).trim()) || !Number.isInteger(ms) || ms <= 0) throw new ConfigError(`${where} must be a whole number of milliseconds above 0 (got ${show(value)})`);
    return ms;
  };
  if (flagValue !== undefined) return { ms: parse(flagValue, "--load-timeout-ms"), from: "--load-timeout-ms" };
  if (env.GOLDBERRY_LOAD_TIMEOUT_MS !== undefined && env.GOLDBERRY_LOAD_TIMEOUT_MS !== "") return { ms: parse(env.GOLDBERRY_LOAD_TIMEOUT_MS, "GOLDBERRY_LOAD_TIMEOUT_MS"), from: "GOLDBERRY_LOAD_TIMEOUT_MS" };
  const ms = settings.app.loadTimeoutMs;
  return { ms, from: ms === DEFAULT_SETTINGS.app.loadTimeoutMs ? "default" : "settings.app.loadTimeoutMs" };
}

/**
 * A `settings.slop.rules` entry in its object form, from either form:
 *   "slop.glow": "off"                                      (no reason recorded)
 *   "slop.glow": { "severity": "off", "reason": "<why>", "by": "<name>", "review": "2027-06" }
 * -> { severity, reason, by, review } (strings or null). ConfigError when the value fits neither.
 */
export function parseRuleOverride(rule, value, file = "gold/manifest.json") {
  const badValue = (expectation) => new ConfigError(`manifest settings.slop.rules.${rule} must be ${expectation} (got ${show(value)}) in ${file}`);
  if (typeof value === "string") {
    if (!["off", "warn", "error"].includes(value)) throw badValue('"off", "warn" or "error"');
    return { severity: value, reason: null, by: null, review: null };
  }
  if (!isPlainObject(value)) throw badValue('"off", "warn", "error" or an object { severity, reason, by, review }');
  for (const key of Object.keys(value)) if (!["severity", "reason", "by", "review"].includes(key)) log.warn(`unknown setting "slop.rules.${rule}.${key}" in ${file}`);
  if (!["off", "warn", "error"].includes(value.severity)) throw badValue('an object whose severity is "off", "warn" or "error"');
  if (value.reason !== undefined && (typeof value.reason !== "string" || !value.reason.trim())) throw badValue("an object whose reason is a non-empty string");
  for (const key of ["by", "review"]) {
    if (value[key] !== undefined && typeof value[key] !== "string") throw badValue(`an object whose ${key} is a string`);
  }
  return { severity: value.severity, reason: value.reason ?? null, by: value.by ?? null, review: value.review ?? null };
}

// ---------------------------------------------------------------------------
// Run directories
// ---------------------------------------------------------------------------

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RUN_TTL_MS = 24 * 60 * 60 * 1000;

const displayPath = (p) => {
  const rel = path.relative(process.cwd(), p);
  return rel && !rel.startsWith("..") ? rel : p;
};
const toPosix = (p) => p.split(path.sep).join("/");

/**
 * True inside a frame: frame.mjs sets GOLDBERRY_FRAME=`<n>/<maxFrames>` for every stage it
 * spawns and prints the run line once itself, so stages and their children stay quiet.
 */
export const inFrame = () => Boolean(process.env.GOLDBERRY_FRAME);

/** `YYYYMMDD-HHMMSS-xxxx` in UTC. */
export function newRunId(date = new Date()) {
  const stamp = date.toISOString().slice(0, 19).replace(/[-:T]/g, "");
  return `${stamp.slice(0, 8)}-${stamp.slice(8)}-${crypto.randomBytes(2).toString("hex")}`;
}

/**
 * The newest run dir whose pipeline.json is still "open" and younger than 24 h, or null: the run
 * a script resumes when nobody named one. Scripts that must never create a run (eye, a report
 * dry run) ask this before openRun, which would create one instead.
 */
export function newestOpenRunId(runsDir) {
  if (!fs.existsSync(runsDir)) return null;
  const now = Date.now();
  let best = null;
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runsDir, entry.name);
    let pipeline;
    try {
      pipeline = JSON.parse(fs.readFileSync(path.join(dir, "pipeline.json"), "utf8"));
    } catch {
      continue; // no (or unreadable) pipeline.json: not a run we can resume
    }
    if (pipeline?.status !== "open") continue;
    const age = now - fs.statSync(dir).mtimeMs;
    if (age >= RUN_TTL_MS) continue;
    if (!best || fs.statSync(dir).mtimeMs > best.mtime) best = { id: entry.name, mtime: fs.statSync(dir).mtimeMs };
  }
  return best ? best.id : null;
}

/**
 * openRun(root, settings, { runId?, base? }) -> { runId, runDir, root, goldDir, settings, base, isNew, pipelineFile }.
 * Resolution: runId, else GOLDBERRY_RUN_ID, else the newest run dir whose
 * pipeline.json is still "open" and younger than 24 h, else a new run.
 * Prints `run <runId> -> <runDir>` (the first line of every script) unless GOLDBERRY_FRAME is set.
 */
export function openRun(root, settings, { runId, base } = {}) {
  const runsDir = path.join(root, "gold", "runs");
  const requested = runId || process.env.GOLDBERRY_RUN_ID || null;
  let runId_;
  let isNew = false;
  if (requested) {
    if (!RUN_ID.test(requested)) {
      throw new ConfigError(`invalid run id "${requested}" (letters, digits, ".", "_" and "-" only)`);
    }
    runId_ = requested;
  } else {
    runId_ = newestOpenRunId(runsDir);
    if (!runId_) {
      fs.mkdirSync(runsDir, { recursive: true });
      do runId_ = newRunId();
      while (fs.existsSync(path.join(runsDir, runId_)));
      isNew = true;
    }
  }
  const runDir = path.join(runsDir, runId_);
  const pipelineFile = path.join(runDir, "pipeline.json");
  const existed = fs.existsSync(pipelineFile);
  if (isNew || !existed) {
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      pipelineFile,
      `${JSON.stringify(
        {
          runId: runId_,
          createdAt: new Date().toISOString(),
          cwd: root,
          headSha: git.headSha(root),
          base: base ?? null,
          status: "open",
        },
        null,
        2,
      )}\n`,
    );
  }
  const run = { runId: runId_, runDir, root, goldDir: "gold", settings, base: base ?? null, isNew: isNew || !existed, pipelineFile };
  if (inFrame()) log.flush();
  else log.runLine(`run ${runId_} -> ${displayPath(runDir)}`);
  return run;
}

/**
 * Writes `data` into `<runDir>/<name>` (dirs are created; *.json pretty-printed) and returns the path.
 * A re-run overwrites the artifact and says `already <done>, redoing` (not inside a frame).
 */
export function writeArtifact(run, name, data, { done = `wrote ${name}` } = {}) {
  const file = path.join(run.runDir, ...toPosix(name).split("/"));
  if (done && !inFrame() && fs.existsSync(file)) log.info(`already ${done}, redoing`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (Buffer.isBuffer(data)) fs.writeFileSync(file, data);
  else if (name.endsWith(".json")) fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  else fs.writeFileSync(file, String(data));
  return file;
}

/** Parsed JSON (or text) of `<runDir>/<name>`; undefined when the artifact does not exist. */
export function readArtifact(run, name) {
  const file = path.join(run.runDir, ...toPosix(name).split("/"));
  if (!fs.existsSync(file)) return undefined;
  const text = fs.readFileSync(file, "utf8");
  if (!name.endsWith(".json")) return text;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ArtifactError(`${name} in ${displayPath(run.runDir)} is not valid JSON: ${err.message}`);
  }
}

/** Marks the run closed in pipeline.json (report does this last). */
export function closeRun(run) {
  const file = run.pipelineFile ?? path.join(run.runDir, "pipeline.json");
  let pipeline = {};
  if (fs.existsSync(file)) {
    try {
      pipeline = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw new ArtifactError(`pipeline.json in ${displayPath(run.runDir)} is not valid JSON: ${err.message}`);
    }
  }
  writeArtifact(run, "pipeline.json", { ...pipeline, runId: run.runId, status: "closed", closedAt: new Date().toISOString() }, { done: "closed the run" });
}

// ---------------------------------------------------------------------------
// Findings, attempts, Karat
// ---------------------------------------------------------------------------

export const severityRank = { info: 0, warn: 1, error: 2 };

const sha1 = (text) => crypto.createHash("sha1").update(text).digest("hex");
const normalizeMessage = (message) => String(message).replace(/[0-9]/g, "").replace(/\s+/g, " ").trim();

/** Stable identity of a finding: sha1 of `rule|location|message` (message digits stripped, whitespace collapsed). */
export function fingerprint(rule, location, message) {
  return sha1(`${rule}|${location}|${normalizeMessage(message)}`);
}

/**
 * finding(rule, location, message, { source, severity, file, line, page, endpoint, snippet, fix, isNew })
 * -> { id, source, rule, severity, file?, line?, page?, endpoint?, message, snippet?, isNew, fingerprint, attempts, status, fix? }.
 * `location` keys the fingerprint; `file`/`line` are derived from `path:line` locations.
 */
export function finding(rule, location, message, opts = {}) {
  const fp = fingerprint(rule, location, message);
  const source = opts.source ?? String(rule).split(".")[0];
  const out = {
    id: `${rule}:${fp.slice(0, 6)}`,
    source,
    rule,
    severity: opts.severity ?? "error",
  };
  const located = /^(.*):(\d+)$/.exec(location);
  const file = opts.file ?? (located ? located[1] : undefined);
  const line = opts.line ?? (located ? Number(located[2]) : undefined);
  if (file !== undefined) out.file = file;
  if (line !== undefined) out.line = line;
  for (const key of ["page", "endpoint", "snippet"]) if (opts[key] !== undefined) out[key] = opts[key];
  out.message = message;
  out.isNew = opts.isNew ?? true;
  out.fingerprint = fp;
  out.attempts = 0;
  out.status = "open";
  if (opts.fix) out.fix = opts.fix;
  return out;
}

/** True when at least one new finding (review-only sources excluded) is at or above the `failOn` severity. */
export function failingAt(findings, failOn = "error") {
  const floor = severityRank[failOn] ?? severityRank.error;
  return findings.some((f) => !isReviewOnly(f) && f.isNew !== false && (severityRank[f.severity] ?? 0) >= floor);
}

/** Human-readable place of a finding: `file:line`, page, endpoint or `—`. */
export function findingPlace(f) {
  if (f.file) return f.line ? `${f.file}:${f.line}` : f.file;
  if (f.page) return f.page;
  if (f.endpoint) return f.endpoint;
  return "—";
}

/**
 * AttemptTracker — the stop-loss counter in gold/state.json (P4).
 *   { attempts: { <fingerprint>: { source, count, firstSeen, lastSeen, status: "open"|"parked" } } }
 * update(failures, sources): every failure present -> count++ (created on first sight);
 * entries of the given sources that are absent -> deleted (resolved); count > max -> parked.
 * `parked` is the array of parked entries.
 */
export class AttemptTracker {
  constructor(file, max = 2, state = { attempts: {} }) {
    this.file = file;
    this.max = max;
    this.state = state;
  }

  /** Reads the state file (an empty tracker when it does not exist); throws ArtifactError when it is corrupt. */
  static load(file, max = 2) {
    if (!fs.existsSync(file)) return new AttemptTracker(file, max);
    let state;
    try {
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw new ArtifactError(`state file is not valid JSON: ${file}: ${err.message}`);
    }
    if (!isPlainObject(state) || !isPlainObject(state.attempts ?? {})) {
      throw new ArtifactError(`state file must be { attempts: { ... } }: ${file}`);
    }
    const attempts = {};
    for (const [fp, entry] of Object.entries(state.attempts ?? {})) {
      if (!isPlainObject(entry) || !Number.isInteger(entry.count)) {
        throw new ArtifactError(`state file entry ${fp} must be { source, count, firstSeen, lastSeen, status }: ${file}`);
      }
      attempts[fp] = { ...entry };
    }
    return new AttemptTracker(file, max, { attempts });
  }

  entry(fp) {
    return this.state.attempts[fp] ?? null;
  }

  get parked() {
    return Object.entries(this.state.attempts)
      .filter(([, entry]) => entry.status === "parked")
      .map(([fingerprint, entry]) => ({ fingerprint, ...entry }));
  }

  update(failures, sources = [], { persist = true } = {}) {
    const now = new Date().toISOString();
    const scope = new Set(sources);
    const present = new Set();
    for (const f of failures) {
      if (present.has(f.fingerprint)) continue;
      present.add(f.fingerprint);
      const entry = this.state.attempts[f.fingerprint];
      if (entry) {
        entry.count += 1;
        entry.lastSeen = now;
      } else {
        this.state.attempts[f.fingerprint] = { source: f.source, count: 1, firstSeen: now, lastSeen: now, status: "open" };
      }
    }
    for (const [fp, entry] of Object.entries(this.state.attempts)) {
      if (scope.has(entry.source) && !present.has(fp)) delete this.state.attempts[fp];
    }
    for (const entry of Object.values(this.state.attempts)) {
      if (entry.count > this.max) entry.status = "parked";
    }
    if (persist) this.save();
    return this;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify({ attempts: this.state.attempts }, null, 2)}\n`);
  }

  /** Clears every attempt (the human decision behind `--reset-attempts` / `--reset`). */
  reset({ persist = true } = {}) {
    this.state = { attempts: {} };
    if (persist) this.save();
  }
}

const TEST_FAILURE_RULES = new Set(["tests.playwright-failed", "tests.unit-failed", "tests.config-missing"]);
const PIXEL_CHANGE_RULES = new Set([
  "diff.page.frozen-changed",
  "diff.page.pixel-changed",
  "diff.page.visual-changed",
  "diff.page.pixel-diff",
  "diff.page.changed",
  "diff.page.regressed",
]);

/**
 * Karat score: start at 24, deduct, floor 0. Eye and perf never deduct.
 *   new slop errors 1 each (max 6)           a11y serious/critical 1 each (max 6)
 *   openapi breaking 2 each (max 8)          tests failing 4 (once)
 *   guard 6 (once)                           frozen-page pixel change or diff.page.broken 1 each (max 6)
 *   fix.* errors 1 each (max 4)
 *   exp.parity-failed 1 each (max 4)         new critical phase findings 1 each (max 4)
 *   parked findings 2 each (max 6)
 * Options override the derived booleans / frozen pages: { testsFailed, guardFailed, frozenPages }.
 */
export function karatBreakdown(findings = [], opts = {}) {
  const live = (f) => f.isNew !== false && !isReviewOnly(f);
  const count = (pred) => findings.filter((f) => live(f) && pred(f)).length;
  const rule = (f) => String(f.rule ?? "");
  const frozenPages = opts.frozenPages ?? null;
  const testsFailed = opts.testsFailed ?? findings.some((f) => TEST_FAILURE_RULES.has(rule(f)));
  const guardFailed = opts.guardFailed ?? findings.some((f) => rule(f).startsWith("guard."));
  const rows = [
    { item: "new slop errors", each: 1, cap: 6, n: count((f) => f.source === "slop" && f.severity === "error") },
    {
      item: "a11y serious/critical",
      each: 1,
      cap: 6,
      n: count((f) => f.source === "a11y" && (f.severity === "error" || f.impact === "serious" || f.impact === "critical")),
    },
    { item: "openapi breaking", each: 2, cap: 8, n: count((f) => rule(f).startsWith("openapi.") && f.severity === "error") },
    { item: "tests failing", each: 4, cap: 4, n: testsFailed ? 1 : 0 },
    { item: "guard", each: 6, cap: 6, n: guardFailed ? 1 : 0 },
    { item: "fixer shortcuts", each: 1, cap: 4, n: count((f) => rule(f).startsWith("fix.") && f.severity === "error") },
    {
      item: "frozen-page pixel change / broken page",
      each: 1,
      cap: 6,
      n: count((f) => {
        if (rule(f) === "diff.page.broken") return true;
        if (!PIXEL_CHANGE_RULES.has(rule(f))) return false;
        return f.frozen === true || (frozenPages ? frozenPages.includes(f.page) : f.severity === "error");
      }),
    },
    { item: "exp.parity-failed", each: 1, cap: 4, n: count((f) => rule(f) === "exp.parity-failed") },
    { item: "new critical phase findings", each: 1, cap: 4, n: count((f) => f.source === "phase" && f.severity === "error") },
    { item: "parked findings", each: 2, cap: 6, n: findings.filter((f) => f.status === "parked" && !isReviewOnly(f)).length },
  ];
  const deductions = rows.map(({ item, each, cap, n }) => ({ item, count: n, points: Math.min(n * each, cap) }));
  const deducted = deductions.reduce((sum, d) => sum + d.points, 0);
  return { karat: Math.max(0, 24 - deducted), deducted, deductions };
}

/** The Karat score (0..24) of the findings; see karatBreakdown for the itemisation. */
export function karat(findings, opts = {}) {
  return karatBreakdown(findings, opts).karat;
}

export const formatKarat = (k) => `${k}K`;

// ---------------------------------------------------------------------------
// finish()
// ---------------------------------------------------------------------------

/**
 * finish(run, { exitCode, artifact, data, tracker, sources, failOn, resetFlag, done, dryRun, score })
 *   1. counts the failing findings in the tracker and stamps attempts/status on every finding,
 *      then (when `score` is given, e.g. `(f) => karatBreakdown(f, { frozenPages })`) sets data.karat/karatBreakdown,
 *   2. writes the artifact (`data.parked` = the parked findings, `data.exitCode`),
 *   3. prints the summary table (data.checks) and the findings grouped by severity,
 *   4. returns the exit code: parked (3) > the given exitCode / failing findings (1) > ok (0).
 * Attempts are not persisted when exitCode is EXIT.USAGE (an environment error is not the code)
 * or in a dry run, which always returns 0.
 */
export function finish(run, { exitCode = EXIT.OK, artifact, data = {}, tracker, sources = [], failOn = "error", resetFlag = "--reset-attempts", done, dryRun = false, score } = {}) {
  const findings = (data.findings ??= []);
  const floor = severityRank[failOn] ?? severityRank.error;
  const blocking = findings.filter((f) => !isReviewOnly(f));
  if (tracker) {
    tracker.update(
      blocking.filter((f) => f.isNew !== false && (severityRank[f.severity] ?? 0) >= floor),
      sources,
      { persist: exitCode !== EXIT.USAGE && !dryRun },
    );
    for (const f of blocking) {
      const entry = tracker.entry(f.fingerprint);
      f.attempts = entry ? entry.count : 0;
      f.status = entry?.status ?? "open";
    }
    data.parked = blocking.filter((f) => f.status === "parked");
  } else data.parked = [];
  // `score` (karatBreakdown with the caller's options) runs after stamping so parked findings are already marked.
  if (score) {
    const result = score(findings);
    data.karat = typeof result === "number" ? result : result.karat;
    if (result?.deductions) data.karatBreakdown = result.deductions.filter((d) => d.points > 0);
  }
  let code = exitCode;
  if (code === EXIT.OK && failingAt(blocking, failOn)) code = EXIT.FAIL;
  if (data.parked.length > 0 && !dryRun) code = EXIT.PARKED;
  if (dryRun) code = EXIT.OK;
  data.exitCode = code;
  if (artifact) writeArtifact(run, artifact, data, { done });

  if (Array.isArray(data.checks) && data.checks.length > 0) {
    printTable([
      ["check", "status", "summary"],
      ...data.checks.map((c) => [c.id, color.status(c.status), c.summary ?? c.reason ?? ""]),
    ]);
  }
  printFindings(findings);
  if (data.parked.length > 0 && !dryRun) {
    log.error(`PARKED — ${data.parked.length} finding(s) exceeded attempts.max=${tracker.max}. Stop. Ask a human. (${resetFlag} to clear)`);
  }
  return code;
}

/**
 * The machine-readable success line (stdout, no colours):
 * `<label>: <runId> karat=<k> errors=<n> warns=<n> parked=<n>[ eye=<n>]` — new findings by
 * severity; review-only findings (eye) are never errors and are counted separately.
 * `{ dryRun: true }` marks a line nothing was written for (`<label>: <runId> DRY-RUN karat=…`),
 * so no reader takes it for a result.
 */
export function resultLine(label, runId, data, { dryRun = false } = {}) {
  const findings = data.findings ?? [];
  const live = (severity) => findings.filter((f) => !isReviewOnly(f) && f.isNew !== false && f.severity === severity).length;
  const eye = findings.filter(isReviewOnly).length;
  const line = `${label}: ${runId}${dryRun ? " DRY-RUN" : ""} karat=${data.karat ?? karat(findings, data.karatOptions ?? {})} errors=${live("error")} warns=${live("warn")} parked=${(data.parked ?? []).length}${eye > 0 ? ` eye=${eye}` : ""}`;
  process.stdout.write(`${line}\n`);
  return line;
}

/** `- id  rule  place  message (attempts n)` grouped by severity, each with its fix; review-only findings are listed apart. */
export function printFindings(findings, { title = true } = {}) {
  if (findings.length === 0) return;
  const rank = (f) => ({ info: "info", warn: "warn", error: "error" })[f.severity] ?? "info";
  for (const severity of ["error", "warn", "info"]) {
    const group = findings.filter((f) => !isReviewOnly(f) && rank(f) === severity);
    if (group.length === 0) continue;
    if (title) log.raw("");
    log.raw(color.bold(`${severity} (${group.length})`));
    for (const f of group) {
      const state = f.status === "parked" ? color.yellow(" [parked]") : f.attempts > 1 ? ` (attempts ${f.attempts})` : "";
      const old = f.isNew === false ? color.dim(" (baseline)") : "";
      log.raw(`  ${color.bold(f.id)}  ${findingPlace(f)}  ${f.message}${state}${old}`);
      if (f.fix) log.raw(color.dim(`    fix: ${f.fix}`));
    }
  }
  const review = findings.filter(isReviewOnly);
  if (review.length === 0) return;
  if (title) log.raw("");
  log.raw(color.bold(`review (${review.length})`));
  log.raw(color.dim("  vision output only flags: it never fails a run, never counts as an attempt and never deducts"));
  for (const f of review) log.raw(`  ${color.bold(f.id ?? f.rule)}  ${findingPlace(f)}  ${f.message}`);
}

// ---------------------------------------------------------------------------
// File walking and globs
// ---------------------------------------------------------------------------

const GLOB_WILD = /[*?[]/;
const regexCache = new Map();

/**
 * matchesGlob(path, glob): `*` (within a segment), `?` (one character), `**`
 * (a whole segment: any number of directories), `[abc]` / `[!abc]` classes.
 * A leading `**.` (`**.updatedAt`) matches the bare name at the top level and
 * under any dotted or slashed prefix. Dot-files are included. A literal pattern
 * with a slash matches the path and everything below it; a bare name matches that
 * path segment at any depth.
 */
export function matchesGlob(input, glob) {
  const p = toPosix(String(input)).replace(/\/+$/, "");
  const g = toPosix(String(glob)).replace(/\/+$/, "").replace(/^\.\//, "");
  if (!GLOB_WILD.test(g)) {
    return p === g || p.startsWith(`${g}/`) || (!g.includes("/") && p.split("/").includes(g));
  }
  let re = regexCache.get(g);
  if (!re) {
    let src = "^";
    let skipSeparator = false;
    const segs = g.split("/").filter(Boolean);
    segs.forEach((seg, i) => {
      if (seg === "**") {
        if (i === segs.length - 1) src += i === 0 ? ".*" : "(?:/.*)?";
        else {
          // `a/**/b` -> a/ then zero or more whole segments; the separator after `**` is part of the group
          if (i > 0) src += "/";
          src += "(?:[^/]+/)*";
          skipSeparator = true;
        }
        return;
      }
      if (i > 0 && !skipSeparator) src += "/";
      skipSeparator = false;
      // `**.name` — any dotted/slashed prefix, or none
      if (seg.startsWith("**.")) {
        src += "(?:[^/]*[./])*";
        seg = seg.slice(3);
      }
      for (let j = 0; j < seg.length; j++) {
        const ch = seg[j];
        if (ch === "*") {
          while (seg[j + 1] === "*") j++;
          src += "[^/]*";
        } else if (ch === "?") src += "[^/]";
        else if (ch === "[") {
          const end = seg.indexOf("]", j + 1);
          if (end === -1) src += "\\[";
          else {
            let body = seg.slice(j + 1, end);
            if (body[0] === "!" || body[0] === "^") body = `^${body.slice(1)}`;
            src += `[${body.replace(/\\/g, "\\\\")}]`;
            j = end;
          }
        } else src += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
    });
    re = new RegExp(`${src}$`);
    regexCache.set(g, re);
  }
  return re.test(p);
}

/**
 * walkFiles(root, includeGlobs, excludeGlobs) -> sorted POSIX paths relative to root.
 * An empty include list takes every file; excluded directories are not entered.
 */
export function walkFiles(root, includeGlobs = [], excludeGlobs = []) {
  const includes = includeGlobs.length ? includeGlobs : null;
  const dirExcludes = excludeGlobs.filter((g) => g.endsWith("/**") || (!GLOB_WILD.test(g) && !g.includes("/")));
  const pruned = dirExcludes.map((g) => (g.endsWith("/**") ? g.slice(0, -3) : g));
  const files = [];
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (pruned.some((g) => matchesGlob(relPath, g))) continue;
        visit(path.join(dir, entry.name), relPath);
      } else if (entry.isFile()) {
        if (excludeGlobs.some((g) => matchesGlob(relPath, g))) continue;
        if (!includes || includes.some((g) => matchesGlob(relPath, g))) files.push(relPath);
      }
    }
  };
  visit(root, "");
  return files.sort();
}

export const isRuntimePath = (p) => RUNTIME_PATHS.some((g) => matchesGlob(p, g));

// ---------------------------------------------------------------------------
// Experiments
// ---------------------------------------------------------------------------

/**
 * The manifest experiments selected by `--experiments` (`all` or `flag[,flag]`).
 * ConfigError when `all` is given with no experiments or a flag is unknown.
 */
export function resolveExperiments(value, experiments) {
  if (value === undefined || value === null || value === "") return [];
  const known = experiments.map((e) => e.flag);
  if (value === "all") {
    if (known.length === 0) throw new ConfigError('--experiments all: the manifest lists no experiments');
    return experiments.slice();
  }
  const flags = [...new Set(String(value).split(",").map((f) => f.trim()).filter(Boolean))];
  for (const flag of flags) {
    if (!known.includes(flag)) throw new ConfigError(`--experiments: flag "${flag}" is not in the manifest`);
  }
  return flags.map((flag) => experiments.find((e) => e.flag === flag));
}

/** `<param>=<flag>:<variant>` appended to a page or endpoint URL. */
export function applyVariant(url, experiment, variant) {
  const param = experiment.param || "gbxp";
  return `${url}${url.includes("?") ? "&" : "?"}${param}=${experiment.flag}:${variant}`;
}

/** The environment spawned test/app commands receive for a variant. */
export function variantEnvFor(experiment, variant) {
  return {
    GOLDBERRY_VARIANT: `${experiment.flag}:${variant}`,
    GOLDBERRY_EXPERIMENT_FLAG: experiment.flag,
    GOLDBERRY_EXPERIMENT_VARIANT: variant,
  };
}

/** Artifact suffix of a variant: `@<flag>-<variant>`. */
export const variantSuffix = (flag, variant) => `@${flag}-${variant}`;

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

function gitRun(root, args, { failOk = false } = {}) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) {
    if (result.error.code === "ENOENT") throw new GitError("git is not installed or not on PATH");
    throw new GitError(`git ${args[0]}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    if (failOk) return null;
    throw new GitError((result.stderr || result.stdout || "").trim() || `git ${args.join(" ")} failed with exit code ${result.status}`);
  }
  return result.stdout;
}

const nullSeparated = (text) => (text ? text.split("\0").filter(Boolean) : []);

export const git = {
  /** True when `root` is inside a git working tree. */
  isRepo(root) {
    return gitRun(root, ["rev-parse", "--is-inside-work-tree"], { failOk: true })?.trim() === "true";
  },

  /**
   * Changed files (POSIX paths relative to root, sorted, deletions included):
   * `<base>...HEAD` plus staged, unstaged and untracked changes. Without `base`
   * only the working tree and index against HEAD. [] when root is not a repository;
   * throws GitError when the base ref does not exist.
   */
  changedFiles(root, base) {
    if (!git.isRepo(root)) return [];
    const diff = (args) => nullSeparated(gitRun(root, ["diff", "--name-only", "--no-renames", "--relative", "-z", ...args], { failOk: true }));
    const files = new Set();
    if (base) {
      if (gitRun(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { failOk: true }) === null) {
        throw new GitError(`base ref not found: ${base}`);
      }
      for (const f of diff([`${base}...HEAD`])) files.add(f);
    }
    for (const f of diff(["HEAD"])) files.add(f);
    for (const f of nullSeparated(gitRun(root, ["ls-files", "--others", "--exclude-standard", "-z"]))) files.add(f);
    return [...files].map(toPosix).sort();
  },

  /** Content of `path` at `ref` (utf8), or null when it does not exist there / root is not a repository. */
  fileAtRef(root, ref, file) {
    const rel = toPosix(file).replace(/^\.\//, "").replace(/^\//, "");
    const result = spawnSync("git", ["show", `${ref}:./${rel}`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (result.error) throw new GitError(`git show: ${result.error.message}`);
    return result.status === 0 ? result.stdout : null;
  },

  headSha(root) {
    return gitRun(root, ["rev-parse", "--verify", "HEAD"], { failOk: true })?.trim() ?? null;
  },

  /** Branch name, or null when detached or not a repository. */
  currentBranch(root) {
    return gitRun(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], { failOk: true })?.trim() ?? null;
  },

  /** `git worktree add --detach <dir> <ref>` -> { ok: true } | { ok: false, error }. */
  createWorktree(root, ref, dir) {
    const result = spawnSync("git", ["worktree", "add", "--detach", dir, ref], { cwd: root, encoding: "utf8" });
    if (result.status === 0) return { ok: true };
    return { ok: false, error: (result.stderr || result.stdout || "").trim() || `git worktree add failed with exit code ${result.status}` };
  },

  /** `git worktree remove --force <dir>` -> true on success. */
  removeWorktree(root, dir) {
    return spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: root, encoding: "utf8" }).status === 0;
  },
};

// ---------------------------------------------------------------------------
// Visitors (a11y and diff): who sees a page, and the login page
// ---------------------------------------------------------------------------

/** A login page when settings.app.loginPath is null: a path segment login, log-in, signin or sign-in (an extension such as .html allowed). */
const LOGIN_PATH = /(?:^|\/)(?:login|log-in|signin|sign-in)(?:\.[a-z0-9]+)?(?:\/|$)/i;

const urlPath = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
};

/** True when `finalUrl` is the login page and `requested` is not (settings.app.loginPath, else a login path segment). */
export function isLoginRedirect(requested, finalUrl, loginPath = null) {
  const isLogin = (url) => {
    const p = urlPath(url);
    if (!p) return false;
    if (loginPath) return p.replace(/\/+$/, "") === String(loginPath).replace(/\/+$/, "");
    return LOGIN_PATH.test(p);
  };
  return Boolean(finalUrl) && isLogin(finalUrl) && !isLogin(requested);
}

/**
 * `--roles a,b` -> the chosen visitor ids, or null when the flag is absent (every visitor).
 * `anonymous` and the manifest role ids are known; anything else is a ConfigError.
 */
export function parseRolesFlag(value, roles) {
  if (value === undefined) return null;
  const known = ["anonymous", ...roles.map((role) => role.id)];
  const chosen = String(value).split(",").map((id) => id.trim()).filter(Boolean);
  const unknown = chosen.find((id) => !known.includes(id));
  if (unknown || chosen.length === 0) throw new ConfigError(`--roles: unknown role "${unknown ?? ""}" (known: ${known.join(", ")})`);
  return chosen;
}

/**
 * Who sees a page: a page with `roles` only those roles (never signed out), a page without them
 * `anonymous` and every role in `withState`; `chosen` (parseRolesFlag) keeps only the ids it names
 * (a role it names that has no state file is `missing` on a public page too).
 * -> { visitors: id[] with a state file (or anonymous), missing: role ids of the page without one }
 */
export function pageVisitors(page, withState, chosen = null) {
  const wanted = (id) => chosen === null || chosen.includes(id);
  const authenticated = Array.isArray(page.roles) && page.roles.length > 0;
  // a public page: signed out and every role with a state file; a role named in --roles is asked for explicitly, so its missing state is reported
  const candidates = [...new Set((authenticated ? page.roles : ["anonymous", ...withState, ...(chosen ?? [])]).filter(wanted))];
  return {
    visitors: candidates.filter((id) => id === "anonymous" || withState.includes(id)),
    missing: candidates.filter((id) => id !== "anonymous" && !withState.includes(id)),
  };
}
