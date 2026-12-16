/**
 * browser.mjs — self-test of the agent-browser driver (ab.mjs), the overlay
 * builders (overlay.mjs) and the a11y stage (a11y.mjs) against a local fixture.
 *
 *   node skills/goldberry-loop/tests/browser.mjs
 *
 * Plain node:assert, no dependencies. It drives a REAL agent-browser (>= 0.44.0,
 * with its browser runtime installed) from PATH or $GOLDBERRY_AGENT_BROWSER.
 * When $GOLDBERRY_AXE_SOURCE points at an axe.min.js (or /tmp/gb-ab has one),
 * the stage is also exercised with the project's own axe-core; otherwise only
 * agent-browser's vendored axe is covered. The fixture server and the temporary
 * project root are created here and removed afterwards. Exit 0 when all pass.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BrowserEnvError, launch, stripSnapshotRefs } from "../scripts/ab.mjs";
import { overlayInjectJs, overlayRemoveJs } from "../scripts/overlay.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "browser");
const STAGE = path.join(HERE, "..", "scripts", "a11y.mjs");
const BINARY = process.env.GOLDBERRY_AGENT_BROWSER || undefined;
const AXE_SOURCE = process.env.GOLDBERRY_AXE_SOURCE || "/tmp/gb-ab/node_modules/axe-core/axe.min.js";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".png": "image/png" };

let counter = 0;
const sessionName = () => `goldberry-test-${process.pid}-${++counter}`;
const live = (findings) => findings.filter((f) => f.isNew !== false);

/** Serves the fixture directory on a random port; unknown paths answer 404. */
function serveFixture() {
  const hits = new Map();
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://fixture").pathname);
    // /dead.html never answers (the connection is dropped); /flaky.html drops the first request of each ?run=<id> and answers the next
    const hit = (hits.get(req.url) ?? 0) + 1;
    hits.set(req.url, hit);
    if (pathname === "/dead.html" || (pathname === "/flaky.html" && hit === 1)) return req.socket.destroy();
    if (pathname === "/flaky.html") return res.writeHead(200, { "content-type": TYPES[".html"] }).end('<!doctype html><html lang="en"><head><title>Flaky</title></head><body><main><h1>Flaky</h1></main></body></html>');
    // /session.html signs the visitor in (cookie auth=ok); /private.html sends everyone without it to /login.html
    if (pathname === "/session.html") return res.writeHead(200, { "content-type": TYPES[".html"], "set-cookie": "auth=ok; path=/" }).end('<!doctype html><html lang="en"><head><title>Session</title></head><body><main><h1>Signed in</h1></main></body></html>');
    if (pathname === "/private.html" && !/(?:^|;\s*)auth=ok/.test(req.headers.cookie ?? "")) return res.writeHead(302, { location: "/login.html?next=%2Fprivate.html" }).end();
    const file = path.join(FIXTURE, pathname === "/" ? "index.html" : pathname);
    // the "variant" page is only missing for the nav:B experiment: exp.variant-unreachable
    const notServed = pathname === "/variant.html" && req.url.includes("gbxp=nav:B");
    if (notServed || !file.startsWith(FIXTURE) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { "content-type": TYPES[".html"] });
      return res.end('<!doctype html><html lang="en"><head><title>Not Found</title></head><body><main><h1>Not Found</h1></main></body></html>');
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }),
    ),
  );
}

