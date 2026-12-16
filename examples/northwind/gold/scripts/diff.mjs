#!/usr/bin/env node
/**
 * diff.mjs — baseline vs candidate: screenshots, ARIA snapshots, API responses.
 *
 *   node gold/scripts/diff.mjs [--base REF] [--run-id ID] [--only pages,api] [--pages a,b]
 *     [--baseline DIR] [--save-baseline] [--experiments <flags|all>] [--noise-mask]
 *     [--url URL] [--from-run ID] [--roles a,b] [--load-timeout-ms MS] [--reset-attempts] [--dry-run]
 *
 * Visitors (as in a11y and manifest.md): a page with `roles` is captured only as those roles,
 * never signed out; a page without `roles` signed out and as every role whose storageState file
 * exists. `--roles a,b` (role ids, `anonymous` included) keeps only those visitors. A role of a
 * page without its storageState file is not captured (env error "no-auth-state"); a capture that
 * ends on the login page (settings.app.loginPath, else a login/signin path segment) while it
 * asked for another page is status "login-redirect", gets no screenshot and is not compared
 * (env error "login-redirect"). Env errors are listed in diff.json `envErrors`; the diff is then
 * incomplete and exits 2 whatever it found.
 *
 * Remote mode (--url URL, or settings.app.startCommand null): the site at that URL (else
 * app.baseUrl) is the candidate; nothing is started, built or checked out. The baseline is a
 * saved capture (--baseline DIR); without one, --save-baseline records this run's capture as the
 * first baseline (every page is then diff.no-baseline, info), else it is an environment error.
 * `--from-run ID --save-baseline` saves the candidate capture of a finished run (pages/, api/,
 * capture*.json of gold/runs/<ID>/) as gold/baselines/<ref>/ and captures nothing.
 * Page masks: a manifest page's `mask` (CSS selectors, or { x, y, width, height } regions in
 * page pixels) is measured at capture (`maskRegions` in capture.json) and its pixels are not
 * compared (union of the baseline's and the candidate's regions, only while the manifest page lists a mask).
 *
 * Flow: load gold/manifest.json -> open the run dir -> prepare the baseline (a saved
 * capture dir, or a git worktree of the base ref started on ports.baseline) and the
 * candidate (the running app, or app.startCommand on ports.candidate) -> capture pages
 * and endpoints of both, once for the control and once per experiment variant ->
 * compare -> diff.json. Everything spawned or created is released in a finally.
 *
 * Viewports: every settings.capture.viewports entry, plus the two sides of each
 * width b in settings.capture.breakpoints (b-1 and b; see captureViewports), so a
 * layout is captured at the last pixel before a breakpoint and the first after it.
 *
 * Deterministic veto (P1): pass/fail comes from these rules, never from a model.
 *   error  diff.page.broken, diff.page.frozen-changed, diff.aria.name-loss,
 *          diff.api.field-removed / type-changed / status-5xx / error-introduced / unreachable,
 *          diff.page.horizontal-overflow (when new), diff.page.clipped-content (when new)
 *   warn   diff.page.dimension-change, diff.page.horizontal-overflow (pre-existing),
 *          diff.page.clipped-content (pre-existing), perf.*,
 *          diff.page.worst-overflow / worst-clipped (only with settings.diff.worstCase)
 *   info   diff.page.changed, diff.aria.structure-changed, diff.api.field-added /
 *          value-changed / status-changed / write-skipped, exp.delta, diff.no-baseline
 * Worst case (settings.diff.worstCase, off by default): after its normal capture, a candidate
 * page of the light theme gets long text and 12-row lists injected in place (one eval), is
 * measured (one eval) and photographed (`*.worst.png`). An injected page wider than the viewport
 * is diff.page.worst-overflow; text an element's box cuts off and hides (overflow hidden or
 * clip: a scroll region is not clipping) is diff.page.worst-clipped. Both are warnings about
 * the candidate's layout, whatever the baseline had.
 * diff.page.horizontal-overflow and diff.page.clipped-content name the element that
 * forces the width (the deepest one past the viewport edge that overflows its own
 * parent); clipped-content is for content past the edge that no scroll reaches
 * because an ancestor hides its overflow-x while the document itself does not scroll.
 * Exit codes: 0 pass, 1 findings failed, 2 usage/config/environment, 3 parked.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AttemptTracker,
  ConfigError,
  DEFAULT_SETTINGS,
  EXIT,
  applyVariant,
  fail,
  finding,
  finish,
  isLoginRedirect,
  loadManifest,
  log,
  matchesGlob,
  openRun,
  pageVisitors,
  parseArgs,
  parseRolesFlag,
  resolveExperiments,
  resolveLoadTimeout,
  variantEnvFor,
} from "./common.mjs";
import { launch, BrowserEnvError } from "./ab.mjs";
import { overlayInjectJs, overlayRemoveJs } from "./overlay.mjs";
import { diffAriaSnapshots } from "./aria-diff.mjs";
import { diffEndpoint, statusClass } from "./api-diff.mjs";
import { PERF_JS, parsePerf, perfRules, perfSettings } from "./perf.mjs";
import { variantsFor, variantHeaders } from "./experiments.mjs";
import { DiffEnvError, joinUrl, portOf, withQuery } from "./serve.mjs";
import { isCaptureDir, prepareBaseline, prepareCandidate, saveBaselineDir, saveRunCapture } from "./baseline.mjs";
import { cropImage, decodePng, diffImages, intersects } from "./png.mjs";

/** The example shown after every environment error. */
const EXAMPLE = "node gold/scripts/diff.mjs --base main";
const SEVERITY_RANK = { info: 0, warn: 1, error: 2 };

