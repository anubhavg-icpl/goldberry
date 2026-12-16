/**
 * core.mjs — tests of the scripts lane: common.mjs, lint/*, openapi-diff.mjs, trace.mjs,
 * guard.mjs, tests-runner.mjs, bombadil.mjs, check.mjs and report.mjs.
 *
 * Plain Node (node:assert), no runner, no dependency: exits 1 when a test fails.
 *   node skills/goldberry-loop/tests/core.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import {
  ArtifactError,
  AttemptTracker,
  CHECK_IDS,
  DEFAULT_SETTINGS,
  EXIT,
  GitError,
  LEVELS,
  applyVariant,
  fail,
  failingAt,
  finding,
  finish,
  fingerprint,
  git,
  karat,
  karatBreakdown,
  loadManifest,
  manifestPath,
  matchesGlob,
  openRun,
  parseArgs,
  readArtifact,
  resolveExperiments,
  resolveLoadTimeout,
  usage,
  variantEnvFor,
  walkFiles,
  writeArtifact,
  closeRun,
} from "../scripts/common.mjs";
import { RULE_IDS, activeRules, lintFile, lintText, markBaseline, ruleOverrides } from "../scripts/lint/index.mjs";
import { isTestFile, scanFixer } from "../scripts/lint/fixer.mjs";
import { changedLines } from "../scripts/lint/changed-lines.mjs";
import { removedSignals } from "../scripts/lint/removed.mjs";
import { loadTokens } from "../scripts/lint/colors.mjs";
import { diffSpecs, discoverSpec, loadSpec, normalizeSpec, runOpenApi, schemaFields } from "../scripts/openapi-diff.mjs";
import { dependencyCycle, parseAcceptance, parseComponents, parseStandard, runTrace, unitTestFiles, unitTestFor } from "../scripts/trace.mjs";
import { classifyChangeset, devexTouched, runGuard, weakenedLines } from "../scripts/guard.mjs";
import { missingConfig, runTestExperiments, runTests } from "../scripts/tests-runner.mjs";
import { httpStatus } from "../scripts/serve.mjs";
import { BOMBADIL_DEFAULT_ARGS, BOMBADIL_PLATFORMS, runBombadil } from "../scripts/bombadil.mjs";

process.env.NO_COLOR = "1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(HERE, "..", "scripts");
const FIXTURES = path.join(HERE, "fixtures");

// --- harness -------------------------------------------------------------------------------

const tmp = [];
const tmpDir = (prefix = "goldberry-") => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmp.push(dir);
  return dir;
};
process.on("exit", () => {
  for (const dir of tmp) fs.rmSync(dir, { recursive: true, force: true });
});

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (err) {
    results.push(false);
    const frames = String(err?.stack ?? "").split("\n");
    console.log(`FAIL ${name}\n     ${[String(err?.message ?? err), ...frames.filter((l) => /^\s+at /.test(l)).slice(0, 3)].join("\n     ")}`);
  }
}
const section = (title) => console.log(`\n# ${title}`);

const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), "utf8");
const write = (root, rel, content) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};
const json = (root, rel, data) => write(root, rel, `${JSON.stringify(data, null, 2)}\n`);
const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
const lineOf = (text, needle) => {
  const n = text.split("\n").findIndex((l) => l.includes(needle)) + 1;
  assert.ok(n > 0, `fixture line with "${needle}"`);
  return n;
};
/** Silences the scripts' stderr chatter for direct calls. */
const quiet = (fn) => {
  const original = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return fn();
  } finally {
    process.stderr.write = original;
  }
};

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "goldberry", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "goldberry", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const gitIn = (root, args) => execFileSync("git", args, { cwd: root, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const initRepo = (root) => {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, env: GIT_ENV });
  gitIn(root, ["config", "user.name", "goldberry"]);
  gitIn(root, ["config", "user.email", "t@example.invalid"]);
};
const commit = (root, message) => {
  gitIn(root, ["add", "-A"]);
  gitIn(root, ["commit", "-q", "-m", message, "--no-gpg-sign"]);
};
const run = (args, { cwd = process.cwd(), env = {} } = {}) =>
  spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const waitReady = async (url) => {
  for (let i = 0; i < 100 && (await httpStatus(url)) === null; i++) await new Promise((done) => setTimeout(done, 50));
  assert.notEqual(await httpStatus(url), null, `${url} never answered`);
};

const CORE_FILES = ["common.mjs", "serve.mjs", "check.mjs", "report.mjs", "openapi-diff.mjs", "trace.mjs", "guard.mjs", "tests-runner.mjs", "bombadil.mjs", ...fs.readdirSync(path.join(SCRIPTS, "lint")).map((name) => `lint/${name}`)];
/** Installs this lane's scripts the way goldberry-standard does (gold/scripts/). */
const installScripts = (dir) => {
  for (const rel of CORE_FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(SCRIPTS, rel), path.join(dir, rel));
  }
};
const PROJECT_MANIFEST = {
  version: 1,
  settings: { tests: { playwrightCommand: null } },
  roles: [],
  pages: [
    { id: "dashboard", path: "/", frozen: true },
    { id: "login", path: "/login" },
  ],
  endpoints: [{ id: "me", method: "GET", path: "/api/me" }],
  experiments: [{ flag: "new-nav", variants: ["A", "B"], param: "gbxp" }],
};
const CLEAN_GOLD = {
  "gold/ACCEPTANCE.md": "## AX-001: manual example\n- Given a signed-in admin\n- Automation: manual: needs a real browser\n",
  "gold/STANDARD.md": "## Invariants\n\n- INV-001: Every sign-in reaches the dashboard.\n  - Compiled: check\n",
  "gold/DESIGN.md": "## Components\n\n### Button\n\n- default: accent fill.\n",
  "gold/unit/button.test.tsx": 'import { it } from "vitest";\n\nit("renders", () => {});\n',
};
/** A temp git project with gold/ files and the scripts installed under gold/scripts. */
const makeProject = ({ manifest = PROJECT_MANIFEST, files = CLEAN_GOLD } = {}) => {
  const root = tmpDir("goldberry-e2e-");
  initRepo(root);
  json(root, "gold/manifest.json", manifest);
  installScripts(path.join(root, "gold", "scripts"));
  write(root, "src/App.tsx", 'export const App = () => <main className="bg-surface text-fg"><h1>Invoices</h1></main>;\n');
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  commit(root, "initial");
  return root;
};
const SLOP_FILE = 'export const Hero = () => (\n  <h1 className="bg-clip-text text-transparent bg-gradient-to-r from-gray-900 to-gray-100">Invoices</h1>\n);\n';
const WARN_FILE = 'export const Close = () => <button type="button" className="outline-none">Close</button>;\n';

// --- common: arguments and usage ---------------------------------------------------------------

await test("parseArgs: long, =, short, combined bools, int, defaults, positionals, --", () => {
  const spec = {
    flags: {
      base: { type: "string", short: "b" },
      level: { type: "string", default: "standard" },
      only: { type: "string", short: "o" },
      run: { type: "string" },
      reset: { type: "bool", short: "r" },
      verbose: { type: "bool", short: "v" },
      regions: { type: "int" },
    },
    positional: 1,
  };
  const a = parseArgs(["--base", "main", "--level=quick", "-o", "slop", "--run=r1", "-rv", "--regions", "5", "pos"], spec);
  assert.deepEqual(a.values, { base: "main", level: "quick", only: "slop", run: "r1", reset: true, verbose: true, regions: 5, help: false });
  assert.deepEqual(a.positional, ["pos"]);
  assert.deepEqual(a.unknown, []);
  assert.equal(a.help, false);
  const b = quiet(() => parseArgs([], spec));
  assert.equal(b.values.level, "standard");
  assert.equal(b.values.base, undefined);
  assert.equal(b.values.reset, false);
  const c = quiet(() => parseArgs(["--reset=false", "--", "--not-a-flag", "x"], spec));
  assert.equal(c.values.reset, false);
  assert.deepEqual(c.positional, ["--not-a-flag"]);
  assert.deepEqual(c.unknown, ['unexpected argument "x"']);
});

await test("parseArgs: unknown flags, missing values, bad ints are listed, never guessed", () => {
  const spec = { flags: { run: { type: "string" }, regions: { type: "int" }, reset: { type: "bool" } } };
  assert.deepEqual(quiet(() => parseArgs(["--run"], spec).unknown), ["--run needs a value"]);
  assert.deepEqual(quiet(() => parseArgs(["--regions", "1.5"], spec).unknown), ['--regions expects an integer (got "1.5")']);
  const c = quiet(() => parseArgs(["--bogus", "x", "--run", "r"], spec));
  assert.deepEqual(c.unknown, ["--bogus"]);
  assert.equal(c.values.run, "r");
  assert.deepEqual(quiet(() => parseArgs(["--reset=maybe"], spec).unknown), ['--reset expects true or false (got "maybe")']);
  assert.deepEqual(quiet(() => parseArgs(["stray"], spec).unknown), ['unexpected argument "stray"']);
  assert.throws(() => parseArgs([], { flags: { x: { type: "float" } } }), TypeError);
});

await test("--help exits 0 with a flags table and >= 3 examples; an unknown flag exits 2 with error + usage", () => {
  const help = run([path.join(SCRIPTS, "check.mjs"), "--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: node gold\/scripts\/check\.mjs \[flags\]/);
  assert.match(help.stdout, /-b, --base\s+string\s+git ref to compare against/);
  assert.match(help.stdout, /-h, --help\s+bool\s+show this help and exit/);
  assert.match(help.stdout, /Exit codes:/);
  assert.ok((help.stdout.match(/node gold\/scripts\/check\.mjs --/g) ?? []).length >= 3, help.stdout);
  const short = run([path.join(SCRIPTS, "report.mjs"), "-h"]);
  assert.equal(short.status, 0);
  assert.match(short.stdout, /Usage: node gold\/scripts\/report\.mjs \[flags\]/);
  assert.match(short.stdout, /node gold\/scripts\/report\.mjs --format md --out gold\/comment\.md/);
  const unknown = run([path.join(SCRIPTS, "check.mjs"), "--bogus"]);
  assert.equal(unknown.status, EXIT.USAGE);
  assert.match(unknown.stderr, /error: unknown flag --bogus/);
  assert.match(unknown.stderr, /Usage: node gold\/scripts\/check\.mjs \[flags\]/);
  const missing = run([path.join(SCRIPTS, "check.mjs"), "--run"]);
  assert.equal(missing.status, EXIT.USAGE);
  assert.match(missing.stderr, /error: --run needs a value/);
});

await test("usage(name, summary, spec, examples): one-line summary, flags table, at least three examples", () => {
  const text = usage("demo", "Does one thing.", { flags: { base: { type: "string", meaning: "a ref" }, n: { type: "int" }, go: { type: "bool" } } });
  assert.match(text, /Does one thing\./);
  assert.match(text, /--base\s+string\s+\s+a ref/);
  assert.ok((text.match(/node gold\/scripts\/demo\.mjs --/g) ?? []).length >= 3, text);
  const given = usage("demo", "", { flags: { a: { type: "string" } } }, ["--a x --go", "--help"]);
  assert.match(given, /node gold\/scripts\/demo\.mjs --a x --go/);
  assert.equal(fail("boom"), EXIT.USAGE);
});

// --- common: manifest -------------------------------------------------------------------------

await test("loadManifest: deep-merges settings in default order, keeps the inventory, warns on unknown keys", () => {
  const root = tmpDir();
  write(root, "gold/manifest.json", read("core/manifest.json"));
  const m = quiet(() => loadManifest(root));
  assert.deepEqual(Object.keys(m.settings).slice(0, -1), Object.keys(DEFAULT_SETTINGS));
  assert.equal(Object.keys(m.settings).at(-1), "bogus", "unknown keys come after the known ones");
  assert.deepEqual(Object.keys(m.settings.slop), Object.keys(DEFAULT_SETTINGS.slop));
  assert.equal(m.settings.app.baseUrl, "http://localhost:3000");
  assert.equal(m.settings.app.settleMs, 250);
  assert.equal(m.settings.app.startCommand, null);
  assert.equal(m.settings.app.readyTimeoutMs, 60000);
  assert.deepEqual(m.settings.capture.viewports, DEFAULT_SETTINGS.capture.viewports);
  assert.deepEqual(m.settings.slop.rules, { "slop.glow": "off", "placeholder-name": "warn" });
  assert.equal(m.settings.attempts.max, 3);
  assert.deepEqual(m.settings.bogus, { x: 1 });
  assert.equal(m.roles[0].id, "admin");
  assert.equal(m.pages[1].id, "login");
  assert.equal(m.pages[0].frozen, true);
  assert.equal(m.endpoints[0].path, "/api/me");
  assert.equal(m.experiments[0].flag, "new-nav");
  assert.equal(m.path, path.join(root, "gold", "manifest.json"));
  for (const warning of ['unknown setting "settings.bogus"', 'unknown setting "settings.app.unknown"', 'unknown manifest key "extra"']) {
    assert.ok(m.warnings.some((w) => w.includes(warning)), warning);
  }
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, settings: { capture: { themes: ["light", "dark"] }, slop: { include: ["src/**/*.tsx"] } } }));
  const n = quiet(() => loadManifest(root));
  assert.deepEqual(n.settings.capture.themes, ["light", "dark"], "arrays replace");
  assert.deepEqual(n.settings.slop.include, ["src/**/*.tsx"]);
  assert.deepEqual(n.settings.slop.exclude, DEFAULT_SETTINGS.slop.exclude);
  assert.deepEqual(n.settings.bombadil, { enabled: false, timeLimit: "5m", spec: "gold/properties.ts", args: [] });
  assert.deepEqual(n.settings.phase, { enabled: false, skillDir: null, baseline: "phase-baseline.json", paths: ["src"] });
  assert.deepEqual([n.roles, n.pages, n.endpoints, n.experiments], [[], [], [], []]);
});

await test("loadManifest: ConfigError on missing, broken, wrong-version and invalid manifests; GOLDBERRY_MANIFEST overrides the path", () => {
  const root = tmpDir();
  assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && /manifest not found/.test(e.message));
  const cases = [
    ["manifest-invalid.json", /settings\.attempts\.max must be a number \(got "2"\)/],
    ["manifest-broken.json", /not valid JSON/],
    ["manifest-v2.json", /version 2 is not supported/],
    ["manifest-badlist.json", /pages must be an array/],
  ];
  for (const [file, pattern] of cases) {
    process.env.GOLDBERRY_MANIFEST = path.join(FIXTURES, "core", file);
    try {
      assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && pattern.test(e.message), file);
      assert.equal(manifestPath(root), path.join(FIXTURES, "core", file));
    } finally {
      delete process.env.GOLDBERRY_MANIFEST;
    }
  }
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, settings: { slop: { rules: { "slop.glow": "maybe" } } } }));
  assert.throws(() => quiet(() => loadManifest(root)), /slop\.rules\.slop\.glow must be/);
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, settings: { vision: { primary: { provider: "nope" } } } }));
  assert.throws(() => quiet(() => loadManifest(root)), /vision\.primary\.provider must be/);
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, settings: { bombadil: { timeLimit: "soon" } } }));
  assert.throws(() => quiet(() => loadManifest(root)), /bombadil\.timeLimit must be/);
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, settings: { vision: { consensus: "either-flag" } } }));
  assert.throws(() => quiet(() => loadManifest(root)), /vision\.consensus must be "both-flag" or "any-flag"/);
  assert.equal(DEFAULT_SETTINGS.vision.primary.model, "zai/glm-5.4");
  assert.equal(DEFAULT_SETTINGS.vision.primary.provider, "pi");
  assert.equal(DEFAULT_SETTINGS.vision.primary.timeoutMs, 120000);
  write(root, "gold/manifest.json", JSON.stringify({ version: 1, experiments: [{ flag: "x", variants: [], param: "p" }] }));
  assert.throws(() => quiet(() => loadManifest(root)), /variants must be a non-empty array/);
  assert.equal(manifestPath(root), path.join(root, "gold", "manifest.json"));
});

// --- common: run directories --------------------------------------------------------------------

await test("openRun: --run flag, then GOLDBERRY_RUN_ID, then the newest open run (< 24 h), else a new run; closed runs are ignored", () => {
  const root = tmpDir();
  const settings = structuredClone(DEFAULT_SETTINGS);
  const now = Date.now();
  const make = (id, status, ageMs = 0) => {
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status });
    const at = new Date(now - ageMs);
    fs.utimesSync(path.join(root, "gold/runs", id), at, at);
  };
  make("r-old", "open", 25 * 3600e3);
  make("r-closed", "closed");
  make("r-newest", "open", 60e3);
  const a = quiet(() => openRun(root, settings));
  assert.equal(a.runId, "r-newest");
  assert.equal(a.isNew, false);
  assert.equal(a.base, null);
  assert.equal(a.goldDir, "gold");
  assert.equal(a.root, root);
  assert.equal(a.runDir, path.join(root, "gold", "runs", "r-newest"));
  process.env.GOLDBERRY_RUN_ID = "r-closed";
  try {
    const b = quiet(() => openRun(root, settings, { base: "main" }));
    assert.equal(b.runId, "r-closed");
    assert.equal(b.base, "main");
    const c = quiet(() => openRun(root, settings, { runId: "r-flag" }));
    assert.equal(c.runId, "r-flag", "the flag wins over the environment");
    assert.equal(c.isNew, true);
    assert.equal(readJson(root, "gold/runs/r-flag/pipeline.json").status, "open");
  } finally {
    delete process.env.GOLDBERRY_RUN_ID;
  }
  make("r-newest", "closed");
  make("r-flag", "closed");
  const before = fs.readdirSync(path.join(root, "gold/runs")).length;
  const d = quiet(() => openRun(root, settings));
  assert.equal(d.isNew, true);
  assert.match(d.runId, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
  assert.equal(fs.readdirSync(path.join(root, "gold/runs")).length, before + 1);
  const pipeline = readJson(root, `gold/runs/${d.runId}/pipeline.json`);
  assert.deepEqual(Object.keys(pipeline), ["runId", "createdAt", "cwd", "headSha", "base", "status"]);
  assert.throws(() => quiet(() => openRun(root, settings, { runId: "../x" })), (e) => e.name === "ConfigError" && /invalid run id/.test(e.message));
});

await test("writeArtifact/readArtifact/closeRun: pretty JSON, nested dirs, missing = undefined, corrupt = ArtifactError, re-run says redoing", () => {
  const root = tmpDir();
  const settings = structuredClone(DEFAULT_SETTINGS);
  const run_ = quiet(() => openRun(root, settings, { runId: "artifacts" }));
  writeArtifact(run_, "check.json", { a: 1 });
  assert.equal(fs.readFileSync(path.join(run_.runDir, "check.json"), "utf8"), '{\n  "a": 1\n}\n');
  writeArtifact(run_, "pages/a/b.png", Buffer.from([1, 2]));
  assert.deepEqual([...fs.readFileSync(path.join(run_.runDir, "pages/a/b.png"))], [1, 2]);
  writeArtifact(run_, "notes.txt", "hi");
  assert.equal(readArtifact(run_, "notes.txt"), "hi");
  assert.deepEqual(readArtifact(run_, "check.json"), { a: 1 });
  assert.equal(readArtifact(run_, "missing.json"), undefined);
  fs.writeFileSync(path.join(run_.runDir, "bad.json"), "{");
  assert.throws(() => readArtifact(run_, "bad.json"), (e) => e.name === "ArtifactError");
  assert.equal(quiet(() => writeArtifact(run_, "check.json", { a: 2 }, { done: "checked" })), path.join(run_.runDir, "check.json"));
  closeRun(run_);
  assert.equal(readJson(root, "gold/runs/artifacts/pipeline.json").status, "closed");
  const next = quiet(() => openRun(root, settings));
  assert.notEqual(next.runId, "artifacts");
});

await test("fingerprint is stable across digits and whitespace; finding() shape; failingAt", () => {
  const a = fingerprint("slop.glow", "a.tsx:3", "glow 10px");
  assert.equal(a, fingerprint("slop.glow", "a.tsx:3", "glow   20 px"));
  assert.notEqual(a, fingerprint("slop.glow", "a.tsx:4", "glow 10px"));
  assert.notEqual(a, fingerprint("slop.glassmorphism", "a.tsx:3", "glow 10px"));
  assert.match(a, /^[0-9a-f]{40}$/);
  const f = finding("slop.glow", "src/a.tsx:12", "box glow", { severity: "warn", snippet: "s", fix: "remove" });
  assert.deepEqual(Object.keys(f), ["id", "source", "rule", "severity", "file", "line", "snippet", "message", "isNew", "fingerprint", "attempts", "status", "fix"]);
  assert.equal(f.id, `slop.glow:${fingerprint("slop.glow", "src/a.tsx:12", "box glow").slice(0, 6)}`);
  assert.equal(f.source, "slop");
  assert.equal(f.file, "src/a.tsx");
  assert.equal(f.line, 12);
  assert.equal(f.isNew, true);
  assert.equal(f.attempts, 0);
  assert.equal(f.status, "open");
  const g = finding("a11y.button-name", "dashboard", "x", { page: "dashboard", source: "a11y" });
  assert.equal(g.source, "a11y");
  assert.equal(g.page, "dashboard");
  assert.equal(g.file, undefined);
  assert.equal(g.severity, "error");
  assert.equal(failingAt([f], "error"), false);
  assert.equal(failingAt([f], "warn"), true);
  assert.equal(failingAt([{ ...f, isNew: false }], "warn"), false, "a finding at base does not fail");
  assert.equal(failingAt([{ severity: "info" }], "warn"), false);
  assert.equal(failingAt([{ source: "eye", rule: "eye.spacing", severity: "error", isNew: true }], "error"), false, "vision output only flags (P1)");
  assert.equal(failingAt([{ source: "diff", rule: "eye.spacing", severity: "error", isNew: true }], "error"), false, "an eye.* rule is review-only whatever the source field says");
});

await test("AttemptTracker: increment, resolve deletes, park at count > max, reset, persist, corrupt state is typed", () => {
  const file = path.join(tmpDir(), "gold", "state.json");
  const tracker = AttemptTracker.load(file, 2);
  assert.equal(tracker.parked.length, 0);
  const f1 = finding("slop.glow", "a.tsx:3", "x");
  const f2 = finding("slop.glow", "b.tsx:3", "y");
  const other = finding("tests.playwright-failed", "playwright", "z");
  tracker.update([f1, f2, other], ["slop"]);
  assert.equal(tracker.entry(f1.fingerprint).count, 1);
  assert.equal(tracker.entry(f1.fingerprint).status, "open");
  assert.equal(tracker.entry(other.fingerprint).count, 1, "counted even when its source is out of scope");
  tracker.update([f1], ["slop"]);
  assert.equal(tracker.entry(f1.fingerprint).count, 2);
  assert.equal(tracker.entry(f1.fingerprint).status, "open", "max itself is still open");
  assert.equal(tracker.entry(f2.fingerprint), null, "a resolved finding is deleted");
  assert.ok(tracker.entry(other.fingerprint), "sources out of scope are never deleted");
  tracker.update([f1], ["slop"]);
  assert.equal(tracker.entry(f1.fingerprint).count, 3);
  assert.equal(tracker.entry(f1.fingerprint).status, "parked");
  assert.deepEqual(tracker.parked.map((p) => p.fingerprint), [f1.fingerprint]);
  const saved = readJson(path.dirname(path.dirname(file)), "gold/state.json");
  assert.deepEqual(Object.keys(saved), ["attempts"]);
  assert.equal(saved.attempts[f1.fingerprint].count, 3);
  assert.equal(saved.attempts[f1.fingerprint].status, "parked");
  assert.equal(saved.attempts[f1.fingerprint].source, "slop");
  assert.equal(AttemptTracker.load(file, 2).parked.length, 1, "state persists across loads");
  const once = AttemptTracker.load(file, 1);
  once.update([f1], ["slop"]);
  once.update([f1], ["slop"]);
  assert.equal(once.parked.length, 1, "parked stays parked while present");
  once.update([], ["slop"]);
  assert.equal(once.parked.length, 0);
  once.reset();
  assert.deepEqual(readJson(path.dirname(path.dirname(file)), "gold/state.json"), { attempts: {} });
  fs.writeFileSync(file, "{nope");
  assert.throws(() => AttemptTracker.load(file), (e) => e.name === "ArtifactError");
});

// --- common: git and files ---------------------------------------------------------------------

await test("git.changedFiles: base...HEAD + staged + unstaged + untracked (deletions included); fileAtRef; worktrees; not a repo -> []", () => {
  const root = tmpDir();
  initRepo(root);
  write(root, "a.txt", "1\n");
  write(root, "src/keep.ts", "k\n");
  commit(root, "c1");
  gitIn(root, ["checkout", "-q", "-b", "feature"]);
  write(root, "src/added.ts", "a\n");
  write(root, "a.txt", "2\n");
  commit(root, "c2");
  write(root, "src/staged.ts", "s\n");
  gitIn(root, ["add", "src/staged.ts"]);
  write(root, "a.txt", "3\n");
  write(root, "src/untracked.ts", "u\n");
  fs.rmSync(path.join(root, "src/keep.ts"));
  assert.deepEqual(git.changedFiles(root, "main"), ["a.txt", "src/added.ts", "src/keep.ts", "src/staged.ts", "src/untracked.ts"]);
  assert.deepEqual(git.changedFiles(root), ["a.txt", "src/keep.ts", "src/staged.ts", "src/untracked.ts"]);
  assert.equal(git.fileAtRef(root, "main", "a.txt"), "1\n");
  assert.equal(git.fileAtRef(root, "HEAD", "a.txt"), "2\n");
  assert.equal(git.fileAtRef(root, "main", "src/added.ts"), null);
  assert.equal(git.currentBranch(root), "feature");
  assert.match(git.headSha(root), /^[0-9a-f]{40}$/);
  assert.equal(git.isRepo(root), true);
  assert.throws(() => git.changedFiles(root, "nope"), (e) => e.name === "GitError" && /base ref not found/.test(e.message));
  const plain = tmpDir();
  write(plain, "x", "");
  assert.deepEqual(git.changedFiles(plain, "main"), []);
  assert.equal(git.headSha(plain), null);
  assert.equal(git.fileAtRef(plain, "HEAD", "x"), null);
  assert.equal(git.currentBranch(plain), null);
  assert.equal(git.isRepo(plain), false);
  const worktree = path.join(root, "wt");
  const made = git.createWorktree(root, "main", worktree);
  assert.equal(made.ok, true, made.error);
  assert.equal(fs.readFileSync(path.join(worktree, "a.txt"), "utf8"), "1\n");
  assert.equal(git.removeWorktree(root, worktree), true);
  assert.equal(git.createWorktree(root, "nope", worktree).ok, false);
});

