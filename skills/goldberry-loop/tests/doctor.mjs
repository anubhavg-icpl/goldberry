#!/usr/bin/env node
/**
 * Self-test of doctor.mjs (plain node + node:assert, no test framework):
 *
 *   node skills/goldberry-loop/tests/doctor.mjs
 *
 * Every check has a passing and a failing case. doctor.mjs runs as a child process in
 * temp projects that use the fake driver of fixtures/doctor/bin on PATH, the fake app of
 * fixtures/doctor/server.mjs and a fake pi; the last cases prove that a run writes nothing
 * into the project and that --dry-run probes nothing. The port cases run serve.mjs itself:
 * an app is started only on a free port, never on one another process holds. Exit 0 = every
 * case passed.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkNode } from "../scripts/doctor.mjs";
import { DiffEnvError, assertPortFree, busyPort, httpText, isSimpleSelector, matchesSimpleSelector, portOwner, portStatus, startApp, waitUntilReady } from "../scripts/serve.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCTOR = path.join(HERE, "..", "scripts", "doctor.mjs");
const FIXTURES = path.join(HERE, "fixtures", "doctor");
const BIN = path.join(FIXTURES, "bin");
/** Nothing listens on port 1: the connection is refused at once. */
const CLOSED = "http://127.0.0.1:1";
const DAY_MS = 24 * 60 * 60 * 1000;
/** How serve.mjs names the process holding a port: the platform's own tools say `pid N (node)`, or nothing does. */
const OWNER = `(?:pid \\d+ \\(node\\)|another process)`;

let passed = 0;
const failed = [];
async function test(name, fn) {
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

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "goldberry test",
  GIT_AUTHOR_EMAIL: "test@goldberry.dev",
  GIT_COMMITTER_NAME: "goldberry test",
  GIT_COMMITTER_EMAIL: "test@goldberry.dev",
};
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();
const head = (root) => git(root, "rev-parse", "HEAD").slice(0, 12);

const manifestJson = ({ settings = {}, ...top }) => `${JSON.stringify({ version: 1, settings, pages: [{ id: "home", path: "/" }], ...top }, null, 2)}\n`;

/** A temp project: gold/manifest.json (`manifest` is the file's text, null for none) in a git repository on `branch` (null: no repository) with one commit. */
function project({ manifest, settings = {}, branch = "main", commit = true, ...top } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-doctor-"));
  if (manifest !== null) {
    fs.mkdirSync(path.join(root, "gold"), { recursive: true });
    fs.writeFileSync(path.join(root, "gold", "manifest.json"), manifest ?? manifestJson({ settings, ...top }));
  } else fs.writeFileSync(path.join(root, "package.json"), "{}\n"); // something to commit
  if (branch !== null) {
    git(root, "init", "-q");
    git(root, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
    if (commit) {
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "init");
    }
  }
  return root;
}
const listing = (root) => fs.readdirSync(root, { recursive: true }).sort();

/** `node gold/scripts/doctor.mjs …` in `root` with the fake binaries on PATH: the exit code, the stderr lines, the checks in order, the summary line. */
function doctor(root, args = [], env = {}) {
  const out = spawnSync(process.execPath, [DOCTOR, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", PATH: `${BIN}${path.delimiter}${process.env.PATH}`, ...env },
  });
  const checks = [];
  for (const line of out.stderr.split("\n").filter(Boolean)) {
    const m = /^(ok|FAIL) (\w+): (.*)$/.exec(line);
    if (m) checks.push({ name: m[2], ok: m[1] === "ok", detail: m[3], fix: undefined });
    else if (/^fix: /.test(line) && checks.length > 0) checks.at(-1).fix = line.slice(5);
  }
  return { code: out.status, stdout: out.stdout, stderr: out.stderr, checks, summary: out.stdout.trim().split("\n").at(-1), check: (name) => checks.find((c) => c.name === name) };
}