const SPEC = {
  name: "diff",
  summary:
    "Baseline vs candidate: screenshots, ARIA snapshots, API responses.\n" +
    "Captures every manifest page (per viewport, theme, role and state) and endpoint of the\n" +
    "baseline build and the candidate, compares them with deterministic rules and writes\n" +
    "diff.json plus pages/, api/ and crops/ into the run dir.",
  flags: {
    base: { type: "string", meaning: "git ref the candidate is compared against (default settings.baseline.ref)" },
    "run-id": { type: "string", meaning: "reuse this run dir (default GOLDBERRY_RUN_ID, else the newest open run, else a new one)" },
    only: { type: "string", meaning: "comma-separated subset to compare: pages, api" },
    pages: { type: "string", meaning: "comma-separated page ids to capture (default: every manifest page)" },
    baseline: { type: "string", meaning: "reuse a saved capture dir (gold/baselines/<ref>) instead of building the base ref" },
    "save-baseline": { type: "bool", meaning: "copy the baseline capture to gold/baselines/<ref>/ (human approval act)" },
    experiments: { type: "string", meaning: "flag[,flag] or all: also compare every non-control variant of these experiment flags" },
    "noise-mask": { type: "bool", meaning: "capture the baseline twice and exclude the regions that differ between the two captures" },
    url: { type: "string", meaning: "remote mode: capture the site at this URL as the candidate; never start, build or check out anything (needs --baseline DIR or --save-baseline)" },
    roles: { type: "string", meaning: "visitor ids to capture as, comma-separated (manifest role ids and anonymous; default every visitor a page allows)" },
    "from-run": { type: "string", meaning: "with --save-baseline: save the candidate capture of this finished run (gold/runs/<id>/) as the baseline; captures nothing" },
    "load-timeout-ms": { type: "string", meaning: "page-load timeout in ms (default $GOLDBERRY_LOAD_TIMEOUT_MS, else settings.app.loadTimeoutMs, else 60000)" },
    "reset-attempts": { type: "bool", meaning: "clear the attempt counter in gold/state.json first (human decision)" },
    "dry-run": { type: "bool", meaning: "print the commands and the capture plan without touching anything" },
  },
  examples: [
    "--base main",
    "--base main --only api",
    "--base main --pages home,users",
    "--base main --save-baseline",
    "--baseline gold/baselines/main",
    "--url https://staging.example.com --baseline gold/baselines/main",
    "--url https://staging.example.com --base staging --save-baseline",
    "--from-run r-1234 --save-baseline --base main",
    "--experiments all --base main",
  ],
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2)) {
  const { values, unknown, help } = parseArgs(argv, SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return EXIT.USAGE; // parseArgs already printed the error and the usage
  const root = process.cwd();
  let manifest;
  try {
    manifest = loadManifest(root);
    if (values["dry-run"] === true) {
      log.info(dryRunReport(root, manifest, values));
      log.flush();
      return EXIT.OK;
    }
    if (values["from-run"] !== undefined) return saveFromRun(root, manifest, values);
    const { exitCode, result, error } = await runDiff({
      root,
      base: values.base,
      runId: values["run-id"],
      only: values.only,
      pages: values.pages,
      baselineDir: values.baseline,
      saveBaseline: values["save-baseline"] === true,
      experiments: values.experiments,
      noiseMask: values["noise-mask"] === true,
      resetAttempts: values["reset-attempts"] === true,
      loadTimeout: values["load-timeout-ms"],
      url: values.url,
      roles: values.roles,
    });
    if (error) {
      log.error(`environment error: ${error.message}\n  Example: ${EXAMPLE}`);
      return EXIT.USAGE;
    }
    process.stdout.write(`${resultLine(result)}\n`);
    return exitCode;
  } catch (error) {
    if (error instanceof ConfigError) return fail(error.message);
    throw error;
  }
}

/** `--from-run ID --save-baseline [--base REF]`: a finished run's candidate capture becomes gold/baselines/<ref>/. */
function saveFromRun(root, manifest, values) {
  const id = String(values["from-run"]);
  if (values["save-baseline"] !== true) return fail("--from-run saves a finished run as the baseline: pass --save-baseline with it (the human approval act)");
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return fail(`--from-run: "${id}" is not a run id`);
  const runDir = path.join(root, "gold", "runs", id);
  if (!fs.existsSync(runDir)) return fail(`--from-run: no run dir gold/runs/${id}`);
  const base = values.base ?? manifest.settings.baseline.ref;
  if (!base) return fail("--from-run: no base ref to name the baseline: pass --base REF or set settings.baseline.ref");
  try {
    const saved = saveRunCapture(runDir, root, base);
    log.info(`baseline saved: ${saved} (the candidate capture of run ${id})`);
    log.flush();
    process.stdout.write(`diff: baseline ${path.relative(root, saved)} from run ${id}\n`);
    return EXIT.OK;
  } catch (error) {
    if (error instanceof DiffEnvError) {
      log.error(`environment error: ${error.message}`);
      return EXIT.USAGE;
    }
    throw error;
  }
}

/** Remote mode: --url given, or no app.startCommand (the running site is tested, nothing is built). */
const isRemote = (settings, url) => Boolean(url) || !settings.app.startCommand;

/** Machine-readable last line (stdout): `diff: <runId> pages=<n> changed=<n> broken=<n> errors=<n> warns=<n> parked=<n>`. */
function resultLine(result) {
  const pages = [...result.pages, ...result.experiments.flatMap((e) => e.pages)];
  const inStatus = (...statuses) => pages.filter((p) => statuses.includes(p.status)).length;
  const by = (severity) => result.findings.filter((f) => f.severity === severity).length;
  return (
    `diff: ${result.runId} pages=${pages.length} changed=${inStatus("changed", "dimension-change")} broken=${inStatus("broken", "error")}` +
    ` errors=${by("error")} warns=${by("warn")} parked=${result.parked.length}`
  );
}

/** `--dry-run`: the commands that would run and the capture plan, as text. */
function dryRunReport(root, manifest, values) {
  const { settings } = manifest;
  const baseRef = values.base ?? settings.baseline.ref;
  const variants = variantsFor(resolveExperiments(values.experiments, manifest.experiments));
  const selection = selectionOf(manifest, values);
  const chosen = parseRolesFlag(values.roles, manifest.roles);
  const withState = rolesOf(root, manifest, chosen, { quiet: true }).filter((r) => r.id).map((r) => r.id);
  const roles = ["anonymous", ...withState].filter((id) => chosen === null || chosen.includes(id));
  const visitorsOf = (page) => pageVisitors(page, withState, chosen);
  const viewports = captureViewports(settings);
  const { themes } = settings.capture;
  const captures = (pages) =>
    pages.reduce((n, page) => n + viewports.length * themes.length * visitorsOf(page).visitors.length * (1 + (page.states?.length ?? 0)), 0);
  const calls = selection.endpoints.length * roles.length;
  const port = (command, p) => command.replaceAll("{port}", String(p));
  const load = resolveLoadTimeout(settings, values["load-timeout-ms"]);
  const lines = ["goldberry diff — dry run: nothing is executed, gold/ is not touched", `base: ${baseRef}`, `load timeout: ${load.ms} ms (${load.from})`, "baseline:"];
  const remote = isRemote(settings, values.url);
  if (remote && !values.baseline) {
    lines.push(
      values["save-baseline"] === true
        ? `  remote mode: no baseline; this run's capture is saved as gold/baselines/${baseRef} (--save-baseline)`
        : "  remote mode: no baseline (pass --baseline DIR, or --save-baseline to record the first one): the run would stop with an environment error",
    );
  } else if (values.baseline) {
    lines.push(`  reuse the saved capture in ${path.resolve(root, values.baseline)} (no worktree, no app)`);
  } else {
    const worktree = path.resolve(root, settings.baseline.worktreeDir);
    lines.push(`  git worktree add --detach ${worktree} ${baseRef}`);
    lines.push(`  in ${worktree}: ${settings.app.installCommand ?? "(settings.app.installCommand is not set)"}`);
    lines.push(
      settings.app.startCommand
        ? `  ${port(settings.app.startCommand, settings.ports.baseline)}  (settings.app.startCommand on ports.baseline)`
        : "  no baseline app: settings.app.startCommand is not set (needed without --baseline)",
    );
  }
  lines.push(
    "candidate:",
    values.url
      ? `  remote mode: the site at ${values.url} (--url); nothing is started`
      : settings.app.startCommand
      ? `  ${port(settings.app.startCommand, portOf(settings.app.baseUrl, settings.ports.candidate))}` +
        `  (settings.app.startCommand; only when nothing listens on ${settings.app.baseUrl})`
      : `  the app must already be running at ${settings.app.baseUrl} (settings.app.startCommand is not set)`,
    "capture plan:",
    `  control: ${selection.pages.length} page(s) x ${viewports.length} viewport(s) x ${themes.length} theme(s) x ${roles.length} role(s)` +
      ` = ${captures(selection.pages)} page captures; ${selection.endpoints.length} endpoint(s) x ${roles.length} role(s) = ${calls} calls`,
    "visitors:",
    ...selection.pages.map((page) => {
      const { visitors, missing } = visitorsOf(page);
      return `  ${page.id}: ${visitors.join(", ") || "(none)"}${missing.length ? ` (not captured: ${missing.map((id) => `role "${id}" has no storageState file`).join(", ")})` : ""}`;
    }),
  );
  for (const { experiment, variant, suffix } of variants) {
    lines.push(
      `  ${experiment.flag}:${variant}: ${captures(selection.pages)} page captures, ${calls} calls,` +
        ` every URL + ?${experiment.param}=${experiment.flag}:${variant}` +
        `${experiment.header ? `, header ${experiment.header}` : ""}, env GOLDBERRY_VARIANT=${experiment.flag}:${variant},` +
        ` artifact suffix "${suffix}"`,
    );
  }
  const edges = viewports.filter((v) => v.breakpoint !== undefined);
  if (edges.length > 0) {
    lines.push(`  breakpoints: ${[...new Set(edges.map((v) => v.breakpoint))].join(", ")} -> ${edges.map((v) => `${v.name} (${v.width}x${v.height})`).join(", ")}`);
  }
  if (values["noise-mask"] === true) lines.push(`  --noise-mask: the baseline pages are captured a second time (${captures(selection.pages)} more)`);
  if (settings.diff.worstCase === true) {
    lines.push(`  worst case (settings.diff.worstCase): every candidate page of the light theme gets long text and 12-row lists injected, is measured (diff.page.worst-overflow, diff.page.worst-clipped) and captured as *.worst.png`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * runDiff({ root, base, runId, only, pages, baselineDir, saveBaseline, experiments, noiseMask, resetAttempts })
 * -> { exitCode, result, run, error? }. diff.json is always written (for an environment
 * error too, with `error`), attempts are counted in gold/state.json, and nothing calls
 * process.exit. `error` is the DiffEnvError of a broken environment (exit code 2).
 */
export async function runDiff(opts) {
  const root = path.resolve(opts.root);
  const manifest = loadManifest(root);
  const { settings } = manifest;
  const base = opts.base ?? settings.baseline.ref;
  const experiments = resolveExperiments(opts.experiments, manifest.experiments);
  const selection = selectionOf(manifest, opts);
  const chosen = parseRolesFlag(opts.roles, manifest.roles);
  const run = openRun(root, settings, { runId: opts.runId, base });
  const tracker = AttemptTracker.load(path.join(root, "gold", "state.json"), settings.attempts.max);
  if (opts.resetAttempts === true) tracker.reset();

  const result = {
    runId: run.runId,
    base,
    candidate: null,
    baseline: null,
    pages: [],
    endpoints: [],
    perf: [],
    experiments: [],
    noiseMask: opts.noiseMask === true,
    envErrors: [],
    findings: [],
    summary: [],
    parked: [],
  };
  const ctx = {
    root,
    manifest,
    settings,
    selection,
    run,
    result,
    opts,
    roles: rolesOf(root, manifest, chosen),
    loadTimeoutMs: resolveLoadTimeout(settings, opts.loadTimeout).ms,
    variants: variantsFor(experiments),
    noise: null,
  };
  // who sees each page; a page role without its state file is an env error, never a signed-out capture
  const withState = ctx.roles.filter((r) => r.id).map((r) => r.id);
  ctx.visitors = new Map(selection.pages.map((page) => [page.id, pageVisitors(page, withState, chosen)]));
  for (const page of selection.pages) {
    for (const id of ctx.visitors.get(page.id).missing) {
      const file = manifest.roles.find((r) => r.id === id)?.storageState;
      addEnvError(result, { page: page.id, visitor: id, kind: "no-auth-state", side: null, url: null, message: `no signed-in state: role "${id}" has no storageState file${file ? ` at ${file}` : ""} — the page is not captured as "${id}"` });
    }
  }
  let exitCode = EXIT.OK;
  let envError = null;
  try {
    exitCode = await diffAll(ctx);
    // pages that could not be captured: the diff is incomplete, whatever it found
    if (result.envErrors.length > 0) {
      log.warn(`not diffed (env errors, not findings): ${result.envErrors.map((e) => `${e.page} as ${e.visitor}: ${e.kind}`).join("; ")}`);
      exitCode = EXIT.USAGE;
    }
  } catch (error) {
    if (!(error instanceof DiffEnvError)) throw error;
    // the environment broke: diff.json still says why, attempts are not counted
    envError = error;
    result.error = error.message;
    exitCode = EXIT.USAGE;
  }
  result.checks = result.summary.filter((row) => row.counts.error + row.counts.warn + row.counts.info + row.counts.changes > 0).map(summaryRow);
  const code = finish(run, { exitCode, artifact: "diff.json", data: result, tracker, sources: ["diff", "exp"], failOn: "error" });
  return envError ? { exitCode: code, result, run, error: envError } : { exitCode: code, result, run };
}

/** One env error per page, visitor, kind and side (viewports and themes are listed in `contexts`). */
function addEnvError(result, entry, context = null) {
  const known = result.envErrors.find((e) => e.page === entry.page && e.visitor === entry.visitor && e.kind === entry.kind && e.side === entry.side);
  if (known) {
    if (context && !known.contexts.includes(context)) known.contexts.push(context);
    return;
  }
  result.envErrors.push({ ...entry, contexts: context ? [context] : [] });
}

/** Control pass, then one pass per experiment variant; returns the exit code before parking. */
async function diffAll(ctx) {
  const { opts, result, run, settings, selection } = ctx;
  if (opts.noiseMask === true && opts.baselineDir) {
    throw new DiffEnvError("--noise-mask needs a running baseline build (--base REF): a saved --baseline capture cannot be captured twice");
  }
  const remote = isRemote(settings, opts.url);
  let baseline;
  if (remote && !opts.baselineDir) {
    // remote mode never checks out or builds the base ref: a saved capture, or this run records the first one
    if (opts.saveBaseline !== true) {
      throw new DiffEnvError(
        `remote mode (${opts.url ? "--url" : "settings.app.startCommand is null"}): nothing builds the base ref; pass --baseline DIR (a saved capture, for example gold/baselines/${result.base}) or --save-baseline to record this run's capture as the first baseline`,
      );
    }
    if (opts.noiseMask === true) throw new DiffEnvError("--noise-mask needs a running baseline build: remote mode has none (use page masks in gold/manifest.json)");
    baseline = { kind: "none", dir: null, url: null, sha: null, async cleanup() {} };
  } else {
    baseline = await prepareBaseline({ root: ctx.root, settings, baseRef: result.base, baselineDir: opts.baselineDir });
  }
  result.baseline = remote ? { remote: true, dir: baseline.dir } : baseline.kind === "dir" ? { dir: baseline.dir } : { url: baseline.url, sha: baseline.sha };
  let candidate = null;
  try {
    candidate = await prepareCandidate({ root: ctx.root, settings, url: opts.url });
    result.candidate = { url: candidate.url };

    const control = await runPass({ ctx, baseline, candidate, variant: null, perf: perfSettings(settings) });
    result.pages = control.pages;
    result.endpoints = control.endpoints;
    result.perf = control.perf;
    result.findings.push(...control.findings);
    result.summary.push(...control.summary);

    for (const variant of ctx.variants) {
      const pass = await runPass({ ctx, baseline, candidate, variant, perf: null });
      const { deltas, findings } = compareDeltas({ ctx, control, pass, variant });
      result.experiments.push({
        flag: variant.experiment.flag,
        variant: variant.variant,
        pages: pass.pages,
        endpoints: pass.endpoints,
        deltas,
        findings: [...pass.findings, ...findings],
      });
      result.findings.push(...pass.findings, ...findings);
      result.summary.push(...pass.summary);
    }

    if (opts.saveBaseline === true && baseline.kind === "worktree") {
      const saved = saveBaselineDir(path.join(run.runDir, "baseline"), ctx.root, result.base);
      log.info(`baseline saved: ${saved}`);
      result.baseline.savedTo = saved;
    } else if (opts.saveBaseline === true && remote) {
      // remote mode: the candidate capture of this run is the new baseline
      const saved = saveRunCapture(run.runDir, ctx.root, result.base);
      log.info(`baseline saved: ${saved}`);
      result.baseline.savedTo = saved;
    }
  } finally {
    await candidate?.stop();
    await baseline.cleanup();
  }

  const live = (f) => f.isNew !== false;
  const failing = result.findings.some((f) => live(f) && SEVERITY_RANK[f.severity] >= SEVERITY_RANK.error);
  // a broken page never passes, not even when the baseline was broken too
  const broken = result.findings.some((f) => f.rule === "diff.page.broken");
  return failing || broken ? EXIT.FAIL : EXIT.OK;
}

/**
 * One full baseline-vs-candidate capture + comparison, for the control or for one variant.
 * Both builds get the variant (URLs, endpoint header, environment of spawned commands).
 */
async function runPass({ ctx, baseline, candidate, variant, perf }) {
  const { settings, selection, run, roles } = ctx;
  const suffix = variant?.suffix ?? "";
  const env = variant ? variantEnvFor(variant.experiment, variant.variant) : undefined;
  const pass = { findings: [], summary: [], dir: { candidate: run.runDir, baseline: run.runDir } };

  // baseline: the saved capture dir, or the baseline build started with this pass's environment
  let base;
  if (baseline.kind === "none") {
    base = { pages: [], endpoints: [], none: true };
  } else if (baseline.kind === "dir") {
    pass.dir.baseline = baseline.dir;
    base = readCapture(baseline.dir, suffix);
  } else {
    const baselineApp = await baseline.start(env);
    pass.dir.baseline = path.join(run.runDir, "baseline");
    try {
      // perf is measured for both builds of the control pass (null in a variant pass)
      base = await captureTarget({ ctx, name: "baseline", url: baselineApp.url, outDir: pass.dir.baseline, roles, variant, perf });
      if (!variant && ctx.opts.noiseMask === true) ctx.noise = await captureNoise({ ctx, url: baselineApp.url, base, roles });
    } finally {
      await baseline.stop();
    }
  }

  // candidate: spawned with this pass's environment, or the app that is already running
  if (candidate.kind === "spawned") await candidate.start(env);
  else if (variant) {
    log.warn(
      `candidate is already running: GOLDBERRY_VARIANT=${env.GOLDBERRY_VARIANT} was not set for it (URLs and headers still carry the variant)`,
    );
  }
  let cand;
  try {
    cand = await captureTarget({ ctx, name: "candidate", url: candidate.url, outDir: pass.dir.candidate, roles, variant, perf });
  } finally {
    await candidate.stop();
  }

  if (base.missing) {
    const label = `variant ${variant.experiment.flag}:${variant.variant}`;
    pass.findings.push(
      finding(
        "diff.no-baseline",
        label,
        `the saved baseline has no capture of this ${label}: pages and endpoints are only compared with the control candidate`,
        { severity: "info", isNew: false },
      ),
    );
  }
  pass.capture = { baseline: base, candidate: cand };
  pass.pages = comparePages({ ctx, pass, variant, base, cand });
  pass.endpoints = compareEndpoints({ ctx, pass, variant, base, cand });
  pass.perf = perf ? comparePerf({ ctx, pass, base, cand, perf }) : [];
  return pass;
}

// ---------------------------------------------------------------------------
// Selection, roles, plans
// ---------------------------------------------------------------------------

/** Pages and endpoints selected by --only / --pages / ignore.pagePaths (ConfigError on bad input). */
function selectionOf(manifest, values) {
  const parts = values.only === undefined ? ["pages", "api"] : String(values.only).split(",").map((s) => s.trim()).filter(Boolean);
  const bad = parts.filter((p) => p !== "pages" && p !== "api");
  if (bad.length > 0) throw new ConfigError(`--only accepts "pages" and/or "api" (got "${bad.join(", ")}")`);
  let pages = manifest.pages;
  if (values.pages !== undefined) {
    const ids = String(values.pages).split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = ids.filter((id) => !manifest.pages.some((p) => p.id === id));
    if (unknown.length > 0) throw new ConfigError(`--pages: page "${unknown[0]}" is not in the manifest`);
    pages = manifest.pages.filter((p) => ids.includes(p.id));
  }
  const ignored = manifest.settings.capture.ignore.pagePaths;
  return {
    pages: parts.includes("pages") ? pages.filter((p) => !ignored.some((glob) => matchesGlob(p.path, glob))) : [],
    endpoints: parts.includes("api") ? manifest.endpoints : [],
  };
}

/** Anonymous + every role whose storageState file exists. */
function rolesOf(root, manifest, chosen = null, { quiet = false } = {}) {
  const wanted = (id) => chosen === null || chosen.includes(id);
  const roles = wanted("anonymous") ? [{ id: null, storageState: null }] : [];
  for (const role of manifest.roles) {
    if (!role.storageState || !wanted(role.id)) continue;
    const file = path.resolve(root, role.storageState);
    if (!fs.existsSync(file)) {
      if (!quiet) log.warn(`role "${role.id}" has no storageState file at ${role.storageState}: its pages are not captured as "${role.id}"`);
      continue;
    }
    roles.push({ id: role.id, storageState: file });
  }
  return roles;
}

/**
 * The viewports of a capture: settings.capture.viewports plus, for every width b in
 * settings.capture.breakpoints, bp-(b-1) and bp-b: the last pixel before the breakpoint
 * and the first after it, each as tall as the configured viewport nearest in width. A
 * width that is already captured (a configured viewport, or an edge named twice) is
 * not repeated. The added ones follow the configured ones; `breakpoint` on an added
 * one names the width it came from.
 */
export function captureViewports(settings) {
  const { viewports, breakpoints } = settings.capture;
  const out = [...viewports];
  if (viewports.length === 0) return out;
  const widths = new Set(viewports.map((v) => v.width));
  for (const breakpoint of [...new Set(breakpoints ?? [])].sort((a, b) => a - b)) {
    const nearest = viewports.reduce((best, v) => (Math.abs(v.width - breakpoint) < Math.abs(best.width - breakpoint) ? v : best));
    for (const width of [breakpoint - 1, breakpoint]) {
      if (width < 1 || widths.has(width)) continue;
      widths.add(width);
      out.push({ name: `bp-${width}`, width, height: nearest.height, breakpoint });
    }
  }
  return out;
}

/** Every page x viewport x theme x role x state combination of a selection. */
function pageCombos(selection, settings, roles, visitors = null) {
  const combos = [];
  for (const page of selection.pages) {
    const seenBy = visitors?.get(page.id)?.visitors;
    for (const viewport of captureViewports(settings)) {
      for (const theme of settings.capture.themes) {
        for (const role of roles) {
          if (seenBy && !seenBy.includes(role.id ?? "anonymous")) continue;
          for (const state of [null, ...(page.states ?? [])]) combos.push({ page, viewport, theme, role, state });
        }
      }
    }
  }
  return combos;
}

/** File stem of one capture: `<viewport>-<theme>[-<state>][.<role>]`. */
export function captureName(viewport, theme, state, role) {
  return `${viewport}-${theme}${state ? `-${state}` : ""}${role ? `.${role}` : ""}`;
}

/** The capture coordinates of a page record, as added to its findings. */
const comboOf = (c) => ({ viewport: c.viewport, theme: c.theme, role: c.role, state: c.state });

/** Identity of a capture across baseline / candidate / control / variant passes. */
const pageKey = (c) => `${c.page}|${c.role ?? ""}|${c.viewport}|${c.theme}|${c.state ?? ""}`;
const endpointKey = (c) => `${c.endpoint}|${c.role ?? ""}`;

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

let sessionCounter = 0;

/** BrowserEnvError (driver missing or broken) -> DiffEnvError, carrying the install hint. */
const asEnvError = (error) => (error instanceof BrowserEnvError ? new DiffEnvError(error.message, error.hint) : error);

/** Runs `fn` with one driver session (one browser); the role's storage state is loaded before the first navigation. */
async function withBrowser(ctx, name, storageState, fn) {
  const { root, settings } = ctx;
  const session = `goldberry-${name}-${process.pid}-${sessionCounter++}`.replace(/[^A-Za-z0-9_-]/g, "-");
  // the default binary lets $GOLDBERRY_AGENT_BROWSER (and PATH) decide; a configured one wins
  const binary = settings.browser.binary === DEFAULT_SETTINGS.browser.binary ? undefined : settings.browser.binary;
  let ab;
  try {
    ab = await launch({ session, cwd: root, binary, loadTimeoutMs: ctx.loadTimeoutMs });
    if (storageState) await ab.cookies.load(storageState);
  } catch (error) {
    throw asEnvError(error);
  }
  try {
    return await fn(ab);
  } catch (error) {
    throw asEnvError(error);
  } finally {
    await ab.close();
  }
}

/**
 * Captures every page (one browser per role) and every endpoint of one build into `outDir`:
 *   pages/<page[@variant]>/<viewport>-<theme>[-state][.role].{png,annotated.png,aria.yml,elements.json,perf.json}
 *   api/<endpoint[@variant]>[.role].json
 *   capture[@variant].json — the index of everything captured
 * A failed page or endpoint is recorded (status error) and never aborts the capture.
 */
async function captureTarget({ ctx, name, url, outDir, roles, variant, perf }) {
  const { settings, selection } = ctx;
  const record = { target: name, url, dir: outDir, pages: [], endpoints: [] };
  // a capture dir always has both folders, whatever --only selected
  for (const sub of ["pages", "api"]) fs.mkdirSync(path.join(outDir, sub), { recursive: true });
  log.step(`capturing ${name} from ${url}${variant ? ` (variant ${variant.experiment.flag}:${variant.variant})` : ""}`);
  for (const role of roles) {
    if (selection.pages.length === 0) break;
    const combos = pageCombos(selection, settings, [role], ctx.visitors);
    if (combos.length === 0) continue;
    await withBrowser(ctx, `${name}-${role.id ?? "anon"}`, role.storageState, async (ab) => {
      for (const combo of combos) {
        record.pages.push(await capturePage({ ab, ctx, url, outDir, combo, variant, perf, worstCase: name === "candidate" && settings.diff.worstCase === true }));
      }
    });
  }
  for (const endpoint of selection.endpoints) {
    for (const role of roles) record.endpoints.push(await captureEndpoint({ ctx, url, outDir, endpoint, role, variant }));
  }
  writeJson(path.join(outDir, `capture${variant?.suffix ?? ""}.json`), record);
  return record;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function writeBuffer(file, buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readPng = (dir, rel) => decodePng(fs.readFileSync(path.join(dir, rel)));

const dismissScript = (selector) => `(() => {
  try {
    const els = document.querySelectorAll(${JSON.stringify(selector)});
    els.forEach((el) => el.remove());
    return { removed: els.length };
  } catch (error) {
    return { error: error.message };
  }
})()`;

/** Page-pixel rectangles of every element a mask selector matches (`{ error }` for a bad selector). */
const maskScript = (selectors) => `(() => {
  const out = [];
  for (const selector of ${JSON.stringify(selectors)}) {
    let els;
    try {
      els = document.querySelectorAll(selector);
    } catch (error) {
      return { error: error.message, selector };
    }
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ selector, x: Math.floor(r.left + scrollX), y: Math.floor(r.top + scrollY), width: Math.ceil(r.width), height: Math.ceil(r.height) });
    });
  }
  return { regions: out };
})()`;

/** The page's `mask` measured on the loaded page: selector rectangles plus the fixed regions. */
async function measureMask(ab, page) {
  const mask = page.mask ?? [];
  const fixed = mask.filter((m) => typeof m !== "string").map((m) => ({ selector: null, x: m.x, y: m.y, width: m.width, height: m.height }));
  const selectors = mask.filter((m) => typeof m === "string");
  if (selectors.length === 0) return fixed;
  const measured = await ab.eval(maskScript(selectors));
  if (measured?.error) throw new ConfigError(`page "${page.id}": mask selector "${measured.selector}" is not valid: ${measured.error}`);
  return [...(measured?.regions ?? []), ...fixed];
}

async function capturePage({ ab, ctx, url, outDir, combo, variant, perf, worstCase = false }) {
  const { settings } = ctx;
  const { page, viewport, theme, role, state } = combo;
  const suffix = variant?.suffix ?? "";
  const name = captureName(viewport.name, theme, state?.id, role.id);
  const rel = (ext) => `pages/${page.id + suffix}/${name}.${ext}`;
  let target = withQuery(joinUrl(url, page.path), (state?.query ?? "").replace(/^[?&]/, ""));
  if (variant) target = applyVariant(target, variant.experiment, variant.variant);
  const record = {
    page: page.id,
    role: role.id,
    viewport: viewport.name,
    theme,
    state: state?.id ?? null,
    url: target,
    status: "ok",
    httpStatus: null,
    errors: [],
    width: null,
    height: null,
    clientWidth: null,
    overflow: null,
    clipped: null,
    offenders: null,
    maskRegions: [],
    files: { png: null, annotated: null, aria: null, elements: null, perf: null },
  };
  try {
    await ab.setViewport(viewport.width, viewport.height);
    // networkidle (bounded by the driver's 30 s, then it settles for load): animations, polling and sockets must not block a capture
    const nav = await ab.open(target, { waitUntil: "networkidle" });
    record.httpStatus = nav.status;
    if (nav.error) {
      record.status = "error";
      record.errors.push(nav.error);
    } else {
      await ab.settle(settings.app.settleMs);
      // a client-side redirect happens after load: the URL is read once the page settled
      const finalUrl = (await ab.eval("location.href").catch(() => null)) || nav.finalUrl;
      if (isLoginRedirect(target, finalUrl, settings.app.loginPath)) {
        record.status = "login-redirect";
        record.finalUrl = finalUrl;
        log.warn(`${name} ${target}: redirected to login (${finalUrl}) — not captured`);
        return record;
      }
      // performance is read before any of our own DOM changes (theme, dismiss, overlay)
      const perfRaw = perf ? parsePerf(await ab.eval(PERF_JS)) : null;
      if (settings.capture.themeAttribute) {
        await ab.eval(
          `document.documentElement.setAttribute(${JSON.stringify(settings.capture.themeAttribute)}, ${JSON.stringify(theme)})`,
        );
      }
      for (const selector of page.dismiss ?? []) {
        const dismissed = await ab.eval(dismissScript(selector));
        if (dismissed?.error) {
          throw new ConfigError(`page "${page.id}": dismiss selector "${selector}" is not valid: ${dismissed.error}`);
        }
      }
      record.maskRegions = await measureMask(ab, page);
      const info = await ab.eval(`(${indexElements})()`);
      record.width = info.width;
      record.height = info.height;
      record.clientWidth = info.clientWidth;
      record.overflow = info.overflow;
      record.clipped = info.clipped;
      record.offenders = info.offenders;
      record.errors = await ab.consoleErrors();
      if (nav.status >= 500 || record.errors.length > 0) record.status = "broken";

      writeJson(path.join(outDir, rel("elements.json")), info.elements);
      await ab.eval(overlayInjectJs(info.elements.map((el) => ({ index: el.index, ...el.bbox }))));
      await ab.screenshot({ path: path.join(outDir, rel("annotated.png")), fullPage: true });
      await ab.eval(overlayRemoveJs());
      await ab.screenshot({ path: path.join(outDir, rel("png")), fullPage: true });
      writeText(path.join(outDir, rel("aria.yml")), `${await ab.snapshot()}\n`);
      if (perfRaw) writeJson(path.join(outDir, rel("perf.json")), perfRaw);
      record.files = { png: rel("png"), annotated: rel("annotated.png"), aria: rel("aria.yml"), elements: rel("elements.json"), perf: perfRaw ? rel("perf.json") : null };
      // worst case (opt-in), after everything of the normal capture: the page is changed in place and nothing above is repeated
      if (worstCase && theme === "light") {
        const injected = await ab.eval(`(${worstCaseInject})()`);
        await ab.settle(WORST_SETTLE_MS);
        const { worst } = await ab.eval(`(${indexElements})(${JSON.stringify(WORST_CLIPPED_LIMIT)})`);
        record.worst = { ...injected, ...worst };
        await ab.screenshot({ path: path.join(outDir, rel("worst.png")), fullPage: true });
        record.files.worst = rel("worst.png");
      }
    }
  } catch (error) {
    if (error instanceof BrowserEnvError || error instanceof ConfigError) throw error;
    record.status = "error";
    record.errors.push(error.message);
  }
  if (record.status !== "ok") log.warn(`${name} ${target}: ${record.status} — ${describeErrors(record)}`);
  return record;
}

/** GET, or any method on a safeHosts host; the role's cookies come from its storageState file. */
async function captureEndpoint({ ctx, url, outDir, endpoint, role, variant }) {
  const { settings } = ctx;
  const suffix = variant?.suffix ?? "";
  const method = String(endpoint.method).toUpperCase();
  let target = joinUrl(url, endpoint.path);
  if (variant) target = applyVariant(target, variant.experiment, variant.variant);
  const file = `api/${endpoint.id}${suffix}${role.id ? `.${role.id}` : ""}.json`;
  const record = { endpoint: endpoint.id, role: role.id, method, url: target, file, status: null, contentType: null, body: null };
  if (method !== "GET" && !isSafeHost(target, settings.safeHosts)) {
    record.skipped = "non-GET request to a host outside safeHosts";
  } else {
    const headers = { accept: "application/json", ...(endpoint.headers ?? {}), ...(variant ? variantHeaders(variant) : {}) };
    if (role.storageState) headers.cookie = cookiesFor(role, target);
    try {
      const res = await fetch(target, { method, headers, redirect: "manual" });
      const bytes = Buffer.from(await res.arrayBuffer());
      record.status = res.status;
      record.contentType = res.headers.get("content-type");
      const text = bytes.toString("utf8");
      // JSON bodies are stored parsed; anything else as its digest and size
      record.body = record.contentType?.includes("json") ? tryJson(text) ?? binaryBody(bytes) : binaryBody(bytes);
    } catch (error) {
      record.error = error.cause?.message ?? error.message;
    }
  }
  const { file: _file, ...stored } = record;
  writeJson(path.join(outDir, file), stored);
  return record;
}

const tryJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const binaryBody = (bytes) => ({ sha1: createHash("sha1").update(bytes).digest("hex"), bytes: bytes.length });

function isSafeHost(url, globs) {
  const { host, hostname } = new URL(url);
  return globs.some((glob) => matchesGlob(host, glob) || matchesGlob(hostname, glob));
}

/** Cookie header of a storageState file for `url` (every cookie whose domain matches the host). */
function cookiesFor(role, url) {
  let state;
  try {
    state = readJson(role.storageState);
  } catch (error) {
    throw new DiffEnvError(`role "${role.id}": storageState ${role.storageState} is not valid JSON: ${error.message}`);
  }
  const host = new URL(url).hostname;
  return (state.cookies ?? [])
    .filter((cookie) => {
      const domain = String(cookie.domain).replace(/^\./, "");
      return host === domain || host.endsWith(`.${domain}`);
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

/** Capture index of a saved baseline dir; `{ pages: [], endpoints: [] }` when it has no capture of a variant. */
function readCapture(dir, suffix) {
  const file = path.join(dir, `capture${suffix}.json`);
  if (!isCaptureDir(dir) || (!suffix && !fs.existsSync(file))) {
    throw new DiffEnvError(`baseline dir "${dir}" is not a capture written by goldberry diff --save-baseline (no pages/ + api/ + capture${suffix}.json)`);
  }
  if (!fs.existsSync(file)) {
    log.warn(`baseline dir ${dir} has no capture${suffix}.json: the variant is only compared with the control candidate`);
    return { pages: [], endpoints: [], missing: true };
  }
  return readJson(file);
}

/**
 * Second capture of the baseline pages (--noise-mask): the regions that differ between the two
 * captures are noise. Each region is widened to the element that contains it (a clock, a
 * spinner, a carousel slide), because two samples only show the pixels that happened to move.
 */
async function captureNoise({ ctx, url, base, roles }) {
  const { settings, selection } = ctx;
  const outDir = path.join(base.dir, "noise");
  const record = { target: "baseline-noise", url, dir: outDir, pages: [], endpoints: [] };
  const masks = {};
  for (const role of roles) {
    await withBrowser(ctx, `baseline-noise-${role.id ?? "anon"}`, role.storageState, async (ab) => {
      for (const combo of pageCombos(selection, settings, [role], ctx.visitors)) {
        const second = await capturePage({ ab, ctx, url, outDir, combo, variant: null, perf: null });
        record.pages.push(second);
        const first = base.pages.find((c) => pageKey(c) === pageKey(second));
        if (first?.status === "error" || second.status === "error" || !first?.files.png) continue;
        const changed = diffImages(readPng(base.dir, first.files.png), readPng(outDir, second.files.png), {
          threshold: settings.capture.pixelThreshold,
          minRegionArea: settings.capture.minRegionArea,
        }).regions;
        if (changed.length === 0) continue;
        const regions = await ab.eval(`(${snapToElements})(${JSON.stringify(changed.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })))})`);
        masks[pageKey(second)] = regions;
        log.info(
          `noise mask ${second.page}/${captureName(second.viewport, second.theme, second.state, second.role)}: ` +
            regions.map((r) => `${r.id} ${r.width}x${r.height}`).join(", "),
        );
      }
    });
  }
  writeJson(path.join(outDir, "capture.json"), record);
  return masks;
}

/** Runs inside the page (serialised with toString()): widens every region to the smallest element that contains it. */
function snapToElements(regions) {
  return regions.map((region) => {
    window.scrollTo(0, Math.max(0, region.y - 100));
    const sx = window.scrollX;
    const sy = window.scrollY;
    const w = region.width;
    const h = region.height;
    const points = [
      [region.x + w / 2, region.y + h / 2],
      [region.x + 2, region.y + 2],
      [region.x + w - 2, region.y + 2],
      [region.x + 2, region.y + h - 2],
      [region.x + w - 2, region.y + h - 2],
    ];
    let best = null;
    for (const [px, py] of points) {
      const top = document.elementsFromPoint(px - sx, py - sy).find((el) => el !== document.documentElement && el !== document.body);
      if (!top) continue;
      const r = top.getBoundingClientRect();
      const box = { x: r.x + sx, y: r.y + sy, width: r.width, height: r.height };
      if (box.x <= region.x && box.y <= region.y && box.x + box.width >= region.x + w && box.y + box.height >= region.y + h) {
        if (!best || box.width * box.height < best.width * best.height) best = box;
      }
    }
    if (!best) return region;
    const x = Math.floor(best.x);
    const y = Math.floor(best.y);
    return { id: region.id, x, y, width: Math.ceil(best.width), height: Math.ceil(best.height), area: Math.ceil(best.width) * Math.ceil(best.height) };
  });
}

// ---------------------------------------------------------------------------
// In-page script: the elements index
// ---------------------------------------------------------------------------

/**
 * Runs inside the page (serialised with toString(), so it may not close over anything):
 * the contract's elements index, the document dimensions, the overflow flag, the
 * elements that force the page wider than the viewport (offenders) and the clipped flag
 * (an offender no scroll reaches: an ancestor hides its overflow-x and the document
 * itself does not scroll). With `clippedLimit` (the worst-case measurement) the result also
 * has `worst`: { overflowPx, widest, clipped } for the page as it is now, injected or not.
 */
function indexElements(clippedLimit) {
  const SELECTOR = "a, button, input, select, textarea, [role], h1, h2, h3, h4, h5, h6, img, label, table, [data-testid]";
  const INPUT_ROLES = {
    button: "button", submit: "button", reset: "button", image: "button",
    checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox",
    email: "textbox", tel: "textbox", text: "textbox", url: "textbox", password: "textbox",
  };
  const TAG_ROLES = {
    button: "button", textarea: "textbox", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading",
    h6: "heading", img: "img", table: "table", nav: "navigation", main: "main", form: "form", ul: "list", ol: "list",
    li: "listitem", dialog: "dialog", article: "article", aside: "complementary",
  };
  const implicitRole = (el) => {
    const tag = el.localName;
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "input") return INPUT_ROLES[(el.getAttribute("type") ?? "text").toLowerCase()] ?? null;
    if (tag === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    return TAG_ROLES[tag] ?? null;
  };
  const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const cssEscape = (value) => (globalThis.CSS ? CSS.escape(value) : value.replace(/([^\w-])/g, "\\$1"));
  const quote = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const accessibleName = (el) => {
    const ariaLabel = clean(el.getAttribute("aria-label"));
    if (ariaLabel) return ariaLabel;
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = clean(labelledBy.split(/\s+/).filter(Boolean).map((id) => (document.getElementById(id)?.textContent ?? "")).join(" "));
      if (text) return text;
    }
    if (el.labels && el.labels.length) {
      const label = clean(el.labels[0].textContent);
      if (label) return label;
    }
    const tag = el.localName;
    if (tag === "img") {
      const alt = clean(el.getAttribute("alt"));
      if (alt) return alt;
    }
    if (tag === "input") {
      const value = clean(el.getAttribute("value"));
      if (value && ["button", "submit", "reset"].includes(el.type)) return value;
      const alt = clean(el.getAttribute("alt"));
      if (alt) return alt;
    }
    const title = clean(el.getAttribute("title"));
    if (title) return title;
    return clean(el.innerText) || null;
  };
  // `#id`, `[data-testid="..."]`, else a `body > tag:nth-child(n) > ...` path up to the nearest id / data-testid anchor
  const selectorFor = (el) => {
    if (el.id) return "#" + cssEscape(el.id);
    const testId = el.getAttribute("data-testid");
    if (testId !== null) return `[data-testid=${quote(testId)}]`;
    const parts = [];
    for (let cur = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.id) {
        parts.unshift("#" + cssEscape(cur.id));
        break;
      }
      const tid = cur.getAttribute("data-testid");
      if (tid !== null) {
        parts.unshift(`[data-testid=${quote(tid)}]`);
        break;
      }
      const parent = cur.parentElement;
      parts.unshift(
        parent && parent.children.length > 1 && cur.localName !== "body"
          ? `${cur.localName}:nth-child(${Array.prototype.indexOf.call(parent.children, cur) + 1})`
          : cur.localName,
      );
    }
    return parts.join(" > ");
  };
  const effectiveBackground = (el) => {
    for (let cur = el; cur; cur = cur.parentElement) {
      const bg = getComputedStyle(cur).backgroundColor;
      if (bg && bg !== "transparent" && !/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(bg)) return bg;
    }
    return "rgb(255, 255, 255)";
  };
  const doc = document.documentElement;
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const elements = [];
  for (const el of document.querySelectorAll(SELECTOR)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden") continue;
    elements.push({
      index: elements.length + 1,
      tag: el.localName,
      role: el.getAttribute("role") || implicitRole(el),
      name: accessibleName(el),
      text: clean(el.textContent),
      selector: selectorFor(el),
      bbox: { x: Math.round(rect.x + scrollX), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) },
      visible: true,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      backgroundColor: style.backgroundColor,
      effectiveBackground: effectiveBackground(el),
      broken: el.localName === "img" && el.complete && el.naturalWidth === 0,
    });
  }

  // Offenders: the elements that force the page wider than the viewport. A hit is a visible
  // element whose rect runs past the left or right viewport edge. One that lies inside its
  // parent's box is only stretched by what contains it (a table cell, a slide), and a hit
  // that contains a deeper one is that element's container: both are dropped, so the deepest
  // element that overflows its own parent is the one named.
  const overflow = doc.scrollWidth > doc.clientWidth + 1;
  const all = Array.from(document.body ? document.body.querySelectorAll("*") : []);
  const fixed = new Set(all.filter((el) => getComputedStyle(el).position === "fixed"));
  const inFixedLayer = (el) => {
    for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) if (fixed.has(cur)) return true;
    return false;
  };
  // The nearest ancestor (up to body) that clips or scrolls its content, with what it does on each axis
  const clipperOf = (el) => {
    for (let cur = el.parentElement; cur && cur !== doc; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      return { selector: selectorFor(cur), tag: cur.localName, overflowX: style.overflowX, overflowY: style.overflowY };
    }
    return null;
  };
  const hidesX = (clipper) => clipper !== null && ["hidden", "clip"].includes(clipper.overflowX) && !["hidden", "clip"].includes(clipper.overflowY);
  // the text an offender is named by (as rendered, so table cells keep their spaces), cut at a word boundary with an ellipsis
  const brief = (el) => {
    const full = clean(el.innerText);
    return full.length <= 80 ? full : `${full.slice(0, 80).replace(/\S+$/, "").trimEnd()}…`;
  };
  const hits = [];
  for (const el of all) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const rightPast = rect.right - doc.clientWidth;
    if (rightPast <= 1 && rect.left >= -1) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.opacity === "0" || inFixedLayer(el)) continue;
    const box = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
    if (box && rect.right <= box.right + 1 && rect.left >= box.left - 1) continue;
    hits.push({ el, rect, past: rightPast > 1 ? rightPast : -rect.left });
  }
  const offenders = hits
    .filter((hit) => !hits.some((other) => other !== hit && hit.el.contains(other.el)))
    .map(({ el, rect, past }) => {
      const clipper = clipperOf(el);
      return {
        selector: selectorFor(el),
        tag: el.localName,
        text: brief(el),
        rect: { x: Math.round(rect.x + scrollX), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) },
        past: Math.round(past),
        clipper,
        clipped: !overflow && hidesX(clipper),
      };
    });
  const measured = {
    elements,
    width: doc.scrollWidth,
    height: doc.scrollHeight,
    clientWidth: doc.clientWidth,
    overflow,
    clipped: offenders.some((o) => o.clipped),
    offenders,
  };
  // Worst case (clippedLimit given): the page as it is now, injected or not. overflowPx: how far
  // the document scrolls sideways; widest: the visible element that makes it scroll, the one
  // whose box or text reaches furthest past the viewport among those no ancestor clips or scrolls
  // on the x axis (the deepest one when several tie), null when the document does not scroll;
  // clipped: the `clippedLimit` worst elements whose own box cuts their text (overflow not
  // and unreachable on an axis: overflow hidden or clip there, and more content than the box) by
  // clipped pixels, the deepest only when one contains another. A scroll region (overflow auto or
  // scroll) is the responsive pattern, not clipping: it is never listed.
  if (clippedLimit === undefined) return measured;
  const shown = (el, style) => style.visibility !== "hidden" && style.opacity !== "0";
  const worst = { overflowPx: Math.max(0, doc.scrollWidth - doc.clientWidth), widest: null, clipped: [] };
  if (worst.overflowPx > 1) {
    // an ancestor that clips or scrolls on the x axis takes the overflow of what is inside it: that never makes the document scroll
    const clippedByAncestor = (el) => {
      for (let cur = el.parentElement; cur && cur !== doc; cur = cur.parentElement) if (getComputedStyle(cur).overflowX !== "visible") return true;
      return false;
    };
    const past = [];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const style = getComputedStyle(el);
      if (!shown(el, style) || clippedByAncestor(el)) continue;
      // an element that does not clip reaches as far as the content that runs out of its box
      const right = style.overflowX === "visible" ? Math.max(rect.right, rect.left + el.scrollWidth) : rect.right;
      if (right > doc.clientWidth + 1) past.push({ el, rect, right });
    }
    // `all` is in document order and a parent comes before its children: the last of the furthest is a deepest one
    const furthest = Math.max(...past.map((p) => p.right));
    const best = past.filter((p) => p.right >= furthest - 0.5).pop();
    if (best) {
      worst.widest = {
        selector: selectorFor(best.el),
        tag: best.el.localName,
        text: clean(best.el.innerText).slice(0, 80),
        rect: { x: Math.round(best.rect.x + scrollX), y: Math.round(best.rect.y + scrollY), width: Math.round(best.rect.width), height: Math.round(best.rect.height) },
        right: Math.round(best.right + scrollX),
        past: Math.round(best.right - doc.clientWidth),
      };
    }
  }
  const cuts = [];
  const CUTS = ["hidden", "clip"];
  for (const el of all) {
    const style = getComputedStyle(el);
    const x = CUTS.includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1 ? el.scrollWidth - el.clientWidth : 0;
    const y = CUTS.includes(style.overflowY) && el.scrollHeight > el.clientHeight + 1 ? el.scrollHeight - el.clientHeight : 0;
    if ((x > 0 || y > 0) && shown(el, style) && clean(el.innerText)) cuts.push({ el, style, x, y });
  }
  worst.clipped = cuts
    .filter((cut) => !cuts.some((other) => other !== cut && cut.el.contains(other.el)))
    .map((cut) => ({
      selector: selectorFor(cut.el),
      tag: cut.el.localName,
      text: clean(cut.el.innerText).slice(0, 40),
      overflowX: cut.style.overflowX,
      overflowY: cut.style.overflowY,
      scrollWidth: cut.el.scrollWidth,
      clientWidth: cut.el.clientWidth,
      scrollHeight: cut.el.scrollHeight,
      clientHeight: cut.el.clientHeight,
      clippedPx: cut.x * cut.el.clientHeight + cut.y * cut.el.clientWidth,
    }))
    .sort((a, b) => b.clippedPx - a.clippedPx || a.selector.localeCompare(b.selector))
    .slice(0, clippedLimit);
  return { ...measured, worst };
}

// ---------------------------------------------------------------------------
// In-page script: the worst case
// ---------------------------------------------------------------------------

/** Settle time between the injection and its measurement; how many clipped elements become findings. */
const WORST_SETTLE_MS = 150;
const WORST_CLIPPED_LIMIT = 10;

/**
 * Runs inside the page (serialised with toString()): lengthens the text and pads the lists of the
 * page in place. -> { injectedTexts, clonedRows }.
 * Text: every text node of a visible element (1 to 80 characters, not in pre, code, script,
 * style, textarea, [contenteditable] or [data-gb-skip-worst]) is its own words repeated until it
 * is at least 2.5 times as long and at least 28 characters; no node is touched twice. Rows:
 * every `table tbody` with fewer than 12 rows and every ul/ol with 1 to 11 direct li children
 * gets its last row / item cloned until it has 12 (ids removed from the clones).
 */
function worstCaseInject() {
  const MIN_LENGTH = 28;
  const RATIO = 2.5;
  const ROWS = 12;
  const SKIP = "pre, code, script, style, textarea, [contenteditable], [data-gb-skip-worst]";
  const visible = (el) => {
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && el.getClientRects().length > 0;
  };
  let injectedTexts = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || el.closest(SKIP) || !visible(el)) continue;
    const text = node.nodeValue.replace(/\s+/g, " ").trim();
    if (text.length < 1 || text.length > 80) continue;
    const words = text.split(" ");
    const target = Math.max(text.length * RATIO, MIN_LENGTH);
    const out = [];
    do {
      out.push(...words);
    } while (out.join(" ").length < target);
    node.nodeValue = `${/^\s*/.exec(node.nodeValue)[0]}${out.join(" ")}${/\s*$/.exec(node.nodeValue)[0]}`;
    injectedTexts += 1;
  }
  let clonedRows = 0;
  const pad = (parent, selector) => {
    const items = parent.querySelectorAll(selector);
    const last = items[items.length - 1];
    for (let i = items.length; i < ROWS; i += 1) {
      const clone = last.cloneNode(true);
      clone.removeAttribute("id");
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      parent.appendChild(clone);
      clonedRows += 1;
    }
  };
  for (const body of document.querySelectorAll("table tbody")) {
    if (body.querySelectorAll(":scope > tr").length > 0) pad(body, ":scope > tr");
  }
  for (const list of document.querySelectorAll("ul, ol")) {
    const items = list.querySelectorAll(":scope > li").length;
    if (items > 0) pad(list, ":scope > li");
  }
  return { injectedTexts, clonedRows };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/** Summary row of one compared page or endpoint: findings by severity plus the number of changes. */
