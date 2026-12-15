#!/usr/bin/env node
/**
 * doctor.mjs — one read-only answer to "is this project worth driving?"
 *
 *   node gold/scripts/doctor.mjs [--base REF] [--eye] [--dry-run]
 *
 * Run it first whenever a run looks wrong. A frame that ends in ENV-ERROR runs
 * it with its own --base and --eye and prints the lines after the stage lines.
 * doctor never writes (no run dir, no artifact), never starts or installs
 * anything: it reads, asks and reports.
 *
 * One line per check (stderr), `<ok|FAIL> <name>: <detail>`, every FAIL followed
 * by `fix: <what a human does>`:
 *   node      Node >= 20
 *   driver    the agent-browser the scripts spawn (settings.browser.binary, else
 *             $GOLDBERRY_AGENT_BROWSER, else agent-browser on PATH) answers --version
 *   manifest  gold/manifest.json parses and lists a page
 *   app       with app.startCommand set: the app port is free, since goldberry
 *             starts the app itself and never tests a server it did not start;
 *             with it null: something answers at app.baseUrl + app.readyPath (GET, any status)
 *   ready     while the app answers: app.readyPath answers 2xx/3xx and the page
 *             shows app.ready.text / matches app.ready.selector (#id, .class or
 *             tag only: there is no DOM parser); without the keys the answer is enough
 *   auth      every roles[].storageState file exists and, when the manifest sets
 *             settings.auth.maxAgeDays, is younger than that many days
 *   base      with --base REF: REF resolves to a commit; without: main or
 *             origin/main exists (master alone fails)
 *   vision    only with --eye: the primary provider's binary exists (never installed here)
 * The last line (stdout) is `doctor: <n> check(s), <m> failing`. Checks that need
 * the manifest are left out when it does not load, and the last line says so.
 * Exit codes: 0 every check passed, 2 otherwise (a usage error too). doctor has
 * no run, so it prints no `run <id>` line. --dry-run lists the checks and probes nothing.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ConfigError, DEFAULT_SETTINGS, EXIT, color, fail, loadManifest, log, parseArgs } from "./common.mjs";
import { BrowserEnvError, checkVersion, resolveBinary } from "./ab.mjs";
import { PORT_FIX, busyPort, hostOf, httpText, isSimpleSelector, joinUrl, portOf, portOwner, portStatus, readyKeys, readyProblem } from "./serve.mjs";
import { getProvider } from "./vision/providers-index.mjs";
import { CLAUDE_INSTALL_HINT } from "./vision/providers-claude.mjs";
import { PI_INSTALL_HINT } from "./vision/providers-pi.mjs";
import { VisionEnvError } from "./vision/types.mjs";

const MIN_NODE = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How a human installs each vision provider (goldberry only prints it). */
const INSTALL_HINTS = { pi: PI_INSTALL_HINT, claude: CLAUDE_INSTALL_HINT };
const SELECTOR_FIX =
  "use #id, .class or a tag name in app.ready.selector, one that the ready app serves at app.readyPath (goldberry matches the HTML it is sent and has no DOM parser), or remove the key";
const TEXT_FIX =
  "make sure the HTML the server sends at app.readyPath contains app.ready.text once the app is usable (goldberry checks it without a browser: text rendered client-side will not do), or remove the key";
const FORMS = "(#id, .class, tag)";

const SPEC = {
  name: "doctor",
  summary: [
    "One read-only answer to \"is this project worth driving?\": node, the browser driver, gold/manifest.json,",
    "the app (a free port to start it, or an answer when you start it yourself) and its app.ready keys, the auth files,",
    "the base ref and (with --eye) the vision provider.",
    "Never writes, never starts or installs anything; run it first whenever a run looks wrong.",
  ].join("\n"),
  flags: {
    base: { type: "string", meaning: "check that REF resolves to a commit (default: main or origin/main must exist; master alone fails)" },
    eye: { type: "bool", meaning: "also check that the primary vision provider's binary exists (never installed here)" },
    "dry-run": { type: "bool", meaning: "list the checks and what each would probe; probe nothing, write nothing" },
  },
  examples: ["--base main", "--eye --base main", "--base HEAD", "--dry-run"],
};

const ok = (name, detail) => ({ name, ok: true, detail });
const bad = (name, detail, fix) => ({ name, ok: false, detail, fix });
const short = (sha) => sha.slice(0, 12);
const shown = (file) => file.split(path.sep).join("/");

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/** @param {string} [version] a Node version, e.g. "22.24.0" */
export function checkNode(version = process.versions.node) {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE
    ? ok("node", `v${version}`)
    : bad("node", `v${version} (goldberry needs ${MIN_NODE} or newer)`, `install Node ${MIN_NODE} or newer (nvm install ${MIN_NODE}, or a package from nodejs.org), then run doctor again`);
}