/** The fixture app on a free port: { url, stop() }. */
async function startFixtureApp() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(FIXTURES, "server.mjs"), "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      await fetch(`${url}/`, { signal: AbortSignal.timeout(500) });
      break;
    } catch (error) {
      if (i >= 50) throw new Error(`the fixture app never answered at ${url}: ${error.message}`);
      await sleep(100);
    }
  }
  return { url, async stop() { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); } };
}

// --- cli -----------------------------------------------------------------------------------------

await test("cli: --help prints the usage with examples and exits 0; an unknown flag, a stray argument or a valueless --base exits 2", () => {
  const root = project();
  const help = spawnSync(process.execPath, [DOCTOR, "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:\s+node gold\/scripts\/doctor\.mjs/);
  assert.ok((help.stdout.match(/node gold\/scripts\/doctor\.mjs --/g) ?? []).length >= 3, help.stdout);
  for (const flag of ["base", "eye", "dry-run"]) assert.ok(help.stdout.includes(`--${flag} `), `--${flag} is documented`);
  assert.equal(help.stderr, "");
  const unknown = doctor(root, ["--bogus"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown flag --bogus/);
  assert.match(unknown.stderr, /Example: node gold\/scripts\/doctor\.mjs/);
  assert.equal(doctor(root, ["main"]).code, 2);
  assert.equal(doctor(root, ["--base"]).code, 2);
});

// --- node ----------------------------------------------------------------------------------------

await test("node: 20 and newer pass, 18 fails with the upgrade fix", () => {
  assert.deepEqual(checkNode("22.24.0"), { name: "node", ok: true, detail: "v22.24.0" });
  assert.equal(checkNode("20.0.0").ok, true);
  const old = checkNode("18.20.1");
  assert.equal(old.ok, false);
  assert.match(old.detail, /v18\.20\.1.*needs 20/);
  assert.match(old.fix, /install Node 20 or newer/);
  assert.equal(doctor(project()).check("node").detail, `v${process.versions.node}`);
});

// --- a clean project -----------------------------------------------------------------------------

await test("a clean project: node, driver, manifest, app, auth and base pass (7 with --eye), exit 0, and nothing is written", () => {
  const root = project({ settings: { app: { baseUrl: CLOSED, startCommand: "node server.mjs --port {port}" } } });
  const before = listing(root);
  const r = doctor(root);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.checks.map((c) => [c.name, c.ok]), [["node", true], ["driver", true], ["manifest", true], ["app", true], ["auth", true], ["base", true]]);
  assert.equal(r.check("driver").detail, `${BIN}/agent-browser (agent-browser 0.45.0)`);
  assert.equal(r.check("manifest").detail, "gold/manifest.json parses: 1 page(s), 0 role(s), 0 endpoint(s)");
  assert.match(r.check("app").detail, /^nothing answers at http:\/\/127\.0\.0\.1:1\/; app\.startCommand "node server\.mjs --port \{port\}" is set and starts the app$/);
  assert.equal(r.check("auth").detail, "no role has a storageState (every page is visited signed out)");
  assert.equal(r.check("base").detail, `settings.baseline.ref "main" resolves to commit ${head(root)}`);
  assert.equal(r.stdout, "doctor: 6 check(s), 0 failing\n", "the summary is the only stdout line");
  assert.equal(r.checks.some((c) => c.fix !== undefined), false, "a passing check has no fix line");
  const eye = doctor(root, ["--eye"]);
  assert.equal(eye.code, 0, eye.stderr);
  assert.equal(eye.check("vision").detail, `pi at ${BIN}/pi (model zai/glm-5.4)`);
  assert.equal(eye.stdout, "doctor: 7 check(s), 0 failing\n");
  assert.deepEqual(listing(root), before, "no run dir, no artifact, nothing written");
});

// --- driver --------------------------------------------------------------------------------------

await test("driver: $GOLDBERRY_AGENT_BROWSER names the binary unless settings.browser.binary does; a missing, a dead and a too-old binary fail with the pack's own hint", () => {
  const root = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true" } } });
  assert.equal(doctor(root, [], { GOLDBERRY_AGENT_BROWSER: "agent-browser-old" }).check("driver").ok, false);
  const old = doctor(root, [], { GOLDBERRY_AGENT_BROWSER: "agent-browser-old" }).check("driver");
  assert.match(old.detail, /^agent-browser 0\.43\.0 is too old: goldberry needs 0\.44\.0 or newer$/);
  assert.match(old.fix, /npm install -g agent-browser@latest && agent-browser install \(goldberry needs 0\.44\.0 or newer\); goldberry never installs it$/);
  const dead = doctor(root, [], { GOLDBERRY_AGENT_BROWSER: "agent-browser-dead" }).check("driver");
  assert.equal(dead.ok, false);
  assert.match(dead.detail, /--version answered "" instead of "agent-browser X\.Y\.Z"/);
  const missing = doctor(root, [], { GOLDBERRY_AGENT_BROWSER: "/nonexistent/agent-browser" }).check("driver");
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /agent-browser binary not found or not executable: \/nonexistent\/agent-browser/);
  assert.equal(missing.fix, "npm install -g agent-browser && agent-browser install; goldberry never installs it");
  // a configured binary wins over the environment, as in a11y and diff
  const configured = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true" }, browser: { binary: path.join(BIN, "agent-browser") } } });
  const won = doctor(configured, [], { GOLDBERRY_AGENT_BROWSER: "agent-browser-dead" });
  assert.equal(won.check("driver").detail, `${BIN}/agent-browser (agent-browser 0.45.0)`);
  assert.equal(won.code, 0, won.stderr);
});

// --- manifest ------------------------------------------------------------------------------------

await test("manifest: a missing, an invalid and a page-less manifest fail with their message while the other checks still run", () => {
  const none = doctor(project({ manifest: null }), ["--base", "HEAD"]);
  assert.equal(none.code, 2);
  assert.deepEqual(none.checks.map((c) => c.name), ["node", "driver", "manifest", "base"]);
  assert.match(none.check("manifest").detail, /manifest not found: gold\/manifest\.json/);
  assert.match(none.check("manifest").fix, /make gold\/manifest\.json valid as the message says/);
  assert.equal(none.check("base").ok, true, "--base needs no manifest");
  assert.equal(none.stdout, "doctor: 4 check(s), 1 failing, 3 not checked (gold/manifest.json did not load)\n");
  assert.match(doctor(project({ manifest: "{ not json" })).check("manifest").detail, /manifest is not valid JSON: gold\/manifest\.json/);
  const empty = doctor(project({ manifest: manifestJson({ pages: [] }) }));
  assert.equal(empty.code, 2);
  assert.match(empty.check("manifest").detail, /gold\/manifest\.json parses but lists no page$/);
  assert.match(empty.check("manifest").fix, /add at least one page to gold\/manifest\.json/);
  assert.deepEqual(empty.checks.map((c) => c.name), ["node", "driver", "manifest", "app", "auth", "base"], "no ready check while nothing answers");
  assert.equal(empty.summary, "doctor: 6 check(s), 2 failing", "the page-less manifest and an app nothing starts");
});

// --- app -----------------------------------------------------------------------------------------

await test("app: nothing answering without app.startCommand fails (and skips ready); a running app passes on any status", async () => {
  const down = doctor(project({ settings: { app: { baseUrl: CLOSED, startCommand: null } } }));
  const a = down.check("app");
  assert.equal(a.ok, false);
  assert.equal(a.detail, `nothing answers at ${CLOSED}/ and app.startCommand is not set`);
  assert.match(a.fix, /start the app yourself, or set app\.startCommand in gold\/manifest\.json/);
  assert.equal(down.check("ready"), undefined, "no ready check while the app is down");
  assert.equal(down.code, 2);
  const app = await startFixtureApp();
  try {
    const up = doctor(project({ settings: { app: { baseUrl: app.url, startCommand: null } } }));
    assert.equal(up.check("app").detail, `${app.url}/ answers 200`);
    assert.equal(up.code, 0, up.stderr);
    // any status answers, so /nowhere is an app too; goldberry still cannot call a 404 page ready
    const nowhere = doctor(project({ settings: { app: { baseUrl: app.url, startCommand: null, readyPath: "/nowhere" } } }));
    assert.equal(nowhere.check("app").ok, true);
    assert.equal(nowhere.check("app").detail, `${app.url}/nowhere answers 404`);
    assert.equal(nowhere.check("ready").ok, false);
  } finally {
    await app.stop();
  }
});

// --- ready ---------------------------------------------------------------------------------------

await test("ready: app.ready.text and the #id, .class and tag selectors pass on the ready page and fail elsewhere; any other selector form fails", async () => {
  const app = await startFixtureApp();
  try {
    const ready = (readyKeys, readyPath = "/") => doctor(project({ settings: { app: { baseUrl: app.url, startCommand: null, readyPath, ready: readyKeys } } }));
    const both = ready({ text: "Northwind is ready", selector: "#app" });
    assert.equal(both.code, 0, both.stderr);
    assert.equal(both.check("ready").detail, `${app.url}/ shows app.ready.text "Northwind is ready" and app.ready.selector "#app"`);
    for (const selector of [".shell", ".main", "main", "h1", "button"]) assert.equal(ready({ selector }).check("ready").ok, true, selector);
    assert.equal(ready({ selector: "form" }, "/login").check("ready").ok, true);
    const noKeys = ready({});
    assert.match(noKeys.check("ready").detail, /^http:\/\/.*\/ answers 200 \(app\.ready\.text and app\.ready\.selector are not set: the answer is all that is waited for\)$/);
    const text = ready({ text: "Dashboard" }).check("ready");
    assert.equal(text.ok, false);
    assert.match(text.detail, /^http:\/\/.*\/ answers 200 but app\.ready\.text "Dashboard" is not in the HTML it serves \(\d+ bytes\)$/);
    assert.match(text.fix, /HTML the server sends at app\.readyPath contains app\.ready\.text once the app is usable/);
    const selector = ready({ selector: "#app" }, "/login").check("ready");
    assert.equal(selector.ok, false);
    assert.match(selector.detail, /app\.ready\.selector "#app" is not in the HTML it serves/);
    for (const form of ["form[name=login]", "#app > h1", "[data-testid=app]", "input[type=submit]", "main.shell"]) {
      const other = ready({ text: "Northwind", selector: form }).check("ready");
      assert.equal(other.ok, false, JSON.stringify(form));
      assert.equal(other.detail, `app.ready.selector ${JSON.stringify(form)} is not one of the forms checked without a browser (#id, .class, tag)`);
      assert.match(other.fix, /use #id, \.class or a tag name in app\.ready\.selector/);
    }
    const error = ready({}, "/error").check("ready");
    assert.equal(error.ok, false);
    assert.match(error.detail, /\/error answers 500: goldberry waits for a 2xx or 3xx from app\.readyPath before it drives the app$/);
    // while the app is down only the selector form is checked: serve.mjs would refuse to start the app
    const down = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true", ready: { selector: "form[name=login]" } } } });
    assert.equal(doctor(down).check("ready").ok, false);
    assert.equal(doctor(down).check("app").ok, true);
    assert.equal(doctor(project({ settings: { app: { baseUrl: CLOSED, startCommand: "true", ready: { selector: "#app" } } } })).check("ready"), undefined);
  } finally {
    await app.stop();
  }
});

await test("serve: the simple-selector matcher reads id and class attributes in every quoting style and tags whatever their case", async () => {
  assert.deepEqual(["#a", ".b", "c", "INPUT", "form[name=login]", "#a > .b", "[x]", "", ".a.b"].map(isSimpleSelector), [true, true, true, true, false, false, false, false, false]);
  const app = await startFixtureApp();
  try {
    const html = await (await fetch(`${app.url}/forms`)).text();
    for (const s of ["#one", "#two", ".a", ".b", ".c", "div", "span", "input", "INPUT", "Input"]) assert.equal(matchesSimpleSelector(html, s), true, s);
    for (const s of ["#three", ".d", "form", "#one #two", "div.a", "*", ""]) assert.equal(matchesSimpleSelector(html, s), false, s);
  } finally {
    await app.stop();
  }
  // data-id is not id, and a class is a whole token
  const html = '<p data-id="one" data-class="a b" class="one-x a-b">x</p>';
  for (const s of ["#one", ".a", ".b"]) assert.equal(matchesSimpleSelector(html, s), false, s);
  assert.equal(matchesSimpleSelector(html, ".one-x"), true);
});

// --- port: an app is started only on a free port ------------------------------------------------

await test("port: startApp refuses a port another process holds with the environment error naming the port and its owner, and never runs the start command; with app.startCommand null that server is the one waited for", async () => {
  const occupier = await startFixtureApp();
  try {
    const port = Number(new URL(occupier.url).port);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "goldberry-doctor-port-"));
    const start = () =>
      startApp({
        command: `${process.execPath} -e "require('node:fs').writeFileSync('started.txt', '')"`,
        port,
        cwd,
        readyUrl: occupier.url,
        readyPath: "/",
        timeoutMs: 1000,
      });
    const error = await start().catch((e) => e);
    assert.ok(error instanceof DiffEnvError, String(error));
    assert.equal(
      error.message,
      `${busyPort(port, portOwner(port))}. Stop that process, or set app.startCommand to null in gold/manifest.json to test a server you start yourself.`,
    );
    assert.match(error.message, new RegExp(`^port ${port} is already in use by ${OWNER}: goldberry starts the app itself when app\\.startCommand is set`));
    assert.equal(fs.existsSync(path.join(cwd, "started.txt")), false, "the start command was never spawned");
    // app.startCommand null: the server the user started is adopted, as before
    await waitUntilReady(occupier.url, 1000);
  } finally {
    await occupier.stop();
  }
});