await test("walkFiles/matchesGlob: **, *, ?, classes, dot-files, pruned excludes, `**.field` matches the bare name", () => {
  const cases = [
    ["src/a.tsx", "**/*.tsx", true],
    ["a.tsx", "**/*.tsx", true],
    ["src/a.ts", "**/*.tsx", false],
    ["node_modules/x/y.js", "**/node_modules/**", true],
    ["gold/tests/a.spec.ts", "gold/tests/**", true],
    ["gold/x/y", "gold", true],
    ["a/b/c.txt", "a/**/c.txt", true],
    ["a/c.txt", "a/**/c.txt", true],
    ["x/a.txt", "?.txt", false],
    ["a.txt", "?.txt", true],
    ["a.Tx", "[a-z].Tx", true],
    ["a.Tx", "[!a].Tx", false],
    ["b.Tx", "[!a].Tx", true],
    ["src/a.tsx", "*.tsx", false],
    [".hidden/a.tsx", "**/*.tsx", true],
    ["src/dist/a.js", "**/dist/**", true],
    ["updatedAt", "**.updatedAt", true],
    ["a.b.updatedAt", "**.updatedAt", true],
    ["a/updatedAt", "**.updatedAt", true],
    ["a.updatedX", "**.updatedAt", false],
    ["myupdatedAt", "**.updatedAt", false],
  ];
  for (const [p, glob, want] of cases) assert.equal(matchesGlob(p, glob), want, `${p} ~ ${glob}`);
  const root = tmpDir();
  for (const rel of ["src/a.tsx", "src/b.css", "src/dist/x.js", "node_modules/pkg/y.js", "gold/tests/t.spec.ts", ".hidden/b.tsx", "src/.dot.tsx", "src/a.test.tsx", "README.md"]) write(root, rel, "x");
  assert.deepEqual(walkFiles(root, DEFAULT_SETTINGS.slop.include, DEFAULT_SETTINGS.slop.exclude), [".hidden/b.tsx", "src/.dot.tsx", "src/a.test.tsx", "src/a.tsx", "src/b.css"]);
  assert.deepEqual(walkFiles(root), [".hidden/b.tsx", "README.md", "gold/tests/t.spec.ts", "node_modules/pkg/y.js", "src/.dot.tsx", "src/a.test.tsx", "src/a.tsx", "src/b.css", "src/dist/x.js"]);
  assert.deepEqual(walkFiles(root, [], ["src", "node_modules"]), [".hidden/b.tsx", "README.md", "gold/tests/t.spec.ts"]);
});

await test("karat: every deduction, every cap, the floor; eye and perf never deduct; options override", () => {
  const k = (findings, opts) => karatBreakdown(findings, opts).karat;
  const mk = (rule, severity = "error", extra = {}) => ({ rule, severity, isNew: true, source: rule.split(".")[0], ...extra });
  const many = (n, rule, severity, extra) => Array.from({ length: n }, (_, i) => mk(rule, severity, { page: `p${i}`, ...extra }));
  assert.equal(k([]), 24);
  assert.equal(karat([]), 24);
  assert.equal(k([mk("slop.glow")]), 23);
  assert.equal(k(many(9, "slop.glow")), 18, "slop errors cap at 6");
  assert.equal(k([mk("a11y.button-name")]), 23);
  assert.equal(k([mk("a11y.color-contrast", "warn", { impact: "serious" })]), 23, "serious impact deducts whatever the severity");
  assert.equal(k(many(9, "a11y.button-name")), 18, "a11y caps at 6");
  assert.equal(k([mk("openapi.path.removed")]), 22);
  assert.equal(k(many(6, "openapi.path.removed")), 16, "openapi caps at 8");
  assert.equal(k([mk("tests.playwright-failed"), mk("tests.unit-failed")]), 20, "tests failing costs 4 once");
  assert.equal(k([mk("guard.gold-and-app-mixed")]), 18);
  assert.equal(k([mk("diff.page.frozen-changed", "error", { page: "dashboard" })], { frozenPages: ["dashboard"] }), 23);
  assert.equal(k([mk("diff.page.pixel-changed", "error", { page: "dashboard" })], { frozenPages: ["dashboard"] }), 23);
  assert.equal(k([mk("diff.page.pixel-changed", "info", { page: "login" })], { frozenPages: ["dashboard"] }), 24, "an unfrozen pixel change never deducts");
  assert.equal(k([mk("diff.page.frozen-changed", "error", { page: "login" })], { frozenPages: ["dashboard"] }), 24);
  assert.equal(k([mk("diff.page.frozen-changed", "error", { frozen: true })]), 23, "frozen on the finding counts without frozenPages");
  assert.equal(k([mk("diff.page.broken", "error", { page: "login" })]), 23);
  assert.equal(k(many(9, "diff.page.broken")), 18, "pixel/broken caps at 6");
  assert.equal(k(many(6, "exp.parity-failed")), 20, "parity caps at 4");
  assert.equal(k([mk("phase.setstate-in-raf")]), 23);
  assert.equal(k(many(6, "phase.setstate-in-raf")), 20, "phase caps at 4");
  assert.equal(k([mk("slop.glow", "error", { status: "parked" })]), 21, "a parked slop error deducts its 1 plus the parked 2");
  assert.equal(k(many(9, "trace.ax-untested", "error", { status: "parked" })), 18, "parked caps at 6");
  assert.equal(k([mk("eye.low-contrast", "error", { source: "eye" }), mk("diff.perf.lcp", "error", { source: "diff" }), mk("trace.ax-untested")]), 24, "eye, perf and trace never deduct");
  assert.equal(k([{ ...mk("slop.glow"), isNew: false }]), 24, "a finding at base is not new");
  assert.equal(karat([{ rule: "tests.playwright-failed", severity: "error" }], { testsFailed: false }), 24, "options override the derived booleans");
  assert.equal(karat([{ rule: "x", severity: "error" }], { guardFailed: true }), 18);
  const everything = [...many(9, "slop.glow"), ...many(9, "a11y.button-name"), ...many(6, "openapi.method.removed"), ...many(2, "tests.playwright-failed"), ...many(1, "guard.gold-and-app-mixed"), ...many(9, "diff.page.broken"), ...many(6, "exp.parity-failed"), ...many(6, "phase.x"), ...many(9, "trace.x", "error", { status: "parked" })];
  assert.equal(k(everything), 0, "floor 0");
  const breakdown = karatBreakdown([mk("slop.glow")]);
  assert.deepEqual(breakdown.deductions.find((d) => d.item === "new slop errors"), { item: "new slop errors", count: 1, points: 1 });
});

await test("experiments helpers: resolve all/flags (ConfigError on none/unknown), variant URL, env", () => {
  const experiments = [
    { flag: "new-nav", variants: ["A", "B"], param: "gbxp" },
    { flag: "alert-layout", variants: ["A", "B", "C"], param: "gbxp", header: "X-Experiment" },
  ];
  assert.deepEqual(resolveExperiments(undefined, experiments), []);
  assert.deepEqual(resolveExperiments("all", experiments), experiments);
  assert.deepEqual(resolveExperiments("alert-layout, new-nav,new-nav", experiments), [experiments[1], experiments[0]]);
  assert.throws(() => resolveExperiments("all", []), (e) => e.name === "ConfigError" && /no experiments/.test(e.message));
  assert.throws(() => resolveExperiments("nope", experiments), (e) => e.name === "ConfigError" && /"nope" is not in the manifest/.test(e.message));
  assert.equal(applyVariant("http://x/y", experiments[0], "B"), "http://x/y?gbxp=new-nav:B");
  assert.equal(applyVariant("http://x/y?z=1", experiments[0], "A"), "http://x/y?z=1&gbxp=new-nav:A");
  assert.equal(applyVariant("http://x/y", { flag: "f", param: null }, "B"), "http://x/y?gbxp=f:B");
  assert.deepEqual(variantEnvFor(experiments[0], "B"), { GOLDBERRY_VARIANT: "new-nav:B", GOLDBERRY_EXPERIMENT_FLAG: "new-nav", GOLDBERRY_EXPERIMENT_VARIANT: "B" });
});

// --- lint ----------------------------------------------------------------------------------------

const SEVERITY = {
  "slop.gradient-text": "error",
  "slop.default-gradient": "error",
  "slop.glassmorphism": "error",
  "slop.glow": "error",
  "slop.placeholder-name": "error",
  "slop.lorem-ipsum": "error",
  "slop.vague-error": "error",
  "slop.generic-heading": "error",
  "slop.emoji-in-ui": "error",
  "slop.raw-color": "error",
  "slop.heading-skip": "error",
  "a11y.img-alt": "error",
  "a11y.icon-button-name": "error",
  "a11y.positive-tabindex": "error",
  "a11y.outline-none": "warn",
  "a11y.placeholder-as-label": "warn",
  "slop.animated-layout": "warn",
  "slop.parse-error": "warn",
  "slop.ai-palette": "error",
  "slop.marquee": "error",
  "slop.radial-halo": "warn",
  "slop.vague-label": "warn",
  "slop.are-you-sure": "error",
  "a11y.click-on-div": "error",
  "a11y.role-without-keyboard": "error",
  "a11y.viewport-zoom-disabled": "error",
  "a11y.user-select-none-body": "error",
  "a11y.input-font-under-16": "warn",
  "slop.bounce-easing": "warn",
  "slop.grid-background": "warn",
  "slop.repeating-gradient": "warn",
  "slop.buzzword": "warn",
  "slop.pulsing-dot": "warn",
  "slop.oversized-heading": "warn",
  "slop.crushed-tracking": "warn",
  "slop.side-tab": "warn",
  "slop.aphoristic-cadence": "warn",
  "slop.hard-offset-shadow": "warn",
  "slop.justified-text": "warn",
  "slop.ungated-hover": "warn",
  "slop.keyframe-toggle": "warn",
  "slop.will-change-all": "warn",
  "slop.icon-hardcoded-color": "warn",
  "slop.ease-in": "warn",
  "slop.slow-ui-animation": "warn",
  "slop.scale-zero": "warn",
  "slop.animated-shadow": "warn",
  "slop.width-100vw": "warn",
  "slop.fixed-viewport-height": "warn",
  "slop.img-no-dimensions": "warn",
  "slop.manual-plural": "warn",
};
const POSITIVE = {
  "positive.tsx": {
    6: ["slop.default-gradient", "slop.glassmorphism", "slop.ai-palette"],
    7: ["slop.default-gradient", "slop.generic-heading", "slop.gradient-text"],
    8: ["slop.generic-heading", "slop.heading-skip"],
    9: ["slop.generic-heading", "slop.gradient-text"],
    10: ["slop.placeholder-name"],
    11: ["slop.lorem-ipsum"],
    12: ["slop.vague-error"],
    13: ["slop.emoji-in-ui"],
    14: ["a11y.img-alt", "slop.img-no-dimensions"],
    15: ["slop.img-no-dimensions"],
    16: ["a11y.icon-button-name"],
    19: ["a11y.positive-tabindex"],
    20: ["a11y.placeholder-as-label"],
    24: ["a11y.outline-none"],
    25: ["slop.glow"],
    26: ["slop.animated-layout"],
    27: ["slop.glow"],
    28: ["slop.gradient-text"],
    29: ["slop.default-gradient", "slop.ai-palette"],
  },
  "positive.css": {
    3: ["slop.default-gradient"],
    4: ["slop.gradient-text"],
    8: ["slop.glassmorphism"],
    11: ["slop.glow"],
    12: ["slop.glow"],
    13: ["slop.animated-layout"],
    14: ["slop.animated-layout"],
    16: ["slop.animated-layout"],
    18: ["a11y.outline-none"],
  },
  "adopted-positive.tsx": {
    4: ["a11y.user-select-none-body"],
    7: ["slop.fixed-viewport-height", "slop.width-100vw"],
    8: ["slop.buzzword", "slop.oversized-heading"],
    9: ["slop.buzzword"],
    10: ["slop.aphoristic-cadence"],
    11: ["slop.vague-label"],
    12: ["slop.vague-label"],
    13: ["slop.are-you-sure"],
    14: ["slop.manual-plural"],
    15: ["a11y.click-on-div"],
    16: ["a11y.role-without-keyboard"],
    17: ["slop.pulsing-dot"],
    18: ["slop.side-tab"],
    19: ["slop.hard-offset-shadow"],
    20: ["slop.crushed-tracking", "slop.justified-text"],
    21: ["slop.img-no-dimensions"],
    22: ["a11y.input-font-under-16"],
    23: ["a11y.viewport-zoom-disabled"],
    24: ["slop.icon-hardcoded-color"],
    25: ["slop.animated-shadow", "slop.bounce-easing", "slop.ease-in", "slop.keyframe-toggle", "slop.slow-ui-animation", "slop.ungated-hover", "slop.will-change-all"],
    26: ["slop.scale-zero"],
    27: ["slop.marquee"],
    28: ["slop.ai-palette"],
    29: ["slop.radial-halo"],
    30: ["slop.grid-background"],
    31: ["slop.repeating-gradient"],
    32: ["slop.ai-palette"],
  },
  "adopted-positive.css": {
    2: ["slop.ai-palette", "slop.default-gradient", "slop.radial-halo"],
    3: ["slop.grid-background"],
    4: ["slop.repeating-gradient"],
    5: ["slop.marquee"],
    6: ["slop.bounce-easing"],
    7: ["slop.ease-in"],
    8: ["slop.slow-ui-animation"],
    9: ["slop.scale-zero"],
    10: ["slop.keyframe-toggle"],
    11: ["slop.will-change-all"],
    12: ["slop.ungated-hover"],
    13: ["slop.animated-shadow"],
    14: ["slop.fixed-viewport-height", "slop.width-100vw"],
    15: ["slop.side-tab"],
    16: ["slop.hard-offset-shadow"],
    17: ["slop.crushed-tracking", "slop.justified-text"],
    18: ["a11y.input-font-under-16"],
    19: ["a11y.user-select-none-body"],
    20: ["slop.animated-layout"],
  },
};
/** Without a positive fixture file: raw-color needs a tokens file and parse-error a broken file (their own tests below); the two a11y change-set rules are decided on the change set. */
const CHANGE_SET_RULES = ["slop.raw-color", "slop.parse-error", "a11y.reduced-motion-absent", "a11y.removed-signal"];

await test("lint: every rule fires on the positive fixtures with file, line, severity, snippet and fix — and nothing else fires", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  assert.equal(rules.length, RULE_IDS.length - 1, "raw-color is off without a tokens file");
  const env = { tailwindMajor: 3 };
  const found = Object.keys(POSITIVE).flatMap((file) => lintText(read(`lint/${file}`), file, settings, rules, null, env));
  const expected = Object.entries(POSITIVE).flatMap(([file, lines]) => Object.entries(lines).flatMap(([line, ruleIds]) => ruleIds.map((rule) => `${file}:${line}:${rule}`)));
  const actual = found.map((f) => `${f.file}:${f.line}:${f.rule}`);
  assert.deepEqual([...actual].sort(), [...expected].sort());
  for (const f of found) {
    assert.equal(f.severity, SEVERITY[f.rule], f.rule);
    assert.ok(f.fix.length > 10, `${f.rule} needs a one-line fix`);
    assert.ok(f.snippet.length > 0, `${f.rule} needs a snippet`);
    assert.ok(f.message.length > 0);
  }
  assert.deepEqual([...new Set(found.map((f) => f.rule))].sort(), RULE_IDS.filter((id) => !CHANGE_SET_RULES.includes(id)).sort());
});

// An unclosed quote before a tag, or a tag without its closing `>`, left tagEnd() at -1 and uiTextSpans() rescanning from 0
// forever (one 44-byte file never returned). In a child process under a timeout, so a regression fails instead of hanging.
await test("lint: a file with an unclosed quote or an unclosed tag is linted and returns", () => {
  const dir = tmpDir("goldberry-unclosed-");
  const child = write(dir, "lint-once.mjs", [
    `import { DEFAULT_SETTINGS } from ${JSON.stringify(path.join(SCRIPTS, "common.mjs"))};`,
    `import { activeRules, lintText } from ${JSON.stringify(path.join(SCRIPTS, "lint", "index.mjs"))};`,
    'const settings = structuredClone(DEFAULT_SETTINGS);',
    'const rules = activeRules(settings);',
    // a: the unclosed quote; b: a tag without its closing `>` (one finding: the unterminated tag, see the next test); c: <img> inside a regex literal
    'for (const [file, text] of [["a.html", \'<div class="oops">\\n<p>text</p>\\n<img alt="a" width="8" height="8">\\n\'], ["b.html", "<img src=\\"x\\n"], ["c.tsx", "export const A = () => <div title={/[}]<img>/.test(value)}>x</div>;\\n"]]) {',
    "  const n = lintText(text, file, settings, rules, null, {}).length;",
    "  console.log(file + ' ' + n);",
    "}",
  ].join("\n"));
  const run = spawnSync(process.execPath, [child], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.signal, null, `lintText did not return on an unclosed tag (${run.signal})`);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "a.html 0\nb.html 1\nc.tsx 0\n");
});

await test("slop.parse-error: a tag without its closing `>` is reported once per file, on the line of the `<` — never a comparison, a comment, a string, a regex literal or a CSS file", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  const parseErrors = (file, text) => lintText(text, file, settings, rules).filter((f) => f.rule === "slop.parse-error");
  const show = (file, text) => parseErrors(file, text).map((f) => `${f.line} [${f.severity}] ${f.message}`);
  // an unclosed attribute quote hides the `>` of its tag (the 44-byte file that once never returned)
  assert.deepEqual(show("a.html", '<div class="oops>\n<p>text</p>\n<img alt="a">\n'), ['1 [warn] tag without its closing ">" (unclosed attribute quote?): <div class="oops>']);
  // a tag cut off at the end of the file
  assert.deepEqual(show("b.html", '<img src="x\n'), ['1 [warn] tag without its closing ">" (unclosed attribute quote?): <img src="x']);
  assert.deepEqual(show("c.tsx", 'export const A = () => (\n  <main>\n    <a\n      href="/docs"\n      title="broken\n'), ['3 [warn] tag without its closing ">" (unclosed attribute quote?): <a']);
  assert.equal(parseErrors("b.html", '<img src="x\n')[0].fix, rules.find((rule) => rule.id === "slop.parse-error").fix);
  // not a tag: a comparison in a script (spaced, or glued to its operand with no `>` left in the file), a comment, a string, a regex literal, a CSS file
  for (const [file, text] of [
    ["ok.html", "<main>\n  <p>Fine</p>\n  <script>\n    if (a < b) { go(); }\n    if (a<b) { stop(); }\n  </script>\n</main>\n"],
    ["glued.tsx", "export const under = (i, n) => i<n;\n"],
    ["comment.tsx", '{/* <div class="oops> */}\n// <img src="x\nexport const X = 1;\n'],
    ["comment.html", "<!-- <img src=\"x -->\n<p>ok</p>\n"],
    ["string.tsx", "const html = '<img src=\"x';\nexport default html;\n"],
    ["regex.tsx", 'export const A = () => <div title={/[}]<img>/.test(value)}>x</div>;\n'],
    ["kind.css", '.a::before { content: "<div class=\\"oops>"; }\n'],
  ]) {
    assert.deepEqual(parseErrors(file, text), [], `${file}: ${text.slice(0, 50)}`);
  }
  // a backslash escapes a quote in JSX/TSX only: in an HTML, Vue or Svelte template `data-path="C:\"` is a closed value
  assert.deepEqual(parseErrors("a.html", '<img data-path="C:\\" alt="a">\n'), []);
  assert.deepEqual(parseErrors("a.svelte", '<img data-path="C:\\" alt="a">\n'), []);
  assert.deepEqual(show("a.tsx", '<img data-path="C:\\" alt="a">\n'), ['1 [warn] tag without its closing ">" (unclosed attribute quote?): <img data-path="C:\\" alt="a">']);
  // a file that is not UTF-8 is the same rule, with the severity the manifest gives it (none when it is off)
  const root = tmpDir();
  write(root, "broken.css", Buffer.from([0x2e, 0x61, 0x20, 0x7b, 0xff, 0xfe, 0x7d]));
  settings.slop.rules = { "slop.parse-error": "error" };
  assert.equal(lintFile(root, "broken.css", settings, activeRules(settings)).findings[0].severity, "error");
  settings.slop.rules = { "parse-error": "off" };
  assert.deepEqual(lintFile(root, "broken.css", settings, activeRules(settings)), { findings: [], linted: true });
});

await test("lint: the negative fixtures produce no finding; parse-error for non-UTF-8; test and story files are not linted", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  for (const file of ["negative.tsx", "negative.css", "adopted-negative.tsx", "adopted-negative.css"]) {
    assert.deepEqual(lintText(read(`lint/${file}`), file, settings, rules, null, { tailwindMajor: 3 }), [], file);
  }
  // Tailwind 4 gates `hover:` itself: the same utilities are not flagged there (plain CSS :hover still is, see adopted-positive.css)
  const tw4 = lintText(read("lint/adopted-positive.tsx"), "adopted-positive.tsx", settings, rules, null, { tailwindMajor: 4 });
  assert.ok(!tw4.some((f) => f.rule === "slop.ungated-hover" && f.message.includes("Tailwind")));
  const tw3 = lintText(read("lint/adopted-positive.tsx"), "adopted-positive.tsx", settings, rules, null, { tailwindMajor: 3 });
  assert.ok(tw3.some((f) => f.rule === "slop.ungated-hover" && f.message.includes("Tailwind 3")));
  const root = tmpDir();
  write(root, "broken.css", Buffer.from([0x2e, 0x61, 0x20, 0x7b, 0xff, 0xfe, 0x7d]));
  write(root, "empty.css", "");
  const broken = lintFile(root, "broken.css", settings, rules);
  assert.equal(broken.linted, true);
  assert.deepEqual(broken.findings.map((f) => f.rule), ["slop.parse-error"]);
  assert.equal(broken.findings[0].severity, "warn");
  assert.deepEqual(lintFile(root, "empty.css", settings, rules).findings, []);
  assert.deepEqual(lintFile(root, "src/a.test.tsx", settings, rules), { findings: [], linted: false });
  write(root, "src/a.stories.tsx", read("lint/positive.tsx"));
  assert.equal(lintFile(root, "src/a.stories.tsx", settings, rules).linted, false);
});

// Regression (UEC run 2026-12-15): a code base written with React.createElement only (no JSX) was invisible to every
// attribute rule. The props object of a createElement call is read as the attributes of a JSX tag.
await test("lint: React.createElement calls are read like JSX tags — the positive fixture fires on its lines, the negative fixture fires nothing", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  const lint = (file) => lintText(read(`lint/${file}`), file, settings, rules, null, { tailwindMajor: 3 });
  const expected = {
    4: ["a11y.user-select-none-body"],
    5: ["slop.oversized-heading"],
    6: ["slop.heading-skip"],
    7: ["a11y.img-alt"],
    8: ["slop.img-no-dimensions"],
    9: ["a11y.icon-button-name"],
    10: ["a11y.positive-tabindex"],
    11: ["a11y.placeholder-as-label"],
    12: ["a11y.click-on-div"],
    13: ["a11y.role-without-keyboard"],
    14: ["a11y.input-font-under-16"],
    15: ["slop.icon-hardcoded-color"],
    16: ["slop.vague-label"],
  };
  const actual = lint("create-element-positive.ts").map((f) => `${f.line}:${f.rule}`);
  assert.deepEqual(actual.sort(), Object.entries(expected).flatMap(([line, ids]) => ids.map((id) => `${line}:${id}`)).sort());
  assert.deepEqual(lint("create-element-negative.ts"), []);
});

await test("lint: the same element in JSX and in createElement(...) / React.createElement(...) form gives the same findings", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  const ids = (file, text) => lintText(text, file, settings, rules, null, { tailwindMajor: 3 }).map((f) => f.rule).sort();
  const pairs = [
    ['<img src="/a.png" width={8} height={8} />', 'createElement("img", { src: "/a.png", width: 8, height: 8 })', ["a11y.img-alt"]],
    ['<img src="/a.png" alt="A" />', 'React.createElement("img", { src: "/a.png", alt: "A" })', ["slop.img-no-dimensions"]],
    ['<img src="/a.png" alt="" style={{ width: 8, height: 8 }} />', "createElement('img', { src: '/a.png', alt: '', style: { width: 8, height: 8 } })", []],
    ['<button type="button"><svg aria-hidden="true"><path d="M0 0" /></svg></button>', 'createElement("button", { type: "button" }, createElement("svg", { "aria-hidden": "true" }, createElement("path", { d: "M0 0" })))', ["a11y.icon-button-name"]],
    ['<button type="button" aria-label="Close"><svg aria-hidden="true" /></button>', 'createElement("button", { type: "button", "aria-label": "Close" }, createElement("svg", { "aria-hidden": "true" }))', []],
    ['<button type="button"><svg aria-hidden="true" /> Close</button>', 'createElement("button", { type: "button" }, createElement("svg", { "aria-hidden": "true" }), " Close")', []],
    ["<div tabIndex={3} />", "createElement('div', { tabIndex: 3 })", ["a11y.positive-tabindex"]],
    ['<input placeholder="Search" />', 'createElement("input", { placeholder: "Search" })', ["a11y.placeholder-as-label"]],
    ['<input name="q" placeholder="Search" />', 'createElement("input", { name: "q", placeholder: "Search" })', []],
    ["<div onClick={go}>x</div>", 'createElement("div", { onClick: go }, "x")', ["a11y.click-on-div"]],
    ["<div onClick={(e) => e.stopPropagation()}>x</div>", 'createElement("div", { onClick: (e) => e.stopPropagation() }, "x")', []],
    ['<li role="option" onClick={go}>x</li>', 'createElement("li", { role: "option", onClick: go }, "x")', ["a11y.role-without-keyboard"]],
    ['<input className={cn("text-sm", wide && "w-full")} />', 'createElement("input", { className: cn("text-sm", wide && "w-full") })', ["a11y.input-font-under-16"]],
    ['<input type="checkbox" className="text-sm" />', 'createElement("input", { type: "checkbox", className: "text-sm" })', []],
    ['<h1 className="text-[80px]">Big</h1>', 'createElement("h1", { className: "text-[80px]" }, "Big")', ["slop.oversized-heading"]],
    ["<a href=\"/docs\">Learn more</a>", 'createElement("a", { href: "/docs" }, "Learn more")', ["slop.vague-label"]],
    ["<Button>OK</Button>", "createElement(Button, null, 'OK')", ["slop.vague-label"]],
    ["<UI.Button>Save draft</UI.Button>", "createElement(UI.Button, null, 'Save draft')", []],
    ['<svg><path stroke="#00ff00" d="M0 0" /></svg>', 'createElement("svg", null, createElement("path", { stroke: "#00ff00", d: "M0 0" }))', ["slop.icon-hardcoded-color"]],
  ];
  for (const [jsx, call, rulesExpected] of pairs) {
    const fromJsx = ids("a.tsx", `export const A = ({ go, cn, wide, Button, UI }) => (\n  <>\n    ${jsx}\n  </>\n);\n`);
    const fromCall = ids("a.ts", `import React, { createElement, Fragment } from "react";\nexport const A = ({ go, cn, wide, Button, UI }) =>\n  createElement(Fragment, null,\n    ${call},\n  );\n`);
    assert.deepEqual(fromJsx, rulesExpected, `JSX: ${jsx}`);
    assert.deepEqual(fromCall, rulesExpected, `createElement: ${call}`);
  }
  // heading order is read across sibling calls; a DOM document.createElement is not a React element
  assert.deepEqual(ids("h.ts", 'createElement("section", null, createElement("h1", null, "A"), createElement("h3", null, "B"));\n'), ["slop.heading-skip"]);
  assert.deepEqual(ids("d.ts", 'const img = document.createElement("img");\nimg.src = "/a.png";\n'), []);
});