function newSummary(kind, c) {
  return {
    id: kind === "page" ? `${c.page} ${captureName(c.viewport, c.theme, c.state, c.role)}` : `${c.endpoint}${c.role ? `.${c.role}` : ""}`,
    kind,
    status: "unchanged",
    counts: { error: 0, warn: 0, info: 0, changes: 0 },
  };
}

function summaryRow(row) {
  const c = row.counts;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [];
  if (c.error) parts.push(plural(c.error, "error"));
  if (c.warn) parts.push(plural(c.warn, "warn"));
  if (c.info) parts.push(plural(c.info, "info"));
  if (c.changes) parts.push(plural(c.changes, "change"));
  return { id: row.id, status: row.status, summary: parts.join(", ") };
}

const dims = (c) => (c && c.width !== null ? { width: c.width, height: c.height } : null);
const percent = (ratio) => `${(ratio * 100).toFixed(ratio * 100 < 0.1 ? 2 : 1)}%`;

/** `body > main:nth-child(2) > div:nth-child(2) "Team $12 per seat.": right edge 440px, 50px past the 390px viewport`. */
function describeOffender(o, clientWidth) {
  const label = `${o.selector}${o.text ? ` "${o.text}"` : ""}`;
  return o.past >= 0
    ? `${label}: right edge ${o.rect.x + o.rect.width}px, ${o.past}px past the ${clientWidth}px viewport`
    : `${label}: left edge ${o.rect.x}px, ${o.past}px past the left side of the viewport`;
}