/** The same lookup a11y and diff use: a configured settings.browser.binary wins, else $GOLDBERRY_AGENT_BROWSER, else agent-browser on PATH. */
function checkDriver(root, settings) {
  const binary = settings.browser.binary === DEFAULT_SETTINGS.browser.binary ? undefined : settings.browser.binary;
  try {
    const file = resolveBinary({ binary, cwd: root });
    return ok("driver", `${file} (agent-browser ${checkVersion(file, root).join(".")})`);
  } catch (error) {
    if (!(error instanceof BrowserEnvError)) throw error;
    // the bare error text on the detail line; the hint (already part of error.message) is the fix
    return bad("driver", String(error.reason ?? error.message).replace(/\s*\n\s*/g, "; "), `${error.hint}; goldberry never installs it`);
  }
}

/** The manifest and its settings, or the ConfigError that stopped them; either way the warnings loadManifest held are printed. */
function readManifest(root) {
  try {
    return { manifest: loadManifest(root) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { error };
  } finally {
    log.flush();
  }
}

function checkManifest(root, { manifest, error }) {
  if (error) {
    return bad(
      "manifest",
      error.message,
      "make gold/manifest.json valid as the message says (a fresh copy comes from the goldberry gold/ templates, or GOLDBERRY_MANIFEST points elsewhere), then run doctor again",
    );
  }
  const file = shown(path.relative(root, manifest.path));
  if (manifest.pages.length === 0) {
    return bad("manifest", `${file} parses but lists no page`, `add at least one page to ${file}, e.g. { "id": "home", "path": "/" }, then run doctor again`);
  }
  return ok("manifest", `${file} parses: ${manifest.pages.length} page(s), ${manifest.roles.length} role(s), ${manifest.endpoints.length} endpoint(s)`);
}

/**
 * With app.startCommand set goldberry starts the app itself, so the app port must
 * be free: the `app` failure when another process holds it or it cannot be bound,
 * else null. With app.startCommand null the server the user started is waited for,
 * so nothing is checked here.
 */
async function checkAppPort(settings) {
  if (!settings.app.startCommand) return null;
  const port = portOf(settings.app.baseUrl, settings.ports.candidate);
  const { free, error } = await portStatus(port, hostOf(settings.app.baseUrl));
  if (free) return null;
  if (error) return bad("app", `port ${port} cannot be bound for the app: ${error.message}`, `change the port in gold/manifest.json so goldberry can bind it, then run doctor again`);
  return bad("app", busyPort(port, portOwner(port)), `${PORT_FIX}, then run doctor again`);
}

/** `page` is what app.baseUrl + app.readyPath answered ({ status, text }) or null; called only while the app port is free (checkAppPort). */
function checkApp(settings, page) {
  const url = joinUrl(settings.app.baseUrl, settings.app.readyPath);
  if (page) return ok("app", `${url} answers ${page.status}`);
  if (settings.app.startCommand) {
    return ok("app", `nothing answers at ${url}; app.startCommand ${JSON.stringify(settings.app.startCommand)} is set and starts the app`);
  }
  return bad(
    "app",
    `nothing answers at ${url} and app.startCommand is not set`,
    "start the app yourself, or set app.startCommand in gold/manifest.json ({port} becomes settings.ports.candidate), then run doctor again",
  );
}

/** @returns {Array<{ name: string, ok: boolean, detail: string, fix?: string }>} empty while the app is down and its app.ready.selector is well-formed */
function checkReady(settings, page) {
  const url = joinUrl(settings.app.baseUrl, settings.app.readyPath);
  const ready = readyKeys(settings.app.ready);
  const unsupported = ready?.selector && !isSimpleSelector(ready.selector) ? ready.selector : null;
  if (!page) {
    // serve.mjs refuses to start an app whose app.ready.selector it could not match: say so now
    return unsupported ? [bad("ready", `app.ready.selector ${JSON.stringify(unsupported)} is not one of the forms checked without a browser ${FORMS}`, SELECTOR_FIX)] : [];
  }
  if (page.status < 200 || page.status >= 400) {
    return [
      bad(
        "ready",
        `${url} answers ${page.status}: goldberry waits for a 2xx or 3xx from app.readyPath before it drives the app`,
        "point app.readyPath at a path the app serves once it is up (200), or fix the app so that path answers",
      ),
    ];
  }
  if (!ready) {
    return [ok("ready", `${url} answers ${page.status} (app.ready.text and app.ready.selector are not set: the answer is all that is waited for)`)];
  }
  if (unsupported) {
    return [bad("ready", `app.ready.selector ${JSON.stringify(unsupported)} is not one of the forms checked without a browser ${FORMS}`, SELECTOR_FIX)];
  }
  const missing = readyProblem(page.text, ready);
  if (!missing) return [ok("ready", `${url} shows ${describeReady(ready)}`)];
  return [bad("ready", `${url} answers ${page.status} but ${missing} is not in the HTML it serves (${page.text.length} bytes)`, missing.startsWith("app.ready.text") ? TEXT_FIX : SELECTOR_FIX)];
}

const describeReady = (ready) => {
  const { text, selector } = readyKeys(ready);
  return [
    text ? `app.ready.text ${JSON.stringify(text)}` : null,
    selector ? `app.ready.selector ${JSON.stringify(selector)}` : null,
  ]
    .filter(Boolean)
    .join(" and ");
};

/** Every role's storageState file exists and is younger than settings.auth.maxAgeDays when the manifest sets it. */
function checkAuth(root, manifest, settings) {
  const roles = manifest.roles.filter((role) => role.storageState);
  if (roles.length === 0) return ok("auth", "no role has a storageState (every page is visited signed out)");
  const maxAgeDays = typeof settings.auth?.maxAgeDays === "number" ? settings.auth.maxAgeDays : null;
  const problems = [];
  let newest = Infinity;
  for (const role of roles) {
    const file = path.resolve(root, role.storageState);
    if (!fs.existsSync(file)) {
      problems.push(`role "${role.id}": ${role.storageState} does not exist`);
      continue;
    }
    const age = (Date.now() - fs.statSync(file).mtimeMs) / DAY_MS;
    newest = Math.min(newest, age);
    if (maxAgeDays !== null && age > maxAgeDays) problems.push(`role "${role.id}": ${role.storageState} is ${Math.floor(age)} day(s) old (max ${maxAgeDays})`);
  }
  if (problems.length > 0) {
    return bad(
      "auth",
      problems.join("; "),
      "sign in as that role and save the storage state again (agent-browser state save gold/auth/<role>.json from a signed-in Chrome), or remove storageState from the role",
    );
  }
  return ok("auth", `${roles.length} storageState file(s), newest ${Math.floor(newest)} day(s) old${maxAgeDays === null ? "" : ` (max ${maxAgeDays})`}`);
}

/** The commit `ref` points at, or null when it does not resolve; `error` is set when git itself could not run. */
function commitOf(root, ref) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root, encoding: "utf8" });
  return { sha: result.status === 0 ? result.stdout.trim() : null, error: result.error ? result.error.message : null };
}