// Regression (UEC run 2026-12-15): slop.animated-shadow fired on 289 `transition-colors` and on every transition list
// that named `color`; 99% false positives. It now fires only on a transition or animation that animates box-shadow.
await test("slop.animated-shadow: only a transition that covers box-shadow on an element whose hover/focus/active state changes its shadow, or a keyframes animation of box-shadow", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings).filter((rule) => rule.id === "slop.animated-shadow");
  const lines = (file, text) => lintText(text, file, settings, rules, null, { tailwindMajor: 3 }).map((f) => f.line);
  const flagged = [
    // Tailwind: an explicit shadow transition, `transition-all` or the bare `transition` (it covers box-shadow), with a state shadow change on the same element
    ["a.tsx", '<div className="transition-shadow hover:shadow-lg">x</div>\n'],
    ["a.tsx", '<div className="rounded transition-all duration-150 focus-visible:shadow-md">x</div>\n'],
    ["a.tsx", '<div className="transition hover:shadow-xl">x</div>\n'],
    ["a.tsx", '<div className="transition-[box-shadow,transform] group-hover:shadow-md">x</div>\n'],
    ["a.tsx", '<div\n  className={cn(\n    "transition-shadow",\n    "hover:shadow-lg",\n  )}\n>x</div>\n'],
    ["a.ts", 'createElement("div", { className: cn("transition-shadow", active && "hover:shadow-lg") }, "x");\n'],
    // CSS: box-shadow (or all, or no property) in the transition list, and a state rule of the same selector changes box-shadow
    ["a.css", ".card { transition: box-shadow 200ms; }\n.card:hover { box-shadow: 0 4px 8px rgba(0, 0, 0, 0.2); }\n"],
    ["a.css", ".card { transition: all 150ms ease-out; }\n.card:focus-visible { box-shadow: 0 0 0 2px #000; }\n"],
    ["a.css", ".card { transition-property: opacity, box-shadow; }\n.card.is-open { box-shadow: none; }\n"],
    // a keyframes animation of box-shadow always animates it
    ["a.css", "@keyframes pulse-ring { from { box-shadow: 0 0 0 0 #000; } to { box-shadow: 0 0 0 8px transparent; } }\n.dot { animation: pulse-ring 1s infinite; }\n"],
  ];
  for (const [file, text] of flagged) assert.equal(lines(file, text).length, 1, `${file} must flag once: ${text}`);
  // the line of the finding: the transition (Tailwind: the class; CSS: the declaration; keyframes: the animation)
  assert.deepEqual(lines("a.tsx", flagged[4][1]), [3]);
  assert.deepEqual(lines("a.css", flagged[6][1]), [1]);
  assert.deepEqual(lines("a.css", flagged[9][1]), [2]);
  const clean = [
    // the 99%: colour transitions, and shadow transitions on an element whose shadow never changes on a state
    ["a.tsx", '<a className="text-muted-foreground transition-colors hover:text-foreground">Docs</a>\n'],
    ["a.tsx", '<div className="shadow-sm transition-colors hover:bg-muted">row</div>\n'],
    ["a.tsx", '<div className="transition-shadow shadow-md">x</div>\n'],
    ["a.tsx", '<div className="transition-all hover:bg-muted">x</div>\n'],
    // a focus ring (ring-*, a box-shadow under the hood) may fade: the shadcn input pattern
    ["a.tsx", '<input className="transition-[color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring/50" />\n'],
    ["a.tsx", '<div className="transition-[border-color,box-shadow] focus-within:ring-2">x</div>\n'],
    // two elements: the shadow change is on another element than the transition
    ["a.tsx", '<div className="transition-shadow">\n  <span className="hover:shadow-lg">x</span>\n</div>\n'],
    ["a.css", ".link { transition: color 150ms, border-radius 150ms; }\n.link:hover { color: red; }\n"],
    ["a.css", ".card { transition: box-shadow 200ms; }\n.other:hover { box-shadow: 0 4px 8px rgba(0, 0, 0, 0.2); }\n"],
    ["a.css", ".card { transition: opacity 200ms; }\n.card:hover { box-shadow: 0 4px 8px rgba(0, 0, 0, 0.2); }\n"],
    ["a.css", "@keyframes fade { from { opacity: 0; } to { opacity: 1; } }\n.dot { animation: fade 1s; }\n"],
  ];
  for (const [file, text] of clean) assert.deepEqual(lines(file, text), [], `${file} must not flag: ${text}`);
});

// Regression (UEC run 2026-12-15): `outline-none` in one cn() argument and the focus ring in the next argument, on the
// next line, was reported as "outline-none without a focus style". The whole class expression is read now.
await test("a11y.outline-none: a focus-visible:ring*/outline*, focus:ring* anywhere in the same cn()/clsx()/classnames() call or className expression is the focus style", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings).filter((rule) => rule.id === "a11y.outline-none");
  const lines = (file, text) => lintText(text, file, settings, rules).map((f) => f.line);
  const clean = [
    ["a.tsx", '<li\n  className={cn(\n    "rounded-md outline-none transition-colors",\n    active && "bg-muted",\n    "focus-visible:ring-2 focus-visible:ring-ring",\n  )}\n/>\n'],
    ["a.tsx", '<button\n  className={clsx("outline-none",\n    "focus-visible:outline-2 focus-visible:outline-offset-2")}\n/>\n'],
    ["a.tsx", '<button className={classnames(\n  "focus:outline-none",\n  "focus:ring-2 focus:ring-ring",\n)} />\n'],
    ["a.tsx", '<input\n  className={`outline-none ${base}\n    focus-visible:ring-1`}\n/>\n'],
    ["a.ts", 'createElement("li", {\n  tabIndex: 0,\n  className: cn(\n    "outline-none",\n    uncounted ? "" : "cursor-default focus-visible:ring-2 focus-visible:ring-ring",\n  ),\n});\n'],
  ];
  for (const [file, text] of clean) assert.deepEqual(lines(file, text), [], `${file} must not flag: ${text}`);
  const flagged = [
    // the ring belongs to another element, or there is none
    ["a.tsx", '<li\n  className={cn(\n    "outline-none",\n    "px-2",\n  )}\n/>\n', [3]],
    ["a.tsx", '<div className={cn("outline-none")}>\n  <span className="focus-visible:ring-2" />\n</div>\n', [1]],
    ["a.ts", 'createElement("li", {\n  className: cn(\n    "outline-none",\n    "rounded",\n  ),\n  title: "focus-visible:ring-2",\n});\n', [3]],
  ];
  for (const [file, text, expected] of flagged) assert.deepEqual(lines(file, text), expected, `${file} must flag: ${text}`);
});

await test("lint: QA samples — benign real code fires no error rule (and none of the noisy warn rules); the pinned positives fire on their line", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  const run = (file, text, rule) => lintText(text, file, settings, rules, null, { tailwindMajor: 3 }).filter((f) => f.rule === rule);
  const clean = [
    // slop.ai-palette
    ["slop.ai-palette", "Badge.tsx", `<p className="bg-emerald-500 text-sky-700">Paid</p>`],
    ["slop.ai-palette", "Hero.tsx", `<section className="bg-gradient-to-br from-violet-200 to-fuchsia-100">Spring</section>`],
    ["slop.ai-palette", "Chip.tsx", `<span className="bg-indigo-950/10 border border-indigo-950/20">Info</span>`],
    ["slop.ai-palette", "A.tsx", `// TODO replace text-purple-600 once tokens land\nexport const A = () => <p className="text-fg">ok</p>;`],
    ["slop.ai-palette", "tokens.css", `:root {\n  --brand-violet: #7c3aed;\n}\n`],
    ["slop.ai-palette", "Card.tsx", `<div className="border border-purple-300 rounded-lg">x</div>`],
    // slop.marquee: the name token is exactly marquee / scroll / scroll-<side>
    ["slop.marquee", "L.tsx", `<div className="animate-spin h-4 w-4" aria-hidden="true" />`],
    ["slop.marquee", "m.css", `.reveal { animation: scroll-reveal 600ms ease-out both; }\n@keyframes scroll-reveal { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }\n`],
    ["slop.marquee", "e.css", `.x { animation: var(--reveal-on-scroll) 300ms ease-out; }\n`],
    // slop.radial-halo: only a radial whose LAST stop fades out, inside one gradient call
    ["slop.radial-halo", "b.css", `.vignette { background: radial-gradient(ellipse at center, transparent 40%, rgba(0,0,0,.6) 100%); }\n`],
    ["slop.radial-halo", "c.css", `.glass { background: linear-gradient(180deg, rgba(255,255,255,.7), transparent); backdrop-filter: blur(8px); }\n`],
    ["slop.radial-halo", "d.css", `.img { mask-image: radial-gradient(circle, #000 40%, transparent 70%); filter: blur(2px); }\n`],
    ["slop.radial-halo", "i.css", `.spotlight { background: radial-gradient(transparent 30%, rgba(0,0,0,.5)); backdrop-filter: blur(4px); }\n`],
    ["slop.radial-halo", "g.css", `.panel { background: radial-gradient(circle at top, #fff, #eee), linear-gradient(transparent, #000); backdrop-filter: blur(8px); }\n`],
    // slop.vague-label
    ["slop.vague-label", "B.tsx", `<p>The report is ready. <a href="/reports">Open the Q3 report</a> for details.</p>`],
    ["slop.vague-label", "C.tsx", `<button type="button">{labels.save}</button>`],
    ["slop.vague-label", "E.tsx", `<a href="/billing"><span className="sr-only">About billing, </span>Learn more</a>`],
    ["slop.vague-label", "j.tsx", `<a href="/docs">Learn more<span className="sr-only"> about billing</span></a>`],
    ["slop.vague-label", "I.tsx", `<a\n  href="/docs"\n  className="link"\n>\n  <ArrowIcon />\n  Documentation\n</a>\n`],
    // slop.are-you-sure: a sentence that merely contains the words is copy
    ["slop.are-you-sure", "C.tsx", `const copy = "Before you continue: are you sure the totals match? Check the export.";\n`],
    ["slop.are-you-sure", "D.tsx", `/**\n * "Are you sure?" dialogs are replaced by specific copy.\n */\nexport const X = 1;\n`],
    ["slop.are-you-sure", "E.ts", `const LEGACY = /^Are you sure\\?$/;\n`],
    // a11y.click-on-div
    ["a11y.click-on-div", "I.tsx", `<div className="fixed inset-0 bg-black/40" onClick={onClose} aria-hidden="true" />`],
    ["a11y.click-on-div", "J.tsx", `<div onClick={(e) => e.stopPropagation()}>\n  <Menu />\n</div>\n`],
    ["a11y.click-on-div", "K.tsx", `export const Cell = (p) => <div {...p} onClick={p.onClick}>x</div>;\n`],
    ["a11y.click-on-div", "L.tsx", `<div tabIndex={0} onClick={open} onKeyUp={onKey}>Open</div>`],
    // a11y.role-without-keyboard: native elements, spreads, a tablist that handles the keys
    ["a11y.role-without-keyboard", "F.tsx", `<button role="tab" aria-selected={active} onClick={onSelect}>General</button>`],
    ["a11y.role-without-keyboard", "G.tsx", `<a href="/x" role="button" onClick={navigate}>Sign in</a>`],
    ["a11y.role-without-keyboard", "H.tsx", `<input type="checkbox" role="switch" checked={on} onClick={toggle} />`],
    ["a11y.role-without-keyboard", "I.tsx", `<div role="option" {...getItemProps({ item })} onClick={() => pick(item)}>{item.label}</div>`],
    ["a11y.role-without-keyboard", "J.tsx", `<div role="tablist" onKeyDown={onArrow}>\n  {tabs.map((t) => <div key={t.id} role="tab" aria-selected={t.active} tabIndex={t.active ? 0 : -1} onClick={() => activate(t.id)}>{t.label}</div>)}\n</div>\n`],
    // a11y.viewport-zoom-disabled
    ["a11y.viewport-zoom-disabled", "B.html", `<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5" />\n`],
    ["a11y.viewport-zoom-disabled", "Map.tsx", `export const layers = { maximumScale: 1, minimumScale: 0.5 };\n`],
    // a11y.user-select-none-body: the WHOLE selector must be body/html/:root/*
    ["a11y.user-select-none-body", "h.css", `.toolbar,\n.toolbar * { user-select: none; }\n`],
    ["a11y.user-select-none-body", "c.css", `body {\n  margin: 0;\n  user-select: auto;\n}\n`],
    // the noisy warn rules on benign real code
    ["slop.ungated-hover", "D.tsx", `<nav><a className="text-gray-700 hover:bg-gray-100 hover:text-gray-900" href="/x">x</a></nav>`],
    ["slop.ungated-hover", "styles.css", `.nav a:hover { background: #eee; color: #333; }\n`],
    ["slop.ungated-hover", "j.css", `@media not all and (pointer: coarse) {\n  .btn:hover { transform: scale(1.05); }\n}\n`],
    ["slop.slow-ui-animation", "e.css", `.loader { animation: spin 1.2s linear infinite; }\n`],
    ["slop.slow-ui-animation", "panel.css", `.face.is-thinking { animation: ring 1.6s infinite; }\n`],
    ["slop.slow-ui-animation", "E.tsx", `<SheetContent className="duration-500">x</SheetContent>\n`],
    ["slop.buzzword", "B.tsx", `export const LockButton = ({ id }) => {\n  const unlock = useMutation(api.records.unlock);\n  return <button onClick={() => unlock(id)}>Unlock record</button>;\n};\n`],
    ["slop.buzzword", "a.css", `.unlock-button {\n  background: transparent;\n}\n`],
    ["slop.buzzword", "D.tsx", `<iframe seamless src="/x" title="Preview" />`],
    ["a11y.input-font-under-16", "g.css", `input[type="submit"] { font-size: 14px; }\n`],
    ["a11y.input-font-under-16", "e.css", `input::placeholder { font-size: 13px; }\n`],
    ["a11y.input-font-under-16", "f.css", `.input-group-text { font-size: 14px; }\n`],
    ["a11y.input-font-under-16", "E.tsx", `<input type="range" className="text-sm" aria-label="Volume" />`],
    ["slop.img-no-dimensions", "F.tsx", `<img src={user.avatarUrl} alt="" className="h-10 w-10 rounded-full object-cover" />`],
    ["slop.img-no-dimensions", "G.tsx", `export const Img = (props) => <img {...props} ref={ref} />;\n`],
    ["slop.img-no-dimensions", "I.tsx", `<img src="/cover.jpg" alt="" style={{ aspectRatio: "16 / 9" }} />`],
    ["slop.hard-offset-shadow", "b.css", `.ring { box-shadow: 0 0 0 1px red; }\n`],
    ["slop.hard-offset-shadow", "c.css", `.btn { box-shadow: 0 1px 0 0 #fff; }\n`],
    ["slop.glow", "H.tsx", `<p className="shadow-[0_0_4px_rgba(0,0,0,0.2)]">soft ring, not a glow</p>\n`],
    // the false alarms of the real-code pass (benign, once reported as errors)
    ["slop.generic-heading", "q.html", `<script>\n  const status = await (await fetch('/next-status')).json();\n</script>\n<button class="popover-next-btn">Next</button>\n<p>Generation costs the same at any fidelity.</p>\n`],
    ["slop.emoji-in-ui", "Footer.tsx", `<footer>© 2026 Acme · ® Registered · ™ Trademark</footer>\n<p><i aria-hidden="true">✓</i> Written to source</p>\n`],
    ["a11y.img-alt", "a.jsx", `const pattern = /<img [^>]*badges[^>]*>/;\nexport const A = () => <div title={/[}]<img>/.test(value)}>x</div>;\n`],
    ["a11y.img-alt", "b.svelte", `<img {alt} src={src} width="8" height="8" />\n`],
    ["slop.glow", "ring.css", `.key.is-active::before { box-shadow: 0 0 0 1px oklch(13% 0 0 / 0.12), 0 0 4px color-mix(in oklch, var(--patina) 60%, transparent); }\n#a { box-shadow: 0 0 1px black; }\n`],
    ["slop.default-gradient", "stripe.css", `.a { background: repeating-linear-gradient(45deg, #38bdf8 0 8px, #0284c7 8px 16px); }\n`],
    // the QA fixes, each with what must not fire
    ["slop.manual-plural", "C.tsx", `const key = prefix + "s";\nexport const X = key;\n`],
    ["a11y.input-font-under-16", "p.css", `.form textarea::placeholder { font-size: 14px; }\n`],
    ["a11y.input-font-under-16", "q.css", `@media (pointer: coarse) {\n  .form textarea { font-size: 16px; }\n}\n.form textarea { font-size: 14px; }\n`],
    ["slop.animated-layout", "k.css", `@keyframes fade { from { opacity: 0; max-height: 0; } to { opacity: 1; max-height: 100%; } }\n`],
    ["slop.animated-layout", "E.tsx", `<div className="transition-[max-height]">x</div>`],
    ["slop.side-tab", "r.css", `.x { border-left: 1px solid #000; border-radius: 8px; }\n.y { border-left: var(--hairline) solid #000; border-radius: 8px; }\n`],
    ["slop.side-tab", "s.css", `.x {\n  border-left-width: 4px;\n  border-left-style: none;\n  border-radius: 8px;\n}\n`],
    ["a11y.viewport-zoom-disabled", "M.tsx", "const viewport = `width=device-width, initial-scale=1, maximum-scale=${max}`;\nconst max = 5;\n"],
    ["slop.vague-label", "V.tsx", `<a href="/pricing">Read more about pricing</a>\n<button type="button">Continue to payment</button>\n<a href="/x">Order details</a>\n`],
    ["slop.keyframe-toggle", "s.css", `.spinner:hover { animation-play-state: paused; }\n.menu.open { animation-play-state: running; }\n`],
    ["slop.icon-hardcoded-color", "M.tsx", `<svg><path style="fill:currentColor" /></svg>\n<div style="fill:#fff" />\n`],
    ["slop.bounce-easing", "A.tsx", `const spring = { type: "spring", stiffness: 300, damping: 24, bounce: 0 };\n`],
    ["slop.crushed-tracking", "A.tsx", `<h2 className="text-3xl tracking-tight">Teams</h2>`],
    ["slop.oversized-heading", "v.css", `h1 { font-size: 4rem; line-height: 1.1; }\n`],
    ["slop.scale-zero", "w.css", `@keyframes pop-out { from { transform: scale(1); } to { transform: scale(0); } }\n`],
    ["slop.scale-zero", "u.css", `.menu {\n  transform: scale(0);\n}\n`],
    ["slop.grid-background", "x.css", `.x { background-image: linear-gradient(rgba(0,0,0,.2) 1px, transparent 1px); background-size: 20px 20px; }\n`],
    ["slop.slow-ui-animation", "o.css", `.btn {\n  transition-duration: 200ms;\n}\n`],
  ];
  for (const [rule, file, text] of clean) assert.deepEqual(run(file, text, rule), [], `${rule} :: ${file}: ${text.slice(0, 70)}`);
  const hits = [
    // [rule, file, text, line]
    ["slop.ai-palette", "E.tsx", `<p className="text-[#8b5cf6]">Pro</p>`, 1],
    ["slop.ai-palette", "h.css", `.badge { color: rgb(139, 92, 246); }`, 1],
    ["slop.ai-palette", "i.css", `.badge { background-color: hsl(258, 90%, 66%); }`, 1],
    ["slop.ai-palette", "k.css", `.badge {\n  color:\n    #8b5cf6;\n}`, 3],
    ["slop.ai-palette", "K.tsx", `<span className="ring-pink-500 fill-violet-600">x</span>`, 1],
    // one finding, on the animation line, when the keyframes are in the file
    ["slop.marquee", "r.css", `.track { animation: marquee 30s linear infinite; }\n@keyframes marquee { from { transform: translateX(0); } to { transform: translateX(-50%); } }`, 1],
    ["slop.marquee", "O.tsx", `<div className="animate-scroll-left">tick</div>`, 1],
    ["slop.radial-halo", "g.css", `.orb { background: radial-gradient(circle, #f0f 0%, rgba(240,0,255,0) 70%); }`, 1],
    ["slop.radial-halo", "f.css", `.orb { background: radial-gradient(circle, rgba(139,92,246,.5), rgba(139,92,246,0) 70%); filter: blur(40px); }`, 1],
    ["slop.vague-label", "R.tsx", `<a href="/docs">Click&nbsp;here</a>`, 1],
    ["slop.vague-label", "S.tsx", `<a href="/docs">Learn more <span aria-hidden="true">→</span></a>`, 1],
    ["slop.vague-label", "P.tsx", `<button type="button">Ok</button>`, 1],
    ["slop.vague-label", "Q.tsx", `<button type="button">yes</button>`, 1],
    ["slop.vague-label", "O.tsx", `<Button onClick={onOk}>OK</Button>`, 1],
    ["slop.are-you-sure", "J.tsx", `<DialogTitle>Are you sure?</DialogTitle>`, 1],
    ["slop.are-you-sure", "M.tsx", `<p>Are you sure you want to delete <strong>{name}</strong>?</p>`, 1],
    ["slop.are-you-sure", "L.tsx", "const t = `\n  Are you sure?`;", 1],
    ["a11y.viewport-zoom-disabled", "K.tsx", `export const viewport = { width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false };`, 1],
    ["a11y.viewport-zoom-disabled", "L.html", `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale = 1.00">`, 1],
    ["a11y.viewport-zoom-disabled", "J.html", `<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=0">`, 1],
    ["a11y.user-select-none-body", "G.tsx", `<body\n  className="min-h-screen bg-background font-sans antialiased select-none"\n>\n{children}\n</body>`, 2],
    ["a11y.user-select-none-body", "j.scss", `body {\n  @apply select-none;\n}`, 2],
    ["slop.hard-offset-shadow", "E.tsx", `<button className="shadow-[-4px_-4px_0_#000]">Go</button>`, 1],
    ["slop.generic-heading", "N.html", `<h1>Unlock the power of AI</h1>`, 1],
    ["slop.generic-heading", "N2.html", `<h2>Next-generation platform</h2>`, 1],
    ["slop.emoji-in-ui", "E.tsx", `<h2>✨ Ship it</h2>`, 1],
    ["slop.emoji-in-ui", "E2.tsx", `<p>🚀 Launch · 💡 Idea</p>`, 1],
    ["slop.emoji-in-ui", "E3.tsx", `<p>©\uFE0F forced</p>`, 1],
    ["a11y.img-alt", "I.html", `<img src="x.png">`, 1],
    ["slop.glow", "G.css", `.a { box-shadow: 0 0 8px #0ff; }\n.b { text-shadow: 0 0 6px #fff; }`, [1, 2]],
    ["slop.glow", "G.tsx", `<span className="shadow-[0_0_20px_#a855f7]">glow</span>`, 1],
    ["slop.default-gradient", "D.css", `.a { background: linear-gradient(90deg, #3b82f6, #22d3ee); }`, 1],
    // the QA fixes and misses: the finding and the line it sits on
    ["slop.manual-plural", "g.tsx", `const plural = "invoice" + "s";\nexport default plural;`, 1],
    ["a11y.input-font-under-16", "i.css", `.form textarea {\n  font-size: 14px;\n}\n`, 2],
    ["slop.animated-layout", "f.css", `@keyframes slideIn {\n  from { margin-left: -100%; }\n  to { margin-left: 0; }\n}\n`, [2, 3]],
    ["slop.animated-layout", "D.tsx", `<div className="transition-[width,height]">x</div>`, 1],
    ["slop.side-tab", "g.css", `:root { --bar: 4px; }\n.x { border-left: var(--bar) solid var(--accent); border-radius: 8px; }\n`, 2],
    ["slop.side-tab", "h.css", `.x {\n  border-left-style: solid;\n  border-left-width: 4px;\n  border-radius: 8px;\n}\n`, 3],
    ["slop.side-tab", "i.css", `.nav-item { border-radius: 8px; }\n.nav-item--active { border-left: 4px solid #3b82f6; }\n`, 2],
    ["slop.side-tab", "j.css", `.card { border-radius: 8px; }\n.card { border-left: 4px solid #000; }\n`, 2],
    // a style object without a radius never borrows one from another component's object
    ["slop.side-tab", "t.tsx", `export const A = () => <div style={{ borderRight: '5px solid #0f766e', borderRadius: 12 }}>rounded</div>;\nexport const B = () => <div style={{ borderLeft: '6px solid #0f766e', padding: 16 }}>square</div>;\n`, 1],
    ["a11y.viewport-zoom-disabled", "H.tsx", "const viewport = `width=device-width, initial-scale=1, maximum-scale=${1}`;\n", 1],
    ["slop.vague-label", "L.html", `<a href="#top">Click <b>here</b> to return</a>`, 1],
    ["slop.vague-label", "U.tsx", `<a href="/docs">More</a>\n<button type="button">Continue</button>`, [1, 2]],
    ["slop.keyframe-toggle", "i.css", `.menu[aria-expanded="true"] { animation: pop 200ms; }\n`, 1],
    ["slop.keyframe-toggle", "j.css", `.menu.is-open { animation: pop 200ms; }\n.menu.active { animation-name: pop; }\n`, [1, 2]],
    ["slop.icon-hardcoded-color", "J.html", `<svg><path style="fill:#F15A24;" d="M0 0"/></svg>`, 1],
    ["slop.bounce-easing", "f.css", `.alert { animation: bounceIn 0.6s both; }\n@keyframes bounceIn { from { opacity: 0; transform: scale(0.3); } }\n`, 1],
    ["slop.bounce-easing", "h.css", `.pop { transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1); }\n`, 1],
    ["slop.crushed-tracking", "E.tsx", `<h1 className="text-7xl tracking-tighter">Big</h1>`, 1],
    ["slop.oversized-heading", "F.tsx", `<h1 className="text-[5rem]">Roadmap</h1>`, 1],
    ["slop.oversized-heading", "e.css", `h1 { font-size: clamp(2.5rem, 6vw, 5rem); }\n`, 1],
    ["slop.oversized-heading", "G.tsx", `<h1 style={{ fontSize: "96px" }}>Launch</h1>`, 1],
    ["slop.scale-zero", "e.css", `@keyframes pop {\n  0% { transform: scale(0); opacity: 0; }\n  100% { transform: scale(1); opacity: 1; }\n}\n`, 2],
    ["slop.scale-zero", "f.css", `.popover {\n  transform: scale(0);\n  transition: transform 200ms ease-out;\n}\n.popover.open {\n  transform: scale(1);\n}\n`, 2],
    ["slop.scale-zero", "F.tsx", `<div className="scale-0 data-[state=open]:scale-100 transition-transform">x</div>`, 1],
    ["slop.grid-background", "e.css", `.canvas-grid {\n  background-image: linear-gradient(rgba(148,163,184,0.25) 1px, transparent 1px),\n    linear-gradient(90deg, rgba(148,163,184,0.25) 1px, transparent 1px);\n  background-size: 24px 24px;\n}\n`, 2],
    ["slop.grid-background", "h.css", `.grid { background-image: linear-gradient(rgb(229 231 235) 1px, transparent 1px), linear-gradient(90deg, rgb(229 231 235) 1px, transparent 1px); background-size: 20px 20px; }\n`, 1],
    // the rule text reads the longhands: 400 ms on a button is over the 300 ms budget (the probe lists this same CSS as negative and positive)
    ["slop.slow-ui-animation", "n.css", `.btn {\n  transition-property: transform;\n  transition-duration: 400ms;\n}\n`, 3],
  ];
  for (const [rule, file, text, line] of hits) assert.deepEqual(run(file, text, rule).map((f) => f.line), Array.isArray(line) ? line : [line], `${rule} :: ${file}: ${text.slice(0, 70)}`);
});