/** Up to three offenders of a capture in document order, each with its rect past the edge; "" when there are none. */
function offenderList(c) {
  const offenders = c.offenders ?? [];
  if (offenders.length === 0) return "";
  return `: ${offenders.slice(0, 3).map((o) => describeOffender(o, c.clientWidth)).join("; ")}${offenders.length > 3 ? `; and ${offenders.length - 3} more` : ""}`;
}

/** The clipped offenders of a capture with the ancestor that hides them, for the clipped-content message. */
function clippedList(c) {
  return (c.offenders ?? [])
    .filter((o) => o.clipped)
    .slice(0, 3)
    .map((o) => `${describeOffender(o, c.clientWidth)}, hidden by ${o.clipper.selector} (overflow-x: ${o.clipper.overflowX})`)
    .join("; ");
}

function describeErrors(c) {
  const parts = [];
  if (c.httpStatus !== null) parts.push(`HTTP ${c.httpStatus}`);
  if (c.errors.length > 0) parts.push(`${c.errors.length} page error(s): ${c.errors[0].slice(0, 200)}`);
  return parts.join(", ") || "capture failed";
}

function comparePages({ ctx, pass, variant, base, cand }) {
  const { settings, noise } = ctx;
  const { pixelThreshold, minRegionArea } = settings.capture;
  const suffix = variant?.suffix ?? "";
  const pages = [];
  /** name-loss findings by page/role/state/variant + lost lines -> their finding and the viewports it was seen on */
  const nameLosses = new Map();
  for (const c of cand.pages) {
    const b = base.pages.find((x) => pageKey(x) === pageKey(c));
    const combo = captureName(c.viewport, c.theme, c.state, c.role);
    const location = `page ${c.page}${suffix} ${combo}`;
    const row = newSummary("page", c);
    pass.summary.push(row);
    // page findings carry the capture they come from (viewport, theme, role, state) besides `page`
    const add = (rule, message, opts = {}, at = location) => {
      const f = Object.assign(finding(rule, at, message, { page: c.page + suffix, ...opts }), comboOf(c));
      pass.findings.push(f);
      row.counts[f.severity] += 1;
      return f;
    };
    const page = {
      id: c.page,
      role: c.role,
      viewport: c.viewport,
      theme: c.theme,
      state: c.state,
      status: "unchanged",
      pixelRatio: 0,
      dimensions: { baseline: dims(b), candidate: dims(c) },
      overflow: c.overflow,
      clipped: c.clipped === true,
      offenders: c.offenders ?? [],
      regions: [],
      noiseRegions: noise?.[pageKey(c)] ?? [],
      // manifest page mask (as the manifest says now): the regions measured in both captures (an older baseline has none)
      maskRegions: ctx.manifest.pages.find((p) => p.id === c.page)?.mask?.length ? [...(c.maskRegions ?? []), ...(b?.maskRegions ?? [])] : [],
      aria: { added: [], removed: [], nameLosses: [] },
    };
    pages.push(page);
    row.status = page.status;

    // 0. redirected to the login page (either side): an env error, never compared
    const redirected = [c, b].find((x) => x?.status === "login-redirect");
    if (redirected) {
      page.status = "login-redirect";
      row.status = "login-redirect";
      const side = redirected === c ? "candidate" : "baseline";
      const visitor = c.role ?? "anonymous";
      const fix = c.role ? `refresh the storageState file of role "${c.role}" (sign in again and save the state)` : "capture the page as a role that can see it (manifest page roles)";
      addEnvError(
        ctx.result,
        { page: c.page + suffix, visitor, kind: "login-redirect", side, url: redirected.url, finalUrl: redirected.finalUrl, message: `redirected to login (${redirected.finalUrl}): the ${visitor} visitor is not signed in on the ${side} — ${fix}` },
        combo,
      );
      continue;
    }
    // 1. broken: the candidate failed to load or reported errors; a broken page never passes
    if (c.status === "error" || c.status === "broken") {
      page.status = c.status;
      page.error = describeErrors(c);
      row.status = c.status;
      add("diff.page.broken", `candidate page ${c.status}: ${describeErrors(c)}`, {
        isNew: !(b && (b.status === "broken" || b.status === "error")),
        snippet: c.errors.join("\n").slice(0, 500) || undefined,
        fix: "Fix the app so the page loads without errors, then rerun the diff.",
      });
      if (c.status === "error") continue;
    }
    // 2. nothing to compare against
    if (base.missing) {
      page.status = "error";
      page.error = "no baseline capture of this variant";
      row.status = "error";
      continue;
    }
    if (!b || b.status === "error" || !b.files.png) {
      row.status = "error";
      add("diff.no-baseline", "no baseline capture of this page to compare against", { severity: "info" });
      continue;
    }
    // 3. responsive: wider than the viewport (the element that forces the width is named)
    if (c.overflow === true) {
      const isNew = b.overflow !== true;
      add("diff.page.horizontal-overflow", `page is wider than the viewport (scrollWidth ${c.width} > clientWidth ${c.clientWidth})${offenderList(c)}`, {
        severity: isNew ? "error" : "warn",
        isNew,
        fix: "Let the overflowing element shrink or wrap (min-width: 0, flex-wrap, max-width: 100%); never overflow-x: hidden on body.",
      });
    }
    // 3b. cut off: content past the edge that no scroll reaches (an ancestor hides its
    // overflow-x while the document itself does not scroll). The baseline capture holds the
    // same measure; a capture from before it existed (clipped undefined) never makes it new.
    if (c.clipped === true) {
      const isNew = b.clipped === false;
      const clippers = [...new Set((c.offenders ?? []).filter((o) => o.clipped).map((o) => o.clipper.selector))];
      add("diff.page.clipped-content", `content is cut off at the viewport edge and cannot be scrolled to: ${clippedList(c)}`, {
        severity: isNew ? "error" : "warn",
        isNew,
        fix: `Let the wide element shrink or wrap, or give it its own scroll container (a wrapper with overflow-x: auto); take overflow-x: hidden off ${clippers.join(", ")} so nothing is cut off.`,
      });
    }
    // 3c. worst case (settings.diff.worstCase): the candidate with injected long text and 12-row
    // lists, in the light theme. Warnings about the layout as it is: not compared with the baseline.
    if (c.worst) {
      page.worst = c.worst;
      const { worst } = c;
      if (worst.overflowPx > 1) {
        add("diff.page.worst-overflow", worstOverflowMessage(worst, c.clientWidth), { severity: "warn", fix: WORST_OVERFLOW_FIX });
      }
      for (const cut of worst.clipped) add("diff.page.worst-clipped", worstClippedMessage(cut), { severity: "warn", fix: WORST_CLIPPED_FIX });
    }
    // 4. pixels and dimensions
    const frozen = ctx.manifest.pages.find((p) => p.id === c.page)?.frozen === true;
    page.frozen = frozen;
    const pixel = diffImages(readPng(pass.dir.baseline, b.files.png), readPng(pass.dir.candidate, c.files.png), {
      threshold: pixelThreshold,
      minRegionArea,
      exclude: [...page.noiseRegions, ...page.maskRegions],
    });
    const dimChange = c.width !== b.width || c.height !== b.height;
    if (dimChange || !pixel.sameDimensions) {
      page.status = "dimension-change";
      row.status = page.status;
      const message = `document size changed: ${b.width}x${b.height} -> ${c.width}x${c.height}`;
      if (frozen) {
        add("diff.page.frozen-changed", message, FROZEN_FIX);
      } else {
        add("diff.page.dimension-change", message, {
          severity: "warn",
          fix: "Find the element whose size changed and fix it, or list the change for review if it is intended.",
        });
      }
    } else if (pixel.changedPixels > 0) {
      page.status = "changed";
      page.pixelRatio = pixel.diffRatio;
      page.regions = regionsWithCrops({ ctx, pass, base: b, cand: c, variant, regions: pixel.regions });
      row.status = page.status;
      row.counts.changes += pixel.regions.length;
      const message = `${pixel.regions.length} region${pixel.regions.length === 1 ? "" : "s"} differ from the baseline (${percent(pixel.diffRatio)} of pixels)`;
      if (frozen) {
        add("diff.page.frozen-changed", message, { ...FROZEN_FIX, snippet: page.regions.map((r) => `${r.id}: ${r.crops.annotated}`).join("\n") });
      } else {
        add("diff.page.changed", message, {
          severity: "info",
          snippet: page.regions.map((r) => `${r.id}: ${r.crops.annotated}`).join("\n"),
          fix: "Open the crops and describe what changed; list it for review.",
        });
      }
    }
    // 5. accessibility tree
    const aria = diffAriaSnapshots(
      fs.readFileSync(path.join(pass.dir.baseline, b.files.aria), "utf8"),
      fs.readFileSync(path.join(pass.dir.candidate, c.files.aria), "utf8"),
    );
    page.aria = aria;
    if (aria.nameLosses.length > 0) {
      // the same loss on several viewports of one page/role/state/variant is ONE finding that names them all
      const lines = aria.nameLosses.map((l) => l.trim());
      const key = `${pageKey({ ...c, viewport: "" })}\n${lines.join("\n")}`;
      const seen = nameLosses.get(key);
      if (seen) {
        if (!seen.viewports.includes(c.viewport)) seen.viewports.push(c.viewport);
        seen.finding.message = nameLossMessage(seen.viewports, lines);
      } else {
        const viewports = [c.viewport];
        // the fingerprint comes from the viewport-less message, so it survives whatever the viewports are
        const f = add("diff.aria.name-loss", nameLossMessage([], lines), {
          snippet: aria.nameLosses.join("\n"),
          fix: "Restore the label, aria-label or text of the element so assistive tech can announce it.",
        }, `page ${c.page}${suffix}${c.state ? ` ${c.state}` : ""}${c.role ? `.${c.role}` : ""}`);
        delete f.viewport;
        f.viewports = viewports;
        f.message = nameLossMessage(viewports, lines);
        nameLosses.set(key, { finding: f, viewports });
      }
    }
    if (aria.added.length > 0 || aria.removed.length > 0) {
      add("diff.aria.structure-changed", `accessibility tree changed: ${aria.added.length} line(s) added, ${aria.removed.length} removed`, {
        severity: "info",
        snippet: [...aria.removed.map((l) => `- ${l.trim()}`), ...aria.added.map((l) => `+ ${l.trim()}`)].join("\n").slice(0, 1200),
      });
      row.counts.changes += aria.added.length + aria.removed.length;
    }
  }
  return pages;
}