function checkBase(root, settings, base) {
  if (base !== undefined) {
    const { sha, error } = commitOf(root, base);
    if (sha) return ok("base", `--base ${base} resolves to commit ${short(sha)}`);
    if (error) return bad("base", `git could not run (${error})`, "install git, then run doctor again");
    return bad("base", `--base ${base} does not resolve to a commit`, "pass a ref that exists (git branch --all; fetch first), or create it");
  }
  const ref = settings.baseline.ref;
  const main = commitOf(root, ref);
  if (main.sha) return ok("base", `settings.baseline.ref "${ref}" resolves to commit ${short(main.sha)}`);
  if (main.error) return bad("base", `git could not run (${main.error})`, "install git, then run doctor again");
  if (ref !== "main") {
    return bad("base", `settings.baseline.ref "${ref}" does not resolve to a commit`, "pass --base REF, or set settings.baseline.ref to a ref that exists");
  }
  const origin = commitOf(root, "origin/main");
  if (origin.sha) return ok("base", `origin/main resolves to commit ${short(origin.sha)} (main itself is not checked out)`);
  if (commitOf(root, "master").sha) return bad("base", "neither main nor origin/main exists but master does", "pass --base master or rename the branch to main");
  const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, encoding: "utf8" });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return bad("base", "not a git repository (no main, origin/main or master)", "run doctor in the project root of a git repository, or pass --base REF");
  }
  return bad("base", "the repository has no commit yet", "commit once (git add -A && git commit), then run doctor again: the baseline is built from a commit");
}

