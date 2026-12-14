#!/usr/bin/env node
/**
 * Self-test of the diff stage (plain node + node:assert, no test framework):
 *
 *   node skills/goldberry-loop/tests/diff.mjs
 *
 * Unit checks of the pure modules (png.mjs, aria-diff.mjs, api-diff.mjs, perf.mjs,
 * experiments.mjs, serve.mjs) and integration runs of diff.mjs against the fixture
 * sites in fixtures/diff/{a,b,noise} through the real agent-browser driver (on PATH, or
 * GOLDBERRY_AGENT_BROWSER). Exit 0 = every check passed; anything else is a failure.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cropImage, decodePng, diffImages, encodePng } from "../scripts/png.mjs";
import { diffAriaSnapshots, diffLines } from "../scripts/aria-diff.mjs";
import { diffEndpoint, diffJson, normalize } from "../scripts/api-diff.mjs";
import { parsePerf, perfRules } from "../scripts/perf.mjs";
import { variantsFor, variantHeaders } from "../scripts/experiments.mjs";
import { DiffEnvError, joinUrl, startApp, waitUntilReady, withPort, withQuery } from "../scripts/serve.mjs";
import { prepareCandidate } from "../scripts/baseline.mjs";
import { runDiff } from "../scripts/diff.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..", "scripts");
const DIFF = path.join(SCRIPTS, "diff.mjs");
const FIXTURES = path.join(HERE, "fixtures", "diff");
const IGNORE = ["**.createdAt", "**.updatedAt", "**.requestId", "**.traceId"];
const EXIT_USAGE = 2;
const PAGES = [
  { id: "home", path: "/" },
  { id: "users", path: "/users.html" },
  { id: "settings", path: "/settings.html", frozen: true },
  { id: "about", path: "/about.html" },
  { id: "wide", path: "/wide.html" },
];
const ENDPOINTS = [
  { id: "get-users", method: "GET", path: "/api/users" },
  { id: "get-stats", method: "GET", path: "/api/stats" },
  { id: "get-experiment", method: "GET", path: "/api/experiment" },
  { id: "post-users", method: "POST", path: "/api/users" },
];
const EXPERIMENTS = [{ flag: "new-nav", variants: ["A", "B"], param: "gbxp", header: "X-Experiment" }];

let passed = 0;
const failed = [];
/** GOLDBERRY_TEST_FILTER=<substring> runs only the tests whose name contains it. */
const FILTER = process.env.GOLDBERRY_TEST_FILTER;
async function test(name, fn) {
  if (FILTER && !name.includes(FILTER)) return;
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed + failed.length} - ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`not ok ${passed + failed.length} - ${name}`);
    for (const line of String(error.stack ?? error).split("\n").slice(0, 14)) console.log(`    ${line}`);
  }
}

// --- helpers -------------------------------------------------------------------------------------

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "goldberry test",
  GIT_AUTHOR_EMAIL: "test@goldberry.dev",
  GIT_COMMITTER_NAME: "goldberry test",
  GIT_COMMITTER_EMAIL: "test@goldberry.dev",
};
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

function copyFixture(name, target) {
  fs.cpSync(path.join(FIXTURES, name), target, { recursive: true });
}

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