await test("port: a free port starts the app exactly as before, and stop() releases it: assertPortFree passes at once on the port an app was just stopped on", async () => {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const app = await startApp({ command: `${process.execPath} ${path.join(FIXTURES, "server.mjs")} --port {port}`, port, cwd: FIXTURES, readyUrl: url, readyPath: "/", timeoutMs: 10000 });
  assert.deepEqual(Object.keys(app).sort(), ["pid", "port", "stop", "url"]);
  assert.ok(app.pid > 0);
  assert.equal(app.url, `${url}/`);
  assert.equal(app.port, port);
  assert.equal((await httpText(`${url}/`)).status, 200);
  assert.deepEqual(await portStatus(port, "127.0.0.1"), { free: false }, "the started app holds the port");
  await app.stop();
  await assertPortFree(port, "127.0.0.1");
  assert.deepEqual(await portStatus(port, "127.0.0.1"), { free: true });
  assert.equal(await httpText(`${url}/`), null, "nothing answers any more");
});

await test("app: with app.startCommand set doctor fails while another process holds the app port, naming the port, its owner and the fix, and judges no page; with it null the answering app passes", async () => {
  const app = await startFixtureApp();
  try {
    const port = Number(new URL(app.url).port);
    const held = doctor(project({ settings: { app: { baseUrl: app.url, startCommand: "node server.mjs --port {port}" } } }));
    const a = held.check("app");
    assert.equal(held.code, 2);
    assert.equal(a.ok, false);
    assert.equal(a.detail, busyPort(port, portOwner(port)));
    assert.equal(a.fix, "stop that process, or set app.startCommand to null in gold/manifest.json to test a server you start yourself, then run doctor again");
    assert.equal(held.check("ready"), undefined, "no page is judged while another process holds the port");
    assert.deepEqual(held.checks.map((c) => c.name), ["node", "driver", "manifest", "app", "auth", "base"]);
    assert.equal(held.summary, "doctor: 6 check(s), 1 failing");
    const own = doctor(project({ settings: { app: { baseUrl: app.url, startCommand: null } } }));
    assert.equal(own.check("app").detail, `${app.url}/ answers 200`);
    assert.equal(own.code, 0, own.stderr);
  } finally {
    await app.stop();
  }
});