/** Only with --eye. Nothing is installed: the message says how a human does it. */
function checkVision(settings) {
  const kind = settings.vision.primary.provider;
  try {
    const primary = getProvider(settings.vision, "primary");
    return ok("vision", `${primary.name} at ${primary.resolveBinary()} (model ${primary.model || "chosen by the CLI"})`);
  } catch (error) {
    if (!(error instanceof VisionEnvError)) throw error;
    const hint = INSTALL_HINTS[kind];
    return bad(
      "vision",
      error.message,
      hint
        ? `install the provider yourself (${hint}) or point settings.vision.primary.command at your vision CLI; goldberry never installs anything`
        : "set settings.vision.primary.provider to pi or claude, and its command to one that exists",
    );
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

/**
 * Every check that applies: { results, skipped, summary, exitCode }. `skipped`
 * names the checks that need the manifest when it did not load.
 */
export async function runDoctor({ root = process.cwd(), base, eye = false } = {}) {
  const loaded = readManifest(root);
  const settings = loaded.manifest?.settings ?? DEFAULT_SETTINGS;
  const results = [checkNode(), checkDriver(root, settings), checkManifest(root, loaded)];
  const skipped = [];
  if (loaded.manifest) {
    // while another process holds the app port nothing is asked of it: no page is judged
    const held = await checkAppPort(settings);
    const page = held ? null : await httpText(joinUrl(settings.app.baseUrl, settings.app.readyPath));
    results.push(...(held ? [held] : [checkApp(settings, page), ...checkReady(settings, page)]), checkAuth(root, loaded.manifest, settings));
  } else {
    skipped.push(...["app", "ready", "auth"], ...(base === undefined ? ["base"] : []));
  }
  if (base !== undefined || loaded.manifest) results.push(checkBase(root, settings, base));
  if (eye) results.push(checkVision(settings));
  const failing = results.filter((r) => !r.ok).length;
  const summary = `doctor: ${results.length} check(s), ${failing} failing${skipped.length ? `, ${skipped.length} not checked (gold/manifest.json did not load)` : ""}`;
  return { results, skipped, summary, exitCode: failing === 0 ? EXIT.OK : EXIT.USAGE };
}

/** `--dry-run`: what each check would probe, as lines; the first line says it is a dry run. */
function dryRunPlan(root, manifest, base, eye) {
  const { settings } = manifest;
  const file = shown(path.relative(root, manifest.path));
  const url = joinUrl(settings.app.baseUrl, settings.app.readyPath);
  const binary = settings.browser.binary === DEFAULT_SETTINGS.browser.binary ? process.env.GOLDBERRY_AGENT_BROWSER || "agent-browser" : settings.browser.binary;
  const app = settings.app.startCommand
    ? `port ${portOf(settings.app.baseUrl, settings.ports.candidate)} on ${hostOf(settings.app.baseUrl)} free for app.startCommand ${JSON.stringify(settings.app.startCommand)} (goldberry starts the app itself)`
    : `GET ${url} (any status answers)`;
  const ready = readyKeys(settings.app.ready);
  const roles = manifest.roles.filter((role) => role.storageState);
  return [
    "dry run: nothing is probed and nothing is written",
    `would check node: v${process.versions.node} against ${MIN_NODE}`,
    `would check driver: ${binary} --version`,
    `would check manifest: ${file} parses and lists a page`,
    `would check app: ${app}`,
    `would check ready: ${ready ? `${describeReady(ready)} in the HTML of ${url}` : `only the HTTP answer of ${url} (app.ready.text and app.ready.selector are not set)`}`,
    `would check auth: ${roles.length ? roles.map((role) => `${role.storageState} (role ${role.id})`).join(", ") : "nothing (no role has a storageState)"}`,
    `would check base: ${base !== undefined ? `--base ${base} resolves to a commit` : `settings.baseline.ref "${settings.baseline.ref}" or origin/main resolves to a commit`}`,
    ...(eye ? [`would check vision: the ${settings.vision.primary.provider} binary on PATH`] : []),
  ];
}

async function main(argv = process.argv.slice(2)) {
  const { values, unknown, help } = parseArgs(argv, SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return fail(`unknown argument: ${unknown[0]}`);
  const root = process.cwd();
  const base = values.base;
  const eye = values.eye === true;
  if (values["dry-run"] === true) {
    const loaded = readManifest(root);
    if (loaded.error) return fail(loaded.error.message);
    const plan = dryRunPlan(root, loaded.manifest, base, eye);
    plan.forEach((line) => log.info(line));
    process.stdout.write(`doctor: DRY-RUN ${plan.length - 1} check(s) listed, nothing probed\n`);
    return EXIT.OK;
  }
  const { results, summary, exitCode } = await runDoctor({ root, base, eye });
  for (const r of results) {
    log.raw(`${r.ok ? color.green("ok") : color.red("FAIL")} ${r.name}: ${r.detail}`);
    if (!r.ok) log.raw(`fix: ${r.fix}`);
  }
  process.stdout.write(`${summary}\n`);
  return exitCode;
}

// Start (only when run as a script; importing runDoctor from another module must not execute it)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await main();
  process.exitCode = code;
}