/** Manifest with the two ports of the test repo; `extra` replaces top-level arrays, `viewports` the capture viewports. */
function writeManifest(root, { candidate, baseline, extra = {}, viewports = VIEWPORTS }) {
  const manifest = {
    version: 1,
    settings: {
      app: {
        baseUrl: `http://localhost:${candidate}`,
        startCommand: "node server.js --port {port}",
        installCommand: "true",
        readyPath: "/",
        readyTimeoutMs: 20000,
        settleMs: 150,
      },
      ports: { candidate, baseline },
      capture: { viewports },
      attempts: { max: 2 },
    },
    pages: PAGES,
    endpoints: ENDPOINTS,
    experiments: EXPERIMENTS,
    ...extra,
  };
  fs.mkdirSync(path.join(root, "gold"), { recursive: true });
  fs.writeFileSync(path.join(root, "gold", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** A throwaway git repo with fixture a as the first commit and fixture b as the second. */
async function makeRepo(twoCommits = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-"));
  const candidate = await freePort();
  const baseline = await freePort();
  copyFixture("a", root);
  writeManifest(root, { candidate, baseline });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "site a");
  const shaA = git(root, "rev-parse", "HEAD");
  let shaB = null;
  if (twoCommits) {
    copyFixture("b", root);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "site b");
    shaB = git(root, "rev-parse", "HEAD");
  }
  return { root, candidate, baseline, shaA, shaB, manifest: JSON.parse(fs.readFileSync(path.join(root, "gold", "manifest.json"), "utf8")) };
}

/** `node gold/scripts/diff.mjs ...` in `root`; gold/state.json is removed first so attempts never leak between tests. */
function runCli(root, args, env = {}, { keepState = false } = {}) {
  if (!keepState) fs.rmSync(path.join(root, "gold", "state.json"), { force: true });
  const result = spawnSync(process.execPath, [DIFF, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const runDir = (root, runId) => path.join(root, "gold", "runs", runId);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const rules = (data) => new Set(data.findings.map((f) => f.rule));
const ruleIds = (data) => [...rules(data)].sort();
const has = (data, rule) => assert.ok(rules(data).has(rule), `expected ${rule} in ${ruleIds(data)}`);
const hasNot = (data, rule) => assert.ok(!rules(data).has(rule), `unexpected ${rule} in ${ruleIds(data)}`);
const pageOf = (data, id, viewport = "desktop") => data.pages.find((p) => p.id === id && p.viewport === viewport);

// --- unit: png.mjs -------------------------------------------------------------------------------

const solid = (width, height, [r, g, b] = [255, 255, 255]) => {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let p = 0; p < width * height; p++) {
    data[p * 4] = r;
    data[p * 4 + 1] = g;
    data[p * 4 + 2] = b;
  }
  return { width, height, data };
};
const paint = (image, x0, y0, w, h, [r, g, b]) => {
  for (let y = y0; y0 <= y && y < y0 + h; y++) for (let x = x0; x0 <= x && x < x0 + w; x++) image.data.set([r, g, b, 255], (y * image.width + x) * 4);
};

await test("png: encode/decode round trip keeps every RGBA byte", () => {
  const image = solid(64, 40);
  paint(image, 5, 5, 20, 20, [200, 10, 30]);
  const back = decodePng(encodePng(image));
  assert.deepEqual({ width: back.width, height: back.height }, { width: 64, height: 40 });
  assert.ok(Buffer.compare(back.data, image.data) === 0);
});

await test("png: identical images -> no regions, diffRatio 0", () => {
  const a = solid(100, 60);
  const d = diffImages(a, solid(100, 60), { threshold: 0.1, minRegionArea: 16 });
  assert.equal(d.sameDimensions, true);
  assert.equal(d.changedPixels, 0);
  assert.equal(d.diffRatio, 0);
  assert.deepEqual(d.regions, []);
});

await test("png: a 20x20 block change -> exactly one region that contains it", () => {
  const a = solid(100, 60);
  const b = solid(100, 60);
  paint(b, 30, 20, 20, 20, [0, 0, 255]);
  const d = diffImages(a, b, { threshold: 0.1, minRegionArea: 16 });
  assert.equal(d.changedPixels, 400);
  assert.equal(d.regions.length, 1);
  const r = d.regions[0];
  assert.equal(r.id, "r1");
  assert.ok(r.x <= 30 && r.y <= 20 && r.x + r.width >= 50 && r.y + r.height >= 40, JSON.stringify(r));
});

await test("png: a change below minRegionArea is ignored; separate changes are separate regions sorted by area", () => {
  const a = solid(100, 60);
  const tiny = solid(100, 60);
  paint(tiny, 10, 10, 2, 2, [0, 0, 0]);
  assert.deepEqual(diffImages(a, tiny, { threshold: 0.1, minRegionArea: 16 }).regions, []);
  const two = solid(100, 60);
  paint(two, 5, 5, 4, 4, [0, 0, 0]);
  paint(two, 60, 30, 12, 12, [0, 0, 0]);
  const regions = diffImages(a, two, { threshold: 0.1, minRegionArea: 16 }).regions;
  assert.deepEqual(regions.map((r) => r.id), ["r1", "r2"]);
  assert.ok(regions[0].area > regions[1].area);
});

await test("png: dimension mismatch -> no pixel diff, sameDimensions false; exclude hides a region", () => {
  const d = diffImages(solid(100, 60), solid(100, 61), { threshold: 0.1, minRegionArea: 16 });
  assert.equal(d.sameDimensions, false);
  assert.equal(d.diffRatio, 0);
  assert.deepEqual(d.regions, []);
  const a = solid(100, 60);
  const b = solid(100, 60);
  paint(b, 30, 20, 20, 20, [0, 0, 255]);
  assert.deepEqual(diffImages(a, b, { threshold: 0.1, minRegionArea: 16, exclude: [{ x: 0, y: 0, width: 100, height: 60 }] }).regions, []);
  const crop = decodePng(cropImage(b, { x: 25, y: 15, width: 30, height: 30 }));
  assert.deepEqual([crop.width, crop.height], [30, 30]);
});

await test("png: small perceptual differences stay below pixelThreshold 0.1", () => {
  const a = solid(50, 50, [120, 120, 120]);
  const near = solid(50, 50, [130, 130, 130]);
  assert.equal(diffImages(a, near, { threshold: 0.1, minRegionArea: 16 }).changedPixels, 0);
  assert.ok(diffImages(a, solid(50, 50, [160, 160, 160]), { threshold: 0.1, minRegionArea: 16 }).changedPixels > 0);
});

// --- unit: aria-diff.mjs -------------------------------------------------------------------------

await test("aria: a link that loses its accessible name is a name loss", () => {
  const baseline = '- navigation "Main"\n  - link "Home"\n  - link "About"\n- heading "Ship UI"';
  const candidate = '- navigation "Main"\n  - link "Home"\n  - link\n- heading "Ship UI"';
  const d = diffAriaSnapshots(baseline, candidate);
  assert.deepEqual(d.nameLosses.map((l) => l.trim()), ['- link "About"']);
  assert.deepEqual(d.added.map((l) => l.trim()), ["- link"]);
});

await test("aria: a rename is not a name loss; a pure text change is structure only", () => {
  const renamed = diffAriaSnapshots('- button "Save"', '- button "Cancel"');
  assert.deepEqual(renamed.nameLosses, []);
  assert.deepEqual(renamed.added, ['- button "Cancel"']);
  const text = diffAriaSnapshots('- paragraph\n  - StaticText "Hello"', '- paragraph\n  - StaticText "Goodbye"');
  assert.deepEqual(text.nameLosses, []);
  assert.deepEqual(text.removed, ['  - StaticText "Hello"']);
  const same = diffAriaSnapshots('- button "Save"\n- textbox "Name"', '- button "Save"\n- textbox "Name"');
  assert.deepEqual(same, { added: [], removed: [], nameLosses: [] });
});

await test("aria: image without alt, removed named button, driver node kinds and LCS order", () => {
  assert.deepEqual(diffAriaSnapshots('- image "Logo"', "- image").nameLosses.map((l) => l.trim()), ['- image "Logo"']);
  assert.deepEqual(diffAriaSnapshots('- button "Save"\n- textbox "Name"', '- textbox "Name"').nameLosses.map((l) => l.trim()), ['- button "Save"']);
  const kinds = diffAriaSnapshots('- LabelText\n  - StaticText "Name"\n- combobox [expanded=false]', '- LabelText\n  - StaticText "Name"\n- combobox [expanded=true]');
  assert.deepEqual(kinds.removed, ["- combobox [expanded=false]"]);
  assert.deepEqual(diffLines(["a", "b", "c"], ["a", "c"]), { added: [], removed: ["b"] });
});

// --- unit: api-diff.mjs --------------------------------------------------------------------------

const capture = (status, body) => ({ status, contentType: "application/json", body });

await test("api: field removed, type changed, value changed, field added", () => {
  const { changes, rules: fired } = diffEndpoint(capture(200, { id: 1, name: "Ada", tags: ["a", "b"], count: 3 }), capture(200, { id: 1, name: "Grace", tags: ["a"], count: "3", active: true }), IGNORE);
  assert.deepEqual(changes.map((c) => [c.kind, c.path]), [
    ["value-changed", "name"],
    ["removed", "tags.1"],
    ["type-changed", "count"],
    ["added", "active"],
  ]);
  assert.deepEqual(fired.map((r) => [r.rule, r.severity]), [
    ["diff.api.field-removed", "error"],
    ["diff.api.type-changed", "error"],
    ["diff.api.field-added", "info"],
    ["diff.api.value-changed", "info"],
  ]);
});

await test("api: status rules (5xx, 2xx -> 4xx, same-class change, pre-existing 5xx has no body diff)", () => {
  const five = diffEndpoint(capture(200, { ok: true }), capture(500, { error: "boom" }), IGNORE);
  assert.deepEqual(five.rules.map((r) => r.rule), ["diff.api.status-5xx"]);
  assert.deepEqual(five.changes.map((c) => c.kind), ["status-changed"]);
  assert.deepEqual(diffEndpoint(capture(200, {}), capture(404, {}), IGNORE).rules.map((r) => r.rule), ["diff.api.error-introduced"]);
  const sameClass = diffEndpoint(capture(200, { a: 1 }), capture(201, { a: 1 }), IGNORE);
  assert.deepEqual(sameClass.rules.map((r) => [r.rule, r.severity]), [["diff.api.status-changed", "info"]]);
  assert.deepEqual(diffEndpoint(capture(500, { e: 1 }), capture(500, { e: 1 }), IGNORE).changes, []);
  const unreachable = diffEndpoint(capture(200, {}), { status: null, contentType: null, body: null, error: "ECONNREFUSED" }, IGNORE);
  assert.deepEqual(unreachable.rules.map((r) => r.rule), ["diff.api.unreachable"]);
});

await test("api: ignore globs drop nested and top-level fields, arrays keep their order", () => {
  const body = { updatedAt: 1, createdAt: 2, users: [{ id: 1, updatedAt: 3, createdAt: 4, keep: true }], meta: { requestId: "x", traceId: "y", total: 2 } };
  assert.deepEqual(normalize(body, IGNORE), { users: [{ id: 1, keep: true }], meta: { total: 2 } });
  const reordered = diffJson(normalize({ users: [{ id: 1 }, { id: 2 }] }, IGNORE), normalize({ users: [{ id: 2 }, { id: 1 }] }, IGNORE));
  assert.deepEqual(reordered.map((c) => [c.kind, c.path]), [
    ["value-changed", "users.0.id"],
    ["value-changed", "users.1.id"],
  ]);
  const volatile = diffEndpoint(capture(200, { users: [{ id: 1, updatedAt: 1 }] }), capture(200, { users: [{ id: 1, updatedAt: 999 }] }), IGNORE);
  assert.deepEqual(volatile.changes, []);
});

// --- unit: perf.mjs, experiments.mjs -------------------------------------------------------------

await test("perf: budget and regression rules are warn-only; parsePerf rounds and nulls", () => {
  const perf = { lcp: 2500, cls: 0.1, ttfb: 800, fcp: 1800, regressionRatio: 1.25 };
  const fired = perfRules({ ttfb: 1000.04, fcp: 300, lcp: 900, cls: 0 }, { ttfb: 120.04, fcp: 300, lcp: 2600.04, cls: 0.2 }, perf);
  assert.deepEqual(fired.map((r) => r.rule), ["perf.lcp-budget", "perf.lcp-regressed", "perf.cls-budget", "perf.cls-regressed"]);
  assert.ok(fired.every((r) => r.severity === "warn"));
  // 110 ms -> 130 ms is x1.18, under the ratio; CLS +0.06 is over both the ratio and 0.05
  assert.deepEqual(perfRules({ ttfb: 110, fcp: 0, lcp: 0, cls: 0.02 }, { ttfb: 130, fcp: 0, lcp: 0, cls: 0.08 }, perf).map((r) => r.rule), ["perf.cls-regressed"]);
  assert.deepEqual(parsePerf({ ttfb: 12.3456, fcp: "x", lcp: 100, cls: 0 }), { ttfb: 12.3, fcp: null, lcp: 100, cls: 0 });
});

await test("experiments: A is the control; header and env of a variant", () => {
  const [variant] = variantsFor(EXPERIMENTS);
  assert.deepEqual(variant, { experiment: EXPERIMENTS[0], variant: "B", suffix: "@new-nav-B" });
  assert.deepEqual(variantHeaders(variant), { "X-Experiment": "new-nav:B" });
  assert.deepEqual(variantHeaders({ ...variant, experiment: { flag: "f", param: "p", variants: ["A", "C"] } }), {});
});

// --- unit: serve.mjs / baseline.mjs --------------------------------------------------------------

await test("serve: start, readiness and stop on a random port", async () => {
  const port = await freePort();
  const app = await startApp({ command: "node server.js --port {port}", port, cwd: path.join(FIXTURES, "a"), readyUrl: `http://localhost:${port}`, readyPath: "/", timeoutMs: 15000 });
  assert.ok(app.pid > 0);
  assert.equal(joinUrl("http://localhost:3000", "/x"), "http://localhost:3000/x");
  assert.equal(withQuery("http://localhost:3000/a?b=1", "c=2"), "http://localhost:3000/a?b=1&c=2");
  assert.equal(withPort("http://localhost:5173", 3100), "http://localhost:3100");
  await waitUntilReady(`http://localhost:${port}/`, 5000);
  await app.stop();
  assert.equal(await portOpen(port), false);
});

await test("serve: ready timeout and a missing app are DiffEnvError", async () => {
  const port = await freePort();
  const app = await startApp({ command: "node server.js --port {port}", port, cwd: path.join(FIXTURES, "a"), readyUrl: `http://localhost:${port}`, readyPath: "/", timeoutMs: 15000 });
  await assert.rejects(waitUntilReady(`http://localhost:${port}/never-ready`, 600), DiffEnvError);
  await app.stop();
  const dead = await freePort();
  const settings = { app: { baseUrl: `http://localhost:${dead}`, startCommand: null, readyPath: "/", readyTimeoutMs: 500 } };
  await assert.rejects(prepareCandidate({ root: FIXTURES, settings }), (error) => error instanceof DiffEnvError && /app\.startCommand/.test(error.message));
  const failing = await startApp({ command: "node server.js --port {port} && exit 1", port: await freePort(), cwd: path.join(FIXTURES, "a"), readyUrl: "http://localhost:1", readyPath: "/", timeoutMs: 500 }).catch((error) => error);
  assert.ok(failing instanceof DiffEnvError, String(failing));
});

// --- CLI: help, unknown flag, dry-run -------------------------------------------------------------

await test("cli: --help prints usage with examples and exits 0", () => {
  const r = runCli(process.cwd(), ["--help"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Usage:\s+node gold\/scripts\/diff\.mjs/);
  assert.ok((r.stdout.match(/node gold\/scripts\/diff\.mjs --/g) ?? []).length >= 3, r.stdout);
  assert.match(r.stdout, /--experiments/);
  assert.match(r.stdout, /Exit codes:/);
});

await test("cli: unknown flag -> exit 2 with usage and an example", () => {
  const r = runCli(process.cwd(), ["--bogus"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown flag --bogus/);
  assert.match(r.stderr, /Example: node gold\/scripts\/diff\.mjs/);
  assert.match(r.stderr, /Usage:/);
  assert.equal(runCli(process.cwd(), ["--only", "nope"]).code, 2);
});

await test("cli: --dry-run prints commands and capture plan, touches nothing, exits 0", async () => {
  const { root, shaB } = await makeRepo();
  git(root, "checkout", "-q", shaB);
  const before = fs.readdirSync(path.join(root, "gold"));
  const r = runCli(root, ["--dry-run", "--base", "main", "--experiments", "new-nav", "--noise-mask"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /git worktree add --detach .*gold\/worktrees main/);
  assert.match(r.stderr, /node server\.js --port \d+/);
  assert.match(r.stderr, /5 page\(s\) x 2 viewport\(s\) x 1 theme\(s\) x 1 role\(s\) = 10 page captures; 4 endpoint\(s\)/);
  assert.match(r.stderr, /new-nav:B: 10 page captures, 4 calls.*gbxp=new-nav:B.*X-Experiment.*"@new-nav-B"/);
  assert.match(r.stderr, /--noise-mask: the baseline pages are captured a second time/);
  assert.deepEqual(fs.readdirSync(path.join(root, "gold")), before);
  assert.equal(runCli(root, ["--dry-run", "--experiments", "nope"]).code, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

// --- integration (real agent-browser) -------------------------------------------------------------

const driver = spawnSync(process.env.GOLDBERRY_AGENT_BROWSER ?? "agent-browser", ["--version"], { encoding: "utf8" });
if (driver.status !== 0) {
  console.log(`not ok ${passed + failed.length} - agent-browser driver available (${driver.error?.message ?? driver.stderr?.trim()})`);
  console.log("    install it with: npm install -g agent-browser && agent-browser install");
  failed.push("agent-browser driver available");
} else {
  console.log(`# driver: ${driver.stdout.trim()}`);
  const repo = await makeRepo();
  const { root, shaA, shaB, candidate, baseline } = repo;
  const saved = path.join(root, "gold", "baselines", shaA);
  const run = (args, env) => runCli(root, args, env);
  const data = (runId) => readJson(path.join(runDir(root, runId), "diff.json"));

  await test("integration: same app vs itself (worktree) -> no regions, no failing findings, exit 0; --save-baseline writes the dir", () => {
    git(root, "checkout", "-q", shaA);
    const r = run(["--base", shaA, "--run-id", "r-same", "--save-baseline"]);
    assert.equal(r.code, 0, r.stderr);
    const d = data("r-same");
    assert.equal(d.pages.length, 10);
    for (const page of d.pages) {
      assert.equal(page.status, "unchanged", `${page.id}/${page.viewport}: ${page.status}`);
      assert.deepEqual(page.regions, []);
      assert.equal(page.pixelRatio, 0);
      assert.equal(page.overflow, false, `${page.id}/${page.viewport} overflows in the fixture itself`);
    }
    for (const f of d.findings) assert.notEqual(f.severity, "error", `${f.rule}: ${f.message}`);
    assert.deepEqual(ruleIds(d), ["diff.api.write-skipped"]);
    assert.match(r.stdout, /^diff: r-same pages=10 changed=0 broken=0 errors=0 warns=0 parked=0$/m);
    assert.equal(d.exitCode, 0);
    assert.equal(d.base, shaA);
    assert.equal(d.baseline.sha, shaA);
    assert.equal(d.baseline.url, `http://localhost:${baseline}`);
    assert.equal(d.baseline.savedTo, saved);
    for (const rel of ["pages", "api", "capture.json", "pages/home/desktop-light.png", "api/get-users.json"]) assert.ok(fs.existsSync(path.join(saved, rel)), rel);
    assert.ok(fs.existsSync(path.join(runDir(root, "r-same"), "baseline", "capture.json")));
  });

  await test("integration: artifacts, elements index and perf.json of every captured page (run r-same)", () => {
    const dir = runDir(root, "r-same");
    const capture = readJson(path.join(dir, "capture.json"));
    assert.equal(capture.pages.length, 10);
    const seenMetrics = new Set();
    for (const c of capture.pages) {
      assert.equal(c.status, "ok", `${c.page}: ${c.errors.join("; ")}`);
      for (const key of ["png", "annotated", "aria", "elements", "perf"]) assert.ok(c.files[key] && fs.existsSync(path.join(dir, c.files[key])), `${c.page}: ${key} missing`);
      assert.equal(path.posix.basename(c.files.png), `${c.viewport}-${c.theme}.png`);
      assert.equal(path.posix.basename(c.files.elements), `${c.viewport}-${c.theme}.elements.json`);
      const png = decodePng(fs.readFileSync(path.join(dir, c.files.png)));
      assert.equal(png.width, { desktop: 1440, mobile: 390 }[c.viewport]);
      assert.ok(png.height >= { desktop: 900, mobile: 844 }[c.viewport], `${c.page} ${c.viewport} is only ${png.height}px tall`);
      const elements = readJson(path.join(dir, c.files.elements));
      assert.ok(elements.length > 0, `${c.page} has no indexed elements`);
      for (const el of elements) {
        for (const key of ["index", "tag", "role", "name", "text", "selector", "bbox", "visible", "scrollWidth", "scrollHeight", "clientWidth", "clientHeight", "fontSize", "fontWeight", "color", "backgroundColor", "effectiveBackground", "broken"]) assert.ok(key in el, `${c.page}: element without ${key}`);
        assert.equal(el.visible, true);
        for (const key of ["x", "y", "width", "height"]) assert.ok(Number.isInteger(el.bbox[key]), `${key} not an integer`);
      }
      assert.deepEqual(elements.map((el) => el.index), elements.map((_, i) => i + 1));
      const perf = readJson(path.join(dir, c.files.perf));
      for (const key of ["ttfb", "fcp", "lcp"]) {
        assert.ok(Number.isFinite(perf[key]) && perf[key] >= 0, `${c.page}/${c.viewport}: ${key} is ${perf[key]}`);
        seenMetrics.add(key);
      }
      assert.ok(Number.isFinite(perf.cls) && perf.cls >= 0, `cls is ${perf.cls}`);
      seenMetrics.add("cls");
      const aria = fs.readFileSync(path.join(dir, c.files.aria), "utf8");
      assert.ok(aria.startsWith("- "), aria.slice(0, 80));
      assert.ok(!/ref=e\d+/.test(aria), "snapshot still carries refs");
    }
    assert.deepEqual([...seenMetrics].sort(), ["cls", "fcp", "lcp", "ttfb"]);
    const home = readJson(path.join(dir, "pages", "home", "desktop-light.elements.json"));
    const button = home.find((el) => el.selector === "#get-started");
    assert.ok(button, "the Get started button is not indexed");
    assert.equal(button.tag, "button");
    assert.equal(button.role, "button");
    assert.equal(button.name, "Get started");
    assert.deepEqual([button.bbox.width > 0, button.bbox.height > 0], [true, true]);
    assert.equal(button.color, "rgb(255, 255, 255)");
    assert.equal(button.backgroundColor, "rgb(11, 114, 231)");
    assert.equal(button.effectiveBackground, "rgb(11, 114, 231)");
    assert.equal(button.broken, false);
    assert.equal(button.visible, true);
    assert.ok(button.scrollWidth >= button.clientWidth && button.scrollHeight >= button.clientHeight);
    assert.equal(home.find((el) => el.tag === "h1").name, "Ship UI with confidence");
    const brand = home.find((el) => el.tag === "a");
    assert.equal(brand.name, "Acme");
    assert.equal(brand.selector, "body > nav:nth-child(1) > a:nth-child(1)");
    assert.equal(home.find((el) => el.tag === "h1").selector, "#hero-title");
    const users = readJson(path.join(dir, "pages", "users", "desktop-light.elements.json"));
    assert.equal(users.find((el) => el.tag === "input" && el.selector === "#name").name, "Name");
    assert.equal(users.find((el) => el.tag === "table").role, "table");
    const logo = readJson(path.join(dir, "pages", "about", "desktop-light.elements.json")).find((el) => el.tag === "img");
    assert.equal(logo.broken, false);
    assert.equal(logo.name, "Acme logo");
    const d = data("r-same");
    assert.equal(d.perf.length, 10);
    assert.deepEqual(Object.keys(d.perf[0]).sort(), ["baseline", "candidate", "page", "role", "state", "theme", "viewport"]);
  });

  await test("integration: a vs b (--baseline DIR reuse) -> expected rules, exit 1", () => {
    git(root, "checkout", "-q", shaB);
    const r = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-ab"]);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    const d = data("r-ab");
    assert.equal(d.exitCode, 1);
    assert.equal(d.baseline.dir, saved);
    assert.equal(d.candidate.url, `http://localhost:${candidate}`);
    assert.equal(d.pages.length, 10);
    assert.equal(d.endpoints.length, 4);
    for (const rule of ["diff.page.changed", "diff.aria.name-loss", "diff.api.field-removed", "diff.api.status-5xx", "diff.page.dimension-change", "diff.page.frozen-changed", "diff.page.horizontal-overflow", "diff.api.write-skipped"]) has(d, rule);
    hasNot(d, "diff.api.value-changed");
    hasNot(d, "diff.page.broken");
    const home = pageOf(d, "home");
    assert.equal(home.status, "changed");
    assert.ok(home.regions.length >= 2, "button move + nav link should give regions");
    const r1 = home.regions[0];
    assert.deepEqual(Object.keys(r1.crops).sort(), ["annotated", "baseline", "candidate"]);
    assert.equal(r1.elementsFile, "pages/home/desktop-light.elements.json");
    for (const crop of Object.values(r1.crops)) assert.ok(fs.existsSync(path.join(runDir(root, "r-ab"), crop)), crop);
    // the saved baseline lives outside the run dir, so its path is absolute
    assert.equal(r1.baselineElementsFile, path.join(saved, "pages", "home", "desktop-light.elements.json"));
    const homeElements = readJson(path.join(runDir(root, "r-ab"), r1.elementsFile));
    const touched = new Set(home.regions.flatMap((r) => [...r.elementIndexes, ...r.baselineElementIndexes]));
    const byIndex = (i) => homeElements.find((el) => el.index === i);
    assert.ok([...touched].some((i) => byIndex(i)?.selector === "#get-started"), "no region touches the moved button");
    assert.ok([...touched].some((i) => byIndex(i)?.tag === "a" && byIndex(i)?.name === null), "no region touches the unnamed link");
    assert.ok(home.regions.every((r) => [...r.elementIndexes, ...r.baselineElementIndexes].every(Number.isInteger)));
    assert.deepEqual(home.aria.nameLosses.map((l) => l.trim()), ['- link "About"']);
    assert.equal(pageOf(d, "home").frozen, false);
    const overflow = pageOf(d, "wide", "mobile");
    assert.equal(overflow.status, "dimension-change");
    assert.equal(overflow.overflow, true);
    assert.equal(overflow.dimensions.baseline.width, 390);
    assert.equal(overflow.dimensions.candidate.width, 656);
    const f = d.findings.find((x) => x.rule === "diff.page.horizontal-overflow" && x.page === "wide");
    assert.equal(f.severity, "error");
    assert.equal(f.isNew, true);
    // the plans fit the desktop viewport: no overflow, no size change (the nav link still differs on every page)
    const wideDesktop = pageOf(d, "wide", "desktop");
    assert.equal(wideDesktop.overflow, false);
    assert.notEqual(wideDesktop.status, "dimension-change");
    assert.ok(!d.findings.some((x) => x.rule === "diff.page.horizontal-overflow" && x.page === "wide" && x.viewport === "desktop"));
    assert.ok(d.findings.some((x) => x.rule === "diff.page.horizontal-overflow" && x.page === "wide" && x.viewport === "mobile"));
    const users = pageOf(d, "users");
    assert.equal(users.status, "dimension-change");
    assert.equal(users.dimensions.candidate.width, 1824); // 1800px banner inside the 24px main padding
    assert.equal(users.dimensions.baseline.width, 1440);
    assert.equal(pageOf(d, "settings").status, "changed");
    assert.equal(pageOf(d, "settings").frozen, true);
    const frozen = d.findings.filter((x) => x.rule === "diff.page.frozen-changed");
    assert.ok(frozen.length >= 1 && frozen.every((x) => x.page === "settings" && x.severity === "error"));
    const stats = d.endpoints.find((e) => e.id === "get-stats");
    assert.deepEqual(stats.status, { baseline: 200, candidate: 500 });
    assert.deepEqual(d.endpoints.find((e) => e.id === "get-experiment").changes, []);
    const removed = d.endpoints.find((e) => e.id === "get-users").changes.filter((c) => c.kind === "removed").map((c) => c.path);
    assert.deepEqual(removed, ["users.0.email", "users.1.email", "users.2.email"]);
    const post = d.endpoints.find((e) => e.id === "post-users");
    assert.equal(post.skipped, "non-GET request to a host outside safeHosts");
    assert.equal(post.status.candidate, null);
    const about = readJson(path.join(runDir(root, "r-ab"), "pages", "about", "desktop-light.elements.json")).find((el) => el.tag === "img");
    assert.equal(about.broken, true);
    assert.equal(about.name, "Acme logo");
    assert.match(r.stdout, /^diff: r-ab pages=10 changed=\d+ broken=0 errors=\d+ warns=\d+ parked=0$/m);
    assert.ok(d.checks.length > 0 && d.checks.every((row) => row.summary), "summary rows for the table");
  });

  await test("integration: --only api, --only pages, --pages home,users", () => {
    const api = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-only-api", "--only", "api"]);
    assert.equal(api.code, 1, api.stderr);
    const apiData = data("r-only-api");
    assert.deepEqual(apiData.pages, []);
    assert.equal(apiData.endpoints.length, 4);
    assert.deepEqual(fs.readdirSync(path.join(runDir(root, "r-only-api"), "pages")), []);
    assert.deepEqual(ruleIds(apiData), ["diff.api.field-removed", "diff.api.status-5xx", "diff.api.write-skipped"]);
    const pages = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-only-pages", "--only", "pages"]);
    assert.equal(pages.code, 1, pages.stderr);
    const pagesData = data("r-only-pages");
    assert.deepEqual(pagesData.endpoints, []);
    assert.deepEqual(fs.readdirSync(path.join(runDir(root, "r-only-pages"), "api")), []);
    assert.ok(pagesData.pages.every((p) => !p.id.includes("@")));
    hasNot(pagesData, "diff.api.field-removed");
    const some = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-pages", "--only", "pages", "--pages", "home,users"]);
    assert.equal(some.code, 1, some.stderr);
    const someData = data("r-pages");
    assert.deepEqual([...new Set(someData.pages.map((p) => p.id))], ["home", "users"]);
    assert.ok(!fs.existsSync(path.join(runDir(root, "r-pages"), "pages", "settings")));
    assert.equal(run(["--pages", "nope"]).code, 2);
    assert.equal(run(["--only", "nope"]).code, 2);
  });

  await test("integration: --experiments (variant pass, @suffix artifacts, delta vs control, parity rules), all, unknown flag", () => {
    const r = run(["--base", shaA, "--run-id", "r-exp", "--experiments", "new-nav", "--pages", "home,settings"]);
    assert.equal(r.code, 1, r.stderr);
    const dir = runDir(root, "r-exp");
    const d = data("r-exp");
    assert.equal(d.experiments.length, 1);
    const exp = d.experiments[0];
    assert.deepEqual([exp.flag, exp.variant], ["new-nav", "B"]);
    assert.deepEqual(Object.keys(exp).sort(), ["deltas", "endpoints", "findings", "flag", "pages", "variant"]);
    for (const rel of ["pages/home@new-nav-B/desktop-light.png", "pages/home@new-nav-B/desktop-light.annotated.png", "pages/home@new-nav-B/mobile-light.elements.json", "pages/settings@new-nav-B/desktop-light.aria.yml", "api/get-experiment@new-nav-B.json", "baseline/pages/home@new-nav-B/desktop-light.png", "baseline/api/get-users@new-nav-B.json", "capture@new-nav-B.json", "baseline/capture@new-nav-B.json"]) assert.ok(fs.existsSync(path.join(dir, rel)), rel);
    assert.ok(!fs.existsSync(path.join(dir, "pages/home@new-nav-B/desktop-light.perf.json")), "variants are not measured");
    assert.ok(!fs.existsSync(path.join(dir, "pages/wide@new-nav-B")), "--pages home,settings also narrows the variant pass");
    const echo = readJson(path.join(dir, "api", "get-experiment@new-nav-B.json"));
    assert.deepEqual(echo.body, { variant: "new-nav:B", header: "new-nav:B" });
    assert.deepEqual(readJson(path.join(dir, "api", "get-experiment.json")).body, { variant: null, header: null });
    const expRules = new Set(exp.findings.map((f) => f.rule));
    for (const rule of ["exp.delta", "diff.page.frozen-changed", "diff.aria.name-loss", "diff.api.field-removed"]) assert.ok(expRules.has(rule), `${rule} missing from the variant findings`);
    assert.ok(exp.findings.every((f) => (f.page ?? `@new-nav-B`).endsWith("@new-nav-B")), "variant findings carry the @suffix on page");
    const homeDelta = exp.deltas.find((x) => x.page === "home" && x.viewport === "desktop");
    assert.equal(homeDelta.status, "changed");
    assert.ok(homeDelta.regions.length >= 1 && homeDelta.pixelRatio > 0);
    for (const region of homeDelta.regions) {
      for (const crop of Object.values(region.crops)) assert.ok(fs.existsSync(path.join(dir, crop)), crop);
      assert.deepEqual(Object.keys(region.crops).sort(), ["control", "variant"]);
      assert.equal(region.elementsFile, "pages/home@new-nav-B/desktop-light.elements.json");
      assert.ok("annotated" in region === false || region.crops.annotated === undefined);
    }
    assert.ok(homeDelta.regions[0].crops.control.includes("crops/exp/new-nav/B/home/desktop-light/"));
    assert.equal(homeDelta.role, null);
    assert.equal(homeDelta.theme, "light");
    assert.ok(exp.deltas.every((x) => x.page === "home" || x.page === "settings"));
    assert.equal(pageOf(exp, "home").status, "changed");
    assert.ok(d.findings.some((f) => f.rule === "exp.delta"));
    assert.equal(data("r-exp").experiments[0].endpoints.length, 4);
    const all = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-exp-all", "--experiments", "all", "--only", "pages", "--pages", "wide"]);
    // the control pass still fails on the nav link b lost on every page; the variant part itself has no error
    assert.equal(all.code, 1, all.stderr);
    const allData = data("r-exp-all");
    assert.ok(allData.experiments[0].findings.every((f) => f.severity !== "error"));
    assert.deepEqual(allData.experiments.map((e) => [e.flag, e.variant, e.deltas.length]), [["new-nav", "B", 2]]);
    assert.ok(allData.experiments[0].deltas.every((x) => x.status === "unchanged" && x.regions.length === 0 && x.pixelRatio === 0));
    // the saved baseline has no capture of the variant: one info finding says so, nothing fails
    assert.equal(allData.experiments[0].findings.filter((f) => f.rule === "diff.no-baseline").length, 1);
    assert.ok(allData.experiments[0].pages.every((p) => p.status === "error" && p.error === "no baseline capture of this variant"));
    const unknown = run(["--baseline", `gold/baselines/${shaA}`, "--experiments", "nope"]);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /not in the manifest/);
  });

  await test("integration: the same name loss on several viewports is ONE finding that names them (runs r-ab, r-exp)", () => {
    const d = data("r-ab");
    const losses = d.findings.filter((f) => f.rule === "diff.aria.name-loss");
    // one finding per page (home, users, settings, about, wide: the nav link b lost everywhere), not one per viewport
    assert.deepEqual(losses.map((f) => f.page), ["home", "users", "settings", "about", "wide"]);
    for (const f of losses) {
      assert.deepEqual(f.viewports, ["desktop", "mobile"]);
      assert.equal(f.viewport, undefined);
      assert.equal(f.message, '1 element(s) lost their accessible name (desktop, mobile): - link "About"');
    }
    // every page entry still carries the loss of its own capture
    for (const p of d.pages) assert.deepEqual(p.aria.nameLosses.map((l) => l.trim()), ['- link "About"']);
    // counted once: only the first viewport's summary row carries it
    const rows = d.summary.filter((r) => r.kind === "page" && r.id.startsWith("home "));
    assert.deepEqual(rows.map((r) => r.id), ["home desktop-light", "home mobile-light"]);
    assert.deepEqual(rows.map((r) => r.counts.error), [1, 0]);
    // structure changes stay per viewport, and the variant pass dedupes the same way
    assert.ok(d.findings.filter((f) => f.rule === "diff.aria.structure-changed").every((f) => typeof f.viewport === "string"));
    const exp = data("r-exp").experiments[0];
    assert.deepEqual(
      exp.findings.filter((f) => f.rule === "diff.aria.name-loss").map((f) => [f.page, f.viewports]),
      [["home@new-nav-B", ["desktop", "mobile"]], ["settings@new-nav-B", ["desktop", "mobile"]]],
    );
  });

  await test("integration: run dir from GOLDBERRY_RUN_ID (env and in-process runDiff)", async () => {
    const r = run(["--baseline", `gold/baselines/${shaA}`, "--only", "api"], { GOLDBERRY_RUN_ID: "r-from-env" });
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stdout, /^diff: r-from-env /m);
    assert.ok(fs.existsSync(path.join(runDir(root, "r-from-env"), "diff.json")));
    fs.rmSync(path.join(root, "gold", "state.json"), { force: true });
    process.env.GOLDBERRY_RUN_ID = "r-inprocess";
    try {
      const { exitCode, result, error } = await runDiff({ root, baselineDir: saved, only: "api", experiments: "new-nav" });
      assert.equal(error, undefined);
      assert.equal(exitCode, 1);
      assert.equal(result.runId, "r-inprocess");
      assert.equal(result.experiments[0].variant, "B");
      assert.equal(result.error, undefined);
    } finally {
      delete process.env.GOLDBERRY_RUN_ID;
    }
    const d = data("r-inprocess");
    assert.equal(d.exitCode, 1);
    assert.ok(d.findings.some((f) => f.rule === "diff.api.field-removed"));
    assert.ok(d.experiments[0].findings.some((f) => f.rule === "diff.no-baseline"));
    assert.deepEqual(readJson(path.join(runDir(root, "r-inprocess"), "api", "get-experiment@new-nav-B.json")).body, { variant: "new-nav:B", header: "new-nav:B" });
    const broken = await runDiff({ root, baselineDir: path.join(root, "not-a-capture"), only: "api" });
    assert.equal(broken.exitCode, EXIT_USAGE);
    assert.equal(broken.error.name, "DiffEnvError");
    assert.match(broken.result.error, /must be a capture/);
  });

  await test("integration: parked after 3 failing runs (attempts.max 2), --reset-attempts clears", () => {
    // run 1 starts from a clean gold/state.json; runs 2 and 3 keep the attempts of the runs before
    const parked = [1, 2, 3].map((n) => runCli(root, ["--baseline", `gold/baselines/${shaA}`, "--run-id", `r-park-${n}`, "--only", "api"], {}, { keepState: n > 1 }));
    assert.deepEqual(parked.map((r) => r.code), [1, 1, 3], `exit codes ${parked.map((r) => r.code).join(", ")}`);
    const runs = parked;
    const third = data("r-park-3");
    assert.ok(third.parked.length > 0);
    assert.ok(third.parked.every((f) => f.status === "parked" && f.attempts === 3));
    assert.match(runs[2].stderr, /PARKED — \d+ finding\(s\) exceeded attempts\.max=2\. Stop\. Ask a human\. \(--reset-attempts to clear\)/);
    assert.match(runs[2].stdout, /parked=\d+/);
    assert.equal(third.exitCode, 3);
    const second = data("r-park-2");
    assert.equal(second.exitCode, 1);
    assert.ok(second.findings.filter((f) => f.severity === "error").every((f) => f.attempts === 2 && f.status === "open"));
    const reset = runCli(root, ["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-park-reset", "--only", "api", "--reset-attempts"], {}, { keepState: true });
    assert.equal(reset.code, 1);
    assert.ok(data("r-park-reset").findings.filter((f) => f.severity === "error").every((f) => f.attempts === 1));
  });

  await test("integration: driver missing (GOLDBERRY_AGENT_BROWSER=/nonexistent) -> exit 2 with the install hint", () => {
    const r = run(["--baseline", `gold/baselines/${shaA}`, "--run-id", "r-nodriver", "--only", "pages", "--pages", "about"], { GOLDBERRY_AGENT_BROWSER: "/nonexistent" });
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /environment error: .*agent-browser binary not found/s);
    assert.match(r.stderr, /npm install -g agent-browser && agent-browser install/);
    assert.match(r.stderr, /Example: node gold\/scripts\/diff\.mjs --base main/);
    const d = data("r-nodriver");
    assert.equal(d.exitCode, 2);
    assert.match(d.error, /agent-browser binary not found/);
    assert.equal(r.stdout, "");
  });

  await test("integration: after every run nothing listens on the ports and no worktree is left", async () => {
    assert.equal(await portOpen(candidate), false, `candidate port ${candidate} still busy`);
    assert.equal(await portOpen(baseline), false, `baseline port ${baseline} still busy`);
    assert.ok(!fs.existsSync(path.join(root, "gold", "worktrees")), "worktree dir left behind");
    assert.equal(git(root, "worktree", "list").trim().split("\n").length, 1, git(root, "worktree", "list"));
    fs.rmSync(root, { recursive: true, force: true });
  });

  await test("integration: a failing baseline start -> exit 2, no worktree, no process on either port", async () => {
    const other = await makeRepo(false);
    const r = other.root;
    fs.writeFileSync(path.join(r, "server.js"), 'process.exit(1);\n');
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "broken server");
    const broken = git(r, "rev-parse", "HEAD");
    copyFixture("a", r);
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "fixed server");
    const out = runCli(r, ["--base", broken, "--run-id", "r-broken"]);
    assert.equal(out.code, 2, out.stdout + out.stderr);
    assert.match(out.stderr, /environment error: start command exited early \(code 1\)/);
    assert.match(out.stderr, /Example: node gold\/scripts\/diff\.mjs --base main/);
    assert.ok(!fs.existsSync(path.join(r, "gold", "worktrees")), "worktree dir left behind");
    assert.equal(await portOpen(other.baseline), false);
    assert.equal(await portOpen(other.candidate), false);
    const d = readJson(path.join(runDir(r, "r-broken"), "diff.json"));
    assert.equal(d.exitCode, 2);
    assert.match(d.error, /start command exited early/);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: the annotated screenshot boxes an element below the first screen", async () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-tall-"));
    const c = await freePort();
    const b = await freePort();
    copyFixture("tall", r);
    writeManifest(r, {
      candidate: c,
      baseline: b,
      extra: { pages: [{ id: "guide", path: "/" }], endpoints: [] },
      viewports: [{ name: "mobile", width: 390, height: 844 }],
    });
    git(r, "init", "-q");
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "tall site");
    const sha = git(r, "rev-parse", "HEAD");
    const out = runCli(r, ["--base", sha, "--run-id", "r-tall", "--only", "pages"]);
    assert.equal(out.code, 0, out.stderr);
    const dir = runDir(r, "r-tall");
    const elements = readJson(path.join(dir, "pages", "guide", "mobile-light.elements.json"));
    const button = elements.find((el) => el.selector === "#deep-action");
    assert.ok(button && button.bbox.y >= 844, `the button should sit below the first screen (y=${button?.bbox.y})`);
    const annotated = decodePng(fs.readFileSync(path.join(dir, "pages", "guide", "mobile-light.annotated.png")));
    assert.ok(annotated.height > button.bbox.y + button.bbox.height, "the full-page screenshot is shorter than the page");
    // the overlay stroke/label colour (#ff3366) must appear around the button, i.e. below the first screen
    let pinkBelow = 0;
    for (let y = 844; y < annotated.height; y++) {
      for (let x = 0; x < annotated.width; x++) {
        const p = (y * annotated.width + x) * 4;
        if (annotated.data[p] === 255 && annotated.data[p + 1] === 51 && annotated.data[p + 2] === 102) pinkBelow++;
      }
    }
    assert.ok(pinkBelow > 100, `no overlay pixels below the first screen (${pinkBelow})`);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: --noise-mask (a live clock is noise: changed without the mask, unchanged with it)", async () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-noise-"));
    const c = await freePort();
    const b = await freePort();
    copyFixture("noise", r);
    writeManifest(r, { candidate: c, baseline: b, extra: { pages: [{ id: "status", path: "/" }], endpoints: [] } });
    git(r, "init", "-q");
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "noise site");
    const sha = git(r, "rev-parse", "HEAD");
    const plain = runCli(r, ["--base", sha, "--run-id", "r-noise-plain", "--only", "pages"]);
    const plainData = readJson(path.join(runDir(r, "r-noise-plain"), "diff.json"));
    const masked = runCli(r, ["--base", sha, "--run-id", "r-noise-mask", "--only", "pages", "--noise-mask"]);
    const maskedData = readJson(path.join(runDir(r, "r-noise-mask"), "diff.json"));
    for (const page of plainData.pages) assert.equal(page.status, "changed", "the clock should look like a change without the mask");
    assert.deepEqual(plainData.pages.map((p) => p.noiseRegions), [[], []]);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(masked.code, 0, masked.stderr);
    for (const page of maskedData.pages) {
      assert.equal(page.status, "unchanged", `${page.viewport}: ${page.status}`);
      assert.equal(page.noiseRegions.length, 1);
      assert.ok(page.noiseRegions[0].width >= 100, "the clock is wider than 100px");
    }
    assert.equal(maskedData.noiseMask, true);
    assert.ok(fs.existsSync(path.join(runDir(r, "r-noise-mask"), "baseline", "noise", "pages", "status", "desktop-light.png")));
    assert.equal(runCli(r, ["--baseline", "gold/baselines/x", "--noise-mask"]).code, 2);
    assert.equal(await portOpen(c), false);
    assert.equal(await portOpen(b), false);
    fs.rmSync(r, { recursive: true, force: true });
  });
}

console.log(`\n${passed} passed, ${failed.length} failed${failed.length ? `\nfailed: ${failed.join("; ")}` : ""}`);
process.exitCode = failed.length > 0 ? 1 : 0;