await test("lint: rule overrides (off/warn/error, full or short id), allowEmoji, unknown rule -> ConfigError", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.slop.rules = { "slop.glow": "off", "generic-heading": "warn", "slop.heading-skip": "warn" };
  settings.slop.allowEmoji = true;
  const rules = activeRules(settings);
  const byId = Object.fromEntries(rules.map((rule) => [rule.id, rule]));
  assert.equal(byId["slop.glow"], undefined);
  assert.equal(byId["slop.generic-heading"].severity, "warn");
  assert.equal(byId["slop.heading-skip"].severity, "warn");
  assert.equal(byId["slop.emoji-in-ui"], undefined, "allowEmoji turns the rule off");
  assert.equal(byId["slop.lorem-ipsum"].severity, "error");
  settings.slop.rules = { "slop.emoji-in-ui": "error" };
  assert.ok(activeRules(settings).some((rule) => rule.id === "slop.emoji-in-ui"), "an explicit override beats allowEmoji");
  settings.slop.rules = { "slop.nope": "off" };
  assert.throws(() => activeRules(settings), (e) => e.name === "ConfigError" && /unknown rule "slop.nope"/.test(e.message));
  settings.slop.rules = { glow: "warn" };
  assert.equal(activeRules(settings).find((rule) => rule.id === "slop.glow").severity, "warn");
});

await test("lint: raw-color only with a tokens file; CSS-variable tokens (any casing, alpha ignored); references are not colours", () => {
  const root = tmpDir();
  write(root, "tokens.css", read("lint/tokens.css"));
  write(root, "raw-color.tsx", read("lint/raw-color.tsx"));
  const settings = structuredClone(DEFAULT_SETTINGS);
  assert.equal(activeRules(settings).some((rule) => rule.id === "slop.raw-color"), false, "no tokens file -> the rule is off");
  settings.slop.tokensFile = "tokens.css";
  const rules = activeRules(settings);
  const tokens = loadTokens(root, "tokens.css");
  assert.deepEqual([...tokens].sort(), ["#1a52b3", "#1f5fd0", "#f7f8fa", "rgb(15,20,26)"]);
  const found = lintFile(root, "raw-color.tsx", settings, rules, tokens).findings;
  const raw = found.filter((f) => f.rule === "slop.raw-color");
  assert.deepEqual(raw.map((f) => f.line), [4, 6, 7]);
  assert.match(raw[0].message, /#ffffff/);
  assert.ok(!raw[0].message.includes("#1f5fd0"), "a token colour is not raw");
  assert.match(raw[1].message, /hsl\(217, 91%, 60%\)/);
  assert.match(raw[2].message, /rgb\(1, 2, 3\)/);
  assert.ok(!raw[2].message.includes("rgba(15"), "alpha does not matter for the token match");
  assert.equal(found.filter((f) => f.rule !== "slop.raw-color").length, 0);
  settings.slop.tokensFile = "missing.css";
  assert.throws(() => loadTokens(root, "missing.css"), (e) => e.name === "ConfigError" && /missing file/.test(e.message));
});

await test("slop baseline in a temp repo: a finding at base is isNew:false even when its line moved; extra occurrences are new", () => {
  const root = tmpDir();
  initRepo(root);
  write(root, "src/Hero.tsx", 'export const Hero = () => (\n  <h1 className="bg-clip-text text-transparent bg-gradient-to-r">A</h1>\n  <p>John Doe</p>\n  <p>fine</p>\n);\n');
  commit(root, "base");
  write(root, "src/Hero.tsx", '// a new comment shifts everything down\nexport const Hero = () => (\n  <h1 className="bg-clip-text text-transparent bg-gradient-to-r">A</h1>\n  <p>John Doe</p>\n  <p>Jane Doe</p>\n  <p>John Doe</p>\n);\n');
  const settings = structuredClone(DEFAULT_SETTINGS);
  const rules = activeRules(settings);
  const found = lintFile(root, "src/Hero.tsx", settings, rules).findings;
  assert.deepEqual(found.map((f) => `${f.line}:${f.rule}`), ["3:slop.gradient-text", "4:slop.placeholder-name", "5:slop.placeholder-name", "6:slop.placeholder-name"]);
  markBaseline(found, lintText(git.fileAtRef(root, "HEAD", "src/Hero.tsx"), "src/Hero.tsx", settings, rules));
  assert.deepEqual(found.map((f) => f.isNew), [false, false, true, true]);
  assert.equal(failingAt(found, "error"), true);
  const onlyOld = found.filter((f) => !f.isNew);
  assert.equal(failingAt(onlyOld, "error"), false, "findings at base do not fail");
});

// --- openapi -------------------------------------------------------------------------------------

const BASE_SPEC = JSON.parse(read("openapi/base.json"));
const mutate = (change) => {
  const candidate = structuredClone(BASE_SPEC);
  change(candidate);
  return candidate;
};

await test("openapi: one breaking rule per mutation (13), all errors with endpoint and fix", () => {
  const cases = [
    ["openapi.path.removed", (c) => delete c.paths["/health"]],
    ["openapi.method.removed", (c) => delete c.paths["/users"].delete],
    ["openapi.response.removed", (c) => delete c.paths["/users"].delete.responses["204"]],
    ["openapi.param.added-required", (c) => c.paths["/users"].get.parameters.push({ name: "dryRun", in: "query", required: true, schema: { type: "boolean" } })],
    ["openapi.param.became-required", (c) => {
      c.paths["/users"].get.parameters[0].required = true;
    }],
    ["openapi.param.type-changed", (c) => {
      c.paths["/users"].get.parameters[0].schema.type = "string";
    }],
    ["openapi.param.enum-narrowed", (c) => {
      c.paths["/users"].get.parameters[1].schema.enum = ["active"];
    }],
    ["openapi.request.field-removed", (c) => delete c.components.schemas.NewUser.properties.name],
    ["openapi.request.field.became-required", (c) => c.components.schemas.NewUser.required.push("name")],
    ["openapi.request.field.type-changed", (c) => {
      c.components.schemas.NewUser.properties.email.type = "integer";
    }],
    ["openapi.request.field.enum-narrowed", (c) => {
      c.components.schemas.NewUser.properties.status.enum = ["active"];
    }],
    ["openapi.response.field.removed", (c) => delete c.components.schemas.User.properties.name, ["openapi.request.field-removed"]],
    ["openapi.response.field.type-changed", (c) => {
      c.components.schemas.User.properties.id.type = "integer";
    }, ["openapi.request.field.type-changed"]],
  ];
  for (const [rule, change, alsoAllowed = []] of cases) {
    const found = diffSpecs(BASE_SPEC, mutate(change));
    const errors = found.filter((f) => f.severity === "error");
    assert.ok(errors.some((f) => f.rule === rule), `${rule}: got ${found.map((f) => f.rule).join(", ")}`);
    assert.ok(errors.every((f) => f.rule === rule || alsoAllowed.includes(f.rule)), `${rule}: unexpected ${errors.map((f) => f.rule).join(", ")}`);
    for (const f of errors.filter((x) => x.rule === rule)) {
      assert.match(f.endpoint, /^[A-Z]+ \/./);
      if (!/\.(?:path|method)\./.test(rule)) assert.ok(f.pointer.length > 0);
      assert.ok(f.fix.length > 10);
    }
  }
  assert.deepEqual(diffSpecs(BASE_SPEC, structuredClone(BASE_SPEC)), []);
});

await test("openapi: non-breaking changes are info and never fail", () => {
  const candidate = mutate((c) => {
    c.paths["/users"].get.parameters.push({ name: "cursor", in: "query", required: false, schema: { type: "string" } });
    c.components.schemas.NewUser.properties.nickname = { type: "string" };
    c.components.schemas.User.properties.lastSeen = { type: "string" };
    c.paths["/users"].get.parameters[1].schema.enum.push("archived");
    c.paths["/users"].get.summary = "List every user";
    c.components.schemas.NewUser.properties.email.type = ["string", "null"];
    c.paths["/users"].get.responses["206"] = { description: "partial" };
    c.paths["/status"] = { get: { responses: { "200": { description: "ok" } } } };
    c.paths["/users/{id}"].put = { responses: { "200": { description: "replaced" } } };
    delete c.paths["/users"].get.responses["401"];
  });
  const found = diffSpecs(BASE_SPEC, candidate);
  for (const rule of ["openapi.param.added-optional", "openapi.request.field.added", "openapi.response.field.added", "openapi.param.enum-extended", "openapi.description.changed", "openapi.response.added", "openapi.path.added", "openapi.method.added", "openapi.response.removed-non-2xx"]) {
    assert.ok(found.some((f) => f.rule === rule), `${rule}: got ${found.map((f) => f.rule).join(", ")}`);
  }
  assert.equal(found.filter((f) => f.severity === "error").length, 0, found.map((f) => f.rule).join(", "));
  assert.ok(!found.some((f) => f.rule === "openapi.request.field.type-changed"), "a widened request type is not breaking");
  assert.ok(found.every((f) => f.severity === "info"));
});

await test("openapi: Swagger 2.0 (definitions, body/formData params, type and enum on the parameter)", () => {
  const found = diffSpecs(JSON.parse(read("openapi/swagger2-base.json")), JSON.parse(read("openapi/swagger2-candidate.json")));
  assert.deepEqual(
    found.filter((f) => f.severity === "error").map((f) => `${f.rule}@${f.endpoint}`).sort(),
    [
      "openapi.param.became-required@GET /orders",
      "openapi.param.type-changed@GET /orders",
      "openapi.request.field.became-required@POST /orders",
      "openapi.request.field.enum-narrowed@POST /orders",
      "openapi.response.field.removed@GET /orders",
      "openapi.response.field.removed@POST /orders",
    ],
  );
  assert.equal(found.find((f) => f.rule === "openapi.response.field.removed" && f.endpoint === "GET /orders").pointer, "responses[200].items[].note");
  const ops = normalizeSpec(JSON.parse(read("openapi/swagger2-base.json")));
  assert.deepEqual(ops.map((op) => op.id), ["GET /orders", "POST /orders"]);
  assert.deepEqual(ops[1].request, { $ref: "#/definitions/NewOrder" }, "the body parameter's schema is kept as written");
});

await test("openapi: local $ref chains (components, arrays, allOf, nested) resolve; external refs are reported; circular refs terminate", () => {
  const candidate = mutate((c) => {
    delete c.components.schemas.Address.properties.zip;
    c.components.schemas.Role.properties.level.type = "string";
    c.components.schemas.UserPatch.allOf[1].properties.reason = { type: "number" };
    c.components.schemas.Loop = { type: "object", properties: { next: { $ref: "#/components/schemas/Loop" }, self: { $ref: "#/components/schemas/Loop" } } };
    c.components.schemas.User.properties.loop = { $ref: "#/components/schemas/Loop" };
    c.components.schemas.User.properties.external = { $ref: "./other.yaml#/Thing" };
  });
  const fields = schemaFields(candidate, { $ref: "#/components/schemas/UserList" });
  assert.ok(fields.has("items[].address.city") && fields.has("items[].loop.next") && fields.has("items[].loop.self"), [...fields.keys()].join(", "));
  assert.equal(fields.has("items[].loop.next.next"), false, "a circular ref is not expanded forever");
  const found = diffSpecs(BASE_SPEC, candidate);
  const byRule = (rule) => found.filter((f) => f.rule === rule);
  assert.deepEqual(byRule("openapi.response.field.removed").map((f) => `${f.endpoint} ${f.pointer}`), ["GET /users responses[200].items[].address.zip", "GET /users/{id} responses[200].address.zip", "PATCH /users/{id} responses[200].address.zip", "POST /users responses[201].address.zip"]);
  assert.ok(byRule("openapi.response.field.type-changed").some((f) => f.pointer === "responses[200].items[].roles[].level"));
  assert.ok(byRule("openapi.request.field.type-changed").some((f) => f.endpoint === "PATCH /users/{id}" && f.pointer === "requestBody.reason"), "allOf branches merge into the request body");
  assert.equal(byRule("openapi.ref-external").length, 1);
  assert.match(byRule("openapi.ref-external")[0].message, /\.\/other\.yaml#\/Thing/);
  assert.equal(byRule("openapi.ref-external")[0].severity, "info");
  const dangling = { openapi: "3.0.0", paths: { "/a": { get: { responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } } } } } } };
  assert.throws(() => diffSpecs(dangling, dangling), (e) => e.name === "ConfigError" && /\$ref "#\/components\/schemas\/Missing" does not resolve/.test(e.message));
});

await test("openapi: discovery order, YAML without the project's yaml package, runOpenApi against --base, explicit paths, invalid JSON", () => {
  const root = tmpDir();
  assert.equal(discoverSpec(root), null);
  write(root, "docs/openapi.yaml", read("openapi/openapi.yaml"));
  assert.equal(discoverSpec(root), "docs/openapi.yaml");
  write(root, "openapi.json", "{}");
  assert.equal(discoverSpec(root), "openapi.json");
  fs.rmSync(path.join(root, "openapi.json"));
  write(root, "swagger.json", "{}");
  assert.equal(discoverSpec(root), "swagger.json");
  fs.rmSync(path.join(root, "swagger.json"));
  write(root, "openapi/v1.json", "{}");
  assert.equal(discoverSpec(root), "openapi/v1.json");
  const yaml = loadSpec(root, "docs/openapi.yaml");
  assert.match(yaml.unsupported, /project's own yaml package/);
  assert.throws(() => loadSpec(root, "openapi/v1.json"), (e) => e.name === "ConfigError" && /neither "openapi" nor "swagger"/.test(e.message));

  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.openapi.candidate = "docs/openapi.yaml";
  settings.openapi.baseline = "docs/openapi.yaml";
  const unsupported = runOpenApi(root, settings);
  assert.equal(unsupported.status, "skipped");
  assert.match(unsupported.reason, /docs\/openapi\.yaml is YAML/);
  assert.deepEqual(unsupported.findings.map((f) => f.rule), ["openapi.yaml-unsupported"]);
  assert.equal(unsupported.findings[0].severity, "warn");

  settings.openapi.candidate = null;
  settings.openapi.baseline = null;
  fs.rmSync(path.join(root, "openapi/v1.json"));
  fs.rmSync(path.join(root, "docs/openapi.yaml"));
  const noBaseline = runOpenApi(root, settings);
  assert.match(noBaseline.reason, /no OpenAPI document found/);
  write(root, "openapi.json", JSON.stringify(BASE_SPEC));
  assert.match(runOpenApi(root, settings).reason, /no baseline/);
  initRepo(root);
  commit(root, "spec");
  write(root, "openapi.json", JSON.stringify(mutate((c) => delete c.paths["/health"])));
  const r = runOpenApi(root, settings, { base: "HEAD" });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.findings.map((f) => f.rule), ["openapi.path.removed"]);
  assert.equal(r.findings[0].severity, "error");
  assert.equal(r.findings[0].source, "openapi");
  assert.equal(r.findings[0].endpoint, "GET /health");
  assert.equal(r.findings[0].fingerprint.length, 40);
  assert.match(r.summary, /openapi\.json vs HEAD: 1 breaking, 0 informational/);
  assert.equal(runOpenApi(root, settings, { base: "HEAD", failOn: "warn" }).status, "fail");
  write(root, "openapi.json", JSON.stringify(BASE_SPEC));
  assert.equal(runOpenApi(root, settings, { base: "HEAD" }).status, "pass");
  assert.equal(runOpenApi(root, settings).status, "skipped", "without --base and baseline there is nothing to compare");
  settings.openapi.baseline = "base.json";
  write(root, "base.json", JSON.stringify(BASE_SPEC));
  write(root, "openapi.json", JSON.stringify(mutate((c) => delete c.paths["/health"])));
  settings.openapi.candidate = "openapi.json";
  const explicit = runOpenApi(root, settings);
  assert.deepEqual(explicit.findings.map((f) => f.rule), ["openapi.path.removed"], "explicit candidate and baseline paths need no git");
  settings.openapi.candidate = "base.json";
  assert.match(runOpenApi(root, settings).reason, /baseline equals the candidate path/);
  settings.openapi.candidate = "openapi.json";
  fs.writeFileSync(path.join(root, "openapi.json"), "{broken");
  assert.throws(() => runOpenApi(root, settings, { base: "HEAD" }), (e) => e.name === "ConfigError" && /not valid JSON/.test(e.message));
});

// --- trace ----------------------------------------------------------------------------------------

await test("trace: acceptance, standard and component rules with coverage numbers", () => {
  const root = tmpDir();
  for (const rel of ["ACCEPTANCE.md", "STANDARD.md", "DESIGN.md", "tests/acceptance.spec.ts", "unit/button.test.tsx", "unit/input.test.tsx", "unit/data-table.test.tsx", "unit/table.test.tsx"]) write(root, `gold/${rel}`, read(`trace/${rel}`));
  const r = runTrace(root);
  const at = (rel, needle) => lineOf(read(`trace/${rel}`), needle);
  const found = (rule) => r.findings.filter((f) => f.rule === rule).map((f) => `${f.file}:${f.line}`);
  assert.deepEqual(found("trace.acceptance-unautomated"), ["## AX-002", "## AX-003", "### AX-004"].map((needle) => `gold/ACCEPTANCE.md:${at("ACCEPTANCE.md", needle)}`));
  assert.deepEqual(found("trace.acceptance-no-automation"), [`gold/ACCEPTANCE.md:${at("ACCEPTANCE.md", "## AX-007")}`]);
  assert.deepEqual(found("trace.needs-decision"), [`gold/ACCEPTANCE.md:${at("ACCEPTANCE.md", "## AX-006")}`]);
  assert.deepEqual(found("trace.standard-uncompiled"), [`gold/STANDARD.md:${at("STANDARD.md", "- INV-003")}`]);
  assert.deepEqual(found("trace.component-without-unit-test"), [`gold/DESIGN.md:${at("DESIGN.md", "### Nav Bar")}`]);
  assert.match(r.findings.find((f) => f.rule === "trace.component-without-unit-test").message, /"Nav Bar"/);
  assert.equal(r.findings.find((f) => f.rule === "trace.acceptance-unautomated").severity, "error");
  assert.equal(r.findings.find((f) => f.rule === "trace.acceptance-no-automation").severity, "warn");
  assert.equal(r.findings.find((f) => f.rule === "trace.needs-decision").severity, "warn");
  assert.equal(r.findings.find((f) => f.rule === "trace.standard-uncompiled").severity, "warn");
  assert.equal(r.findings.find((f) => f.rule === "trace.component-without-unit-test").severity, "warn");
  assert.equal(r.findings.find((f) => f.rule === "trace.acceptance-unautomated").source, "trace");
  assert.deepEqual(r.coverage.acceptance, { total: 7, automated: 1, manual: 1, needsDecision: 1, noAutomation: 1, unautomated: 3 });
  assert.deepEqual(r.coverage.standard, { total: 7, compiled: 3, manual: 3, uncompiled: 1 });
  assert.deepEqual(r.coverage.components, { total: 4, unitTested: 3 });
  assert.equal(r.status, "fail");
  assert.equal(runTrace(root, { failOn: "warn" }).status, "fail");
  assert.deepEqual(r.skipped, []);
  assert.match(r.summary, /acceptance 1\/7 automated \(1 manual, 1 needs-decision, 4 unautomated\); standard 3\/7 compiled \(3 manual, 1 unclassified\); components 3\/4 unit-tested/);
});

await test("trace: legacy `## 4. Component Stylings`, missing gold/unit skips components, word-wise unit-test names, nothing -> skipped", () => {
  assert.deepEqual(parseComponents("## 4. Component Stylings\n\n### Button\n### Tab\n\n## 5. Layout\n### Nope").map((c) => c.name), ["Button", "Tab"]);
  assert.deepEqual(parseComponents("## Components\n### Nav\n").map((c) => c.name), ["Nav"]);
  assert.equal(parseComponents("## Overview\n### X"), null);
  assert.deepEqual(parseAcceptance("## AX-001: a\n- Automation: `gold/tests/a.spec.ts`\n### AX-002: b\n- Automation: manual: why\n## Other\n- Automation: gold/tests/x.spec.ts\n").map((x) => [x.id, x.automation.kind, x.automation.target]), [["AX-001", "test", "gold/tests/a.spec.ts"], ["AX-002", "manual", null]]);
  assert.deepEqual(parseStandard("## Security\n\n- SEC-001: a.\n  - Compiled: `check`\n- SEC-002: b.\n  - Manual: why\n- SEC-003: c.\n- SEC-004: d.\n  - Compiled:\n").map((x) => [x.id, x.status]), [["SEC-001", "compiled"], ["SEC-002", "manual"], ["SEC-003", "uncompiled"], ["SEC-004", "uncompiled"]]);
  const root = tmpDir();
  write(root, "gold/ACCEPTANCE.md", CLEAN_GOLD["gold/ACCEPTANCE.md"]);
  write(root, "gold/DESIGN.md", "## 4. Component Stylings\n\n### Tab\n### Data Grid\n");
  const r = runTrace(root);
  assert.ok(r.skipped.some((s) => s.id === "components" && /gold\/unit does not exist/.test(s.reason)), JSON.stringify(r.skipped));
  assert.equal(r.coverage.components, null);
  assert.ok(!r.findings.some((f) => f.rule === "trace.component-without-unit-test"));
  assert.ok(r.skipped.some((s) => s.id === "standard" && /STANDARD\.md not found/.test(s.reason)));
  write(root, "gold/unit/table.test.tsx", "x");
  write(root, "gold/unit/v2/DataGrid.spec.ts", "x");
  const files = unitTestFiles(root);
  assert.deepEqual(files.map((f) => f.file), ["gold/unit/table.test.tsx", "gold/unit/v2/DataGrid.spec.ts"]);
  assert.equal(unitTestFor("Tab", files), null, "Tab is not covered by table.test.tsx");
  assert.equal(unitTestFor("Data Grid", files), "gold/unit/v2/DataGrid.spec.ts");
  assert.equal(unitTestFor("DataGrid", files), "gold/unit/v2/DataGrid.spec.ts");
  const full = runTrace(root);
  assert.deepEqual(full.findings.map((f) => f.rule), ["trace.component-without-unit-test"]);
  assert.deepEqual(full.coverage.components, { total: 2, unitTested: 1 });
  assert.equal(unitTestFiles(tmpDir()), null);
  const none = runTrace(tmpDir());
  assert.equal(none.status, "skipped");
  assert.deepEqual(none.findings, []);
  assert.equal(none.coverage.acceptance, null);
});

// --- guard ---------------------------------------------------------------------------------------

await test("guard: mixed changeset fails; gold-only and app-only pass; runtime files are ignored; weakened tests fail", () => {
  const root = tmpDir();
  initRepo(root);
  write(root, "app/a.ts", "1\n");
  write(root, "gold/tests/a.spec.ts", "test('x', () => {});\n");
  commit(root, "c1");
  const settings = structuredClone(DEFAULT_SETTINGS);
  write(root, "app/b.ts", "2\n");
  assert.equal(runGuard(root, settings).status, "pass", "app-only");
  gitIn(root, ["add", "-A"]);
  write(root, "gold/tests/b.spec.ts", "test('y', () => {});\n");
  const mixed = runGuard(root, settings);
  assert.equal(mixed.status, "fail");
  assert.equal(mixed.findings[0].rule, "guard.gold-and-app-mixed");
  assert.equal(mixed.findings[0].severity, "error");
  assert.equal(mixed.findings[0].source, "guard");
  assert.deepEqual(mixed.changeset.app, ["app/b.ts"]);
  assert.ok(mixed.changeset.protected.includes("gold/tests/b.spec.ts"));
  gitIn(root, ["reset", "-q", "app/b.ts"]);
  fs.rmSync(path.join(root, "app/b.ts"));
  write(root, "gold/runs/r1/check.json", "{}");
  write(root, "gold/state.json", "{}");
  const goldOnly = runGuard(root, settings);
  assert.equal(goldOnly.status, "pass", goldOnly.summary);
  assert.deepEqual([...goldOnly.changeset.runtime].sort(), ["gold/runs/r1/check.json", "gold/state.json"]);
  assert.deepEqual(goldOnly.changeset.app, []);
  write(root, "gold/tests/b.spec.ts", 'test.skip("skipped", () => {});\ntest.only("focused", () => {});\n// .skip( in a comment is fine\nconst s = "it.fixme( in a string";\ndescribe.fixme("later", () => {});\n');
  const weak = runGuard(root, settings);
  assert.deepEqual(weak.findings.filter((f) => f.rule === "guard.test-weakened").map((f) => `${f.file}:${f.line}`), ["gold/tests/b.spec.ts:1", "gold/tests/b.spec.ts:2", "gold/tests/b.spec.ts:5"]);
  assert.equal(weak.status, "fail");
  assert.deepEqual(weakenedLines("  it.skip('a', () => {})\n  /* .only( */\n  test('has .skip( in a string', () => {})\n").map((l) => l.line), [1]);
  commit(root, "gold-only commit");
  write(root, "gold/unit/x.test.ts", "test('committed', () => {});\n");
  commit(root, "unit commit");
  assert.equal(runGuard(root, settings, { base: "HEAD~1" }).status, "pass", "a committed gold-only changeset against its base");
  write(root, "gold/unit/y.test.ts", "test.skip('a', () => {});\n");
  commit(root, "weakened");
  assert.equal(runGuard(root, settings, { base: "HEAD~1" }).findings[0].rule, "guard.test-weakened");
  assert.deepEqual(classifyChangeset(["gold/manifest.json", "src/a.ts", "gold/runs/x/check.json", "gold/baselines/a11y-known.json"], settings.protected), { protected: ["gold/manifest.json", "gold/baselines/a11y-known.json"], app: ["src/a.ts"], runtime: ["gold/runs/x/check.json"] });
  assert.equal(runGuard(tmpDir(), settings).status, "skipped");
});