const nameLossMessage = (viewports, lines) =>
  `${lines.length} element(s) lost their accessible name${viewports.length ? ` (${viewports.join(", ")})` : ""}: ${lines.join("; ")}`;

/**
 * `page is 130px wider than the viewport with long text and 12-row lists (scrollWidth 520 > clientWidth 390): #save "Save Save …": right edge 520px, 130px past the 390px viewport`.
 * When the box itself fits and its text runs out of it: `… .brand "Northwind Console …": text runs to 494px, 104px past the 390px viewport`.
 */
function worstOverflowMessage(worst, clientWidth) {
  const widest = worst.widest;
  const named = widest
    ? `: ${widest.right > widest.rect.x + widest.rect.width ? describeRunout(widest, clientWidth) : describeOffender(widest, clientWidth)}`
    : "";
  return `page is ${worst.overflowPx}px wider than the viewport with long text and 12-row lists (scrollWidth ${clientWidth + worst.overflowPx} > clientWidth ${clientWidth})${named}`;
}

/** `.brand "Northwind Console Northwind Console": text runs to 494px, 104px past the 390px viewport` (the element's box fits; its content does not). */
function describeRunout(widest, clientWidth) {
  return `${widest.selector}${widest.text ? ` "${widest.text}"` : ""}: text runs to ${widest.right}px, ${widest.past}px past the ${clientWidth}px viewport`;
}

