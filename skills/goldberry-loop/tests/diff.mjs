#!/usr/bin/env node
/**
 * Self-test of the diff stage (plain node + node:assert, no test framework):
 *
 *   node skills/goldberry-loop/tests/diff.mjs
 *
 * Unit checks of the pure modules (png.mjs, aria-diff.mjs, api-diff.mjs, perf.mjs,
 * experiments.mjs, serve.mjs) and integration runs of diff.mjs against the fixture
 * sites in fixtures/diff/{a,b,noise} and fixtures/diff/clip/{a,b} (clipped content and
 * a layout shift that moves a control) and fixtures/diff/worst (the worst-case capture of
 * settings.diff.worstCase: a rigid layout and a flexible one) through the real agent-browser driver (on PATH,
 * or GOLDBERRY_AGENT_BROWSER). Exit 0 = every check passed; anything else is a failure.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cropImage, decodePng, diffImages, encodePng } from "../scripts/png.mjs";
import { diffAriaSnapshots, diffLines } from "../scripts/aria-diff.mjs";
import { diffEndpoint, diffJson, normalize } from "../scripts/api-diff.mjs";
import { movementOf, parsePerf, perfRules } from "../scripts/perf.mjs";
import { variantsFor, variantHeaders } from "../scripts/experiments.mjs";
import { DiffEnvError, joinUrl, startApp, waitUntilReady, withPort, withQuery } from "../scripts/serve.mjs";
import { prepareCandidate } from "../scripts/baseline.mjs";
import { captureViewports, runDiff } from "../scripts/diff.mjs";
import { launch } from "../scripts/ab.mjs";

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
/** fixtures/diff/clip: a wide table under a wrapper that scrolls (a) or hides (b) its overflow, and a banner that arrives late in b. */
const CLIP_PAGES = [
  { id: "table", path: "/table.html" },
  { id: "scrolled", path: "/scrolled.html" },
  { id: "shift", path: "/shift.html" },
];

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