/** A TCP port nothing listens on (bound to 0, then released). */
async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** `{ png, width, height }` read from the PNG signature and IHDR chunk. */
function pngSize(file) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${file} is not a PNG`);
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
  return { png: true, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * `node gold/scripts/a11y.mjs <args>` in the project root `root`, with
 * GOLDBERRY_RUN_ID pinned. Spawned asynchronously: the fixture server of this
 * process must keep answering while the stage runs.
 */
function runStage(root, runId, args = [], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [STAGE, ...args], { cwd: root, env: { ...process.env, GOLDBERRY_RUN_ID: runId, ...env } });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      const resultFile = path.join(root, "gold", "runs", runId, "a11y-result.json");
      const stdout = Buffer.concat(out).toString("utf8");
      resolve({
        status,
        stdout,
        stderr: Buffer.concat(err).toString("utf8"),
        lastLine: stdout.trim().split("\n").pop() ?? "",
        result: fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, "utf8")) : null,
      });
    });
  });
}

/**
 * A driver that answers the Nth command with agent-browser's "lost response"
 * error (`GOLDBERRY_FAIL_AT`, counted in `GOLDBERRY_COUNT_FILE`) and passes
 * every other command to `GOLDBERRY_REAL_BINARY`. Returns the wrapper path.
 */
function flakyDriver(dir) {
  const wrapper = path.join(dir, "agent-browser-flaky");
  fs.writeFileSync(
    wrapper,
    [
      "#!/usr/bin/env node",
      'import fs from "node:fs";',
      'import { spawnSync } from "node:child_process";',
      'const file = process.env.GOLDBERRY_COUNT_FILE;',
      "const n = (fs.existsSync(file) ? Number(fs.readFileSync(file, \"utf8\")) : 0) + 1;",
      "fs.writeFileSync(file, String(n));",
      'if (n === Number(process.env.GOLDBERRY_FAIL_AT)) {',
      '  process.stdout.write(JSON.stringify({ success: false, data: null, code: "outcome_unknown", error: "Invalid response: EOF while parsing a value at line 1 column 0 (the command reached the daemon but no response came back; it may or may not have run, so it was not retried)" }) + "\\n");',
      "  process.exit(1);",
      "}",
      'const result = spawnSync(process.env.GOLDBERRY_REAL_BINARY, process.argv.slice(2), { stdio: "inherit" });',
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n"),
  );
  fs.chmodSync(wrapper, 0o755);
  return wrapper;
}

/** `pages, violations, errors, warns` of the final `a11y:` line. */
function summaryOf(line) {
  const match = /^a11y: (\S+) pages=(\d+) violations=(\d+) errors=(\d+) warns=(\d+) unreachable=(\d+)$/.exec(line);
  assert.ok(match, `not a summary line: ${JSON.stringify(line)}`);
  const summary = { runId: match[1], pages: Number(match[2]), violations: Number(match[3]), errors: Number(match[4]), warns: Number(match[5]) };
  return Number(match[6]) > 0 ? { ...summary, unreachable: Number(match[6]) } : summary;
}

/** A temporary project with a gold/manifest.json pointing at the fixture. */
function makeProject(baseUrl) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-a11y-"));
  const manifest = {
    version: 1,
    settings: {
      app: { baseUrl, settleMs: 50 },
      capture: { viewports: [{ name: "desktop", width: 1280, height: 800 }] },
    },
    roles: [{ id: "admin", storageState: "gold/auth/admin.json" }],
    pages: [
      { id: "home", path: "/" },
      { id: "next", path: "/next.html", dismiss: [".nothing-to-dismiss"] },
      { id: "variant", path: "/variant.html", states: [{ id: "open", query: "?tab=1" }] },
    ],
    experiments: [{ flag: "nav", param: "gbxp", variants: ["A", "B"] }],
  };
  fs.mkdirSync(path.join(root, "gold"), { recursive: true });
  fs.writeFileSync(path.join(root, "gold", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return root;
}

/** A temporary project for the env-error and role tests: `pages` and `roles` as given, one desktop viewport. */
function makeAuthProject(baseUrl, { pages, roles = [], app = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-a11y-auth-"));
  const manifest = { version: 1, settings: { app: { baseUrl, settleMs: 50, ...app }, capture: { viewports: [{ name: "desktop", width: 1280, height: 800 }] } }, roles, pages };
  fs.mkdirSync(path.join(root, "gold"), { recursive: true });
  fs.writeFileSync(path.join(root, "gold", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return root;
}

const rules = (result) => (result?.checks?.[0]?.findings ?? []).map((f) => f.rule);
const envErrorsOf = (result) => (result?.envErrors ?? []).map((e) => `${e.page}|${e.visitor}|${e.kind}`).sort();

let failed = 0;
/** GOLDBERRY_TEST_FILTER=<substring> runs only the tests whose name contains it (as in diff.mjs). */
const FILTER = process.env.GOLDBERRY_TEST_FILTER;
async function test(name, fn) {
  if (FILTER && !name.includes(FILTER)) return;
  const started = Date.now();
  try {
    await fn();
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${(error.stack ?? error).toString().split("\n").slice(0, 6).join("\n      ")}`);
  }
}

const fixture = await serveFixture();
const { baseUrl } = fixture;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-browser-"));
const sessions = [];

console.log(`browser self-test: agent-browser ${BINARY ?? "from PATH"} — fixture ${baseUrl}`);