/** `#title "Invoices Invoices Invoices Invoices": its text is cut off by its own box (overflow-x: hidden; scrollWidth 420 > clientWidth 120; 8,400 px outside the box)`. */
function worstClippedMessage(cut) {
  const axes = [];
  if (cut.scrollWidth > cut.clientWidth + 1) axes.push(`overflow-x: ${cut.overflowX}; scrollWidth ${cut.scrollWidth} > clientWidth ${cut.clientWidth}`);
  if (cut.scrollHeight > cut.clientHeight + 1) axes.push(`overflow-y: ${cut.overflowY}; scrollHeight ${cut.scrollHeight} > clientHeight ${cut.clientHeight}`);
  return `${cut.selector} "${cut.text}": its text is cut off by its own box (${axes.join("; ")}; ${cut.clippedPx.toLocaleString("en-US")} px outside the box)`;
}

const WORST_OVERFLOW_FIX = "Let the element shrink or wrap (min-width: 0, flex-wrap, max-width: 100%, word-break) so the page fits the viewport with long labels and 12 rows.";
const WORST_CLIPPED_FIX = "Let the text wrap or truncate with an ellipsis on purpose (text-overflow: ellipsis), or let the box grow; a box that hides its text hides real data too.";

const FROZEN_FIX = {
  fix: "A human approved this page (frozen: true). Revert the change, or get the new design approved in a gold-only change.",
};