// --- fixer (fix.*) ------------------------------------------------------------------------------

await test("fixer: scanFixer flags the added lines of the positive fixtures and nothing of the negatives; isTestFile", () => {
  const all = (file) => read(file).split("\n").map((text, i) => ({ line: i + 1, text }));
  const positive = {
    "fixer/positive.ts": { 3: "fix.narrative-comment", 4: "fix.narrative-comment", 7: "fix.defensive-fallback", 10: "fix.symptom-pattern", 13: "fix.symptom-pattern", 14: "fix.symptom-pattern", 15: "fix.symptom-pattern", 17: "fix.symptom-pattern", 19: "fix.symptom-pattern", 23: "fix.symptom-pattern", 26: "fix.deep-nesting", 39: "fix.symptom-pattern", 40: "fix.symptom-pattern" },
    "fixer/positive.test.ts": { 3: "fix.symptom-pattern", 4: "fix.symptom-pattern", 6: "fix.symptom-pattern", 7: "fix.symptom-pattern" },
    "fixer/positive.py": { 1: "fix.narrative-comment", 6: "fix.symptom-pattern" },
    "fixer/test_sleep.py": { 6: "fix.symptom-pattern" },
  };
  for (const [file, expected] of Object.entries(positive)) {
    const found = scanFixer({ file, text: read(file), added: all(file) });
    assert.deepEqual(Object.fromEntries(found.map((f) => [f.line, f.rule])), expected, file);
    for (const f of found) {
      assert.equal(f.severity, f.rule === "fix.symptom-pattern" ? "error" : "warn", f.rule);
      assert.ok(f.fix.length > 10 && f.snippet.length > 0, `${f.rule} needs a fix and a snippet`);
    }
  }
  for (const file of ["fixer/negative.ts", "fixer/negative.test.ts"]) assert.deepEqual(scanFixer({ file, text: read(file), added: all(file) }), [], file);
  // a swallowed promise rejection is the fallback rule's warning, never the error rule's veto
  const fireAndForget = scanFixer({ file: "src/CopyButton.tsx", text: "const onClick = () => navigator.clipboard.writeText(text).catch(() => {});\n", added: [{ line: 1, text: "const onClick = () => navigator.clipboard.writeText(text).catch(() => {});" }] });
  assert.deepEqual(fireAndForget.map((f) => `${f.rule}:${f.severity}`), ["fix.defensive-fallback:warn"]);
  assert.deepEqual(scanFixer({ file: "src/u.tsx", text: "export const U = () => (\n  <div>\n    {/* @ts-expect-error */}\n    {broken}\n  </div>\n);\n", added: [{ line: 3, text: "    {/* @ts-expect-error */}" }] }).map((f) => f.rule), ["fix.symptom-pattern"], "a bare @ts-expect-error in a JSX comment");
  // a fallback never vetoes: it is a warn; sleeps are flagged in a unit test only as waitForTimeout
  assert.equal(failingAt(scanFixer({ file: "a.ts", text: "", added: [{ line: 1, text: "const a = x.b || {};" }] }).map((f) => ({ rule: f.rule, severity: f.severity, isNew: true })), "error"), false);
  assert.deepEqual(scanFixer({ file: "src/a.test.ts", text: 'import { it } from "vitest";\n', added: [{ line: 2, text: "setTimeout(fn, 10); await sleep(5);" }] }), []);
  assert.equal(scanFixer({ file: "src/a.spec.ts", text: "await page.waitForTimeout(100);\n", added: [{ line: 1, text: "await page.waitForTimeout(100);" }] }).length, 1);
  // only added lines are judged: the same text with no added line is silent, and a catch that predates the change is not reported
  assert.deepEqual(scanFixer({ file: "fixer/positive.ts", text: read("fixer/positive.ts"), added: [] }), []);
  assert.deepEqual(scanFixer({ file: "a.ts", text: read("fixer/positive.ts"), added: [{ line: 3, text: "// added a retry here" }] }).map((f) => f.rule), ["fix.narrative-comment"]);
  // the same `.skip(` is a finding in a test file and a plain method call elsewhere
  assert.deepEqual(scanFixer({ file: "src/a.ts", text: "x.skip(1);\n", added: [{ line: 1, text: "x.skip(1);" }] }), []);
  assert.equal(scanFixer({ file: "src/a.spec.ts", text: "x.skip(1);\n", added: [{ line: 1, text: "x.skip(1);" }] }).length, 1);
  assert.deepEqual(["src/a.test.tsx", "tests/a.ts", "src/__tests__/a.ts", "src/a.ts", "gold/tests/x.spec.ts", "app/test_foo.py"].map(isTestFile), [true, true, true, false, true, true]);
});


// --- a11y.removed-signal ----------------------------------------------------------------------


// --- trace: depends, assumes, overrides ------------------------------------------------------------

await test("trace: Depends edges (missing id, cycle), Assumes without `checked by`, bare-string overrides, forwardable needs-decision", () => {
  const depends = parseAcceptance(read("trace/ACCEPTANCE-depends.md"));
  assert.deepEqual(depends.map((ax) => [ax.id, ax.depends]), [["AX-001", [{ ids: ["AX-002", "AX-009"], line: 5 }]], ["AX-002", [{ ids: ["AX-001"], line: 9 }]], ["AX-003", [{ ids: ["AX-002"], line: 13 }]]]);
  // every id of a `Depends:` line is followed; the finding sits on the line that closes the cycle (AX-002 -> AX-001)
  assert.deepEqual(dependencyCycle(depends), { path: ["AX-001", "AX-002", "AX-001"], line: 9 });
  assert.equal(dependencyCycle(depends.slice(0, 1).concat(depends.slice(2))), null);
  const second = parseAcceptance("## AX-001: a\n- Automation: manual: x\n- Depends: AX-003, AX-002\n\n## AX-002: b\n- Automation: manual: x\n- Depends: AX-001\n\n## AX-003: c\n- Automation: manual: x\n");
  assert.deepEqual(dependencyCycle(second), { path: ["AX-001", "AX-002", "AX-001"], line: 7 }, "a cycle through the second id of a Depends line");
  const root = tmpDir();
  write(root, "gold/ACCEPTANCE.md", read("trace/ACCEPTANCE-depends.md"));
  write(root, "gold/STANDARD.md", read("trace/STANDARD-assumes.md"));
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.slop.rules = { "slop.glow": "off", "slop.heading-skip": { severity: "warn", reason: "legacy pages skip levels", by: "Ada", review: "2027-06" } };
  const r = runTrace(root, { settings });
  const of = (rule) => r.findings.filter((f) => f.rule === rule).map((f) => `${f.file}:${f.line ?? ""}:${f.severity}:${f.message}`);
  assert.deepEqual(of("trace.acceptance-dependency-cycle"), [
    "gold/ACCEPTANCE.md:5:error:AX-001 depends on AX-009: not in gold/ACCEPTANCE.md",
    "gold/ACCEPTANCE.md:9:error:acceptance dependency cycle: AX-001 -> AX-002 -> AX-001",
  ]);
  assert.deepEqual(of("trace.assumption-unchecked"), ["gold/STANDARD.md:8:warn:assumption \"the export worker has 512 MB of memory\" is not checked by anything"]);
  assert.deepEqual(of("trace.override-without-reason"), ["gold/manifest.json::warn:slop.rules.slop.glow is \"off\" (error by default) as a bare string: no reason is recorded"]);
  assert.match(r.findings.find((f) => f.rule === "trace.override-without-reason").fix, /object form/);
  assert.deepEqual(runTrace(root).findings.filter((f) => f.rule === "trace.override-without-reason"), [], "no settings, no override finding");
  // slop.allowEmoji turns slop.emoji-in-ui off like an override and has no slot for a reason: the same warning, naming the setting
  const allowEmoji = structuredClone(DEFAULT_SETTINGS);
  allowEmoji.slop.allowEmoji = true;
  const viaEmoji = runTrace(root, { settings: allowEmoji }).findings.filter((f) => f.rule === "trace.override-without-reason");
  assert.deepEqual(viaEmoji.map((f) => `${f.severity}: ${f.message}`), ["warn: slop.allowEmoji turns slop.emoji-in-ui off (error by default) and records no reason"]);
  assert.equal(viaEmoji[0].fix, 'record the decision as a slop.rules override in the object form with a reason: { "slop.emoji-in-ui": { "severity": "off", "reason": "…", "by": "…" } }');
  assert.deepEqual(ruleOverrides(allowEmoji).map((o) => [o.rule, o.severity, o.reason, o.default, o.lowered, o.setting]), [["slop.emoji-in-ui", "off", null, "error", true, "slop.allowEmoji"]]);
  allowEmoji.slop.rules = { "slop.emoji-in-ui": { severity: "off", reason: "consumer app: emoji are content" } };
  assert.deepEqual(runTrace(root, { settings: allowEmoji }).findings.filter((f) => f.rule === "trace.override-without-reason"), [], "the object form with a reason records the decision");
  allowEmoji.slop.rules = { "slop.emoji-in-ui": "error" };
  assert.deepEqual(runTrace(root, { settings: allowEmoji }).findings.filter((f) => f.rule === "trace.override-without-reason"), [], "a raised rule is not lowered");
  // needs-decision with the forwardable form
  const decision = parseAcceptance(read("trace/ACCEPTANCE-decision.md"));
  assert.deepEqual([decision[0].automation.decider, decision[0].automation.recommended, decision[0].automation.why], ["design lead", "yes, ship it in Q1", "the palette tokens change either way"]);
  assert.equal(decision[1].automation.decider, undefined);
  write(root, "gold/ACCEPTANCE.md", read("trace/ACCEPTANCE-decision.md"));
  const messages = runTrace(root).findings.filter((f) => f.rule === "trace.needs-decision");
  assert.deepEqual(messages.map((f) => f.message), [
    "AX-001 needs a decision: should dark become a supported theme this quarter? (ask: design lead; recommended: yes, ship it in Q1; why it matters: the palette tokens change either way) (decider: design lead; recommended: yes, ship it in Q1; why it matters: the palette tokens change either way)",
    "AX-002 needs a decision: is CSV enough or is XLSX required?",
  ]);
  assert.equal(messages[0].fix, "forward the question to design lead as written; the answer replaces needs-decision with a test or manual: in a gold-only change");
  assert.equal(messages[1].fix, "a human answers the question, then replaces needs-decision with a test or manual: in a gold-only change");
});

// Regression (UEC run 2026-12-15): dev pages took up to 28 s; agent-browser's own 25 s action limit failed them and nothing in
// goldberry could raise it. The page-load timeout is a setting: flag > GOLDBERRY_LOAD_TIMEOUT_MS > app.loadTimeoutMs > 60000.
await test("settings: app.loadTimeoutMs (default 60000), GOLDBERRY_LOAD_TIMEOUT_MS and the --load-timeout-ms flag, in that order of precedence; invalid values are ConfigError", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, settings: {} });
  const { settings } = quiet(() => loadManifest(root));
  assert.equal(settings.app.loadTimeoutMs, 60000);
  assert.deepEqual(resolveLoadTimeout(settings, undefined, {}), { ms: 60000, from: "default" });
  json(root, "gold/manifest.json", { version: 1, settings: { app: { loadTimeoutMs: 90000 } } });
  const custom = quiet(() => loadManifest(root)).settings;
  assert.deepEqual(resolveLoadTimeout(custom, undefined, {}), { ms: 90000, from: "settings.app.loadTimeoutMs" });
  assert.deepEqual(resolveLoadTimeout(custom, undefined, { GOLDBERRY_LOAD_TIMEOUT_MS: "45000" }), { ms: 45000, from: "GOLDBERRY_LOAD_TIMEOUT_MS" });
  assert.deepEqual(resolveLoadTimeout(custom, "120000", { GOLDBERRY_LOAD_TIMEOUT_MS: "45000" }), { ms: 120000, from: "--load-timeout-ms" });
  assert.throws(() => resolveLoadTimeout(custom, "soon", {}), (e) => e.name === "ConfigError" && /--load-timeout-ms must be a whole number of milliseconds/.test(e.message));
  assert.throws(() => resolveLoadTimeout(custom, undefined, { GOLDBERRY_LOAD_TIMEOUT_MS: "0" }), (e) => e.name === "ConfigError" && /GOLDBERRY_LOAD_TIMEOUT_MS/.test(e.message));
  json(root, "gold/manifest.json", { version: 1, settings: { app: { loadTimeoutMs: -5 } } });
  assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && /app\.loadTimeoutMs must be a positive integer/.test(e.message));
});

await test("settings: slop.rules takes the string and the object form; activeRules/ruleOverrides apply both; invalid objects are ConfigError", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", {
    version: 1,
    settings: {
      slop: { rules: { "slop.glow": { severity: "off", reason: "brand glow is part of the illustration", by: "Ada", review: "2027-06" }, "heading-skip": { severity: "warn", reason: "legacy pages" }, "slop.marquee": "error" } },
      capture: { breakpoints: [640, 1024] },
      app: { ready: { selector: "form[name=login]" } },
    },
  });
  const { settings } = quiet(() => loadManifest(root));
  assert.deepEqual(settings.slop.rules["slop.glow"], { severity: "off", reason: "brand glow is part of the illustration", by: "Ada", review: "2027-06" });
  assert.deepEqual(settings.capture.breakpoints, [640, 1024]);
  assert.deepEqual(settings.app.ready, { text: null, selector: "form[name=login]" });
  const overrides = ruleOverrides(settings);
  assert.deepEqual(overrides.map((o) => [o.rule, o.severity, o.reason, o.default, o.lowered]), [
    ["slop.glow", "off", "brand glow is part of the illustration", "error", true],
    ["slop.heading-skip", "warn", "legacy pages", "error", true],
    ["slop.marquee", "error", null, "error", false],
  ]);
  const active = activeRules(settings);
  assert.equal(active.find((rule) => rule.id === "slop.glow"), undefined);
  assert.equal(active.find((rule) => rule.id === "slop.heading-skip").severity, "warn");
  assert.equal(active.find((rule) => rule.id === "slop.marquee").severity, "error");
  assert.deepEqual(ruleOverrides(structuredClone(DEFAULT_SETTINGS)), []);
  const bad = (rules, pattern) => {
    json(root, "gold/manifest.json", { version: 1, settings: { slop: { rules } } });
    assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && pattern.test(e.message), JSON.stringify(rules));
  };
  bad({ "slop.glow": { severity: "maybe" } }, /slop\.rules\.slop\.glow must be an object whose severity is "off", "warn" or "error"/);
  bad({ "slop.glow": { reason: "why" } }, /must be an object whose severity/);
  bad({ "slop.glow": { severity: "off", reason: "  " } }, /reason is a non-empty string/);
  bad({ "slop.glow": { severity: "off", by: 3 } }, /by is a string/);
  bad({ "slop.glow": ["off"] }, /must be "off", "warn", "error" or an object/);
  bad({ glow: "nope" }, /slop\.rules\.glow must be "off", "warn" or "error"/);
  json(root, "gold/manifest.json", { version: 1, settings: { capture: { breakpoints: [0] } } });
  assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && /capture\.breakpoints must be an array of positive integers/.test(e.message));
  json(root, "gold/manifest.json", { version: 1, settings: { app: { ready: { text: 3 } } } });
  assert.throws(() => quiet(() => loadManifest(root)), (e) => e.name === "ConfigError" && /app\.ready\.text must be a string or null/.test(e.message));
});



// --- tests runner ---------------------------------------------------------------------------------

await test("tests-runner: failing/passing/null commands, missing config, GOLDBERRY_BASE_URL, experiments parity, dry-run", () => {
  const root = tmpDir();
  write(root, "parity.mjs", 'const v = process.env.GOLDBERRY_EXPERIMENT_VARIANT ?? "";\nif (process.env.GOLDBERRY_BASE_URL !== "http://localhost:5173") process.exit(9);\nif (process.env.GOLDBERRY_VARIANT && process.env.GOLDBERRY_VARIANT !== `new-nav:${v}`) process.exit(8);\nif (v === "B") process.exit(1);\n');
  write(root, "gold/playwright.config.ts", "export default {};\n");
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.tests.playwrightCommand = 'node -e "process.exit(1)"';
  const fail = quiet(() => runTests(root, settings));
  assert.equal(fail.status, "fail");
  assert.deepEqual(fail.findings.map((f) => f.rule), ["tests.playwright-failed"]);
  assert.equal(fail.findings[0].source, "tests");
  assert.match(fail.findings[0].message, /exited with code 1/);
  assert.deepEqual(fail.skipped, [{ id: "unit", reason: "tests.unitCommand is null" }]);
  settings.tests.unitCommand = 'node -e "process.exit(0)"';
  assert.equal(quiet(() => runTests(root, settings)).status, "fail", "the unit pass does not hide the Playwright failure");
  settings.tests.playwrightCommand = 'node -e "process.exit(0)"';
  assert.equal(quiet(() => runTests(root, settings)).status, "pass");
  settings.tests.playwrightCommand = "npx playwright test --config gold/missing.config.ts";
  assert.equal(missingConfig(root, settings.tests.playwrightCommand), "gold/missing.config.ts");
  assert.equal(missingConfig(root, "npx playwright test --config gold/playwright.config.ts"), null);
  assert.equal(missingConfig(root, "npx playwright test"), null);
  const config = quiet(() => runTests(root, settings));
  assert.deepEqual(config.findings.map((f) => f.rule), ["tests.config-missing"]);
  assert.equal(config.commands[0].status, "fail");
  settings.tests.unitCommand = null;
  settings.tests.playwrightCommand = 'node -e "process.exit(1)"';
  const dry = quiet(() => runTests(root, settings, { dryRun: true }));
  assert.equal(dry.status, "skipped");
  assert.deepEqual(dry.findings, []);
  const experiments = [{ flag: "new-nav", variants: ["A", "B"], param: "gbxp" }];
  settings.tests.playwrightCommand = "node parity.mjs";
  const control = quiet(() => runTests(root, settings));
  assert.equal(control.status, "pass");
  const parity = quiet(() => runTestExperiments(root, settings, experiments, { control }));
  assert.deepEqual(parity.runs.map((r) => `${r.flag}:${r.variant}=${r.status}`), ["new-nav:A=pass", "new-nav:B=fail"]);
  assert.deepEqual(parity.findings.map((f) => f.rule), ["exp.parity-failed"]);
  assert.equal(parity.findings[0].severity, "error");
  assert.equal(parity.findings[0].source, "exp");
  assert.equal(parity.findings[0].isNew, true);
  settings.tests.playwrightCommand = 'node -e "process.exit(1)"';
  const both = quiet(() => runTestExperiments(root, settings, experiments, { control: runTests(root, settings) }));
  assert.deepEqual(both.findings.map((f) => f.rule), ["exp.control-failed"], "control fails: info once per flag, no parity finding");
  assert.equal(both.findings[0].severity, "info");
  const dryExp = quiet(() => runTestExperiments(root, settings, experiments, { dryRun: true }));
  assert.equal(dryExp.findings.length, 0);
  assert.ok(dryExp.runs.every((r) => r.status === "skipped"));
  settings.tests.playwrightCommand = "node parity.mjs";
  settings.tests.unitCommand = null;
  const otherUrl = quiet(() => runTests(root, { ...settings, app: { ...settings.app, baseUrl: "http://other.test" } }));
  assert.match(otherUrl.findings[0].message, /exited with code 9/, "GOLDBERRY_BASE_URL comes from settings.app.baseUrl");
  assert.equal(otherUrl.commands[0].env.GOLDBERRY_BASE_URL, undefined);
});

// --- bombadil -------------------------------------------------------------------------------------

await test("bombadil: default argv constant; fake binary records argv; exit 0 pass, 2 violations, 1 failed; not installed; disabled; dry-run", () => {
  assert.deepEqual(BOMBADIL_DEFAULT_ARGS({ url: "http://localhost:5173", traceFile: "/r/bombadil.bin", timeLimit: "5m", spec: "gold/properties.ts" }), [
    "browser",
    "test",
    "--headless",
    "--time-limit",
    "5m",
    "--exit-on-violation",
    "--output-path",
    "/r/bombadil.bin",
    "--output-path-overwrite",
    "http://localhost:5173",
    "gold/properties.ts",
  ]);
  assert.deepEqual([...BOMBADIL_PLATFORMS], ["linux-x64", "linux-arm64", "darwin-arm64"]);
  const root = tmpDir();
  const bin = path.join(root, "bin");
  const argvFile = path.join(root, "argv.txt");
  const fake = (code) => {
    write(root, "bin/bombadil", `#!/bin/sh\necho "$0 $*" >> "${argvFile}"\nif [ "$1" = "--version" ]; then echo "bombadil 0.8.1"; exit 0; fi\necho "scanning"\necho "boom: chrome missing" >&2\nexit ${code}\n`);
    fs.chmodSync(path.join(bin, "bombadil"), 0o755);
  };
  const settings = structuredClone(DEFAULT_SETTINGS);
  const runDir = { runDir: path.join(root, "run") };
  assert.equal(quiet(() => runBombadil(root, settings, runDir).status), "skipped", "disabled");
  assert.match(quiet(() => runBombadil(root, settings, runDir)).reason, /bombadil\.enabled is false/);
  settings.bombadil.enabled = true;
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
  try {
    if (!BOMBADIL_PLATFORMS.has(`${os.platform()}-${os.arch()}`)) {
      const unsupported = quiet(() => runBombadil(root, settings, runDir));
      assert.equal(unsupported.status, "skipped");
      assert.deepEqual(unsupported.findings.map((f) => f.rule), ["bombadil.unsupported-platform"]);
      return;
    }
    const dry = quiet(() => runBombadil(root, settings, runDir, { dryRun: true }));
    assert.equal(dry.status, "skipped");
    assert.equal(dry.command, "bombadil browser test --headless --time-limit 5m --exit-on-violation --output-path /tmp/x/run/bombadil.bin --output-path-overwrite http://localhost:5173 gold/properties.ts".replace("/tmp/x", root));
    assert.equal(fs.existsSync(argvFile), false, "a dry run spawns nothing");
    fake(0);
    const pass = quiet(() => runBombadil(root, settings, runDir));
    assert.equal(pass.status, "pass");
    assert.deepEqual(pass.findings, []);
    const argv = fs.readFileSync(argvFile, "utf8").trim().split("\n");
    assert.ok(argv[0].endsWith("/bombadil --version"), argv[0]);
    assert.equal(argv[1], `${bin}/bombadil browser test --headless --time-limit 5m --exit-on-violation --output-path ${root}/run/bombadil.bin --output-path-overwrite http://localhost:5173 gold/properties.ts`);
    fake(2);
    const violations = quiet(() => runBombadil(root, settings, runDir));
    assert.equal(violations.status, "fail");
    assert.deepEqual(violations.findings.map((f) => f.rule), ["bombadil.violations"]);
    assert.equal(violations.findings[0].severity, "error");
    fake(1);
    const failed = quiet(() => runBombadil(root, settings, runDir));
    assert.equal(failed.status, "fail");
    assert.deepEqual(failed.findings.map((f) => f.rule), ["bombadil.failed"]);
    assert.match(failed.findings[0].snippet, /boom: chrome missing/);
    settings.bombadil.args = ["browser", "fuzz"];
    fake(0);
    quiet(() => runBombadil(root, settings, runDir));
    assert.ok(fs.readFileSync(argvFile, "utf8").endsWith("/bombadil browser fuzz\n"), "settings.bombadil.args override the default argv");
    fs.rmSync(path.join(bin, "bombadil"));
    const missing = quiet(() => runBombadil(root, settings, runDir));
    assert.equal(missing.status, "fail");
    assert.deepEqual(missing.findings.map((f) => f.rule), ["bombadil.not-installed"]);
    assert.match(missing.findings[0].fix, /npm i -D @antithesishq\/bombadil@0\.8\.1/);
  } finally {
    process.env.PATH = originalPath;
  }
});

// --- check.mjs end to end ------------------------------------------------------------------------

const checkIn = (root, args, env = {}) => run([path.join("gold", "scripts", "check.mjs"), ...args], { cwd: root, env });
const checkJson = (root, runId) => readJson(root, `gold/runs/${runId}/check.json`);
const reportIn = (root, args, env = {}) => run([path.join(SCRIPTS, "report.mjs"), ...args], { cwd: root, env });
const runIdOf = (result) => /^run (\S+) -> /m.exec(result.stderr)?.[1];