try {
  const a = await launch({ session: sessionName(), cwd: work, binary: BINARY });
  sessions.push(a);

  await test("open: 200, 404 without throwing, unreachable sets error", async () => {
    const ok = await a.open(`${baseUrl}/`);
    assert.equal(ok.status, 200);
    assert.equal(ok.finalUrl, `${baseUrl}/`);
    assert.equal(ok.error, undefined);
    const missing = await a.open(`${baseUrl}/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.equal(missing.error, undefined);
    assert.equal(missing.finalUrl, `${baseUrl}/does-not-exist`);
    const down = await a.open("http://127.0.0.1:9/");
    assert.equal(down.status, null);
    assert.match(down.error, /^Navigation failed: net::ERR_/);
  });

  await test("setViewport: innerWidth/innerHeight change, devicePixelRatio is 1", async () => {
    await a.setViewport(1024, 768);
    assert.deepEqual(await a.eval("[innerWidth, innerHeight, devicePixelRatio]"), [1024, 768, 1]);
    await a.setViewport(800, 600);
    assert.deepEqual(await a.eval("[innerWidth, innerHeight, devicePixelRatio]"), [800, 600, 1]);
  });

  await test("eval: nested JSON from an async IIFE survives the round trip", async () => {
    const value = { a: 1, b: [1, 2, { c: "x" }], d: null, e: true, f: 'it’s "quoted" \\ ünï ✓', g: { h: [[], {}] } };
    const back = await a.eval(`(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return ${JSON.stringify(value)}; })()`);
    assert.deepEqual(back, value);
    assert.equal(await a.eval("1 + 1"), 2);
    assert.equal(await a.eval("undefined"), undefined);
  });

  await test("eval: a script error is a BrowserEnvError", async () => {
    await assert.rejects(a.eval("throw new Error('boom')"), (error) => error instanceof BrowserEnvError && error.kind === "script" && /boom/.test(error.message));
    await assert.rejects(a.evalFile(path.join(work, "nope.js")), (error) => error instanceof BrowserEnvError && error.kind === "usage");
  });

  await test("evalFile: runs the script read from a file", async () => {
    const file = path.join(work, "six-times-seven.js");
    fs.writeFileSync(file, "(async () => 6 * 7)()\n");
    assert.equal(await a.evalFile(file), 42);
  });

  await test("screenshot: PNG at scale 1, full page = document height", async () => {
    await a.setViewport(1024, 768);
    await a.open(`${baseUrl}/`);
    const height = await a.eval("document.documentElement.scrollHeight");
    assert.deepEqual(pngSize(await a.screenshot({ path: path.join(work, "viewport.png") })), { png: true, width: 1024, height: 768 });
    const full = pngSize(await a.screenshot({ path: path.join(work, "full.png"), fullPage: true }));
    assert.deepEqual(full, { png: true, width: 1024, height });
    assert.ok(full.height > 2000, `the fixture page is tall (got ${full.height})`);
  });

  await test("snapshot: refs stripped, indentation kept, unnamed button has no quoted name", async () => {
    await a.open(`${baseUrl}/`);
    await a.settle(500); // the page changes once, 300 ms after load: compare two settled snapshots
    const text = await a.snapshot();
    assert.match(text, /^ {4}- link "Learn more"$/m, "indentation is kept");
    assert.doesNotMatch(text, /ref=/);
    assert.match(text, /^ {4}- button hint="id:icon-only"$/m, "an unnamed button: role, no quoted name");
    assert.match(text, /^ {6}- StaticText "Name"$/m);
    assert.match(text, /^ {4}- image "Logo"$/m);
    assert.equal(await a.snapshot(), text, "two snapshots of the same page are identical");
    const interactive = await a.snapshot({ interactive: true });
    assert.match(interactive, /^- link "Learn more"$/m);
    assert.doesNotMatch(interactive, /StaticText "tall content"/);
    assert.equal(
      stripSnapshotRefs('  - link "See [ref=e1] guide" [ref=e2]\n    - combobox [expanded=false, ref=e5] hint="id:sel": One\n- banner'),
      '  - link "See [ref=e1] guide"\n    - combobox [expanded=false] hint="id:sel": One\n- banner',
    );
  });

  await test("settle: waits for fonts and the quiet time", async () => {
    await a.open(`${baseUrl}/`);
    await a.settle(500);
    assert.equal(await a.eval("document.getElementById('late').textContent"), "settled");
  });

  await test("consoleErrors: console.error + uncaught errors since the last open", async () => {
    await a.open(`${baseUrl}/`);
    await sleep(600);
    const errors = await a.consoleErrors();
    assert.ok(errors.includes("fixture console error one"), errors.join(" | "));
    assert.ok(errors.some((line) => line.startsWith("fixture console error two")), errors.join(" | "));
    assert.ok(errors.includes("fixture delayed console error"), errors.join(" | "));
    assert.ok(errors.some((line) => line.startsWith("Uncaught Error: fixture uncaught boom")), errors.join(" | "));
    assert.ok(errors.every((line) => !/log line|warn line/.test(line)), "logs and warnings are not errors");
    await a.open(`${baseUrl}/next.html`);
    assert.deepEqual(await a.consoleErrors(), [], "a new document starts with an empty log");
  });

  await test("cookies: save then load round-trips a cookie and localStorage", async () => {
    await a.open(`${baseUrl}/cookie.html`);
    const file = path.join(work, "state.json");
    await a.cookies.save(file);
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(state.cookies.some((cookie) => cookie.name === "sid" && cookie.value === "abc123"));
    const b = await launch({ session: sessionName(), cwd: work, binary: BINARY });
    sessions.push(b);
    await b.cookies.load(file);
    await b.open(`${baseUrl}/cookie.html`);
    assert.equal(await b.eval("document.getElementById('out').textContent"), "sid=abc123");
    assert.equal(await b.eval("localStorage.getItem('seen')"), "/cookie.html");
    await assert.rejects(b.cookies.load(path.join(work, "missing-state.json")), BrowserEnvError);
  });

  await test("sessions are isolated (localStorage and cookies)", async () => {
    await a.open(`${baseUrl}/next.html`);
    await a.eval("localStorage.setItem('who', 'a'); 'ok'");
    const c = await launch({ session: sessionName(), cwd: work, binary: BINARY });
    try {
      const nav = await c.open(`${baseUrl}/next.html`);
      assert.equal(nav.error, undefined, JSON.stringify(nav));
      assert.equal(nav.status, 200, JSON.stringify(nav));
      assert.equal(await c.eval("localStorage.getItem('who')"), null);
      assert.doesNotMatch(await c.eval("document.cookie"), /sid=/);
      assert.equal(await a.eval("localStorage.getItem('who')"), "a");
    } finally {
      await c.close();
    }
  });

  await test("overlay: inject draws one numbered group per box, remove clears it", async () => {
    await a.open(`${baseUrl}/`);
    const count = "document.querySelectorAll('#goldberry-overlay g').length";
    assert.equal(await a.eval(count), 0);
    assert.equal(await a.eval(overlayInjectJs([{ index: 1, x: 10, y: 20, width: 100, height: 50 }, { index: 2, x: 0, y: 900, width: 300, height: 40 }])), 2);
    assert.equal(await a.eval(count), 2);
    assert.deepEqual(await a.eval("[...document.querySelectorAll('#goldberry-overlay text')].map((t) => t.textContent)"), ["1", "2"]);
    assert.equal(await a.eval("getComputedStyle(document.getElementById('goldberry-overlay')).pointerEvents"), "none");
    assert.equal(await a.eval(overlayInjectJs([{ index: 7, x: 0, y: 0, width: 1, height: 1 }])), 1, "a second inject replaces the first");
    assert.equal(await a.eval(count), 1);
    assert.equal(await a.eval(overlayRemoveJs()), true);
    assert.equal(await a.eval(count), 0);
    assert.equal(await a.eval(overlayRemoveJs()), false);
  });

  await test("overlay: covers the whole document (2245 px page, box at y=2200, full-page PNG 2245 px tall)", async () => {
    await a.setViewport(1024, 768);
    await a.open(`${baseUrl}/tall.html`);
    assert.equal(await a.eval("document.documentElement.scrollHeight"), 2245);
    const box = await a.eval("(() => { const r = document.getElementById('deep').getBoundingClientRect(); return { index: 1, x: r.left, y: r.top, width: r.width, height: r.height }; })()");
    assert.equal(box.y, 2200);
    assert.equal(await a.eval(overlayInjectJs([box])), 1);
    const overlay = await a.eval(`(() => {
      const svg = document.getElementById("goldberry-overlay");
      const outer = svg.getBoundingClientRect();
      const rect = svg.querySelector("rect").getBoundingClientRect();
      const style = getComputedStyle(svg);
      return { parent: svg.parentElement.tagName, height: outer.height, top: outer.top + scrollY, left: outer.left + scrollX, position: style.position, pointerEvents: style.pointerEvents, zIndex: style.zIndex, rectTop: rect.top + scrollY, rectHeight: rect.height };
    })()`);
    assert.deepEqual([overlay.parent, overlay.height, overlay.top, overlay.left], ["HTML", 2245, 0, 0]);
    assert.deepEqual([overlay.position, overlay.pointerEvents, overlay.zIndex], ["absolute", "none", "2147483647"]);
    assert.ok(Math.abs(overlay.rectTop - (box.y - 1.5)) <= 1, `the box is drawn at y=2200 (got ${overlay.rectTop})`);
    assert.ok(Math.abs(overlay.rectHeight - (box.height + 3)) <= 1);
    assert.deepEqual(pngSize(await a.screenshot({ path: path.join(work, "annotated.png"), fullPage: true })), { png: true, width: 1024, height: 2245 });
    assert.equal(await a.eval("document.documentElement.scrollHeight"), 2245, "the overlay does not make the page taller");
    assert.equal(await a.eval(overlayRemoveJs()), true);
  });

  await test("lost daemon response: retried once on a session's first command, kind \"lost\" afterwards", async () => {
    const wrapper = flakyDriver(work);
    const countFile = path.join(work, "commands");
    const env = { GOLDBERRY_COUNT_FILE: countFile, GOLDBERRY_REAL_BINARY: BINARY ?? "agent-browser", GOLDBERRY_FAIL_AT: "2" };
    // --version is command 1; the first session command (2) is lost and runs again
    const first = await launch({ session: sessionName(), cwd: work, binary: wrapper, timeoutMs: 20_000, env });
    try {
      assert.equal(await first.eval("40 + 2"), 42);
      assert.equal(fs.readFileSync(countFile, "utf8"), "3");
    } finally {
      await first.close();
    }
    fs.rmSync(countFile);
    // --version (1), eval (2) and set viewport (3) pass; the next command is lost and NOT retried
    const later = await launch({ session: sessionName(), cwd: work, binary: wrapper, timeoutMs: 20_000, env: { ...env, GOLDBERRY_FAIL_AT: "4" } });
    try {
      assert.equal(await later.eval("1"), 1);
      await later.setViewport(800, 600);
      await assert.rejects(later.eval("2"), (error) => error instanceof BrowserEnvError && error.kind === "lost" && /repeat the visit from open/.test(error.message));
      assert.equal(fs.readFileSync(countFile, "utf8"), "4", "a warm session does not retry");
    } finally {
      await later.close();
    }
  });

  // Regression (UEC run 2026-12-15): agent-browser gives up on a navigation after its own 25 s action limit; goldberry's
  // load timeout (default 60000 ms) reaches it as AGENT_BROWSER_DEFAULT_TIMEOUT and the per-command kill limit follows it.
  await test("loadTimeoutMs: passed to agent-browser as AGENT_BROWSER_DEFAULT_TIMEOUT; the command limit is the load timeout plus a margin", async () => {
    const wrapper = path.join(work, "agent-browser-env");
    const envFile = path.join(work, "env-seen");
    fs.writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' "$AGENT_BROWSER_DEFAULT_TIMEOUT" >> "${envFile}"\nexec "\${GOLDBERRY_REAL_BINARY:-agent-browser}" "$@"\n`);
    fs.chmodSync(wrapper, 0o755);
    const client = await launch({ session: sessionName(), cwd: work, binary: wrapper, loadTimeoutMs: 45_000, env: { GOLDBERRY_REAL_BINARY: BINARY ?? "agent-browser" } });
    try {
      assert.equal((await client.open(`${baseUrl}/next.html`)).status, 200);
      assert.equal(client.loadTimeoutMs, 45_000);
      assert.ok(client.timeoutMs >= 55_000, `command limit ${client.timeoutMs}`);
    } finally {
      await client.close();
    }
    const seen = [...new Set(fs.readFileSync(envFile, "utf8").trim().split("\n"))];
    assert.deepEqual(seen, ["45000"], "every command (and so the daemon it starts) sees the load timeout");
    const plain = await launch({ session: sessionName(), cwd: work, binary: BINARY });
    try {
      assert.equal(plain.loadTimeoutMs, 60_000, "the default load timeout");
    } finally {
      await plain.close();
    }
  });

  await test("missing binary: BrowserEnvError with the install hint", async () => {
    await assert.rejects(
      launch({ session: sessionName(), cwd: work, binary: "/nonexistent/agent-browser" }),
      (error) => error instanceof BrowserEnvError && error.hint === "npm install -g agent-browser && agent-browser install",
    );
  });

  // --- the a11y stage -------------------------------------------------------------------------
  const root = makeProject(baseUrl);
  try {
    await test("a11y --help: usage with at least three examples, exit 0", async () => {
      const run = await runStage(root, "help", ["--help"]);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /Usage: node gold\/scripts\/a11y\.mjs/);
      assert.match(run.stdout, /Examples:/);
      assert.ok((run.stdout.match(/node gold\/scripts\/a11y\.mjs/g) ?? []).length >= 3, run.stdout);
    });

    await test("a11y --bogus: exit 2 with usage and a correct example", async () => {
      const run = await runStage(root, "bogus", ["--bogus"]);
      assert.equal(run.status, 2, run.stderr);
      assert.match(run.stderr, /unknown flag --bogus/);
      assert.match(run.stderr, /Usage: node gold\/scripts\/a11y\.mjs/);
      assert.match(run.stderr, /Example: node gold\/scripts\/a11y\.mjs --base main/);
    });

    await test("a11y --dry-run: prints the plan, exits 0, writes nothing", async () => {
      const run = await runStage(root, "dry", ["--dry-run", "--experiments", "nav"]);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /binary: .*agent-browser/);
      assert.match(run.stderr, /axe: /);
      assert.match(run.stderr, /sessions: goldberry-\d+-1 anonymous/);
      const esc = baseUrl.replaceAll(".", "\\.");
      assert.match(run.stderr, new RegExp(`^  home anonymous desktop light ${esc}/$`, "m"));
      assert.match(run.stderr, new RegExp(`^  home anonymous desktop light ${esc}/\\?gbxp=nav:B$`, "m"));
      assert.match(run.stderr, /role "admin" has no storageState file/);
      assert.doesNotMatch(run.stderr, /^  \S+ admin /m, "a role without a state file has no visits");
      assert.match(run.stderr, /^load timeout: 60000 ms \(default\)$/m);
      const flagged = await runStage(root, "dry", ["--dry-run", "--load-timeout-ms", "90000"], { GOLDBERRY_LOAD_TIMEOUT_MS: "75000" });
      assert.match(flagged.stderr, /^load timeout: 90000 ms \(--load-timeout-ms\)$/m);
      assert.deepEqual(summaryOf(run.lastLine), { runId: "dry", pages: 0, violations: 0, errors: 0, warns: 0 });
      assert.equal(fs.existsSync(path.join(root, "gold", "runs")), false, "a dry run creates no run dir");
    });

    const hasProjectAxe = fs.existsSync(AXE_SOURCE);
    if (hasProjectAxe) {
      fs.mkdirSync(path.join(root, "node_modules", "axe-core"), { recursive: true });
      fs.copyFileSync(AXE_SOURCE, path.join(root, "node_modules", "axe-core", "axe.min.js"));
    }

    await test(`a11y stage: button-name and image-alt fail the home page (${hasProjectAxe ? "project axe-core" : "agent-browser's vendored axe"})`, async () => {
      const run = await runStage(root, "run-1");
      assert.equal(run.status, 1, run.stderr);
      assert.equal(run.result.checks[0].status, "fail");
      assert.equal(run.result.axe.source, hasProjectAxe ? "project" : "agent-browser");
      assert.match(run.result.axe.axeVersion ?? "", /^\d+\.\d+\.\d+$/);
      const found = rules(run.result);
      assert.ok(found.includes("a11y.axe.button-name"), found.join(", "));
      assert.ok(found.includes("a11y.axe.image-alt"), found.join(", "));
      const button = run.result.checks[0].findings.find((f) => f.rule === "a11y.axe.button-name");
      assert.equal(button.page, "home");
      assert.equal(button.id, `a11y.axe.button-name:${button.fingerprint.slice(0, 6)}`);
      assert.equal(button.message, "Buttons must have discernible text (critical)");
      assert.match(
        button.fix,
        /^Buttons must have discernible text Fix the first target #icon-only \(rule button-name: see https:\/\/dequeuniversity\.com\/rules\/axe\/\d+\.\d+\/button-name\?application=axeAPI\)\.$/,
      );
      assert.match(button.snippet, /^Fix (all|any) of the following:\n  Element does not have/, "the snippet is axe's failure summary of the first node");
      assert.ok(button.snippet.length <= 300, button.snippet);
      assert.ok(button.contexts.includes("desktop/light/anonymous"), JSON.stringify(button.contexts));
      assert.ok(run.result.checks[0].findings.every((f) => f.page !== "next"), "the clean page has no finding");
      const findings = run.result.checks[0].findings;
      const summary = summaryOf(run.lastLine);
      assert.equal(summary.runId, "run-1");
      assert.equal(summary.pages, 3, "home, next and variant:open, anonymous only (no admin state file yet)");
      assert.equal(summary.violations, findings.length);
      assert.equal(summary.errors, live(findings).filter((f) => f.severity === "error").length);
      assert.ok(summary.errors >= 2, JSON.stringify(summary));
    });

    await test("a11y stage: known fingerprints are isNew:false and a role with a state file is visited", async () => {
      const first = (await runStage(root, "run-1")).result;
      const baselines = path.join(root, "gold", "baselines");
      fs.mkdirSync(baselines, { recursive: true });
      const fingerprints = first.checks[0].findings.map((f) => f.fingerprint);
      fs.writeFileSync(path.join(baselines, "a11y-known.json"), `${JSON.stringify({ known: fingerprints }, null, 2)}\n`);
      // the admin state file: a session that saw the fixture cookie
      const admin = await launch({ session: sessionName(), cwd: root, binary: BINARY });
      try {
        await admin.open(`${baseUrl}/`);
        fs.mkdirSync(path.join(root, "gold", "auth"), { recursive: true });
        await admin.cookies.save(path.join(root, "gold", "auth", "admin.json"));
      } finally {
        await admin.close();
      }
      const run = await runStage(root, "run-2");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.result.checks[0].status, "pass");
      assert.deepEqual(run.result.checks[0].findings.map((f) => f.fingerprint).sort(), [...fingerprints].sort(), "known findings are still reported");
      assert.ok(run.result.checks[0].findings.every((f) => f.isNew === false), "every listed fingerprint is isNew:false");
      assert.ok(run.result.checks[0].findings.some((f) => f.contexts.includes("desktop/light/admin")), "home was audited as admin too");
      const summary = summaryOf(run.lastLine);
      assert.deepEqual([summary.pages, summary.violations, summary.errors, summary.warns], [6, fingerprints.length, 0, 0], JSON.stringify(summary));
      assert.match(run.stderr, /^run run-2 -> /m);
    });

    await test("a11y stage without a known list: the vendored axe of agent-browser finds the same rules", async () => {
      fs.rmSync(path.join(root, "gold", "baselines"), { recursive: true, force: true });
      fs.rmSync(path.join(root, "node_modules"), { recursive: true, force: true });
      const run = await runStage(root, "run-3");
      assert.equal(run.status, 1, run.stderr);
      assert.equal(run.result.axe.source, "agent-browser");
      assert.ok(rules(run.result).includes("a11y.axe.button-name"), rules(run.result).join(", "));
      assert.ok(rules(run.result).includes("a11y.axe.image-alt"), rules(run.result).join(", "));
    });

    await test("a11y --experiments: a variant without the control's names is exp.parity-failed", async () => {
      const run = await runStage(root, "run-4", ["--experiments", "nav"]);
      assert.equal(run.status, 1, run.stderr);
      const [variant] = run.result.experiments;
      assert.deepEqual([variant.flag, variant.variant, variant.checks[0].status], ["nav", "B", "fail"]);
      const parity = variant.findings.filter((f) => f.rule === "exp.parity-failed");
      assert.ok(parity.some((f) => /a11y\.axe\.image-alt/.test(f.message) && f.page === "home"), JSON.stringify(parity.map((f) => f.message)));
      const notServed = variant.findings.filter((f) => f.rule === "exp.variant-unreachable");
      assert.deepEqual(notServed.map((f) => f.page), ["variant:open"], "only the page the fixture withholds from nav:B is unreachable");
      assert.ok(variant.findings.some((f) => f.rule === "exp.control-failed"), "the unnamed button also fails in the control");
      assert.ok(run.result.checks[0].findings.every((f) => !f.rule.startsWith("exp.")), "exp.* findings live under experiments[] only (check.mjs reads them there)");
    });

    await test("a11y stage: no axe anywhere -> a11y.no-axe with the npm hint, exit 2", async () => {
      // a driver without the a11y command (what an engine without CDP answers)
      const wrapper = path.join(root, "agent-browser-without-a11y");
      fs.writeFileSync(wrapper, '#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "a11y" ]; then\n    printf \'%s\\n\' \'{"success":false,"data":null,"error":"Unknown command: a11y"}\'\n    exit 1\n  fi\ndone\nexec "${GOLDBERRY_REAL_BINARY:-agent-browser}" "$@"\n');
      fs.chmodSync(wrapper, 0o755);
      const run = await runStage(root, "noaxe", [], { GOLDBERRY_AGENT_BROWSER: wrapper, GOLDBERRY_REAL_BINARY: BINARY ?? "agent-browser" });
      assert.equal(run.status, 2, run.stderr);
      assert.deepEqual(rules(run.result), ["a11y.no-axe"]);
      assert.match(run.result.checks[0].findings[0].message, /npm i -D axe-core/);
      assert.deepEqual(summaryOf(run.lastLine), { runId: "noaxe", pages: 0, violations: 0, errors: 1, warns: 0 });
    });

    await test("a11y stage: a lost daemon response mid-visit is visited again", async () => {
      // commands of the first visit: --version 1, set viewport 2, set media 3, open 4, then the status eval (5) is lost
      const wrapper = flakyDriver(root);
      const run = await runStage(root, "flaky", [], {
        GOLDBERRY_AGENT_BROWSER: wrapper,
        GOLDBERRY_REAL_BINARY: BINARY ?? "agent-browser",
        GOLDBERRY_COUNT_FILE: path.join(root, "commands"),
        GOLDBERRY_FAIL_AT: "5",
      });
      assert.equal(run.status, 1, run.stderr);
      assert.ok(rules(run.result).includes("a11y.axe.button-name"), run.stderr);
      assert.match(run.stderr, /visiting again/);
      assert.deepEqual(summaryOf(run.lastLine), { runId: "flaky", pages: 6, violations: 2, errors: 2, warns: 0 }, "3 pages x anonymous and admin (its state file exists)");
      fs.rmSync(path.join(root, "commands"), { force: true });
    });

    await test("a11y stage: no driver -> a11y.runtime.no-driver, exit 2", async () => {
      const run = await runStage(root, "nodriver", [], { GOLDBERRY_AGENT_BROWSER: "/nonexistent/agent-browser" });
      assert.equal(run.status, 2, run.stderr);
      assert.equal(run.result.checks[0].status, "error");
      assert.deepEqual(rules(run.result), ["a11y.runtime.no-driver"]);
      assert.match(run.result.checks[0].findings[0].message, /npm install -g agent-browser && agent-browser install/);
      assert.deepEqual(summaryOf(run.lastLine), { runId: "nodriver", pages: 0, violations: 0, errors: 1, warns: 0 });
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  await test("a11y stage: app down -> a11y.runtime.unreachable, exit 2", async () => {
    const down = makeProject(`http://127.0.0.1:${await unusedPort()}/`);
    try {
      const run = await runStage(down, "down");
      assert.equal(run.status, 2, run.stderr);
      assert.equal(run.result.checks[0].status, "error");
      assert.deepEqual(rules(run.result), ["a11y.runtime.unreachable"]);
      assert.match(run.result.checks[0].findings[0].message, /ERR_CONNECTION_REFUSED/);
    } finally {
      fs.rmSync(down, { recursive: true, force: true });
    }
  });
  // Regression (UEC run 2026-12-15): one page that failed to load (ERR_ADDRESS_UNREACHABLE on a flaky network) ended the
  // whole stage with no result. A navigation failure is retried, then recorded for that page, and the audit goes on.
  await test("a11y stage: a page that never loads is retried, recorded as an env error and skipped; a flaky page passes on retry; the others are audited; exit 2", async () => {
    const project = makeAuthProject(baseUrl, {
      pages: [
        { id: "home", path: "/" },
        { id: "dead", path: "/dead.html" },
        { id: "flaky", path: "/flaky.html?run=nav" },
        { id: "next", path: "/next.html" },
      ],
    });
    try {
      const run = await runStage(project, "nav");
      assert.equal(run.status, 2, run.stderr);
      const check = run.result.checks[0];
      assert.equal(check.status, "error");
      assert.match(check.reason, /1 visit\(s\) not audited: 1 page load failure\(s\)/);
      assert.deepEqual(envErrorsOf(run.result), ["dead|anonymous|navigation"]);
      assert.deepEqual(check.envErrors, run.result.envErrors, "the check carries its env errors too");
      const dead = run.result.envErrors[0];
      assert.equal(dead.attempts, 3);
      assert.match(dead.message, /^page could not be loaded after 3 attempt\(s\): .*ERR_/);
      assert.deepEqual(dead.contexts, ["desktop/light/anonymous"]);
      // accessibility findings stay findings: the home page still fails button-name and image-alt
      assert.ok(rules(run.result).includes("a11y.axe.button-name"), rules(run.result).join(", "));
      assert.ok(check.findings.every((f) => f.page !== "dead" && !f.rule.startsWith("a11y.runtime")), "an env error is not a finding");
      assert.deepEqual(summaryOf(run.lastLine), { runId: "nav", pages: 3, violations: check.findings.length, errors: live(check.findings).filter((f) => f.severity === "error").length, warns: 0, unreachable: 1 });
      assert.match(run.stderr, /dead desktop\/light\/anonymous: page could not be loaded after 3 attempt/);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  // Regression (UEC run 2026-12-15): every page was audited signed out; a signed-out visit landed on /login, so the login
  // page's violations were reported once per route. A page with roles is audited only as those roles; a visit that ends
  // on the login page is "redirected to login" (an auth problem), never audited as the page it asked for.
  await test("a11y stage: roles — a page with roles is audited only as its roles; a redirect to the login page is an env error, not an audit; --roles picks the visitors", async () => {
    const project = makeAuthProject(baseUrl, {
      roles: [
        { id: "admin", storageState: "gold/auth/admin.json" },
        { id: "viewer", storageState: "gold/auth/viewer.json" },
      ],
      pages: [
        { id: "home", path: "/" },
        { id: "private", path: "/private.html", roles: ["admin"] },
        { id: "open-private", path: "/private.html" },
        { id: "viewer-only", path: "/next.html", roles: ["viewer"] },
      ],
    });
    try {
      const admin = await launch({ session: sessionName(), cwd: project, binary: BINARY });
      try {
        await admin.open(`${baseUrl}/session.html`);
        fs.mkdirSync(path.join(project, "gold", "auth"), { recursive: true });
        await admin.cookies.save(path.join(project, "gold", "auth", "admin.json"));
      } finally {
        await admin.close();
      }
      const dry = await runStage(project, "roles-dry", ["--dry-run"]);
      assert.equal(dry.status, 0, dry.stderr);
      assert.doesNotMatch(dry.stderr, /^  private anonymous /m, "a page with roles is never planned signed out");
      assert.match(dry.stderr, /^  private admin desktop light /m);
      assert.match(dry.stderr, /^  viewer-only viewer desktop light .* \(not audited: role "viewer" has no storageState file at gold\/auth\/viewer\.json\)$/m);

      const run = await runStage(project, "roles");
      assert.equal(run.status, 2, run.stderr);
      assert.deepEqual(envErrorsOf(run.result), ["open-private|anonymous|login-redirect", "viewer-only|viewer|no-auth-state"]);
      const redirect = run.result.envErrors.find((e) => e.kind === "login-redirect");
      assert.match(redirect.message, /^redirected to login \(.*\/login\.html\?next=%2Fprivate\.html\): the anonymous visitor is not signed in/);
      const findings = run.result.checks[0].findings;
      assert.ok(!findings.some((f) => f.rule === "a11y.axe.label"), "the login page's unlabeled input is never reported against the page that redirected");
      assert.ok(findings.filter((f) => f.page === "home").some((f) => f.contexts.includes("desktop/light/anonymous") && f.contexts.includes("desktop/light/admin")), "a public page: signed out and as every role with a state file");
      assert.ok(findings.every((f) => f.page !== "private"), "the private page, seen as admin, is clean");
      assert.match(run.result.checks[0].reason, /1 redirected to login/);
      assert.match(run.result.checks[0].reason, /1 without a signed-in state/);
      assert.equal(summaryOf(run.lastLine).pages, 4, "home x2, private as admin, open-private as admin");

      const adminOnly = await runStage(project, "roles-admin", ["--roles", "admin"]);
      assert.equal(adminOnly.status, 1, adminOnly.stderr);
      assert.deepEqual(adminOnly.result.envErrors, []);
      assert.ok(adminOnly.result.checks[0].findings.every((f) => f.contexts.every((c) => c.endsWith("/admin"))), "--roles admin: no anonymous visit");
      assert.equal(summaryOf(adminOnly.lastLine).pages, 3);

      const unknown = await runStage(project, "roles-bad", ["--roles", "root"]);
      assert.equal(unknown.status, 2);
      assert.match(unknown.stderr, /--roles: unknown role "root" \(known: anonymous, admin, viewer\)/);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
} finally {
  for (const session of sessions) await session.close();
  await fixture.close();
  fs.rmSync(work, { recursive: true, force: true });
}

console.log(failed === 0 ? "browser self-test: all tests passed" : `browser self-test: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