/**
 * Regions with their crops (crops/[exp/<flag>/<variant>/]<page>/<combo>/<region>-{baseline,candidate,annotated}.png),
 * `elementsFile` + `elementIndexes` (the candidate elements whose bbox intersects the region) and
 * `baselineElementsFile` + `baselineElementIndexes` (the same for the baseline capture: the element a
 * moved or removed control used to be).
 */
function regionsWithCrops({ ctx, pass, base, cand, variant, regions }) {
  const { run } = ctx;
  const combo = captureName(cand.viewport, cand.theme, cand.state, cand.role);
  const cropDir = `crops/${variant ? `exp/${variant.experiment.flag}/${variant.variant}/` : ""}${cand.page}${variant?.suffix ?? ""}/${combo}`;
  const images = {
    baseline: readPng(pass.dir.baseline, base.files.png),
    candidate: readPng(run.runDir, cand.files.png),
  };
  if (cand.files.annotated) images.annotated = readPng(run.runDir, cand.files.annotated);
  const elements = readJson(path.join(run.runDir, cand.files.elements));
  const baselineElementsFile = baselineFile(ctx, pass, base.files.elements);
  const baselineElements = readJson(path.join(pass.dir.baseline, base.files.elements));
  const inside = (list, region) => list.filter((el) => intersects(el.bbox, region)).map((el) => el.index);
  return regions.map((region) => {
    const crops = {};
    for (const [name, image] of Object.entries(images)) {
      crops[name] = `${cropDir}/${region.id}-${name}.png`;
      writeBuffer(path.join(run.runDir, crops[name]), cropImage(image, region));
    }
    return {
      ...region,
      crops,
      elementsFile: cand.files.elements,
      elementIndexes: inside(elements, region),
      baselineElementsFile,
      baselineElementIndexes: inside(baselineElements, region),
    };
  });
}