await test("check.mjs: exit 0 on a clean project; check.json shape; the machine line; skipped stages never pass silently", () => {
  const root = makeProject();
  const r = checkIn(root, ["--base", "main"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const runId = runIdOf(r);
  assert.ok(runId, r.stderr);
  assert.match(r.stderr, new RegExp(`^run ${runId} -> gold/runs/${runId}$`, "m"));
  assert.equal((r.stderr.match(/^run /gm) ?? []).length, 1, "standalone: the run line exactly once");
  const check = checkJson(root, runId);
  assert.deepEqual(Object.keys(check), ["runId", "base", "level", "only", "dryRun", "checks", "experiments", "coverage", "findings", "sources", "parked", "karat", "karatBreakdown", "exitCode"]);
  assert.equal(check.base, "main");
  assert.equal(check.level, "standard");
  assert.equal(check.karat, 24);
  assert.equal(check.exitCode, 0);
  assert.deepEqual(check.parked, []);
  assert.deepEqual(check.findings, []);
  assert.deepEqual(
    check.checks.map((c) => `${c.id}:${c.status}`),
    ["guard:pass", "fixer:pass", "slop:pass", "openapi:skipped", "trace:pass", "a11y:skipped", "tests:skipped"],
  );
  assert.equal(check.checks.find((c) => c.id === "a11y").reason, "a11y.mjs not installed under gold/scripts");
  assert.match(check.checks.find((c) => c.id === "openapi").reason, /no OpenAPI document found/);
  assert.equal(check.checks.find((c) => c.id === "tests").reason, "tests.playwrightCommand is null; tests.unitCommand is null");
  assert.ok(check.checks.every((c) => Number.isInteger(c.durationMs) && typeof c.summary === "string"));
  assert.deepEqual(check.coverage, { acceptance: { total: 1, automated: 0, manual: 1, needsDecision: 0, noAutomation: 0, unautomated: 0 }, standard: { total: 1, compiled: 1, manual: 0, uncompiled: 0 }, components: { total: 1, unitTested: 1 }, pages: { total: 2, frozen: 1 }, endpoints: { total: 1 } });
  assert.deepEqual(check.sources, ["guard", "fix", "slop", "trace"]);
  assert.match(r.stdout.trim(), new RegExp(`^check: ${runId} karat=24 errors=0 warns=0 parked=0$`));
  assert.equal(r.stdout.trim().split("\n").length, 1, "one machine line on stdout");
  assert.equal(readJson(root, `gold/runs/${runId}/pipeline.json`).status, "open");
});

// Regression (UEC run 2026-12-15): slop.bounce-easing and slop.slow-ui-animation contradict a project's own DESIGN.md.
// A slop.rules override with a reason is a project waiver: the slop check lists it as "waived by project: <reason>"
// with the number of findings it hides (off) or lowers (warn), and each lowered finding says so.
await test("check.mjs: a slop.rules override with a reason is reported as 'waived by project: <reason>' (off: counted, not reported; lowered: findings carry the waiver)", () => {
  const manifest = structuredClone(PROJECT_MANIFEST);
  manifest.settings.slop = {
    rules: {
      "slop.bounce-easing": { severity: "off", reason: "DESIGN.md motion: the brand spring overshoots on purpose", by: "Design" },
      "slop.heading-skip": { severity: "warn", reason: "legacy pages keep their h3 until the 2027 rewrite" },
      "slop.glow": "off",
    },
  };
  const files = {
    ...CLEAN_GOLD,
    "src/Spring.tsx": 'export const Spring = () => <div style={{ transitionTimingFunction: "cubic-bezier(0.68, -0.55, 0.27, 1.55)" }}>x</div>;\n',
    "src/Legacy.tsx": "export const Legacy = () => (\n  <main>\n    <h1>Invoices</h1>\n    <h3>Overdue</h3>\n  </main>\n);\n",
  };
  const root = makeProject({ manifest, files });
  const r = checkIn(root, ["--only", "slop"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const slop = checkJson(root, runIdOf(r)).checks.find((c) => c.id === "slop");
  assert.deepEqual(
    slop.waived.map((w) => [w.rule, w.severity, w.default, w.findings, w.message]),
    [
      ["slop.heading-skip", "warn", "error", 1, "waived by project: legacy pages keep their h3 until the 2027 rewrite"],
      ["slop.bounce-easing", "off", "warn", 1, "waived by project: DESIGN.md motion: the brand spring overshoots on purpose"],
    ],
  );
  assert.match(slop.summary, /2 rule\(s\) waived by project/);
  assert.deepEqual(slop.findings.map((f) => `${f.rule}:${f.severity}:${f.waived ?? ""}`), ["slop.heading-skip:warn:waived by project: legacy pages keep their h3 until the 2027 rewrite"]);
  assert.match(r.stderr, /slop\.bounce-easing: waived by project: DESIGN\.md motion: the brand spring overshoots on purpose \(1 finding\(s\) not reported\)/);
  assert.match(r.stderr, /slop\.heading-skip: waived by project: legacy pages keep their h3 until the 2027 rewrite \(1 finding\(s\) lowered from error to warn\)/);
  // a bare "off" records no reason: it is not a project waiver (trace.override-without-reason reports it)
  assert.ok(!slop.waived.some((w) => w.rule === "slop.glow"));
});

await test("check.mjs: exit 1 with a slop finding, --fail-on warn, --only, --level, usage errors exit 2", () => {
  const root = makeProject({ files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE, "src/Close.tsx": WARN_FILE } });
  const r = checkIn(root, ["--only", "slop"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const check = checkJson(root, runIdOf(r));
  assert.deepEqual(
    check.checks.map((c) => `${c.id}:${c.status}`),
    ["slop:fail"],
  );
  assert.deepEqual(check.findings.map((f) => `${f.rule}:${f.line}:${f.severity}:${f.isNew}:${f.attempts}:${f.status}`), ["a11y.outline-none:1:warn:true:0:open", "slop.gradient-text:2:error:true:1:open"]);
  const glow = check.findings.find((f) => f.rule === "slop.gradient-text");
  assert.equal(glow.file, "src/Hero.tsx");
  assert.equal(glow.source, "slop");
  assert.equal(glow.id, `slop.gradient-text:${glow.fingerprint.slice(0, 6)}`);
  assert.match(glow.fix, /solid token colour/);
  assert.equal(check.karat, 23, "one new slop error costs 1");
  assert.equal(check.exitCode, 1);
  assert.deepEqual(check.sources, ["slop"]);
  assert.deepEqual(check.karatBreakdown, [{ item: "new slop errors", count: 1, points: 1 }]);
  assert.match(r.stdout.trim(), /karat=23 errors=1 warns=1 parked=0$/);
  assert.match(r.stderr, /error \(1\)/);
  assert.match(r.stderr, /warn \(1\)/);

  const warnOnly = makeProject({ files: { ...CLEAN_GOLD, "src/Close.tsx": WARN_FILE } });
  const pass = checkIn(warnOnly, ["--only", "slop"]);
  assert.equal(pass.status, EXIT.OK, "a warn does not veto at --fail-on error");
  assert.equal(checkJson(warnOnly, runIdOf(pass)).checks[0].status, "pass");
  assert.equal(checkJson(warnOnly, runIdOf(pass)).findings[0].attempts, 0, "warn findings are not attempts at --fail-on error");
  const strict = checkIn(warnOnly, ["--only", "slop", "--fail-on", "warn"]);
  assert.equal(strict.status, EXIT.FAIL);
  assert.equal(checkJson(warnOnly, runIdOf(strict)).findings[0].attempts, 1, "at --fail-on warn they are");

  const quick = makeProject();
  const q = checkIn(quick, ["--level", "quick"]);
  assert.equal(q.status, EXIT.OK, q.stderr);
  assert.deepEqual(checkJson(quick, runIdOf(q)).checks.map((c) => c.id), ["guard", "fixer", "slop", "openapi", "trace"]);
  const full = checkIn(quick, ["--level", "full"]);
  assert.deepEqual(checkJson(quick, runIdOf(full)).checks.map((c) => `${c.id}:${c.status}`), ["guard:pass", "fixer:skipped", "slop:pass", "openapi:skipped", "trace:pass", "a11y:skipped", "tests:skipped", "bombadil:skipped"]);
  assert.equal(checkJson(quick, runIdOf(full)).checks.at(-1).reason, "bombadil.enabled is false");
  const phaseOn = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, phase: { enabled: true } } } });
  const withPhase = checkIn(phaseOn, ["--level", "full"]);
  assert.equal(withPhase.status, EXIT.OK, withPhase.stderr);
  const phaseCheck = checkJson(phaseOn, runIdOf(withPhase));
  assert.equal(phaseCheck.checks.at(-1).id, "phase", "enabled at level full: the check is part of the run");
  assert.equal(phaseCheck.checks.at(-1).status, "skipped");

  for (const [args, pattern] of [
    [["--only", "bogus"], /unknown check "bogus"/],
    [["--level", "nope"], /--level must be quick, standard or full/],
    [["--fail-on", "info"], /--fail-on must be error or warn/],
    [["--experiments", "nope", "--only", "slop"], /flag "nope" is not in the manifest/],
  ]) {
    const usageError = checkIn(quick, args);
    assert.equal(usageError.status, EXIT.USAGE, args.join(" "));
    assert.match(usageError.stderr, pattern);
    assert.match(usageError.stderr, /Example: node gold\/scripts\/check\.mjs/);
  }
  const badManifest = makeProject();
  write(badManifest, "gold/manifest.json", JSON.stringify({ version: 1, settings: { slop: { tokensFile: "nope.css" } } }));
  const tokens = checkIn(badManifest, ["--only", "slop"]);
  assert.equal(tokens.status, EXIT.USAGE, tokens.stderr);
  assert.ok(fs.existsSync(path.join(badManifest, "gold/runs", runIdOf(tokens), "check.json")), "check.json is written before exit 2");
  assert.equal(checkJson(badManifest, runIdOf(tokens)).checks[0].status, "error");
  const noManifest = tmpDir();
  installScripts(path.join(noManifest, "gold", "scripts"));
  const noM = checkIn(noManifest, []);
  assert.equal(noM.status, EXIT.USAGE, noM.stderr);
  assert.match(noM.stderr, /error: manifest not found: gold\/manifest\.json/);
});

await test("check.mjs: --base limits slop to changed files (include/exclude honoured) and marks findings at base isNew:false", () => {
  const root = makeProject({ files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE, "src/legacy.css": ".old { transition: height .2s; }\n" } });
  const before = checkIn(root, ["--only", "slop"]);
  assert.equal(before.status, EXIT.FAIL, "without --base every file is linted");
  const all = checkJson(root, runIdOf(before));
  assert.deepEqual(all.findings.map((f) => `${f.file}:${f.rule}`), ["src/Hero.tsx:slop.gradient-text", "src/legacy.css:slop.animated-layout", "src/legacy.css:a11y.reduced-motion-absent"]);
  assert.equal(all.checks[0].summary, "3 file(s) linted, 3 finding(s) (3 new)");
  write(root, "src/legacy.css", "/* untouched since the base commit */\n.old { transition: height .2s; }\n");
  const changed = checkIn(root, ["--only", "slop", "--base", "main"]);
  assert.equal(changed.status, EXIT.OK, "the only finding existed at base (its line moved): no veto");
  const c = checkJson(root, runIdOf(changed));
  assert.deepEqual(c.findings.map((f) => `${f.file}:${f.rule}:${f.isNew}:${f.line}`), ["src/legacy.css:slop.animated-layout:false:2"]);
  assert.equal(c.checks[0].summary, "1 changed UI file(s) of the changeset linted, 1 finding(s) (0 new)");
  write(root, "src/New.tsx", SLOP_FILE);
  const added = checkIn(root, ["--only", "slop", "--base", "main"]);
  assert.equal(added.status, EXIT.FAIL, "a finding in a file that is new to the changeset vetoes");
  assert.deepEqual(
    checkJson(root, runIdOf(added)).findings.map((f) => `${f.file}:${f.rule}:${f.isNew}`),
    ["src/New.tsx:slop.gradient-text:true", "src/legacy.css:slop.animated-layout:false"],
  );
  // a11y.reduced-motion-absent is about what the change set adds: a movement that predates the base never counts …
  assert.ok(!checkJson(root, runIdOf(added)).findings.some((f) => f.rule === "a11y.reduced-motion-absent"));
  // … a movement the change adds needs a reduced-motion guard somewhere in the UI files
  const guarded = makeProject({ files: { ...CLEAN_GOLD, "src/legacy.css": ".old { color: red; }\n" } });
  write(guarded, "src/legacy.css", ".old { transition: height .2s; }\n@media (prefers-reduced-motion: reduce) { .old { transition: none } }\n");
  assert.equal(checkIn(guarded, ["--only", "slop", "--base", "main"]).status, EXIT.OK);
  write(guarded, "src/legacy.css", ".old { transition: height .2s; }\n");
  const unguarded = checkJson(guarded, runIdOf(checkIn(guarded, ["--only", "slop", "--base", "main"])));
  assert.deepEqual(unguarded.findings.filter((f) => f.rule === "a11y.reduced-motion-absent").map((f) => `${f.source}:${f.severity}:${f.file}:${f.line}`), ["a11y:error:src/legacy.css:1"]);
  const noChange = makeProject();
  const clean = checkIn(noChange, ["--only", "slop", "--base", "main"]);
  assert.equal(clean.status, EXIT.OK, clean.stderr);
  assert.equal(checkJson(noChange, runIdOf(clean)).checks[0].summary, "0 changed UI file(s) of the changeset linted, 0 finding(s) (0 new)");
  const excluded = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { slop: { exclude: [...DEFAULT_SETTINGS.slop.exclude, "src/Hero.tsx"] } } }, files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE } });
  assert.equal(checkIn(excluded, ["--only", "slop"]).status, EXIT.OK, "settings.slop.exclude is honoured");
  const off = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { slop: { rules: { "slop.gradient-text": "off" } } } }, files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE } });
  assert.equal(checkIn(off, ["--only", "slop"]).status, EXIT.OK, "a rule override turns the rule off");
});

await test("check.mjs: exit 3 when a finding exceeds attempts.max; --reset-attempts clears it; attempts are not counted on exit 2", () => {
  const root = makeProject({ files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE } });
  const state = path.join(root, "gold", "state.json");
  const first = checkIn(root, ["--only", "slop"]);
  assert.equal(first.status, EXIT.FAIL);
  const fp = checkJson(root, runIdOf(first)).findings[0].fingerprint;
  assert.equal(readJson(root, "gold/state.json").attempts[fp].count, 1);
  const second = checkIn(root, ["--only", "slop"]);
  assert.equal(second.status, EXIT.FAIL);
  assert.equal(checkJson(root, runIdOf(second)).findings[0].attempts, 2);
  assert.equal(checkJson(root, runIdOf(second)).findings[0].status, "open");
  assert.equal(checkJson(root, runIdOf(second)).exitCode, 1);
  const third = checkIn(root, ["--only", "slop"]);
  assert.equal(third.status, EXIT.PARKED, third.stderr);
  const parked = checkJson(root, runIdOf(third));
  assert.equal(parked.findings[0].status, "parked");
  assert.equal(parked.findings[0].attempts, 3);
  assert.equal(parked.parked.length, 1);
  assert.equal(parked.exitCode, 3);
  assert.equal(parked.karat, 21, "1 slop error + 2 parked");
  assert.match(third.stderr, /PARKED — 1 finding\(s\) exceeded attempts\.max=2\. Stop\. Ask a human\. \(--reset-attempts to clear\)/);
  assert.match(third.stdout.trim(), /parked=1$/);
  const again = checkIn(root, ["--only", "slop", "--run", "pinned-run"]);
  assert.equal(again.status, EXIT.PARKED);
  assert.equal(runIdOf(again), "pinned-run");
  const reset = checkIn(root, ["--only", "slop", "--reset-attempts"]);
  assert.equal(reset.status, EXIT.FAIL);
  assert.equal(checkJson(root, runIdOf(reset)).findings[0].attempts, 1);

  const broken = makeProject({ files: { ...CLEAN_GOLD, "src/Hero.tsx": SLOP_FILE } });
  write(broken, "gold/manifest.json", JSON.stringify({ version: 1, settings: { slop: { tokensFile: "nope.css" } } }));
  const usage = checkIn(broken, ["--only", "slop"]);
  assert.equal(usage.status, EXIT.USAGE);
  assert.equal(fs.existsSync(path.join(broken, "gold", "state.json")), false, "an environment error counts no attempt");
});

await test("check.mjs: idempotent re-run into the same run dir overwrites check.json and says `already checked, redoing`", () => {
  const root = makeProject();
  const first = checkIn(root, ["--only", "slop", "--run", "same-run"]);
  assert.equal(first.status, EXIT.OK, first.stderr);
  assert.doesNotMatch(first.stderr, /already/);
  assert.equal((first.stderr.match(/^run /gm) ?? []).length, 1, "standalone: the run line exactly once");
  const second = checkIn(root, ["--only", "slop", "--run", "same-run"]);
  assert.match(second.stderr, /already checked, redoing/);
  assert.equal((second.stderr.match(/^run /gm) ?? []).length, 1);
  assert.equal(fs.readdirSync(path.join(root, "gold", "runs")).length, 1);
  const byEnv = checkIn(root, ["--only", "slop"], { GOLDBERRY_RUN_ID: "same-run" });
  assert.equal(runIdOf(byEnv), "same-run");

  // inside a frame (GOLDBERRY_FRAME set by frame.mjs) the frame prints the run line once: stages stay quiet
  const framed = checkIn(root, ["--only", "slop", "--run", "same-run"], { GOLDBERRY_FRAME: "1/3" });
  assert.equal(framed.status, EXIT.OK, framed.stderr);
  assert.doesNotMatch(framed.stderr, /^run /m, "no run line inside a frame");
  assert.doesNotMatch(framed.stderr, /already/);
  assert.equal(runIdOf(framed), undefined);
  assert.equal(checkJson(root, "same-run").runId, "same-run", "openRun resolves the same run, only the printing changes");
  assert.match(framed.stdout.trim(), /^check: same-run karat=\d+ errors=0 warns=0 parked=0$/);
  const framedReport = reportIn(root, ["--run", "same-run"], { GOLDBERRY_FRAME: "2/3" });
  assert.equal(framedReport.status, EXIT.OK, framedReport.stderr);
  assert.doesNotMatch(framedReport.stderr, /^run /m);
  assert.doesNotMatch(framedReport.stderr, /already/);
  assert.equal(readJson(root, "gold/runs/same-run/pipeline.json").status, "closed");
  assert.match(framedReport.stdout.trim(), /^report: same-run karat=24 errors=0 warns=0 parked=0$/);
  const standaloneReport = reportIn(root, ["--run", "same-run"]);
  assert.equal((standaloneReport.stderr.match(/^run /gm) ?? []).length, 1, "standalone report: the run line exactly once");
  assert.match(standaloneReport.stderr, /already closed the run, redoing/);
});

// Regression (UEC 2026-12-15): UecWeb writes components with createElement in .ts files, which the default include skipped.
await test("check.mjs slop, default config: a .ts file with a React createElement call is linted; a .ts/.js file without one (DOM createElement included) is not", () => {
  const files = {
    ...CLEAN_GOLD,
    "src/components/Avatar.ts": 'import { createElement } from "react";\nexport const Avatar = ({ src }: { src: string }) => createElement("img", { src, className: "rounded-full" });\n',
    "src/lib/theme.ts": 'export const glow = "box-shadow: 0 0 40px rgba(168, 85, 247, 0.9)";\nexport const label = "Click here";\nexport const img = "<img src=x>";\n',
    "src/lib/dom.js": 'const el = document.createElement("img");\nel.className = "shadow-[0_0_40px_rgba(168,85,247,0.9)]";\nexport default el;\n',
  };
  const root = makeProject({ manifest: PROJECT_MANIFEST, files });
  const r = checkIn(root, ["--only", "slop"]);
  const slop = checkJson(root, runIdOf(r)).checks.find((c) => c.id === "slop");
  const byFile = [...new Set(slop.findings.map((f) => f.file))];
  assert.deepEqual(byFile, ["src/components/Avatar.ts"], JSON.stringify(slop.findings.map((f) => `${f.file}:${f.rule}`)));
  assert.ok(slop.findings.some((f) => f.rule === "a11y.img-alt"), "the createElement img without alt is found through the default config");
});

await test("check.mjs: a11y env errors (pages not audited) reach check.json apart from the findings; the check is an environment error (exit 2) even with violations", () => {
  const stub = `import fs from "node:fs";
import path from "node:path";
const dir = path.join(process.cwd(), "gold", "runs", process.env.GOLDBERRY_RUN_ID);
fs.mkdirSync(dir, { recursive: true });
const envErrors = [{ page: "login", visitor: "anonymous", kind: "navigation", url: "http://x/login", finalUrl: null, attempts: 3, message: "page could not be loaded after 3 attempt(s): net::ERR_ADDRESS_UNREACHABLE", contexts: ["desktop/light/anonymous"] }];
fs.writeFileSync(path.join(dir, "a11y-result.json"), JSON.stringify({
  envErrors,
  checks: [{ id: "a11y", status: "error", reason: "1 visit(s) not audited: 1 page load failure(s) (login as anonymous)", summary: "2 visit(s), 1 violation(s)", envErrors,
    findings: [{ rule: "a11y.axe.button-name", severity: "error", page: "dashboard", message: "Buttons must have discernible text (critical)", fix: "add aria-label", impact: "critical" }] }],
  experiments: [],
}));
process.exitCode = 2;
`;
  const root = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, app: { startCommand: null } } } });
  write(root, "gold/scripts/a11y.mjs", stub);
  const r = checkIn(root, ["--only", "a11y"]);
  assert.equal(r.status, EXIT.USAGE, r.stderr);
  const a11y = checkJson(root, runIdOf(r)).checks.find((c) => c.id === "a11y");
  assert.equal(a11y.status, "error");
  assert.match(a11y.reason, /1 visit\(s\) not audited/);
  assert.deepEqual(a11y.envErrors.map((e) => `${e.page}|${e.kind}|${e.attempts}`), ["login|navigation|3"]);
  assert.deepEqual(a11y.findings.map((f) => f.rule), ["a11y.axe.button-name"], "the violation is still a finding");
});

await test("check.mjs: the a11y stage runs as a child with GOLDBERRY_RUN_ID and its result is merged (findings, experiments, argv)", () => {
  const stub = `import fs from "node:fs";
import path from "node:path";
const dir = path.join(process.cwd(), "gold", "runs", process.env.GOLDBERRY_RUN_ID);
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(process.cwd(), "a11y-calls.txt"), JSON.stringify({ argv: process.argv.slice(2), runId: process.env.GOLDBERRY_RUN_ID, base: process.env.GOLDBERRY_BASE_URL ?? null }) + "\\n");
fs.writeFileSync(
  path.join(dir, "a11y-result.json"),
  JSON.stringify({
    checks: [{ id: "a11y", status: "fail", summary: "1 serious violation on 2 pages", findings: [{ rule: "a11y.button-name", severity: "error", page: "dashboard", message: "icon button without a name", fix: "add aria-label", impact: "serious" }] }],
    experiments: [
      { flag: "new-nav", variant: "A", checks: [{ id: "a11y", status: "pass", summary: "ok", findings: [] }], findings: [] },
      { flag: "new-nav", variant: "B", checks: [{ id: "a11y", status: "fail", summary: "1 violation", findings: [{ rule: "exp.parity-failed", severity: "error", message: "variant B fails axe but the control passes", page: "dashboard", fix: "fix the variant" }] }] },
    ],
  }),
);
process.exitCode = 1;
`;
  const root = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, app: { startCommand: null } } } });
  write(root, "gold/scripts/a11y.mjs", stub);
  const r = checkIn(root, ["--only", "a11y", "--base", "main", "--experiments", "new-nav"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const runId = runIdOf(r);
  const call = JSON.parse(fs.readFileSync(path.join(root, "a11y-calls.txt"), "utf8"));
  assert.deepEqual(call, { argv: ["--base", "main", "--experiments", "new-nav"], runId, base: null });
  assert.ok(call.argv[0] === "--base" && fs.existsSync(path.join(root, "gold", "scripts", "a11y.mjs")));
  const check = checkJson(root, runId);
  const a11y = check.checks.find((c) => c.id === "a11y");
  assert.equal(a11y.status, "fail");
  assert.equal(a11y.summary, "a11y: 1 serious violation on 2 pages; 2 variant run(s)");
  assert.deepEqual(
    a11y.findings.map((f) => `${f.source}:${f.rule}:${f.severity}:${f.page}:${f.impact}:${f.id.length}`),
    ["a11y:a11y.button-name:error:dashboard:serious:23", "exp:exp.parity-failed:error:dashboard:undefined:24"],
  );
  assert.equal(a11y.findings[0].fingerprint.length, 40);
  assert.equal(a11y.findings[0].fix, "add aria-label");
  assert.deepEqual(
    check.findings.map((f) => `${f.source}:${f.rule}`),
    ["a11y:a11y.button-name", "exp:exp.parity-failed"],
  );
  assert.deepEqual(
    check.experiments.map((e) => `${e.flag}:${e.variant}:${e.checks.map((c) => `${c.id}=${c.status}`).join(",")}:${e.findings.length}`),
    ["new-nav:A:a11y=pass:0", "new-nav:B:a11y=fail:1"],
  );
  assert.equal(check.experiments[1].findings[0].rule, "exp.parity-failed");
  assert.equal(check.karat, 22, "one serious a11y + one parity failure");
  assert.deepEqual(check.sources, ["a11y", "exp"]);
  assert.ok(!check.checks.some((c) => c.id === "exp"), "no tests parity run: the exp pseudo-check is absent");
  const state = readJson(root, "gold/state.json").attempts;
  assert.equal(Object.keys(state).length, 2, "both the a11y and the exp finding are attempts");
});

await test("check.mjs: with app.startCommand set the a11y stage's candidate is always the app check starts itself (a port another process holds is an environment error naming the port, and the start command never runs); with it null the app answering at app.baseUrl is tested as it runs; a started app is stopped afterwards", async () => {
  const port = await freePort();
  const server = (text) => `import http from "node:http";\nhttp.createServer((req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("ok"); }).listen(${port}, "127.0.0.1");\n`;
  // the stage stub audits whatever answers at app.baseUrl and records it
  const stub = `import fs from "node:fs";
import path from "node:path";
const dir = path.join(process.cwd(), "gold", "runs", process.env.GOLDBERRY_RUN_ID);
fs.mkdirSync(dir, { recursive: true });
const status = await fetch(process.env.GOLDBERRY_APP_URL).then((r) => r.status, () => null);
fs.appendFileSync(path.join(process.cwd(), "a11y-calls.txt"), String(status) + "\\n");
const findings = status === 200 ? [] : [{ rule: "a11y.runtime.unreachable", severity: "error", page: "app", message: "app unreachable (HTTP " + status + ")", fix: "start the app" }];
fs.writeFileSync(path.join(dir, "a11y-result.json"), JSON.stringify({ checks: [{ id: "a11y", status: findings.length ? "error" : "pass", summary: "stub", findings }], experiments: [] }));
`;
  const app = { baseUrl: `http://localhost:${port}`, startCommand: "node server.mjs --port {port}", readyPath: "/", readyTimeoutMs: 20000 };
  const manifest = { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, app, tests: { playwrightCommand: null } } };
  const env = { GOLDBERRY_APP_URL: `http://localhost:${port}/` };

  // 1. nothing listens: check starts startCommand, the stage sees it, nothing is left listening afterwards
  const root = makeProject({ manifest });
  write(root, "server.mjs", server("ok"));
  write(root, "gold/scripts/a11y.mjs", stub);
  const started = checkIn(root, ["--only", "a11y", "--base", "main"], env);
  assert.equal(started.status, EXIT.OK, started.stderr);
  const runId = runIdOf(started);
  assert.match(started.stderr, /app ready at http:\/\/localhost:\d+\//);
  assert.equal(fs.readFileSync(path.join(root, "a11y-calls.txt"), "utf8"), "200\n");
  assert.equal(checkJson(root, runId).checks.find((c) => c.id === "a11y").status, "pass");
  assert.equal(await httpStatus(`http://localhost:${port}/`), null, "the started app is stopped when check ends");

  // 2. startCommand is set and another process holds the port: an environment error naming the port; the start command never runs and that server keeps running
  const marker = `node -e "require('node:fs').writeFileSync('started.txt', '')" && node server.mjs --port {port}`;
  const busy = makeProject({ manifest: { ...manifest, settings: { ...manifest.settings, app: { ...app, startCommand: marker } } } });
  write(busy, "gold/scripts/a11y.mjs", stub);
  const external = spawn(process.execPath, ["--input-type=module", "-e", server("external")], { stdio: "ignore" });
  try {
    await waitReady(`http://localhost:${port}/`);
    const refused = checkIn(busy, ["--only", "a11y", "--base", "main"], env);
    assert.equal(refused.status, EXIT.USAGE, refused.stderr);
    assert.match(refused.stderr, new RegExp(`environment error — the candidate could not be started: port ${port} is already in use by (pid \\d+ \\(node\\)|another process): goldberry starts the app itself when app\\.startCommand is set`));
    assert.doesNotMatch(refused.stderr, /app ready at/);
    assert.equal(fs.existsSync(path.join(busy, "started.txt")), false, "the start command was never spawned");
    assert.equal(fs.existsSync(path.join(busy, "a11y-calls.txt")), false, "the stage never ran");
    assert.equal(await httpStatus(`http://localhost:${port}/`), 200, "the server check did not start is left running");
    assert.ok(!fs.existsSync(path.join(busy, "gold/state.json")), "an environment error counts no attempt");
  } finally {
    external.kill();
  }

  // 3. app.startCommand is null: the app already answering at app.baseUrl is tested as it runs and keeps running
  const running = makeProject({ manifest: { ...manifest, settings: { ...manifest.settings, app: { ...app, startCommand: null } } } });
  write(running, "gold/scripts/a11y.mjs", stub);
  const own = spawn(process.execPath, ["--input-type=module", "-e", server("own")], { stdio: "ignore" });
  try {
    await waitReady(`http://localhost:${port}/`);
    const reused = checkIn(running, ["--only", "a11y", "--base", "main"], env);
    assert.equal(reused.status, EXIT.OK, reused.stderr);
    assert.doesNotMatch(reused.stderr, /app ready at/);
    assert.equal(fs.readFileSync(path.join(running, "a11y-calls.txt"), "utf8"), "200\n");
    assert.equal(await httpStatus(`http://localhost:${port}/`), 200, "an app check did not start is not stopped");
  } finally {
    own.kill();
  }

  // 3. startCommand that never comes up: the stage is an environment error with a11y.runtime.unreachable, no attempts
  const broken = makeProject({ manifest: { ...manifest, settings: { ...manifest.settings, app: { ...manifest.settings.app, startCommand: 'node -e "process.exit(1)"', readyTimeoutMs: 2000 } } } });
  write(broken, "gold/scripts/a11y.mjs", stub);
  const failed = checkIn(broken, ["--only", "a11y", "--base", "main"], env);
  assert.equal(failed.status, EXIT.USAGE, failed.stderr);
  const a11y = checkJson(broken, runIdOf(failed)).checks.find((c) => c.id === "a11y");
  assert.equal(a11y.status, "error");
  assert.deepEqual(a11y.findings.map((f) => f.rule), ["a11y.runtime.unreachable"]);
  assert.ok(!fs.existsSync(path.join(broken, "gold/state.json")), "an environment error counts no attempt");
});