// --- auth ----------------------------------------------------------------------------------------

await test("auth: every storageState file must exist and, when settings.auth.maxAgeDays is set, be younger than that", () => {
  const roles = [{ id: "admin", storageState: "gold/auth/admin.json" }, { id: "viewer", storageState: "gold/auth/viewer.json" }];
  const root = project({ manifest: manifestJson({ roles }) });
  const authDir = path.join(root, "gold", "auth");
  fs.mkdirSync(authDir);
  const file = (name, ageDays = 0) => {
    const target = path.join(authDir, name);
    fs.writeFileSync(target, '{"cookies":[],"origins":[]}\n');
    const at = new Date(Date.now() - ageDays * DAY_MS);
    fs.utimesSync(target, at, at);
  };
  file("admin.json");
  const missing = doctor(root).check("auth");
  assert.equal(missing.ok, false);
  assert.equal(missing.detail, 'role "viewer": gold/auth/viewer.json does not exist');
  assert.match(missing.fix, /sign in as that role and save the storage state again \(agent-browser state save gold\/auth\/<role>\.json/);
  file("viewer.json", 30);
  // no max age in the defaults: existence is all that is checked
  assert.equal(doctor(root).check("auth").detail, "2 storageState file(s), newest 0 day(s) old");
  const aged = project({ manifest: manifestJson({ settings: { auth: { maxAgeDays: 7 } }, roles: roles.slice(0, 1) }) });
  fs.mkdirSync(path.join(aged, "gold", "auth"), { recursive: true });
  fs.cpSync(path.join(authDir, "admin.json"), path.join(aged, "gold", "auth", "admin.json"));
  const old = new Date(Date.now() - 12 * DAY_MS);
  fs.utimesSync(path.join(aged, "gold", "auth", "admin.json"), old, old);
  const stale = doctor(aged).check("auth");
  assert.equal(stale.ok, false);
  assert.match(stale.detail, /^role "admin": gold\/auth\/admin\.json is 12 day\(s\) old \(max 7\)$/);
  fs.utimesSync(path.join(aged, "gold", "auth", "admin.json"), new Date(), new Date());
  assert.equal(doctor(aged).check("auth").detail, "1 storageState file(s), newest 0 day(s) old (max 7)");
});

// --- base ----------------------------------------------------------------------------------------

await test("base: --base REF and main pass; master alone fails with \"pass --base master or rename the branch to main\"; no commit, no repository and a custom settings.baseline.ref", () => {
  const main = project();
  assert.equal(doctor(main, ["--base", "HEAD"]).check("base").detail, `--base HEAD resolves to commit ${head(main)}`);
  const bad = doctor(main, ["--base", "nope"]).check("base");
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /^--base nope does not resolve to a commit$/);
  assert.match(bad.fix, /pass a ref that exists/);
  // a repository whose only branch is master
  const master = project({ branch: "master" });
  const m = doctor(master).check("base");
  assert.equal(m.ok, false);
  assert.equal(m.detail, "neither main nor origin/main exists but master does");
  assert.equal(m.fix, "pass --base master or rename the branch to main");
  assert.equal(doctor(master, ["--base", "master"]).check("base").ok, true);
  // origin/main alone is a base too
  git(master, "update-ref", "refs/remotes/origin/main", git(master, "rev-parse", "HEAD"));
  assert.match(doctor(master).check("base").detail, /^origin\/main resolves to commit [0-9a-f]{12} \(main itself is not checked out\)$/);
  assert.match(doctor(project({ commit: false })).check("base").detail, /^the repository has no commit yet$/);
  assert.match(doctor(project({ branch: null })).check("base").detail, /^not a git repository \(no main, origin\/main or master\)$/);
  assert.equal(doctor(project({ branch: "develop", settings: { baseline: { ref: "develop" } } })).check("base").ok, true);
  const custom = doctor(project({ settings: { baseline: { ref: "develop" } } })).check("base");
  assert.equal(custom.ok, false);
  assert.match(custom.detail, /^settings\.baseline\.ref "develop" does not resolve to a commit$/);
});