/** Path of a baseline artifact relative to the run dir (absolute when the baseline is a dir outside of it). */
function baselineFile(ctx, pass, file) {
  const absolute = path.join(pass.dir.baseline, file);
  if (pass.dir.baseline === path.join(ctx.run.runDir, "baseline")) return path.relative(ctx.run.runDir, absolute).split(path.sep).join("/");
  return absolute;
}

function compareEndpoints({ ctx, pass, variant, base, cand }) {
  const suffix = variant?.suffix ?? "";
  const endpoints = [];
  for (const c of cand.endpoints) {
    const b = base.endpoints.find((x) => endpointKey(x) === endpointKey(c));
    const location = `endpoint ${c.endpoint}${suffix}${c.role ? ` role ${c.role}` : ""}`;
    const row = newSummary("endpoint", c);
    pass.summary.push(row);
    const entry = { id: c.endpoint, role: c.role, method: c.method, status: { baseline: b?.status ?? null, candidate: c.status }, changes: [] };
    endpoints.push(entry);
    const add = (rule, message, opts = {}) => {
      const f = Object.assign(finding(rule, location, message, { endpoint: c.endpoint + suffix, ...opts }), { role: c.role });
      pass.findings.push(f);
      row.counts[f.severity] += 1;
      return f;
    };
    if (c.skipped) {
      entry.skipped = c.skipped;
      row.status = "skipped";
      add("diff.api.write-skipped", `${c.method} ${c.url} was not sent: ${c.skipped}`, { severity: "info", isNew: false });
      continue;
    }
    if (base.missing) {
      row.status = "error";
      continue;
    }
    if (!b) {
      row.status = "error";
      add("diff.no-baseline", "no baseline capture of this endpoint to compare against", { severity: "info" });
      continue;
    }
    const stored = (x) => ({ status: x.status, contentType: x.contentType, body: x.body, error: x.error, skipped: x.skipped });
    const verdict = diffEndpoint(stored(b), stored(c), ctx.settings.capture.ignore.apiFields);
    entry.changes = verdict.changes;
    row.counts.changes = verdict.changes.length;
    for (const rule of verdict.rules) {
      const preExisting =
        rule.rule === "diff.api.status-5xx" ? statusClass(b.status) === "5xx" : rule.rule === "diff.api.unreachable" ? b.status === null : false;
      row.status = rule.severity === "error" ? "fail" : "changed";
      add(rule.rule, rule.message, { severity: rule.severity, isNew: !preExisting, snippet: JSON.stringify(verdict.changes.slice(0, 5)) });
    }
  }
  return endpoints;
}

function comparePerf({ ctx, pass, base, cand, perf }) {
  const rows = [];
  const byKey = new Map(base.pages.map((p) => [pageKey(p), p]));
  for (const c of cand.pages) {
    const b = byKey.get(pageKey(c));
    if (!c.files.perf || !b?.files.perf) continue;
    const baseline = readJson(path.join(pass.dir.baseline, b.files.perf));
    const candidate = readJson(path.join(pass.dir.candidate, c.files.perf));
    rows.push({ page: c.page, role: c.role, viewport: c.viewport, theme: c.theme, state: c.state, baseline, candidate });
    const row = pass.summary.find((r) => r.kind === "page" && r.id === newSummary("page", c).id);
    for (const rule of perfRules(baseline, candidate, perf, { page: c.page, viewport: c.viewport })) {
      const f = Object.assign(
        finding(rule.rule, `page ${c.page} ${captureName(c.viewport, c.theme, c.state, c.role)} perf`, rule.message, { page: c.page, severity: rule.severity }),
        comboOf(c),
      );
      pass.findings.push(f);
      row.counts.warn += 1;
    }
  }
  return rows;
}

/** Experiment delta: the variant candidate against the control candidate of the same build. */
function compareDeltas({ ctx, control, pass, variant }) {
  const { settings, noise } = ctx;
  const { pixelThreshold, minRegionArea } = settings.capture;
  const suffix = variant.suffix;
  const deltas = [];
  const findings = [];
  for (const c of pass.capture.candidate.pages) {
    const controlPage = control.capture.candidate.pages.find((x) => pageKey(x) === pageKey(c));
    if (!controlPage || controlPage.status === "error" || c.status === "error") continue;
    const combo = captureName(c.viewport, c.theme, c.state, c.role);
    const mask = noise?.[pageKey(c)] ?? [];
    const controlPng = readPng(ctx.run.runDir, controlPage.files.png);
    const variantPng = readPng(ctx.run.runDir, c.files.png);
    const pixel = diffImages(controlPng, variantPng, { threshold: pixelThreshold, minRegionArea, exclude: [...mask, ...(ctx.manifest.pages.find((p) => p.id === c.page)?.mask?.length ? [...(c.maskRegions ?? []), ...(controlPage.maskRegions ?? [])] : [])] });
    const delta = {
      page: c.page,
      role: c.role,
      viewport: c.viewport,
      theme: c.theme,
      state: c.state,
      status: pixel.sameDimensions ? (pixel.changedPixels > 0 ? "changed" : "unchanged") : "dimension-change",
      pixelRatio: pixel.diffRatio,
      noiseRegions: mask,
      regions: [],
    };
    if (delta.status !== "unchanged") {
      const cropDir = `crops/exp/${variant.experiment.flag}/${variant.variant}/${c.page}/${combo}`;
      delta.regions = pixel.regions.map((region) => {
        const crops = {};
        for (const [name, image] of [["control", controlPng], ["variant", variantPng]]) {
          crops[name] = `${cropDir}/${region.id}-${name}.png`;
          writeBuffer(path.join(ctx.run.runDir, crops[name]), cropImage(image, region));
        }
        // crops.annotated is null here: eye sends the control and variant crops of a delta
        return { id: region.id, x: region.x, y: region.y, width: region.width, height: region.height, crops, elementsFile: c.files.elements };
      });
      findings.push(
        Object.assign(
          finding(
            "exp.delta",
            `page ${c.page}${suffix} ${combo}`,
            `variant ${variant.experiment.flag}:${variant.variant} differs from the control candidate: ${
              delta.status === "dimension-change" ? "document size changed" : `${pixel.regions.length} region(s), ${percent(pixel.diffRatio)} of pixels`
            }`,
            {
              severity: "info",
              page: c.page + suffix,
              snippet: delta.regions.map((r) => `${r.id}: ${r.crops.variant}`).join("\n"),
              fix: "Open the control/variant crops and describe the difference for review.",
            },
          ),
          comboOf(c),
        ),
      );
    }
    deltas.push(delta);
  }
  return { deltas, findings };
}

// ---------------------------------------------------------------------------
// Start (only when run as a script; importing runDiff from another module must not execute it)
// ---------------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await main();
  process.exitCode = code;
}