await test("check.mjs: a11y stage crash (no result file), stage exit 2 (environment, no attempts), missing stage", () => {
  const crash = makeProject();
  write(crash, "gold/scripts/a11y.mjs", 'import fs from "node:fs";\nimport path from "node:path";\nfs.mkdirSync(path.join(process.cwd(), "gold", "runs", process.env.GOLDBERRY_RUN_ID), { recursive: true });\nprocess.stderr.write("TypeError: driver exploded\\n");\nprocess.exit(7);\n');
  const crashed = checkIn(crash, ["--only", "a11y"]);
  assert.equal(crashed.status, EXIT.FAIL, crashed.stderr);
  const crashCheck = checkJson(crash, runIdOf(crashed));
  assert.equal(crashCheck.checks[0].status, "fail");
  assert.match(crashCheck.checks[0].summary, /ended without a11y-result\.json \(exit code 7\)/);
  assert.deepEqual(crashCheck.findings.map((f) => f.rule), ["a11y.stage-crashed"]);
  assert.equal(crashCheck.findings[0].severity, "error");

  const env = makeProject();
  write(env, "gold/scripts/a11y.mjs", 'import fs from "node:fs";\nimport path from "node:path";\nconst dir = path.join(process.cwd(), "gold", "runs", process.env.GOLDBERRY_RUN_ID);\nfs.mkdirSync(dir, { recursive: true });\nfs.writeFileSync(path.join(dir, "a11y-result.json"), JSON.stringify({ checks: [{ id: "a11y", status: "skipped", summary: "skipped — agent-browser is not on PATH", reason: "agent-browser is not on PATH", findings: [] }], experiments: [] }));\nprocess.exitCode = 2;\n');
  const envResult = checkIn(env, ["--only", "slop,a11y"]);
  assert.equal(envResult.status, EXIT.USAGE, envResult.stderr);
  const envCheck = checkJson(env, runIdOf(envResult));
  assert.equal(envCheck.checks.find((c) => c.id === "a11y").status, "error");
  assert.equal(envCheck.exitCode, 2);
  assert.equal(fs.existsSync(path.join(env, "gold", "state.json")), false);
  assert.match(envResult.stderr, /environment error — a11y: agent-browser is not on PATH/);
});

await test("check.mjs: --dry-run prints the a11y/tests/bombadil/phase commands, spawns nothing, exits 0, counts no attempt", () => {
  const marker = 'import fs from "node:fs";\nfs.writeFileSync("spawned.txt", "yes");\nprocess.exit(1);\n';
  const root = makeProject({
    manifest: {
      ...PROJECT_MANIFEST,
      settings: {
        tests: { playwrightCommand: "node marker.mjs --config gold/playwright.config.ts", unitCommand: "node marker.mjs unit" },
        bombadil: { enabled: true, timeLimit: "2m" },
        phase: { enabled: true, skillDir: "skills/phase" },
      },
    },
    files: { ...CLEAN_GOLD, "marker.mjs": marker, "gold/playwright.config.ts": "export default {};\n" },
  });
  write(root, "skills/phase/scripts/scan.mjs", 'import fs from "node:fs";\nfs.writeFileSync("phase-ran.txt", "yes");\n');
  write(root, "gold/scripts/a11y.mjs", 'import fs from "node:fs";\nfs.writeFileSync("a11y-ran.txt", "yes");\n');
  write(root, "src/Hero.tsx", SLOP_FILE);
  const r = checkIn(root, ["--level", "full", "--base", "main", "--experiments", "new-nav", "--dry-run"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const check = checkJson(root, runIdOf(r));
  assert.equal(check.dryRun, true);
  assert.equal(check.exitCode, 0);
  assert.deepEqual(check.checks.map((c) => `${c.id}:${c.status}`), ["guard:pass", "fixer:pass", "slop:fail", "openapi:skipped", "trace:pass", "a11y:skipped", "tests:skipped", "bombadil:skipped", "phase:skipped", "exp:pass"]);
  assert.match(r.stderr, /dry-run: would run .*a11y\.mjs --base main --experiments new-nav  \(cwd [^)]*, env GOLDBERRY_RUN_ID=[\w-]+\)/);
  assert.match(r.stderr, /dry-run: would run Playwright command: node marker\.mjs --config gold\/playwright\.config\.ts/);
  assert.match(r.stderr, /dry-run: would run unit command: node marker\.mjs unit/);
  assert.match(r.stderr, /env GOLDBERRY_VARIANT=new-nav:B GOLDBERRY_EXPERIMENT_FLAG=new-nav GOLDBERRY_EXPERIMENT_VARIANT=B/);
  assert.ok(r.stderr.includes(`dry-run: would check \`bombadil --version\` and run bombadil browser test --headless --time-limit 2m --exit-on-violation --output-path ${path.join(root, "gold", "runs", runIdOf(r), "bombadil.bin")} --output-path-overwrite http://localhost:5173 gold/properties.ts`), r.stderr);
  assert.match(r.stderr, /dry-run: would run .*skills\/phase\/scripts\/scan\.mjs --json --baseline phase-baseline\.json --diff main src/);
  assert.equal(fs.existsSync(path.join(root, "spawned.txt")), false, "no test command was spawned");
  assert.equal(fs.existsSync(path.join(root, "phase-ran.txt")), false, "no scanner was spawned");
  assert.equal(fs.existsSync(path.join(root, "a11y-ran.txt")), false, "no a11y stage was spawned");
  assert.equal(fs.existsSync(path.join(root, "gold", "state.json")), false, "a dry run counts no attempt");
  assert.equal(check.findings[0].attempts, 1, "attempts are shown from memory");
  assert.equal(check.experiments.length, 2, "the variant runs are listed as skipped");
  assert.ok(check.experiments.every((e) => e.checks.every((c) => c.status === "skipped")));
});

await test("check.mjs: phase check — fake scanner (new critical/high/medium + baseline hit), not installed, exit 2", () => {
  const root = makeProject({
    manifest: { ...PROJECT_MANIFEST, settings: { phase: { enabled: true, skillDir: "skills/phase" } } },
    files: { ...CLEAN_GOLD, "src/a.tsx": "x\n" },
  });
  const scanner = path.join(root, "skills", "phase", "scripts", "scan.mjs");
  const argvFile = path.join(root, "scan-argv.txt");
  const fakeScan = (mode) =>
    write(root, "skills/phase/scripts/scan.mjs", `
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (${JSON.stringify(mode)} === "usage") { console.error("phase: unknown flag --nope"); process.exit(2); }
if (${JSON.stringify(mode)} === "garbage") { process.stdout.write("not json"); process.exit(1); }
console.log(JSON.stringify({ summary: { filesScanned: 3, total: 4, bySeverity: { critical: 2, high: 1, medium: 1, low: 0 }, new: 3, preExisting: 1 }, warnings: [], findings: [
  { fingerprint: "aaaaaaaaaaaaaaaa1", id: "setstate-in-raf", severity: "critical", file: "src/a.tsx", line: 3, excerpt: "requestAnimationFrame(() => setState(x))", why: "setState inside a rAF callback", use: "move the update out of rAF", read: "https://example.invalid/raf" },
  { fingerprint: "bbbbbbbbbbbbbbbb2", signal: "missing-reduced-motion", severity: "high", file: "src/a.tsx", line: 9, excerpt: "transition: all 0.3s", why: "no prefers-reduced-motion guard", use: "wrap the transition in a reduced-motion query" },
  { fingerprint: "cccccccccccccccc3", id: "layout-thrash", severity: "medium", file: "src/b.tsx", line: 12, excerpt: "read; write; read", why: "interleaved layout reads and writes", use: "batch the reads" },
  { fingerprint: "dddddddddddddddd4", id: "old-issue", severity: "critical", file: "src/c.tsx", line: 20, excerpt: "known", why: "already in the baseline", use: "later" }
] }));
`);
  json(root, "phase-baseline.json", { fingerprints: ["dddddddddddddddd4"] });
  fakeScan("ok");
  const r = checkIn(root, ["--only", "phase", "--base", "main"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const check = checkJson(root, runIdOf(r));
  const phase = check.checks.find((c) => c.id === "phase");
  assert.equal(phase.status, "fail");
  assert.equal(phase.summary, '3 new ({"error":1,"warn":1,"info":1}), 1 in the baseline, 3 files scanned');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(argvFile, "utf8").trim()),
    ["--json", "--baseline", "phase-baseline.json", "--diff", "main", "src"],
  );
  assert.match(r.stdout.trim(), /karat=23 errors=1 warns=1 parked=0$/);
  const byRule = Object.fromEntries(check.findings.map((f) => [f.rule, f]));
  assert.deepEqual(Object.keys(byRule).sort(), ["phase.layout-thrash", "phase.missing-reduced-motion", "phase.old-issue", "phase.setstate-in-raf"]);
  assert.deepEqual(
    check.findings.map((f) => `${f.rule}:${f.severity}:${f.isNew}`),
    ["phase.setstate-in-raf:error:true", "phase.missing-reduced-motion:warn:true", "phase.layout-thrash:info:true", "phase.old-issue:info:false"],
  );
  const critical = byRule["phase.setstate-in-raf"];
  assert.equal(critical.source, "phase");
  assert.equal(critical.file, "src/a.tsx");
  assert.equal(critical.line, 3);
  assert.equal(critical.message, "setState inside a rAF callback");
  assert.equal(critical.fix, "move the update out of rAF");
  assert.match(critical.snippet, /^\[untrusted source text\] requestAnimationFrame/);
  assert.equal(critical.id, `phase.setstate-in-raf:${critical.fingerprint.slice(0, 6)}`);
  assert.deepEqual(check.karatBreakdown, [{ item: "new critical phase findings", count: 1, points: 1 }]);
  assert.deepEqual(check.sources, ["phase"]);

  fakeScan("usage");
  const usageError = checkIn(root, ["--only", "phase"]);
  assert.equal(usageError.status, EXIT.FAIL);
  assert.deepEqual(checkJson(root, runIdOf(usageError)).findings.map((f) => f.rule), ["phase.failed"]);
  assert.match(checkJson(root, runIdOf(usageError)).findings[0].snippet, /unknown flag --nope/);
  fakeScan("garbage");
  assert.deepEqual(checkJson(root, runIdOf(checkIn(root, ["--only", "phase"]))).findings.map((f) => f.rule), ["phase.failed"]);

  const notInstalled = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, phase: { enabled: true, skillDir: "skills/nope" } } } });
  const requested = checkIn(notInstalled, ["--only", "phase"]);
  assert.equal(requested.status, EXIT.FAIL, "explicitly requested: an error finding");
  const requestedCheck = checkJson(notInstalled, runIdOf(requested));
  assert.equal(requestedCheck.checks[0].status, "fail");
  assert.match(requestedCheck.checks[0].findings[0].fix, /npx skills add vercel-labs\/phase --skill phase/);
  const atFull = checkIn(notInstalled, ["--level", "full"]);
  assert.equal(atFull.status, EXIT.OK, "enabled but absent at level full: skipped, never passed");
  const fullCheck = checkJson(notInstalled, runIdOf(atFull));
  const phaseEntry = fullCheck.checks.find((c) => c.id === "phase");
  assert.equal(phaseEntry.status, "skipped");
  assert.match(phaseEntry.reason, /phase scanner not installed/);
  const disabled = makeProject();
  assert.equal(checkIn(disabled, ["--level", "full"]).status, EXIT.OK);
  assert.ok(!checkJson(disabled, runIdOf(checkIn(disabled, ["--level", "full"]))).checks.some((c) => c.id === "phase"), "disabled and not requested: not in the run");
  const noPaths = makeProject({ manifest: { ...PROJECT_MANIFEST, settings: { ...PROJECT_MANIFEST.settings, phase: { enabled: true, skillDir: "skills/phase", paths: ["lib"] } } } });
  write(noPaths, "skills/phase/scripts/scan.mjs", 'import fs from "node:fs";\nfs.writeFileSync("must-not-run.txt", "yes");\n');
  assert.equal(fs.existsSync(path.join(noPaths, "must-not-run.txt")), false);
  assert.match(checkJson(noPaths, runIdOf(checkIn(noPaths, ["--only", "phase"]))).checks[0].reason, /none of settings\.phase\.paths \(lib\) exists/);
});

// --- report.mjs ------------------------------------------------------------------------------------

const F = (rule, severity = "error", extra = {}) => {
  const source = rule.split(".")[0];
  const fp = fingerprint(rule, `loc-${rule}`, `msg ${rule}`);
  return { id: `${rule}:${fp.slice(0, 6)}`, source, rule, severity, message: `message of ${rule}`, isNew: true, fingerprint: fp, attempts: 1, status: "open", fix: `fix for ${rule}`, ...extra };
};
const COVERAGE = { acceptance: { total: 3, automated: 2, manual: 1, needsDecision: 0 }, standard: { total: 2, compiled: 1, manual: 1 }, components: { total: 1, unitTested: 1 }, pages: { total: 2, frozen: 1 }, endpoints: { total: 1 } };
const checkArtifact = (findings, extra = {}) => ({ runId: "x", base: "main", level: "standard", checks: [{ id: "slop", status: findings.length ? "fail" : "pass", summary: `${findings.length} finding(s)`, findings }], findings, parked: [], karat: 24, exitCode: findings.length ? 1 : 0, coverage: COVERAGE, ...extra });

await test("report: missing artifacts are 'not run' (never pass); Karat 24K PASS exit 0; triage instructions; closes the run", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, pages: PROJECT_MANIFEST.pages });
  const mk = (id, artifacts) => {
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status: "open", createdAt: "2026-12-15T00:00:00.000Z" });
    for (const [name, data] of Object.entries(artifacts)) json(root, `gold/runs/${id}/${name}`, data);
  };
  mk("r-clean", { "check.json": checkArtifact([]) });
  const r = reportIn(root, ["--run", "r-clean"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const report = readJson(root, "gold/runs/r-clean/report.json");
  assert.equal(report.karat, 24);
  assert.equal(report.deducted, 0);
  assert.equal(report.verdict, "PASS");
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.sources.map((s) => `${s.id}:${s.status}`), ["check:pass", "a11y:not run", "diff:not run", "eye:not run"]);
  assert.ok(report.notVerified.some((x) => x.startsWith("diff: not run")));
  assert.ok(report.notVerified.some((x) => x.startsWith("eye: not run")));
  assert.ok(report.notVerified.some((x) => x.startsWith("acceptance examples not automated: 1")));
  assert.match(r.stdout.trim(), /^report: r-clean karat=24 errors=0 warns=0 parked=0$/);
  const body = fs.readFileSync(path.join(root, "gold/runs/r-clean/report.md"), "utf8");
  assert.match(body, /# goldberry report — r-clean/);
  assert.match(body, /\*\*Karat 24K\*\* — verdict: \*\*PASS\*\* \(exit 0\)/);
  assert.match(body, /\| diff \(pages and API vs the baseline\) \| not run \| not run in this run dir \|/);
  for (const heading of ["## Summary", "## Deterministic findings (0)", "## Needs review (0)", "## Coverage", "## Experiments", "## Performance", "## Parked (0)", "## Skipped (0)", "## NOT verified"]) assert.ok(body.includes(heading), heading);
  assert.match(body, /\| Acceptance examples automated \| 2 \/ 3 \|/);
  assert.match(body, /PASS means "no deterministic finding", not "approved"/);
  const triage = fs.readFileSync(path.join(root, "gold/runs/r-clean/triage-input.md"), "utf8");
  assert.match(triage, /Triage instructions: classify each item as intended \| regression \| noise \| slop; never mark your own changes approved; cite the finding id\./);
  assert.equal(readJson(root, "gold/runs/r-clean/pipeline.json").status, "closed");
  assert.ok(reportIn(root, ["--run", "r-clean"]).stderr.includes("already reported, redoing"));
});