// --- vision --------------------------------------------------------------------------------------

await test("vision: only with --eye; a missing binary fails with the pack's install hint and nothing is installed", () => {
  const root = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true" } } });
  assert.equal(doctor(root).check("vision"), undefined);
  assert.equal(doctor(root, ["--eye"]).check("vision").detail, `pi at ${BIN}/pi (model zai/glm-5.4)`);
  const missing = doctor(root, ["--eye"], { GOLDBERRY_VISION_BIN: "/nonexistent/pi" });
  const v = missing.check("vision");
  assert.equal(missing.code, 2);
  assert.equal(v.ok, false);
  assert.match(v.detail, /^vision provider "pi" is selected but its binary "pi" was not found \(GOLDBERRY_VISION_BIN=\/nonexistent\/pi\); unset it or point it at an executable\. Install it with `npm i -g --ignore-scripts @earendil-works\/pi-coding-agent@1\.10\.0`/);
  assert.equal(v.fix, "install the provider yourself (npm i -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0) or point settings.vision.primary.command at your vision CLI; goldberry never installs anything");
  // claude's hint, whatever is installed on this machine: the command names a binary that exists nowhere
  const claude = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true" }, vision: { primary: { provider: "claude", command: "no-such-vision-cli -p {prompt}" } } } });
  const c = doctor(claude, ["--eye"]).check("vision");
  assert.equal(c.ok, false);
  assert.match(c.detail, /^vision provider "claude" is selected but its binary "no-such-vision-cli" was not found on PATH/);
  assert.equal(c.fix, "install the provider yourself (npm i -g @anthropic-ai/claude-code) or point settings.vision.primary.command at your vision CLI; goldberry never installs anything");
  // a command template names the binary
  const templated = project({ settings: { app: { baseUrl: CLOSED, startCommand: "true" }, vision: { primary: { provider: "claude", command: "agent-browser -p {prompt}" } } } });
  assert.equal(doctor(templated, ["--eye"]).check("vision").detail, `claude at ${BIN}/agent-browser (model zai/glm-5.4)`, "the model is the merged settings.vision.primary.model");
  assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
});