/** Manifest with the two ports of the test repo; `extra` replaces top-level arrays, `viewports` the capture viewports, `app` and `capture` go under settings. */
function writeManifest(root, { candidate, baseline, extra = {}, viewports = VIEWPORTS, app = {}, capture = {}, diff }) {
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
        ...app,
      },
      ports: { candidate, baseline },
      capture: { viewports, ...capture },
      attempts: { max: 2 },
      ...(diff === undefined ? {} : { diff }),
    },
    pages: PAGES,
    endpoints: ENDPOINTS,
    experiments: EXPERIMENTS,
    ...extra,
  };
  fs.mkdirSync(path.join(root, "gold"), { recursive: true });
  fs.writeFileSync(path.join(root, "gold", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** A throwaway git repo: `pair[0]` as the first commit and `pair[1]` as the second (skipped with twoCommits false); the rest feeds writeManifest. */
async function makeRepo({ pair = ["a", "b"], twoCommits = true, ...manifestOptions } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-"));
  const candidate = await freePort();
  const baseline = await freePort();
  copyFixture(pair[0], root);
  writeManifest(root, { candidate, baseline, ...manifestOptions });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", `site ${pair[0]}`);
  const shaA = git(root, "rev-parse", "HEAD");
  let shaB = null;
  if (twoCommits) {
    copyFixture(pair[1], root);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", `site ${pair[1]}`);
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
const CLIP_VIEWPORTS = [{ name: "mobile", width: 390, height: 844 }];
/** fixtures/diff/worst: rigid.html (a 160 px sidebar, a fixed-width button and a nowrap table in an overflow-x: auto wrapper), flexible.html (everything wraps) and scrolled.html (a nowrap table in an overflow-x: auto wrapper, plus one element that hides its text). */
const WORST_PAGES = [
  { id: "rigid", path: "/rigid.html" },
  { id: "flexible", path: "/flexible.html" },
  { id: "scrolled", path: "/scrolled.html" },
];
/** A literal string as a regular expression (selectors carry `(`, `)` and `.`). */
const regexEscape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  assert.deepEqual(parsePerf({ ttfb: 12.3456, fcp: "x", lcp: 100, cls: 0 }), { ttfb: 12.3, fcp: null, lcp: 100, cls: 0, shifts: [] });
});

await test("perf: a shift that moved a control is perf.cls-interactive-moved (warn) only from 8 px in either axis or a value of 0.01; static shifts and shifts after input never are", () => {
  const perf = { lcp: 2500, cls: 0.1, ttfb: 800, fcp: 1800, regressionRatio: 1.25 };
  // a source moves `dx` right and `dy` down from (0, 100)
  const source = (tag, id, text, { interactive = true, dx = 0, dy = 96 } = {}) => ({ tag, id, text, interactive, from: { x: 0, y: 100, width: 100, height: 30 }, to: { x: dx, y: 100 + dy, width: 100, height: 30 } });
  const shift = (value, sources, { hadRecentInput = false } = {}) => ({ value, startTime: 650, hadRecentInput, interactive: sources.some((s) => s.interactive), sources });
  const candidate = (shifts, cls = 0.02) => ({ ttfb: 100, fcp: 100, lcp: 900, cls, shifts });
  const still = candidate([shift(0.02, [source("p", null, "Intro", { interactive: false })])]);
  assert.deepEqual(perfRules(still, still, perf), []);
  const rulesOf = (c) => perfRules(still, c, perf).map((r) => r.rule);
  // 2 px is load noise; 12 px is not; a small move with a value of 0.01 or more counts, and so does 9 px sideways
  assert.deepEqual(rulesOf(candidate([shift(0.004, [source("button", "cta", "Get started", { dy: 2 })])])), []);
  assert.deepEqual(rulesOf(candidate([shift(0.009, [source("button", "cta", "Get started", { dy: 3 })])])), []);
  assert.deepEqual(rulesOf(candidate([shift(0.01, [source("button", "cta", "Get started", { dy: 3 })])])), ["perf.cls-interactive-moved"]);
  assert.deepEqual(rulesOf(candidate([shift(0.004, [source("button", "cta", "Get started", { dx: 9, dy: 0 })])])), ["perf.cls-interactive-moved"]);
  assert.deepEqual(rulesOf(candidate([shift(0.5, [source("a", null, "Home", { dy: 40 })], { hadRecentInput: true })])), [], "after an input the movement is the user's");
  // both numbers, the control's selector, the page and the viewport travel in the message
  const twelve = candidate([shift(0.004, [source("button", "cta", "Get started", { dy: 12 })])]);
  assert.deepEqual(perfRules(still, twelve, perf, { page: "home", viewport: "mobile" }).at(-1), {
    rule: "perf.cls-interactive-moved",
    severity: "warn",
    metric: "cls",
    message: '1 layout shift after paint moved a control (cls 0.004; moved 0x12 px, shift value 0.004: button#cta "Get started") on home at mobile',
  });
  assert.equal(perfRules(still, twelve, perf).at(-1).message, '1 layout shift after paint moved a control (cls 0.004; moved 0x12 px, shift value 0.004: button#cta "Get started")');
  // a container that moved names the controls it holds, by the selector the page gave; the movement is the widest over the shift
  const link = { tag: "a", id: null, selector: "body > section:nth-child(2) > a:nth-child(3)", text: "Status" };
  const container = { ...source("section", null, "Endpoint health Status", { dx: 14, dy: 0 }), controls: [link] };
  const big = candidate(
    [shift(0.14, [source("button", "cta", "Get started"), source("p", null, "Below", { interactive: false }), container]), shift(0.5, [source("a", null, "Home", { dy: 40 })], { hadRecentInput: true })],
    0.17,
  );
  const rules = perfRules(still, big, perf, { page: "home", viewport: "mobile" });
  assert.deepEqual(rules.map((r) => r.rule), ["perf.cls-budget", "perf.cls-regressed", "perf.cls-interactive-moved"]);
  assert.equal(rules.at(-1).message, '1 layout shift after paint moved a control (cls 0.14; moved 14x96 px, shift value 0.14: button#cta "Get started", body > section:nth-child(2) > a:nth-child(3)) on home at mobile');
  assert.deepEqual(movementOf(shift(0.1, [source("div", "ad", "", { interactive: false, dy: 500 })])), { x: 0, y: 0 }, "a container that holds no control moves nothing that counts");
  // a capture from before the shifts were recorded has nothing to say
  assert.deepEqual(perfRules({ ttfb: 1, fcp: 1, lcp: 1, cls: 0.2 }, { ttfb: 1, fcp: 1, lcp: 1, cls: 0.3 }, perf).map((r) => r.rule), ["perf.cls-budget", "perf.cls-regressed"]);
  assert.deepEqual(
    parsePerf({ ttfb: 1, fcp: 1, lcp: 1, cls: 0.14, shifts: [{ value: "x", startTime: 650.04, hadRecentInput: true, interactive: 1, sources: [{ tag: "button" }] }] }).shifts,
    [{ value: null, startTime: 650, hadRecentInput: true, interactive: false, sources: [{ tag: "button", id: null, selector: null, text: null, interactive: false, controls: [], from: null, to: null }] }],
  );
  assert.deepEqual(
    parsePerf({ ttfb: 1, fcp: 1, lcp: 1, cls: 0.1, shifts: [{ value: 0.1, startTime: 5, interactive: true, sources: [{ tag: "main", interactive: true, controls: [{ tag: "a", id: "x", selector: "#x", text: "Alerts" }] }] }] }).shifts[0].sources[0].controls,
    [{ tag: "a", id: "x", selector: "#x", text: "Alerts" }],
  );
});

await test("diff: captureViewports adds both sides of every breakpoint with the nearest configured height, never a width twice", () => {
  const viewports = [
    { name: "desktop", width: 1440, height: 900 },
    { name: "tablet", width: 1024, height: 768 },
    { name: "mobile", width: 390, height: 844 },
  ];
  const run = (breakpoints) => captureViewports({ capture: { viewports, breakpoints } });
  assert.deepEqual(run([]), viewports);
  assert.deepEqual(run([640]), [...viewports, { name: "bp-639", width: 639, height: 844, breakpoint: 640 }, { name: "bp-640", width: 640, height: 844, breakpoint: 640 }]);
  // 390 is mobile and 1024 is tablet already; a breakpoint named twice is one; the heights come from the nearest width
  assert.deepEqual(run([1024, 390, 640, 640]).map((v) => [v.name, v.width, v.height]), [
    ["desktop", 1440, 900],
    ["tablet", 1024, 768],
    ["mobile", 390, 844],
    ["bp-389", 389, 844],
    ["bp-639", 639, 844],
    ["bp-640", 640, 844],
    ["bp-1023", 1023, 768],
  ]);
  assert.deepEqual(run([1440]).slice(3), [{ name: "bp-1439", width: 1439, height: 900, breakpoint: 1440 }]);
  assert.deepEqual(run([1]).slice(3), [{ name: "bp-1", width: 1, height: 844, breakpoint: 1 }]);
  assert.deepEqual(captureViewports({ capture: { viewports: [], breakpoints: [640] } }), []);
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

await test("serve: app.ready.text / app.ready.selector must show within readyTimeoutMs (DiffEnvError names what never showed); other selector forms are refused; without keys an answer is enough", async () => {
  const cwd = path.join(FIXTURES, "a");
  const start = async (ready, timeoutMs = 15000) => {
    const port = await freePort();
    const app = await startApp({ command: "node server.js --port {port}", port, cwd, readyUrl: `http://localhost:${port}`, readyPath: "/", timeoutMs, ready });
    return { app, port, url: `http://localhost:${port}/` };
  };
  // index.html of fixture a serves "Acme" and id="get-started"
  for (const ready of [{ text: "Ship UI with confidence" }, { selector: "#get-started" }, { selector: ".cta" }, { selector: "h1" }, { text: "Acme", selector: "#get-started" }, undefined, { text: null, selector: null }]) {
    const { app, port } = await start(ready);
    assert.ok(app.pid > 0, JSON.stringify(ready));
    await app.stop();
    assert.equal(await portOpen(port), false);
  }
  // the page never shows the key: a DiffEnvError naming it, the app stopped again
  for (const [ready, named] of [[{ text: "Dashboard" }, 'app.ready.text "Dashboard"'], [{ selector: "#never" }, 'app.ready.selector "#never"'], [{ text: "Acme", selector: "#never" }, 'app.ready.selector "#never"']]) {
    const port = await freePort();
    await assert.rejects(
      startApp({ command: "node server.js --port {port}", port, cwd, readyUrl: `http://localhost:${port}`, readyPath: "/", timeoutMs: 1500, ready }),
      (error) => error instanceof DiffEnvError && error.message.includes(`app answered at http://localhost:${port}/ but never showed ${named} within 1500ms`),
    );
    assert.equal(await portOpen(port), false, "the app is stopped again");
  }
  // a selector form that cannot be matched without a browser is refused before anything starts
  const unused = await freePort();
  await assert.rejects(
    startApp({ command: "node server.js --port {port}", port: unused, cwd, readyUrl: `http://localhost:${unused}`, readyPath: "/", timeoutMs: 1500, ready: { selector: "form[name=login]" } }),
    (error) => error instanceof DiffEnvError && /app\.ready\.selector "form\[name=login\]" is not one of the forms/.test(error.message),
  );
  assert.equal(await portOpen(unused), false, "nothing was started");
  await assert.rejects(waitUntilReady(`http://localhost:${unused}/`, 200, { selector: "form[name=login]" }), /is not one of the forms/);
  // an already-running app waits for the same keys
  const { app, url } = await start({ selector: "#get-started" });
  try {
    await waitUntilReady(url, 5000, { text: "Acme" });
    await waitUntilReady(url, 5000);
    await assert.rejects(
      waitUntilReady(url, 800, { text: "nope" }),
      (error) => error instanceof DiffEnvError && /^app at http:\/\/localhost:\d+\/ answered but never showed app\.ready\.text "nope" within 800ms: /.test(error.message),
    );
  } finally {
    await app.stop();
  }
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
  assert.match(r.stderr, /^load timeout: 60000 ms \(default\)$/m);
  assert.match(runCli(root, ["--dry-run", "--base", "main"], { GOLDBERRY_LOAD_TIMEOUT_MS: "75000" }).stderr, /^load timeout: 75000 ms \(GOLDBERRY_LOAD_TIMEOUT_MS\)$/m);
  assert.match(runCli(root, ["--dry-run", "--base", "main", "--load-timeout-ms", "90000"], { GOLDBERRY_LOAD_TIMEOUT_MS: "75000" }).stderr, /^load timeout: 90000 ms \(--load-timeout-ms\)$/m);
  assert.equal(runCli(root, ["--dry-run", "--load-timeout-ms", "fast"]).code, 2);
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
    // the elements that force the width are named (the selector of the elements index, their text, the rect past the edge); the stretched containers are not
    const plans = "body > main:nth-child(2) > div:nth-child(2) > ";
    assert.equal(
      f.message,
      `page is wider than the viewport (scrollWidth 656 > clientWidth 390): ${plans}div:nth-child(2) "Team $12 per seat.": right edge 440px, 50px past the 390px viewport; ${plans}div:nth-child(3) "Enterprise Talk to us.": right edge 656px, 266px past the 390px viewport`,
    );
    assert.equal(overflow.clipped, false);
    assert.deepEqual(overflow.offenders.map((o) => [o.tag, o.past, o.clipped, o.selector]), [
      ["div", 50, false, `${plans}div:nth-child(2)`],
      ["div", 266, false, `${plans}div:nth-child(3)`],
    ]);
    assert.match(
      d.findings.find((x) => x.rule === "diff.page.horizontal-overflow" && x.page === "users" && x.viewport === "desktop").message,
      /^page is wider than the viewport \(scrollWidth 1824 > clientWidth 1440\): body > main:nth-child\(2\) > div(:nth-child\(\d\))?: right edge 1824px, 384px past the 1440px viewport$/,
    );
    assert.ok(d.pages.every((p) => p.clipped === false) && !d.findings.some((x) => x.rule === "diff.page.clipped-content"), "nothing in a or b hides its overflow");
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

  await test("integration: app.ready from the manifest reaches both apps (baseline.mjs passes it): shown -> the diff runs; never shown -> exit 2 naming the text", async () => {
    const manifestFile = path.join(root, "gold", "manifest.json");
    const rewrite = (ready) => {
      const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      m.settings.app.ready = ready;
      m.settings.app.readyTimeoutMs = 3000;
      fs.writeFileSync(manifestFile, `${JSON.stringify(m, null, 2)}\n`);
    };
    try {
      git(root, "checkout", "-q", shaA);
      rewrite({ text: "Acme", selector: "#get-started" });
      const ok = runCli(root, ["--base", shaA, "--run-id", "r-ready", "--only", "pages", "--pages", "home"]);
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      assert.doesNotMatch(ok.stderr, /environment error/);
      assert.equal(readJson(path.join(runDir(root, "r-ready"), "diff.json")).pages.length, 2);
      // the baseline app is started first and never shows the text either: the diff stops there (exit 2)
      rewrite({ text: "Never shown by the app", selector: "#get-started" });
      const missing = runCli(root, ["--base", shaA, "--run-id", "r-ready-missing", "--only", "pages", "--pages", "home"]);
      assert.equal(missing.code, EXIT_USAGE, missing.stdout + missing.stderr);
      assert.match(missing.stderr, /environment error: app answered at http:\/\/localhost:\d+\/ but never showed app\.ready\.text "Never shown by the app" within 3000ms/);
      const broken = readJson(path.join(runDir(root, "r-ready-missing"), "diff.json"));
      assert.match(broken.error, /never showed app\.ready\.text "Never shown by the app"/);
      assert.equal(broken.pages.length, 0);
      assert.equal(broken.exitCode, EXIT_USAGE);
      assert.equal(await portOpen(candidate), false, "the app is stopped again");
      assert.equal(await portOpen(baseline), false);
      assert.ok(!fs.existsSync(path.join(root, "gold", "worktrees")), "worktree dir left behind");
    } finally {
      rewrite({ text: null, selector: null });
    }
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
    const other = await makeRepo({ twoCommits: false });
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

  // Regression (UEC run 2026-12-15): a deployed site could not be diffed (diff wanted app.startCommand and a git worktree),
  // a finished run's own capture could not become the baseline, and live data (a clock, counters) changed every page.
  await test("integration: remote mode — --url (or no app.startCommand) captures the running site only; --save-baseline records the first baseline, --baseline DIR compares, --from-run saves a finished run; page masks hide live regions", async () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-remote-"));
    const site = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-remote-site-"));
    copyFixture("noise", site);
    const port = await freePort();
    const server = spawn(process.execPath, [path.join(site, "server.js"), "--root", site, "--port", String(port)], { stdio: "ignore" });
    try {
      await waitUntilReady(`http://127.0.0.1:${port}/`, 10000);
      const url = `http://127.0.0.1:${port}`;
      const unused = await freePort();
      const pages = (mask) => [{ id: "status", path: "/", ...(mask ? { mask } : {}) }];
      // a start command that would fail: with --url it is never run
      writeManifest(r, { candidate: unused, baseline: await freePort(), app: { startCommand: "node -e process.exit(7)", installCommand: "false" }, extra: { pages: pages(["#clock"]), endpoints: [], experiments: [] } });
      const first = runCli(r, ["--url", url, "--base", "remote-1", "--run-id", "r-remote-1", "--save-baseline"]);
      assert.equal(first.code, 0, first.stderr);
      const d1 = readJson(path.join(runDir(r, "r-remote-1"), "diff.json"));
      assert.equal(d1.candidate.url, url);
      assert.deepEqual(d1.baseline, { remote: true, dir: null, savedTo: path.join(r, "gold", "baselines", "remote-1") });
      assert.ok(d1.findings.every((f) => f.rule === "diff.no-baseline"), ruleIds(d1).join(", "));
      assert.equal(fs.existsSync(path.join(r, "gold", "worktrees")), false, "remote mode never creates a worktree");
      const saved = path.join(r, "gold", "baselines", "remote-1");
      for (const rel of ["pages", "api", "capture.json", "pages/status/desktop-light.png"]) assert.ok(fs.existsSync(path.join(saved, rel)), rel);
      assert.equal(fs.existsSync(path.join(saved, "diff.json")), false, "only the capture is saved, not the run's artifacts");
      assert.ok(readJson(path.join(saved, "capture.json")).pages.every((p) => p.maskRegions.length === 1 && p.maskRegions[0].selector === "#clock"));

      const second = runCli(r, ["--url", url, "--baseline", "gold/baselines/remote-1", "--run-id", "r-remote-2"]);
      assert.equal(second.code, 0, second.stderr);
      const d2 = readJson(path.join(runDir(r, "r-remote-2"), "diff.json"));
      for (const page of d2.pages) {
        assert.equal(page.status, "unchanged", `${page.viewport}: ${page.status} (the clock is masked)`);
        assert.ok(page.maskRegions.length >= 1 && page.maskRegions.every((m) => m.width > 0), JSON.stringify(page.maskRegions));
      }
      assert.match(second.stdout, /^diff: r-remote-2 pages=2 changed=0 broken=0 errors=0 warns=0 parked=0$/m);

      // without the mask the clock is a change on every page
      writeManifest(r, { candidate: unused, baseline: await freePort(), app: { startCommand: null, baseUrl: url }, extra: { pages: pages(null), endpoints: [], experiments: [] } });
      const unmasked = runCli(r, ["--baseline", "gold/baselines/remote-1", "--run-id", "r-remote-3"]);
      assert.equal(unmasked.code, 0, unmasked.stderr);
      assert.ok(readJson(path.join(runDir(r, "r-remote-3"), "diff.json")).pages.every((p) => p.status === "changed"), "app.startCommand null: the site at app.baseUrl is the remote candidate");
      // no baseline and nothing to save: an environment error that says what to pass
      const none = runCli(r, ["--run-id", "r-remote-4"]);
      assert.equal(none.code, 2, none.stderr);
      assert.match(none.stderr, /remote mode .*pass --baseline DIR .* or --save-baseline/);
      assert.equal(fs.existsSync(path.join(r, "gold", "worktrees")), false);

      // a finished run's capture becomes a baseline without capturing anything
      const fromRun = runCli(r, ["--from-run", "r-remote-2", "--save-baseline", "--base", "remote-2"]);
      assert.equal(fromRun.code, 0, fromRun.stderr);
      assert.match(fromRun.stderr, /baseline saved: .*gold\/baselines\/remote-2/);
      assert.ok(fs.existsSync(path.join(r, "gold", "baselines", "remote-2", "pages", "status", "mobile-light.png")));
      assert.deepEqual(readJson(path.join(r, "gold", "baselines", "remote-2", "capture.json")).pages.length, 2);
      assert.equal(runCli(r, ["--from-run", "r-remote-2"]).code, 2, "--from-run needs --save-baseline");
      assert.equal(runCli(r, ["--from-run", "nope", "--save-baseline"]).code, 2, "an unknown run is a usage error");

      // a mask entry must be a selector or a { x, y, width, height } region
      writeManifest(r, { candidate: unused, baseline: unused, app: { startCommand: null, baseUrl: url }, extra: { pages: pages([{ x: 1 }]), endpoints: [], experiments: [] } });
      const bad = runCli(r, ["--dry-run"]);
      assert.equal(bad.code, 2);
      assert.match(bad.stderr, /pages\[0\]\.mask\[0\] must be a CSS selector or \{ x, y, width, height \}/);
    } finally {
      server.kill();
      fs.rmSync(r, { recursive: true, force: true });
      fs.rmSync(site, { recursive: true, force: true });
    }
  });

  // Regression (UEC run 2026-12-15): diff captured every page signed out and as every role, whatever page.roles said,
  // and diffed the login page it was redirected to as if it were the page.
  await test("integration: roles — a page with roles is captured only as its roles; --roles picks the visitors; a redirect to the login page is an env error (exit 2), not a diff", async () => {
    // a separate process: runCli blocks this one (spawnSync), so a server in it could not answer
    const site = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-roles-site-"));
    fs.writeFileSync(
      path.join(site, "server.mjs"),
      `import http from "node:http";
const page = (title) => \`<!doctype html><html lang="en"><head><title>\${title}</title></head><body><main><h1>\${title}</h1></main></body></html>\`;
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const signedIn = /(?:^|;\\s*)auth=ok/.test(req.headers.cookie ?? "");
  if (pathname === "/session") return res.writeHead(200, { "content-type": "text/html", "set-cookie": "auth=ok; path=/" }).end(page("Session"));
  if (pathname === "/private" && !signedIn) return res.writeHead(302, { location: "/login?next=%2Fprivate" }).end();
  const title = { "/": "Home", "/private": "Private", "/login": "Sign in" }[pathname];
  if (!title) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/html" }).end(page(title));
});
server.listen(Number(process.argv[2]), "127.0.0.1");
`,
    );
    const sitePort = await freePort();
    const server = spawn(process.execPath, [path.join(site, "server.mjs"), String(sitePort)], { stdio: "ignore" });
    const url = `http://127.0.0.1:${sitePort}`;
    await waitUntilReady(`${url}/`, 10000);
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-diff-roles-"));
    try {
      fs.mkdirSync(path.join(r, "gold", "auth"), { recursive: true });
      const ab = await launch({ session: `goldberry-diff-roles-${process.pid}`, cwd: r });
      try {
        await ab.open(`${url}/session`);
        await ab.cookies.save(path.join(r, "gold", "auth", "admin.json"));
      } finally {
        await ab.close();
      }
      const port = await freePort();
      writeManifest(r, {
        candidate: port,
        baseline: port,
        viewports: [{ name: "desktop", width: 800, height: 600 }],
        app: { startCommand: null, baseUrl: url },
        extra: {
          roles: [{ id: "admin", storageState: "gold/auth/admin.json" }, { id: "viewer", storageState: "gold/auth/viewer.json" }],
          pages: [{ id: "home", path: "/" }, { id: "private", path: "/private", roles: ["admin"] }, { id: "open-private", path: "/private" }],
          endpoints: [],
          experiments: [],
        },
      });
      const out = runCli(r, ["--base", "roles", "--run-id", "r-roles", "--save-baseline"]);
      assert.ok(fs.existsSync(path.join(runDir(r, "r-roles"), "capture.json")), out.stderr);
      const d = readJson(path.join(runDir(r, "r-roles"), "diff.json"));
      const captured = readJson(path.join(runDir(r, "r-roles"), "capture.json")).pages.map((p) => `${p.page}|${p.role ?? "anonymous"}|${p.status}`);
      assert.deepEqual(captured.sort(), ["home|admin|ok", "home|anonymous|ok", "open-private|admin|ok", "open-private|anonymous|login-redirect", "private|admin|ok"].sort());
      assert.deepEqual(d.envErrors.map((e) => `${e.page}|${e.visitor}|${e.kind}`), ["open-private|anonymous|login-redirect"]);
      assert.match(d.envErrors[0].message, /redirected to login \(http:\/\/127\.0\.0\.1:\d+\/login\?next=%2Fprivate\)/);
      assert.ok(!d.findings.some((f) => f.page === "open-private" && f.role === null && f.rule !== "diff.no-baseline"), "a redirected capture is not diffed");
      assert.equal(out.code, 2, "a page that could not be captured makes the diff incomplete: exit 2");
      assert.match(out.stderr, /role "viewer" has no storageState file/);

      // --roles admin: anonymous is not captured at all
      const admin = runCli(r, ["--baseline", "gold/baselines/roles", "--run-id", "r-roles-admin", "--roles", "admin"]);
      assert.equal(admin.code, 0, admin.stderr);
      const adminPages = readJson(path.join(runDir(r, "r-roles-admin"), "capture.json")).pages;
      assert.deepEqual([...new Set(adminPages.map((p) => p.role))], ["admin"]);
      assert.ok(readJson(path.join(runDir(r, "r-roles-admin"), "diff.json")).pages.every((p) => p.status === "unchanged"));
      const bad = runCli(r, ["--baseline", "gold/baselines/roles", "--roles", "root"]);
      assert.equal(bad.code, 2);
      assert.match(bad.stderr, /--roles: unknown role "root" \(known: anonymous, admin, viewer\)/);
      // a page whose role has no state file: not captured, an env error (never a signed-out capture)
      const viewer = runCli(r, ["--baseline", "gold/baselines/roles", "--run-id", "r-roles-viewer", "--roles", "viewer"]);
      assert.equal(viewer.code, 2);
      const vd = readJson(path.join(runDir(r, "r-roles-viewer"), "diff.json"));
      assert.deepEqual(vd.pages, []);
      assert.deepEqual(vd.envErrors.map((e) => `${e.page}|${e.visitor}|${e.kind}`), ["home|viewer|no-auth-state", "open-private|viewer|no-auth-state"]);
      const dry = runCli(r, ["--dry-run", "--baseline", "gold/baselines/roles"]);
      assert.match(dry.stdout + dry.stderr, /private: admin/);
    } finally {
      server.kill();
      fs.rmSync(r, { recursive: true, force: true });
      fs.rmSync(site, { recursive: true, force: true });
    }
  });

  await test("integration: diff.page.clipped-content (error when new, warn when the baseline had it) for a table under overflow-x: hidden, none under overflow-x: auto; perf.cls-interactive-moved when a late banner moves a button", async () => {
    const clip = await makeRepo({ pair: ["clip/a", "clip/b"], extra: { pages: CLIP_PAGES, endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS });
    const r = clip.root;
    const out = runCli(r, ["--base", clip.shaA, "--run-id", "r-clip", "--only", "pages"]);
    assert.equal(out.code, 1, out.stdout + out.stderr);
    const dir = runDir(r, "r-clip");
    const d = readJson(path.join(dir, "diff.json"));
    assert.match(out.stdout, /^diff: r-clip pages=3 changed=\d+ broken=0 errors=1 warns=\d+ parked=0$/m);
    hasNot(d, "diff.page.horizontal-overflow");
    hasNot(d, "diff.page.broken");
    const clipped = d.findings.filter((x) => x.rule === "diff.page.clipped-content");
    assert.deepEqual(clipped.map((x) => [x.page, x.severity, x.isNew, x.viewport]), [["table", "error", true, "mobile"]]);
    const wrap = "body > main:nth-child(2) > div:nth-child(2)";
    const literal = regexEscape(wrap);
    assert.match(
      clipped[0].message,
      new RegExp(
        `^content is cut off at the viewport edge and cannot be scrolled to: ${literal} > table "Name Amount Status Updated Ada Lovelace 1,284\\.00 paid 2026-12-01 Grace Hopper…": right edge 736px, 346px past the 390px viewport, hidden by ${literal} \\(overflow-x: hidden\\)$`,
      ),
    );
    assert.equal(clipped[0].fix, `Let the wide element shrink or wrap, or give it its own scroll container (a wrapper with overflow-x: auto); take overflow-x: hidden off ${wrap} so nothing is cut off.`);
    const table = pageOf(d, "table", "mobile");
    assert.deepEqual([table.overflow, table.clipped], [false, true], "the document does not scroll, yet content is past the edge");
    assert.equal(table.offenders.length, 1, "the table is the element that forces the width; its rows and cells are not named");
    assert.deepEqual([table.offenders[0].tag, table.offenders[0].past, table.offenders[0].clipped, table.offenders[0].clipper.tag, table.offenders[0].clipper.overflowX], ["table", 346, true, "div", "hidden"]);
    // the baseline capture holds the same measure, so isNew works
    const base = readJson(path.join(dir, "baseline", "capture.json")).pages.find((p) => p.page === "table");
    assert.deepEqual([base.clipped, base.offenders.length, base.offenders[0].clipped, base.offenders[0].clipper.overflowX], [false, 1, false, "auto"]);
    assert.equal(readJson(path.join(dir, "capture.json")).pages.find((p) => p.page === "table").clipped, true);
    // the same table inside overflow-x: auto is no finding on either side
    const scrolled = pageOf(d, "scrolled", "mobile");
    assert.deepEqual([scrolled.overflow, scrolled.clipped, scrolled.offenders[0].clipped, scrolled.status], [false, false, false, "unchanged"]);
    assert.ok(d.findings.every((x) => x.page !== "scrolled"));
    // a control that moved after paint: one warn, the button is named, every shift keeps its sources
    const moved = d.findings.find((x) => x.rule === "perf.cls-interactive-moved");
    assert.deepEqual([moved.page, moved.severity], ["shift", "warn"]);
    // 96 px down (value 0.0076, under 0.01): the distance alone makes it a finding
    assert.match(moved.message, /^1 layout shift after paint moved a control \(cls 0\.\d+; moved 0x9[56](\.\d)? px, shift value 0\.\d+: #cta\) on shift at mobile$/);
    const candidatePerf = readJson(path.join(dir, "pages", "shift", "mobile-light.perf.json"));
    const baselinePerf = readJson(path.join(dir, "baseline", "pages", "shift", "mobile-light.perf.json"));
    assert.ok(baselinePerf.shifts.every((s) => s.interactive === false), "the static page moves no control");
    const interactive = candidatePerf.shifts.filter((s) => s.interactive);
    assert.equal(interactive.length, 1, JSON.stringify(candidatePerf.shifts));
    assert.equal(interactive[0].hadRecentInput, false);
    const button = interactive[0].sources.find((s) => s.tag === "button");
    assert.deepEqual([button.id, button.interactive, button.text], ["cta", true, "Get started"]);
    assert.ok(button.from.y < button.to.y, `the button moved down: ${JSON.stringify([button.from, button.to])}`);
    assert.equal(d.perf.find((p) => p.page === "shift").candidate.shifts.length, candidatePerf.shifts.length);
    assert.equal(pageOf(d, "shift", "mobile").status, "unchanged", "the banner is in both screenshots");
    // the same build on both sides: the clipping is pre-existing -> a warning that is not new, nothing fails
    const same = runCli(r, ["--base", clip.shaB, "--run-id", "r-clip-same", "--only", "pages", "--pages", "table"]);
    assert.equal(same.code, 0, same.stdout + same.stderr);
    const pre = readJson(path.join(runDir(r, "r-clip-same"), "diff.json")).findings.find((x) => x.rule === "diff.page.clipped-content");
    assert.deepEqual([pre.severity, pre.isNew, pre.attempts], ["warn", false, 0]);
    assert.equal(await portOpen(clip.candidate), false);
    assert.equal(await portOpen(clip.baseline), false);
    assert.ok(!fs.existsSync(path.join(r, "gold", "worktrees")), "worktree dir left behind");
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.diff.worstCase on: a fixed sidebar and a fixed-width button report diff.page.worst-overflow and diff.page.worst-clipped at 390 px (warn, exit 0), with a worst.png screenshot", async () => {
    const worst = await makeRepo({ pair: ["worst"], twoCommits: false, extra: { pages: [WORST_PAGES[0], WORST_PAGES[1]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: true } });
    const r = worst.root;
    const out = runCli(r, ["--base", worst.shaA, "--run-id", "r-worst", "--only", "pages"]);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /^diff: r-worst pages=2 changed=0 broken=0 errors=0 warns=2 parked=0$/m);
    const dir = runDir(r, "r-worst");
    const d = readJson(path.join(dir, "diff.json"));
        const ruleCount = (rule) => d.findings.filter((x) => x.rule === rule);
    const overflow = ruleCount("diff.page.worst-overflow");
    const clipped = ruleCount("diff.page.worst-clipped");
    assert.deepEqual(overflow.map((x) => [x.page, x.viewport, x.severity, x.isNew]), [["rigid", "mobile", "warn", true]]);
    assert.deepEqual(clipped.map((x) => [x.page, x.viewport, x.severity, x.isNew]), [["rigid", "mobile", "warn", true]]);
    assert.match(overflow[0].message, /^page is \d+px wider than the viewport with long text and 12-row lists \(scrollWidth \d+ > clientWidth 390\): #save "Export invoices( Export invoices)*": right edge \d+px, \d+px past the 390px viewport$/);
    assert.match(clipped[0].message, /^#clipme "Invoices Invoices Invoices Invoices": its text is cut off by its own box \(overflow-x: hidden; scrollWidth \d+ > clientWidth 120; \d[\d,]* px outside the box\)$/);
    assert.ok(d.findings.every((x) => x.fix.length > 0), "every worst-case finding says how to fix it");
    const page = pageOf(d, "rigid", "mobile");
    assert.deepEqual([page.status, page.overflow, page.clipped], ["unchanged", false, false], "the capture itself is not judged by the injected page");
    assert.equal(page.worst.clipped.length, 1);
    // the furthest text is a nowrap cell inside the overflow-x: auto wrapper; the wrapper takes it, so the button is what makes the page scroll
    assert.deepEqual([page.worst.widest.selector, page.worst.widest.tag], ["#save", "button"]);
    assert.ok(page.worst.widest.past >= 60, `the button runs past the viewport: ${page.worst.widest.past}px`);
    assert.equal(page.worst.overflowPx, page.worst.widest.past, "the button is what makes the page wide");
    assert.ok(overflow[0].message.includes(`right edge ${page.worst.widest.rect.x + page.worst.widest.rect.width}px`), "the button's box is what runs past the viewport");
    assert.equal(overflow[0].message.startsWith(`page is ${page.worst.overflowPx}px wider`), true);
    assert.deepEqual([page.worst.clipped[0].selector, page.worst.clipped[0].text], ["#clipme", "Invoices Invoices Invoices Invoices"]);
    assert.ok(page.worst.injectedTexts >= 4, `texts injected: ${JSON.stringify(page.worst)}`);
    assert.equal(page.worst.clonedRows, 19, "9 clones for the ul of 3 items, 10 for the tbody of 2 rows");
    assert.equal(d.checks.find((c) => c.id === "rigid mobile-light").summary, "2 warns");
    for (const file of ["mobile-light.png", "mobile-light.annotated.png", "mobile-light.worst.png", "mobile-light.aria.yml", "mobile-light.elements.json"]) {
      assert.ok(fs.existsSync(path.join(dir, "pages", "rigid", file)), file);
    }
    const capture = readJson(path.join(dir, "capture.json")).pages.find((p) => p.page === "rigid");
    assert.deepEqual(capture.files, { png: "pages/rigid/mobile-light.png", annotated: "pages/rigid/mobile-light.annotated.png", aria: "pages/rigid/mobile-light.aria.yml", elements: "pages/rigid/mobile-light.elements.json", perf: "pages/rigid/mobile-light.perf.json", worst: "pages/rigid/mobile-light.worst.png" });
    // the screenshot shows the injected page: it is wider than the 390 px viewport
    const png = decodePng(fs.readFileSync(path.join(dir, "pages", "rigid", "mobile-light.worst.png")));
    assert.equal(png.width, 390 + page.worst.overflowPx, "the worst-case screenshot is as wide as the injected page");
    // the baseline was not injected
    assert.equal("worst" in readJson(path.join(dir, "baseline", "capture.json")).pages[0], false);
    assert.ok(!fs.existsSync(path.join(dir, "baseline", "pages", "rigid", "mobile-light.worst.png")));
    // the same with the noise capture off: the app is stopped
    assert.equal(await portOpen(worst.candidate), false);
    assert.equal(await portOpen(worst.baseline), false);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.diff.worstCase on: a layout that wraps and shrinks reports neither worst id; lists are padded to 12", async () => {
    const worst = await makeRepo({ pair: ["worst"], twoCommits: false, extra: { pages: [WORST_PAGES[1]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: true } });
    const r = worst.root;
    const out = runCli(r, ["--base", worst.shaA, "--run-id", "r-worst-flex", "--only", "pages"]);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(out.stdout, "diff: r-worst-flex pages=1 changed=0 broken=0 errors=0 warns=0 parked=0\n");
    const dir = runDir(r, "r-worst-flex");
    const d = readJson(path.join(dir, "diff.json"));
    assert.deepEqual(d.findings, []);
    const page = pageOf(d, "flexible", "mobile");
    assert.deepEqual([page.worst.overflowPx, page.worst.widest, page.worst.clipped], [0, null, []]);
    assert.ok(page.worst.injectedTexts >= 5, `texts injected: ${JSON.stringify(page.worst)}`);
    assert.equal(page.worst.clonedRows, 19, "9 clones for the ul of 3 items and 10 for the tbody of 2 rows");
    assert.ok(fs.existsSync(path.join(dir, "pages", "flexible", "mobile-light.worst.png")));
    const png = decodePng(fs.readFileSync(path.join(dir, "pages", "flexible", "mobile-light.worst.png")));
    assert.equal(png.width, 390, "nothing runs past the viewport");
    assert.equal(await portOpen(worst.candidate), false);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.diff.worstCase on: long text in a table inside an overflow-x: auto wrapper is not diff.page.worst-clipped (a scroll region is not clipping); only the element that hides its text is", async () => {
    const worst = await makeRepo({ pair: ["worst"], twoCommits: false, extra: { pages: [WORST_PAGES[2]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: true } });
    const r = worst.root;
    const out = runCli(r, ["--base", worst.shaA, "--run-id", "r-scroll", "--only", "pages"]);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(out.stdout, "diff: r-scroll pages=1 changed=0 broken=0 errors=0 warns=1 parked=0\n");
    const d = readJson(path.join(runDir(r, "r-scroll"), "diff.json"));
    const clipped = d.findings.filter((x) => x.rule === "diff.page.worst-clipped");
    assert.deepEqual(clipped.map((x) => [x.page, x.viewport, x.severity]), [["scrolled", "mobile", "warn"]]);
    assert.match(clipped[0].message, /^#clipme "Region Region Region Region Region": its text is cut off by its own box \(overflow-x: hidden; scrollWidth \d+ > clientWidth 120; \d[\d,]* px outside the box\)$/);
    hasNot(d, "diff.page.worst-overflow");
    const page = pageOf(d, "scrolled", "mobile");
    // the nowrap cells got long, so the wrapper scrolls; the document does not, and the wrapper is not named
    assert.deepEqual([page.worst.overflowPx, page.worst.widest, page.worst.clipped.map((c) => c.selector)], [0, null, ["#clipme"]]);
    assert.deepEqual([page.worst.injectedTexts >= 11, page.worst.clonedRows], [true, 10]);
    assert.equal(await portOpen(worst.candidate), false);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.diff.worstCase off (default): no worst key, no worst screenshot, the same findings as without the setting", async () => {
    const worst = await makeRepo({ pair: ["worst"], twoCommits: false, extra: { pages: [WORST_PAGES[0], WORST_PAGES[1]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS });
    const r = worst.root;
    const out = runCli(r, ["--base", worst.shaA, "--run-id", "r-plain", "--only", "pages"]);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(out.stdout, "diff: r-plain pages=2 changed=0 broken=0 errors=0 warns=0 parked=0\n");
    const dir = runDir(r, "r-plain");
    const d = readJson(path.join(dir, "diff.json"));
    assert.deepEqual(d.findings, []);
    for (const page of d.pages) assert.equal("worst" in page, false, `${page.id} has a worst key`);
    assert.ok(!JSON.stringify(d).includes("worst"), "diff.json does not mention worst");
    assert.ok(!JSON.stringify(readJson(path.join(dir, "capture.json"))).includes("worst"), "capture.json does not mention worst");
    const files = fs.readdirSync(path.join(dir, "pages", "rigid"));
    assert.ok(!files.some((f) => f.includes("worst")), files.join(", "));
    assert.equal(await portOpen(worst.candidate), false);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.diff.worstCase must be true or false: a string is a ConfigError (exit 2) naming the key; true is accepted and the dry run lists the check", async () => {
    const worst = await makeRepo({ pair: ["worst"], twoCommits: false, extra: { pages: [WORST_PAGES[0]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: "yes" } });
    const r = worst.root;
    const out = runCli(r, ["--base", worst.shaA, "--run-id", "r-worst-bad"]);
    assert.equal(out.code, EXIT_USAGE, out.stdout + out.stderr);
    assert.match(out.stderr, /settings\.diff\.worstCase must be a boolean \(got "yes"\)/);
    assert.equal(fs.existsSync(runDir(r, "r-worst-bad")), false, "no run dir for a bad manifest");
    for (const value of [1, null, {}]) {
      writeManifest(r, { candidate: worst.candidate, baseline: worst.baseline, extra: { pages: [WORST_PAGES[0]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: value } });
      const each = runCli(r, ["--dry-run"]);
      assert.equal(each.code, EXIT_USAGE, `${JSON.stringify(value)}: ${each.stdout}${each.stderr}`);
      assert.match(each.stderr, /settings\.diff\.worstCase must be /);
    }
    writeManifest(r, { candidate: worst.candidate, baseline: worst.baseline, extra: { pages: [WORST_PAGES[0]], endpoints: [], experiments: [] }, viewports: CLIP_VIEWPORTS, diff: { worstCase: true } });
    const dry = runCli(r, ["--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stderr, /worst case \(settings\.diff\.worstCase\): every candidate page of the light theme/);
    assert.equal(await portOpen(worst.candidate), false);
    fs.rmSync(r, { recursive: true, force: true });
  });

  await test("integration: settings.capture.breakpoints adds both sides of each breakpoint to the capture; a width already captured is not repeated", async () => {
    const clip = await makeRepo({
      pair: ["clip/a", "clip/b"],
      extra: { pages: [{ id: "scrolled", path: "/scrolled.html" }], endpoints: [], experiments: [] },
      capture: { breakpoints: [1024] },
    });
    const r = clip.root;
    git(r, "checkout", "-q", clip.shaB);
    const dry = runCli(r, ["--dry-run", "--base", clip.shaB]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stderr, /1 page\(s\) x 4 viewport\(s\) x 1 theme\(s\) x 1 role\(s\) = 4 page captures/);
    assert.match(dry.stderr, /breakpoints: 1024 -> bp-1023 \(1023x900\), bp-1024 \(1024x900\)/);
    const out = runCli(r, ["--base", clip.shaB, "--run-id", "r-bp", "--only", "pages"]);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(out.stdout, "diff: r-bp pages=4 changed=0 broken=0 errors=0 warns=0 parked=0\n");
    const dir = runDir(r, "r-bp");
    const viewports = ["desktop", "mobile", "bp-1023", "bp-1024"];
    assert.deepEqual(readJson(path.join(dir, "capture.json")).pages.map((p) => p.viewport), viewports);
    // the edge viewports are as tall as the configured viewport nearest in width (tablet is not configured here: desktop is nearest to 1024)
    for (const [name, width] of [["bp-1023", 1023], ["bp-1024", 1024]]) {
      const png = decodePng(fs.readFileSync(path.join(dir, "pages", "scrolled", `${name}-light.png`)));
      assert.deepEqual([png.width, png.height], [width, 900]);
      for (const file of ["elements.json", "aria.yml", "perf.json", "annotated.png"]) assert.ok(fs.existsSync(path.join(dir, "pages", "scrolled", `${name}-light.${file}`)), file);
    }
    assert.deepEqual(readJson(path.join(dir, "diff.json")).pages.map((p) => p.viewport), viewports);
    assert.deepEqual(readJson(path.join(dir, "diff.json")).findings, []);
    writeManifest(r, { candidate: clip.candidate, baseline: clip.baseline, extra: { pages: [{ id: "scrolled", path: "/scrolled.html" }], endpoints: [], experiments: [] }, capture: { breakpoints: [1024, 390] } });
    const again = runCli(r, ["--dry-run", "--base", clip.shaB]).stderr;
    assert.match(again, /breakpoints: 390, 1024 -> bp-389 \(389x844\), bp-1023 \(1023x900\), bp-1024 \(1024x900\)/);
    assert.equal(again.includes("bp-390"), false, "390 is the configured mobile viewport");
    assert.equal(await portOpen(clip.candidate), false);
    assert.equal(await portOpen(clip.baseline), false);
    fs.rmSync(r, { recursive: true, force: true });
  });
}

console.log(`\n${passed} passed, ${failed.length} failed${failed.length ? `\nfailed: ${failed.join("; ")}` : ""}`);
process.exitCode = failed.length > 0 ? 1 : 0;