await test("report: every Karat deduction and cap on synthetic runs; FIX exit 1; PARKED exit 3; ENV-ERROR exit 2; findings keep fix and order", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, pages: PROJECT_MANIFEST.pages });
  const mk = (id, artifacts) => {
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status: "open" });
    for (const [name, data] of Object.entries(artifacts)) json(root, `gold/runs/${id}/${name}`, data);
  };
  const many = (n, rule, severity = "error", extra = {}) => Array.from({ length: n }, (_, i) => F(rule, severity, { page: `p${i}`, id: `${rule}:${i}`, fingerprint: `${rule}-${i}`, ...extra }));
  const all = [...many(9, "slop.glow"), ...many(9, "a11y.button-name"), ...many(6, "openapi.path.removed"), ...many(2, "tests.playwright-failed"), ...many(1, "guard.gold-and-app-mixed"), ...many(9, "diff.page.broken"), ...many(6, "exp.parity-failed"), ...many(6, "phase.setstate-in-raf")];
  mk("r-karat", { "check.json": checkArtifact(all), "diff.json": { findings: many(9, "diff.page.broken") } });
  const r = reportIn(root, ["--run", "r-karat"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const report = readJson(root, "gold/runs/r-karat/report.json");
  assert.equal(report.karat, 0, "floor 0");
  assert.deepEqual(report.deductions.map((d) => `${d.item} ${d.points}`), ["new slop errors 6", "a11y serious/critical 6", "openapi breaking 8", "tests failing 4", "guard 6", "frozen-page pixel change / broken page 6", "exp.parity-failed 4", "new critical phase findings 4"]);
  assert.equal(report.verdict, "FIX");
  const md = fs.readFileSync(path.join(root, "gold/runs/r-karat/report.md"), "utf8");
  assert.match(md, /\*\*Karat 0K\*\* — verdict: \*\*FIX\*\* \(exit 1\)/);
  assert.match(md, /Deducted 44 of 24 \(new slop errors 6, a11y serious\/critical 6/);
  assert.match(md, /## Deterministic findings \(\d+\)/);
  assert.match(md, /- `guard\.gold-and-app-mixed:0` guard\.gold-and-app-mixed — p0 — message of guard\.gold-and-app-mixed\n  - fix: fix for guard\.gold-and-app-mixed/);

  mk("r-parked", { "check.json": checkArtifact([F("slop.glow", "error", { status: "parked", attempts: 3 }), F("slop.glassmorphism")]) });
  const parked = reportIn(root, ["--run", "r-parked"]);
  assert.equal(parked.status, EXIT.PARKED, parked.stderr);
  const parkedReport = readJson(root, "gold/runs/r-parked/report.json");
  assert.equal(parkedReport.verdict, "PARKED");
  assert.equal(parkedReport.karat, 20, "two slop errors (2) + parked (2)");
  assert.equal(parkedReport.parked.length, 1);
  assert.match(parked.stdout.trim(), /karat=20 errors=2 warns=0 parked=1$/);
  assert.match(fs.readFileSync(path.join(root, "gold/runs/r-parked/report.md"), "utf8"), /## Parked \(1\)/);

  mk("r-env", { "check.json": checkArtifact([], { exitCode: 2, checks: [{ id: "a11y", status: "error", summary: "error — no driver", reason: "agent-browser is not on PATH", findings: [] }] }) });
  const env = reportIn(root, ["--run", "r-env"]);
  assert.equal(env.status, EXIT.USAGE, env.stderr);
  assert.equal(readJson(root, "gold/runs/r-env/report.json").verdict, "ENV-ERROR");

  mk("r-pixel", { "check.json": checkArtifact([]), "diff.json": { findings: [F("diff.page.frozen-changed", "error", { page: "dashboard" }), F("diff.page.pixel-changed", "info", { page: "login", message: "2% pixels differ" })] } });
  const pixel = reportIn(root, ["--run", "r-pixel"]);
  assert.equal(pixel.status, EXIT.FAIL);
  const pixelReport = readJson(root, "gold/runs/r-pixel/report.json");
  assert.equal(pixelReport.karat, 23, "frozen page: 1");
  assert.equal(pixelReport.findings.deterministic.length, 1, "the info pixel item only flags");
  assert.deepEqual(pixelReport.findings.needsReview.map((i) => `${i.kind}:${i.place}`), ["pixel:login"]);
  assert.match(fs.readFileSync(path.join(root, "gold/runs/r-pixel/report.md"), "utf8"), /## Needs review \(1\)/);

  mk("r-flags", {
    "check.json": checkArtifact([]),
    "diff.json": { perf: [{ page: "dashboard", role: null, viewport: "desktop", theme: "light", state: null, baseline: { lcp: 2000 }, candidate: { lcp: 3100 } }], findings: [] },
    "eye.json": { findings: [{ id: "eye-1", rule: "eye.spacing", severity: "info", page: "login", message: "cramped", confidence: 0.8, fix: "add space" }] },
  });
  const flags = reportIn(root, ["--run", "r-flags"]);
  assert.equal(flags.status, EXIT.OK, flags.stderr);
  const flagsReport = readJson(root, "gold/runs/r-flags/report.json");
  assert.equal(flagsReport.karat, 24, "eye and perf never deduct");
  assert.deepEqual(flagsReport.findings.needsReview.map((i) => i.kind), ["eye", "perf", "perf"]);
  assert.deepEqual(flagsReport.perf[0], { page: "dashboard", viewport: "desktop", theme: "light", state: "", role: null, metric: "LCP", baseline: 2000, candidate: 3100, budget: 2500, verdict: "over budget + regressed" });
  assert.deepEqual(flagsReport.perf.slice(1).map((row) => `${row.metric}:${row.verdict}`), ["CLS:not measured", "TTFB:not measured", "FCP:not measured"]);
  assert.match(fs.readFileSync(path.join(root, "gold/runs/r-flags/report.md"), "utf8"), /\| dashboard \| desktop \| default \| LCP \| 2000ms \| 3100ms \| 2500ms \| over budget \+ regressed \|/);
});

await test("report: Performance table from diff.json perf[] (one row per metric, budgets from settings.perf, verdicts) and perf findings derived only when diff.json lacks them", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, pages: PROJECT_MANIFEST.pages });
  const mk = (id, diff, manifest) => {
    if (manifest) json(root, "gold/manifest.json", manifest);
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status: "open" });
    json(root, `gold/runs/${id}/check.json`, checkArtifact([]));
    json(root, `gold/runs/${id}/diff.json`, diff);
  };
  const fixture = JSON.parse(read("core/diff-perf.json"));
  const capture = (page, viewport, theme, state, role) => Object.assign({}, { viewport, theme, state, role });
  // what diff.mjs writes for the same captures (same rule, location, message -> same fingerprint)
  const laneB = (rule, page, message, combo) => Object.assign(finding(rule, `page ${page} ${combo.viewport}-${combo.theme}${combo.state ? `-${combo.state}` : ""}${combo.role ? `.${combo.role}` : ""} perf`, message, { page, severity: "warn" }), combo);

  // 1. no perf findings in diff.json: the report derives them
  mk("r-perf", fixture);
  const r = reportIn(root, ["--run", "r-perf"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const report = readJson(root, "gold/runs/r-perf/report.json");
  assert.equal(report.karat, 24, "perf never deducts");
  assert.equal(report.verdict, "PASS");
  assert.deepEqual(report.findings.deterministic, [], "perf findings are review items, never deterministic");
  assert.deepEqual(report.perfFindings.map((f) => f.rule), ["perf.lcp-budget", "perf.ttfb-budget", "perf.lcp-regressed", "perf.cls-regressed"]);
  assert.ok(report.perfFindings.every((f) => f.severity === "warn" && f.isNew === true && f.fingerprint.length === 40 && f.id === `${f.rule}:${f.fingerprint.slice(0, 6)}`));
  assert.deepEqual(report.perfFindings.map((f) => `${f.page}@${f.viewport}-${f.theme}${f.state ? `-${f.state}` : ""}${f.role ? `.${f.role}` : ""}`), ["dashboard@desktop-light", "dashboard@desktop-light", "alerts@mobile-light-empty.admin", "alerts@mobile-light-empty.admin"]);
  assert.equal(report.perfFindings[0].message, "lcp 2600ms is over the budget of 2500ms");
  assert.equal(report.perfFindings[2].message, "lcp regressed: 1000ms -> 1400ms (baseline x 1.25, +400ms)");
  assert.equal(report.perfFindings[3].message, "cls regressed: 0.01 -> 0.08 (baseline x 1.25, +0.07)");
  assert.deepEqual(report.findings.needsReview.map((i) => `${i.kind}:${i.id}`), report.perfFindings.map((f) => `perf:${f.id}`));
  assert.equal(report.findings.needsReview[2].place, "alerts mobile-light-empty.admin");
  assert.equal(report.perf.length, 8, "one row per metric per capture");
  assert.deepEqual(
    report.perf.map((row) => `${row.page} ${row.viewport} ${row.state || "default"} ${row.metric} ${row.baseline} ${row.candidate} ${row.budget} ${row.verdict}`),
    [
      "dashboard desktop default LCP 2450 2600 2500 over budget",
      "dashboard desktop default CLS 0.09 0.09 0.1 ok",
      "dashboard desktop default TTFB 850 900 800 over budget",
      "dashboard desktop default FCP 1500 1600 1800 ok",
      "alerts mobile empty LCP 1000 1400 2500 regressed",
      "alerts mobile empty CLS 0.01 0.08 0.1 regressed",
      "alerts mobile empty TTFB 300 null 800 not measured",
      "alerts mobile empty FCP null 500 1800 ok",
    ],
  );
  const body = fs.readFileSync(path.join(root, "gold/runs/r-perf/report.md"), "utf8");
  assert.match(body, /Lab estimate: one unthrottled load per capture/);
  assert.match(body, /\| page \| viewport \| state \| metric \| baseline \| candidate \| budget \| verdict \|/);
  for (const row of [
    "| dashboard | desktop | default | LCP | 2450ms | 2600ms | 2500ms | over budget |",
    "| dashboard | desktop | default | TTFB | 850ms | 900ms | 800ms | over budget |",
    "| alerts | mobile | empty | LCP | 1000ms | 1400ms | 2500ms | regressed |",
    "| alerts | mobile | empty | CLS | 0.01 | 0.08 | 0.1 | regressed |",
    "| alerts | mobile | empty | TTFB | 300ms | — | 800ms | not measured |",
  ]) {
    assert.ok(body.includes(row), row);
  }
  assert.doesNotMatch(body, /\[object Object\]|\| role \||\| theme \|/);
  assert.match(body, /## Needs review \(4\)/);

  // 2. diff.mjs emitted some perf findings itself: those are kept, the rest derived, nothing twice
  const desktop = capture("dashboard", "desktop", "light", null, null);
  const mobile = capture("alerts", "mobile", "light", "empty", "admin");
  const emitted = [
    laneB("perf.lcp-budget", "dashboard", "lcp 2600ms is over the budget of 2500ms", desktop),
    laneB("perf.lcp-regressed", "alerts", "lcp regressed: 1000ms -> 1400ms (baseline x 1.25, +400ms)", mobile),
    laneB("perf.ttfb-budget", "dashboard", "ttfb 900ms exceeds the budget (wording drifts)", desktop),
  ];
  mk("r-perf-emitted", { ...fixture, findings: emitted });
  const e = reportIn(root, ["--run", "r-perf-emitted"]);
  assert.equal(e.status, EXIT.OK, e.stderr);
  const emittedReport = readJson(root, "gold/runs/r-perf-emitted/report.json");
  assert.deepEqual(emittedReport.perfFindings.map((f) => `${f.rule}:${f.page}`), ["perf.lcp-budget:dashboard", "perf.lcp-regressed:alerts", "perf.ttfb-budget:dashboard", "perf.cls-regressed:alerts"]);
  assert.equal(emittedReport.perfFindings[0].fingerprint, emitted[0].fingerprint, "the derived finding would have had the same fingerprint: not counted twice");
  assert.equal(emittedReport.perfFindings[2].message, "ttfb 900ms exceeds the budget (wording drifts)", "diff.mjs's own finding is kept even when its message differs");
  assert.deepEqual(emittedReport.findings.needsReview.map((i) => i.kind), ["perf", "perf", "perf", "perf"]);

  // 3. budgets come from settings.perf
  json(root, "gold/manifest.json", { version: 1, settings: { perf: { lcp: 3000, ttfb: 1000 } }, pages: PROJECT_MANIFEST.pages });
  mk("r-perf-budget", fixture);
  assert.equal(reportIn(root, ["--run", "r-perf-budget"]).status, EXIT.OK);
  assert.deepEqual(readJson(root, "gold/runs/r-perf-budget/report.json").perfFindings.map((f) => f.rule), ["perf.lcp-regressed", "perf.cls-regressed"]);
  assert.match(fs.readFileSync(path.join(root, "gold/runs/r-perf-budget/report.md"), "utf8"), /\| dashboard \| desktop \| default \| LCP \| 2450ms \| 2600ms \| 3000ms \| ok \|/);
});

await test("report: dedupes findings listed both at top level and under experiments; skipped checks listed with reason; --out; --format; nothing to report -> exit 2; run resolution", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, pages: PROJECT_MANIFEST.pages });
  const mk = (id, artifacts) => {
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status: "open" });
    for (const [name, data] of Object.entries(artifacts)) json(root, `gold/runs/${id}/${name}`, data);
  };
  const parity = F("exp.parity-failed");
  const parity2 = F("exp.parity-failed", "error", { id: "exp.parity-failed:zzzzzz", fingerprint: "zzz", message: "second flag" });
  mk("r-dedupe", {
    "check.json": checkArtifact([parity, parity2], {
      checks: [
        { id: "tests", status: "pass", summary: "ok", findings: [] },
        { id: "a11y", status: "skipped", summary: "skipped", reason: "a11y.mjs not installed under gold/scripts", findings: [] },
        { id: "bombadil", status: "skipped", summary: "skipped", reason: "bombadil.enabled is false", findings: [], skipped: [{ id: "install", reason: "bombadil binary not on PATH" }] },
      ],
      experiments: [{ flag: "new-nav", variant: "B", checks: [{ id: "a11y", status: "fail", summary: "s", findings: [parity] }], findings: [parity] }],
    }),
  });
  const r = reportIn(root, ["--run", "r-dedupe"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const report = readJson(root, "gold/runs/r-dedupe/report.json");
  assert.deepEqual(report.findings.deterministic.map((f) => f.id), [parity.id, parity2.id]);
  assert.equal(report.karat, 22, "two parity failures counted once each");
  assert.deepEqual(report.skipped, [{ id: "check/a11y", reason: "a11y.mjs not installed under gold/scripts" }, { id: "check/bombadil", reason: "bombadil.enabled is false" }, { id: "check/bombadil/install", reason: "bombadil binary not on PATH" }]);
  assert.match(fs.readFileSync(path.join(root, "gold/runs/r-dedupe/report.md"), "utf8"), /- check\/bombadil\/install: bombadil binary not on PATH/);
  assert.ok(report.notVerified.some((x) => x === "check/a11y: skipped — a11y.mjs not installed under gold/scripts"));
  const out = reportIn(root, ["--run", "r-dedupe", "--out", "gold/comment.md"]);
  assert.equal(out.status, EXIT.FAIL);
  assert.equal(fs.readFileSync(path.join(root, "gold/comment.md"), "utf8"), fs.readFileSync(path.join(root, "gold/runs/r-dedupe/report.md"), "utf8"));
  assert.match(out.stderr, /report copied to gold\/comment\.md/);

  mk("r-json", { "check.json": checkArtifact([]) });
  const asJson = reportIn(root, ["--run", "r-json", "--format", "json"]);
  assert.equal(asJson.status, EXIT.OK, asJson.stderr);
  assert.ok(fs.existsSync(path.join(root, "gold/runs/r-json/report.json")));
  assert.equal(fs.existsSync(path.join(root, "gold/runs/r-json/report.md")), false);
  mk("r-md", { "check.json": checkArtifact([]) });
  assert.equal(reportIn(root, ["--run", "r-md", "--format", "md"]).status, EXIT.OK);
  assert.ok(fs.existsSync(path.join(root, "gold/runs/r-md/report.md")));
  assert.equal(fs.existsSync(path.join(root, "gold/runs/r-md/report.json")), false);
  assert.deepEqual(
    fs
      .readdirSync(path.join(root, "gold/runs/r-md"))
      .filter((name) => name.startsWith("report."))
      .sort(),
    ["report.md"],
  );
  const bad = reportIn(root, ["--format", "nope"]);
  assert.equal(bad.status, EXIT.USAGE);
  assert.match(bad.stderr, /--format must be md, json or all/);
  const unknown = reportIn(root, ["--nope"]);
  assert.equal(unknown.status, EXIT.USAGE);
  assert.match(unknown.stderr, /error: unknown flag --nope/);

  mk("r-empty", {});
  const empty = reportIn(root, ["--run", "r-empty"]);
  assert.equal(empty.status, EXIT.USAGE, empty.stderr);
  assert.match(empty.stderr, /nothing to report: .*r-empty has no check\.json/);
  assert.equal(readJson(root, "gold/runs/r-empty/report.json").verdict, "error");

  // run resolution: env, then the newest open run
  mk("r-last", { "check.json": checkArtifact([]) });
  const byEnv = reportIn(root, ["--format", "json"], { GOLDBERRY_RUN_ID: "r-md" });
  assert.equal(byEnv.status, EXIT.OK, byEnv.stderr);
  assert.match(byEnv.stderr, /^run r-md -> /m);
  const newest = reportIn(root, ["--format", "json"]);
  assert.equal(newest.status, EXIT.OK, newest.stderr);
  assert.match(newest.stderr, /^run r-last -> gold\/runs\/r-last$/m);
  const noManifest = tmpDir();
  assert.equal(reportIn(noManifest, ["--run", "x"]).status, EXIT.USAGE);
});

await test("report: eye findings are review-only — a run with only eye findings exits 0, Karat 24, listed under Needs review (never an error)", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", { version: 1, pages: PROJECT_MANIFEST.pages });
  const mk = (id, artifacts) => {
    json(root, `gold/runs/${id}/pipeline.json`, { runId: id, status: "open" });
    for (const [name, data] of Object.entries(artifacts)) json(root, `gold/runs/${id}/${name}`, data);
  };
  const eyeHigh = { id: "eye.spacing:abc123", source: "eye", rule: "eye.spacing", severity: "error", page: "login", message: "cramped header", confidence: 0.82, fix: "add 8px" };
  const eyeLow = { id: "eye.contrast:def456", source: "eye", rule: "eye.contrast", severity: "error", page: "dashboard", message: "muted text looks faint", confidence: 0.55, fix: "use text-fg" };
  mk("r-eye", { "check.json": checkArtifact([]), "diff.json": { findings: [] }, "eye.json": { findings: [eyeHigh, eyeLow] } });
  const r = reportIn(root, ["--run", "r-eye"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const report = readJson(root, "gold/runs/r-eye/report.json");
  assert.equal(report.karat, 24, "eye never deducts");
  assert.equal(report.verdict, "PASS");
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.findings.deterministic, [], "an eye finding is never a deterministic finding");
  assert.deepEqual(report.findings.needsReview.map((i) => `${i.kind}:${i.id}:${i.confidence}`), ["eye:eye.spacing:abc123:0.82", "eye:eye.contrast:def456:0.55"]);
  assert.equal(report.sources.find((s) => s.id === "eye").status, "review");
  assert.match(r.stdout.trim(), /^report: r-eye karat=24 errors=0 warns=0 parked=0 eye=2$/);
  const md = fs.readFileSync(path.join(root, "gold/runs/r-eye/report.md"), "utf8");
  assert.match(md, /## Needs review \(2\)/);
  assert.match(md, /never count as an attempt and never deduct Karat/);
  assert.match(md, /- _eye_ `eye.spacing:abc123` — login — cramped header/);
  assert.doesNotMatch(md, /## Deterministic findings \([1-9]/);
  // an eye finding smuggled into check.json is just as harmless
  mk("r-smuggle", { "check.json": checkArtifact([{ ...eyeHigh, attempts: 3, status: "parked" }]) });
  const smuggled = reportIn(root, ["--run", "r-smuggle"]);
  assert.equal(smuggled.status, EXIT.OK, smuggled.stderr);
  assert.equal(readJson(root, "gold/runs/r-smuggle/report.json").karat, 24);
  const tracker = AttemptTracker.load(path.join(tmpDir(), "state.json"), 2);
  const quietFinish = quiet(() => {
    const run_ = openRun(tmpDir(), structuredClone(DEFAULT_SETTINGS), { runId: "eye-run" });
    const data = { findings: [{ ...eyeHigh, fingerprint: "f".repeat(40), isNew: true }, finding("slop.glow", "a.tsx:1", "glow")] };
    const code = finish(run_, { artifact: "check.json", data, tracker, sources: ["eye", "slop"] });
    return { code, karat: karat(data.findings) };
  });
  assert.deepEqual(quietFinish, { code: EXIT.FAIL, karat: 23 }, "only the slop finding vetoes and deducts");
  assert.equal(tracker.entry("f".repeat(40)), null, "an eye finding is never an attempt");
  assert.ok(tracker.entry(fingerprint("slop.glow", "a.tsx:1", "glow")));
});

// --- summary --------------------------------------------------------------------------------------

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exitCode = failed ? 1 : 0;

await test("fixer: changedLines gives + and - lines per file; the check stage scans them (skipped without --base), Karat caps fix.* errors at 4", () => {
  const root = makeProject({ files: { ...CLEAN_GOLD, "src/save.ts": read("fixer/negative.ts") } });
  write(root, "src/save.ts", read("fixer/positive.ts"));
  const lines = changedLines(root, "main", ["src/save.ts"]).get("src/save.ts");
  assert.equal(lines.removed.length > 0 && lines.added.length > 0, true);
  assert.ok(lines.added.some((l) => l.line === 3 && l.text === "// added a retry here"));
  const r = checkIn(root, ["--only", "fixer", "--base", "main"]);
  assert.equal(r.status, EXIT.FAIL, r.stderr);
  const check = checkJson(root, runIdOf(r));
  const fixer = check.checks.find((c) => c.id === "fixer");
  assert.equal(fixer.status, "fail");
  assert.match(fixer.summary, /1 changed file\(s\), \d+ added line\(s\) scanned, \d+ finding\(s\)/);
  assert.ok(check.findings.every((f) => f.source === "fix" && f.rule.startsWith("fix.") && f.file === "src/save.ts"));
  assert.ok(check.findings.some((f) => f.rule === "fix.symptom-pattern" && f.severity === "error"));
  assert.ok(check.findings.some((f) => f.rule === "fix.narrative-comment" && f.severity === "warn"));
  assert.ok(check.findings.some((f) => f.rule === "fix.defensive-fallback" && f.severity === "warn"));
  assert.deepEqual(check.sources, ["fix"]);
  const errors = check.findings.filter((f) => f.severity === "error").length;
  assert.ok(errors > 4, "more than four errors in the fixture");
  assert.equal(check.karat, 24 - 4, "fixer shortcuts: 1 each, capped at 4");
  assert.deepEqual(check.karatBreakdown, [{ item: "fixer shortcuts", count: errors, points: 4 }]);
  // an untracked, non-ignored file is a file the change set adds: every line is judged
  write(root, "src/New.ts", "export const x = y as any;\n");
  const untracked = checkJson(root, runIdOf(checkIn(root, ["--only", "fixer", "--base", "main"])));
  assert.ok(untracked.findings.some((f) => f.rule === "fix.symptom-pattern" && f.file === "src/New.ts" && f.line === 1), "an untracked new file is scanned line by line");
  // a catch emptied by deleting its handler line (the `catch` line itself is untouched)
  const emptied = makeProject({ files: { ...CLEAN_GOLD, "src/r.ts": 'export function r() {\n  try {\n    save();\n  } catch (e) {\n    report.error("save failed", e);\n  }\n}\n' } });
  write(emptied, "src/r.ts", "export function r() {\n  try {\n    save();\n  } catch (e) {\n  }\n}\n");
  const emptiedCheck = checkJson(emptied, runIdOf(checkIn(emptied, ["--only", "fixer", "--base", "main"])));
  assert.deepEqual(emptiedCheck.findings.map((f) => `${f.rule}:${f.file}:${f.line}`), ["fix.symptom-pattern:src/r.ts:4"]);
  // no --base: nothing to scan, and it says so
  const noBase = checkJson(root, runIdOf(checkIn(root, ["--only", "fixer"])));
  assert.match(noBase.checks[0].summary, /skipped — no --base/);
  assert.equal(noBase.exitCode, EXIT.OK);
  assert.deepEqual(karatBreakdown([{ rule: "fix.deep-nesting", severity: "warn", isNew: true }]).deductions.find((d) => d.item === "fixer shortcuts"), { item: "fixer shortcuts", count: 0, points: 0 });
});

await test("a11y.removed-signal: a dropped accessibility attribute is a warning (a diff heuristic) on the removed line; an equivalent replacement passes", () => {
  const lines = (file) => read(file).split("\n").map((text, i) => ({ line: i + 1, text }));
  const removed = removedSignals(lines("lint/removed-before.tsx"), lines("lint/removed-after.tsx"));
  assert.deepEqual(removed.map((f) => `${f.line}: ${f.message}`), ["4: aria-label removed with no replacement (was line 4)", "5: alt removed with no replacement (was line 5)"], "the finding sits on the removed line");
  assert.deepEqual(removedSignals(lines("lint/removed-before.tsx"), lines("lint/replaced-after.tsx")), []);
  // a line that moved or only changed value is not a removal
  assert.deepEqual(removedSignals([{ line: 2, text: '<button aria-label="Close" onClick={onClose}>×</button>' }], [{ line: 9, text: '<button aria-label="Dismiss" onClick={onClose}>×</button>' }]), []);
  // QA probes that were false alarms: equivalences, attributes matched only inside a tag, longhands, comments
  const removedLine = (text, added, file = "src/X.tsx") => removedSignals([{ line: 3, text }], added.map((text) => ({ line: 3, text })), file);
  assert.deepEqual(removedLine('      <button aria-label="Close" onClick={onClose}>×</button>', ['      <button onClick={onClose}>Close</button>']), [], "visible text replaces the label");
  assert.deepEqual(removedLine('  return <div role="button" tabIndex={0} onClick={open}>Open</div>;', ['  return <Button onClick={open}>Open</Button>;']), [], "a component with the role built in");
  assert.deepEqual(removedLine('  return <div role="dialog" aria-modal="true">{children}</div>;', ['  return <dialog open={open}>{children}</dialog>;']), [], "the native element for the role");
  assert.deepEqual(removedLine('export const Field = () => <input aria-describedby="email-error" />;', ['export const Field = () => <input aria-invalid="true" aria-errormessage="email-error" />;']), [], "aria-errormessage for aria-describedby");
  assert.deepEqual(removedLine("  outline-offset: 2px;", ["  outline: 2px solid blue;"], "src/styles.css"), [], "a longhand is not the outline");
  assert.deepEqual(removedLine("  const lang = useLocale();", ["  const locale = useLocale();"]), [], "a variable named lang is not the attribute");
  assert.deepEqual(removedLine("  const SELECTOR = '[tabindex]:not([tabindex=\"-1\"])';", ["  const SELECTOR = FOCUSABLE;"]), [], "a string that mentions tabindex");
  assert.deepEqual(removedLine("{/* <button aria-label=\"Close\">×</button> */}", []), [], "a deleted comment");
  assert.deepEqual(removedLine('<html lang="en">', ["<html>"], "src/index.html").map((f) => f.message), ["lang removed with no replacement (was line 3)"], "lang only, not dir");
  assert.deepEqual(removedLine('  <img src="/a.png" alt="Logo" />', ['  <img src="/a.png" />', "  {/* alt= added later */}"]).map((f) => f.message), ["alt removed with no replacement (was line 3)"], "a + comment naming the signal is not a replacement");
  const root = makeProject({ files: { ...CLEAN_GOLD, "src/Row.tsx": read("lint/removed-before.tsx") } });
  write(root, "src/Row.tsx", read("lint/removed-after.tsx"));
  const dropped = checkJson(root, runIdOf(checkIn(root, ["--only", "slop", "--base", "main"])));
  const signal = dropped.findings.filter((f) => f.rule === "a11y.removed-signal");
  assert.deepEqual(signal.map((f) => `${f.source}:${f.severity}:${f.file}:${f.line}`), ["a11y:warn:src/Row.tsx:4", "a11y:warn:src/Row.tsx:5"]);
  assert.match(signal[0].message, /aria-label removed with no replacement \(was line 4\) in src\/Row\.tsx/);
  // the dropped alt is also the error a11y.img-alt; the removed-signal warnings themselves never veto
  assert.deepEqual(dropped.findings.filter((f) => f.severity === "error").map((f) => f.rule), ["a11y.img-alt"]);
  assert.equal(failingAt(signal, "error"), false, "a warning never vetoes: the render-based diff.aria.name-loss stays the veto");
  assert.equal(karatBreakdown(signal).karat, 24, "a warning deducts nothing");
  assert.equal(checkIn(root, ["--only", "slop", "--base", "main", "--fail-on", "warn"]).status, EXIT.FAIL);
  write(root, "src/Row.tsx", read("lint/replaced-after.tsx"));
  const replaced = checkJson(root, runIdOf(checkIn(root, ["--only", "slop", "--base", "main"])));
  assert.ok(!replaced.findings.some((f) => f.rule === "a11y.removed-signal"), JSON.stringify(replaced.findings.map((f) => f.rule)));
  assert.equal(replaced.exitCode, EXIT.OK);
  // the `+` lines of every changed file pool together: a label dropped in one file is replaced by the same attribute in a file the change set adds
  const moved = (added) => {
    const split = makeProject({
      files: { ...CLEAN_GOLD, "src/Row.tsx": 'export function Row({ onClose }) {\n  return (\n    <button\n      aria-label="Close"\n      onClick={onClose}\n    >\n      ×\n    </button>\n  );\n}\n' },
    });
    write(split, "src/Row.tsx", 'export function Row({ onClose }) {\n  return (\n    <button\n      onClick={onClose}\n    >\n      ×\n    </button>\n  );\n}\n');
    for (const [rel, content] of Object.entries(added)) write(split, rel, content);
    return checkJson(split, runIdOf(checkIn(split, ["--only", "slop", "--base", "main"]))).findings.filter((f) => f.rule === "a11y.removed-signal").map((f) => `${f.file}:${f.line}`);
  };
  assert.deepEqual(moved({}), ["src/Row.tsx:4"], "no other file carries the label: the removal stands");
  assert.deepEqual(moved({ "src/CloseButton.tsx": 'export const CloseButton = ({ onClose }) => <button aria-label="Close" onClick={onClose}>×</button>;\n' }), [], "the equivalent in a file the change set adds replaces it");
});

await test("guard: diff.devex-config-touched names the developer surface that changed (config files, scripts, manifest-named files)", () => {
  const root = makeProject();
  json(root, "package.json", { scripts: { dev: "node server.js", test: "node t.js" } });
  write(root, "server.js", "1\n");
  write(root, "auth/admin.json", "{}\n");
  json(root, "gold/manifest.json", { ...PROJECT_MANIFEST, roles: [{ id: "admin", storageState: "auth/admin.json" }] });
  commit(root, "base");
  const touched = (files) => devexTouched(root, "HEAD", { app: { startCommand: "node server.js --port {port}" } }, [{ storageState: "auth/admin.json" }], files).map((f) => `${f.rule}:${f.severity}:${f.source}:${f.message}`);
  assert.deepEqual(touched(["src/App.tsx"]), []);
  assert.deepEqual(touched([".env.example", "src/App.tsx"]), ["diff.devex-config-touched:warn:diff:developer surface changed (.env.example): say in the MR description what a developer must do differently"]);
  assert.deepEqual(touched(["docker-compose.yml", "Procfile", "Makefile"]).length, 1);
  // package.json without a script change, or a lock file alone, is not developer surface
  assert.deepEqual(touched(["package.json", "package-lock.json"]), []);
  write(root, "package.json", JSON.stringify({ scripts: { dev: "node server.js --port {port}", test: "node t.js" } }));
  assert.deepEqual(touched(["package.json"]), ["diff.devex-config-touched:warn:diff:developer surface changed (package.json (scripts)): say in the MR description what a developer must do differently"]);
  assert.deepEqual(touched(["package-lock.json"]), ["diff.devex-config-touched:warn:diff:developer surface changed (package-lock.json (with a package.json script change)): say in the MR description what a developer must do differently"]);
  write(root, "package.json", JSON.stringify({ scripts: { dev: "node server.js", test: "node t.js" } }));
  assert.deepEqual(touched(["server.js", "auth/admin.json", "src/App.tsx"]), ["diff.devex-config-touched:warn:diff:developer surface changed (server.js (named in gold/manifest.json), auth/admin.json (named in gold/manifest.json)): say in the MR description what a developer must do differently"]);
  // through check.mjs: the guard check carries it and `diff` joins the sources
  write(root, ".env.example", "REQUIRED_KEY=\n");
  const r = checkIn(root, ["--only", "guard", "--base", "HEAD"]);
  const check = checkJson(root, runIdOf(r));
  assert.equal(r.status, EXIT.OK, "a warn never vetoes");
  assert.deepEqual(check.findings.map((f) => `${f.check ?? ""}${f.rule}:${f.source}`), ["diff.devex-config-touched:diff"]);
  assert.deepEqual(check.sources, ["guard", "diff"]);
});

await test("report: lists every rule that is off or lowered with its reason ('no reason given' for a bare string)", () => {
  const root = tmpDir();
  json(root, "gold/manifest.json", {
    version: 1,
    pages: PROJECT_MANIFEST.pages,
    settings: { slop: { rules: { "slop.glow": { severity: "off", reason: "brand glow is part of the illustration" }, "slop.marquee": "off", "slop.heading-skip": { severity: "warn", reason: "legacy pages" }, "slop.ai-palette": "error" } } },
  });
  json(root, "gold/runs/r-rules/pipeline.json", { runId: "r-rules", status: "open", createdAt: "2026-12-15T00:00:00.000Z" });
  json(root, "gold/runs/r-rules/check.json", checkArtifact([]));
  const r = reportIn(root, ["--run", "r-rules"]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  const report = readJson(root, "gold/runs/r-rules/report.json");
  assert.deepEqual(report.rulesOff, [
    { rule: "slop.glow", severity: "off", reason: "brand glow is part of the illustration", by: null, review: null },
    { rule: "slop.heading-skip", severity: "warn", reason: "legacy pages", by: null, review: null },
    { rule: "slop.marquee", severity: "off", reason: null, by: null, review: null },
  ]);
  const body = fs.readFileSync(path.join(root, "gold/runs/r-rules/report.md"), "utf8");
  assert.match(body, /## Rules off \(3\)/);
  assert.match(body, /- Rules off: slop\.glow — brand glow is part of the illustration/);
  assert.match(body, /- Rules off: slop\.marquee — no reason given/);
  assert.match(body, /- Rules off: slop\.heading-skip — legacy pages/);
  assert.ok(!body.includes("slop.ai-palette"), "a raised rule is not off");
});