// --- dry run -------------------------------------------------------------------------------------

await test("--dry-run lists the checks with what each would probe, writes nothing, exits 0 even where a probe would fail", () => {
  const root = project({ settings: { app: { baseUrl: CLOSED, startCommand: "node server.mjs --port {port}", ready: { selector: "#app" } } } });
  const before = listing(root);
  const r = spawnSync(process.execPath, [DOCTOR, "--dry-run", "--eye", "--base", "main"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", PATH: `${BIN}${path.delimiter}${process.env.PATH}`, GOLDBERRY_AGENT_BROWSER: "/nonexistent/agent-browser" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stderr.split("\n").filter(Boolean), [
    "dry run: nothing is probed and nothing is written",
    `would check node: v${process.versions.node} against 20`,
    "would check driver: /nonexistent/agent-browser --version",
    "would check manifest: gold/manifest.json parses and lists a page",
    `would check app: port 1 on 127.0.0.1 free for app.startCommand "node server.mjs --port {port}" (goldberry starts the app itself)`,
    `would check ready: app.ready.selector "#app" in the HTML of ${CLOSED}/`,
    "would check auth: nothing (no role has a storageState)",
    "would check base: --base main resolves to a commit",
    "would check vision: the pi binary on PATH",
  ]);
  assert.equal(r.stdout, "doctor: DRY-RUN 8 check(s) listed, nothing probed\n");
  assert.deepEqual(listing(root), before, "a dry run writes nothing");
  const broken = project({ manifest: "{ not json" });
  const b = spawnSync(process.execPath, [DOCTOR, "--dry-run"], { cwd: broken, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(b.status, 2);
  assert.match(b.stderr, /error: manifest is not valid JSON: gold\/manifest\.json/);
});

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed.length} failed${failed.length ? `\nfailed: ${failed.join("; ")}` : ""}`);
process.exitCode = failed.length > 0 ? 1 : 0;
