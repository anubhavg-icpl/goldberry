/**
 * a11y.mjs — axe-core audit of every page in gold/manifest.json.
 *
 *   node gold/scripts/a11y.mjs [--base REF] [--experiments <flags|all>] [--dry-run]
 *
 * For each page x viewport x theme x visitor x state: one agent-browser session
 * per visitor (anonymous, plus every role whose storageState file exists; the
 * state is loaded before the first navigation), open, settle, apply the theme
 * attribute, remove the dismiss selectors, run axe. A violation is one finding
 * `a11y.axe.<ruleId>` per page and first failing target, whatever number of
 * viewports/themes/visitors it fails in (they are listed in `contexts`):
 * critical/serious -> error, moderate -> warn, minor -> info. Fingerprints
 * listed in gold/baselines/a11y-known.json are kept with isNew:false.
 *
 * axe source, in order of preference: the project's own axe-core
 * (node_modules/axe-core/axe.min.js, injected with `evalFile`), else
 * agent-browser's `a11y` command (its vendored axe-core), else `a11y.no-axe`.
 *
 * With --experiments every non-control variant (`?<param>=<flag>:<variant>`
 * appended to the page URLs) is audited the same way and compared with the
 * control: a violation the control does not have is `exp.parity-failed`
 * (error), one the control also has is reported once per variant as
 * `exp.control-failed` (info), a variant page that does not load is
 * `exp.variant-unreachable` (error).
 *
 * Writes a11y-result.json into the run dir (GOLDBERRY_RUN_ID pins it):
 *   { checks: [{ id: "a11y", status, summary, reason?, findings }],
 *     experiments: [{ flag, variant, checks: [{ id: "a11y", status, summary }], findings }] }
 * The a11y check is "fail" when the control or a variant has a new error
 * finding, "error" when the driver, axe or the app was not reachable.
 * check.mjs runs this file as a child process and merges the result.
 * Exit 0 pass, 1 a new error finding, 2 usage/config/environment.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  DEFAULT_SETTINGS,
  EXIT,
  ConfigError,
  applyVariant,
  fail,
  failingAt,
  finding,
  loadManifest,
  log,
  newRunId,
  openRun,
  parseArgs,
  printFindings,
  resolveExperiments,
  resolveLoadTimeout,
  writeArtifact,
} from "./common.mjs";
import { CONTROL_VARIANT } from "./experiments.mjs";
import { joinUrl, withQuery } from "./serve.mjs";
import { BrowserEnvError, checkVersion, launch, resolveBinary, runAxe } from "./ab.mjs";

const ANONYMOUS = "anonymous";
const RULE = {
  axe: (ruleId) => `a11y.axe.${ruleId}`,
  unreachable: "a11y.runtime.unreachable",
  noDriver: "a11y.runtime.no-driver",
  noAxe: "a11y.no-axe",
};
/** axe impact -> finding severity. */
const SEVERITY = { critical: "error", serious: "error", moderate: "warn", minor: "info" };
const NO_AXE_HINT = "npm i -D axe-core";
/** Navigation errors that mean "the app is down", not "this page is broken". */
const APP_DOWN = /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_TIMED_OUT|ERR_INTERNET_DISCONNECTED/;
/** Errors of the `a11y` command that mean the vendored axe cannot run here. */
const NO_AXE = /Unknown command|unknown flag|CDP browser|not available/i;
const KNOWN_FILE = "gold/baselines/a11y-known.json";

const SPEC = {
  name: "a11y",
  summary:
    "axe-core audit of every gold/manifest.json page: anonymous + roles with a storage-state file, per viewport, theme and state.\nCritical and serious violations fail the run; moderate are warnings, minor are info.",
  flags: {
    base: { type: "string", meaning: "git ref the change is measured against (recorded in the run)" },
    experiments: { type: "string", meaning: "flag[,flag] or all: also audit every non-control variant and compare it with the control" },
    "load-timeout-ms": { type: "string", meaning: "page-load timeout in ms (default $GOLDBERRY_LOAD_TIMEOUT_MS, else settings.app.loadTimeoutMs, else 60000)" },
    "dry-run": { type: "bool", meaning: "print the capture plan (binary, axe source, sessions, page URLs) and exit without touching gold/" },
  },
  examples: ["--base main", "--experiments all --base main", "--experiments new-nav", "--dry-run"],
};

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

const visitIdOf = (page, state) => (state?.id ? `${page.id}:${state.id}` : page.id);
const statesOf = (page) => (page.states?.length > 0 ? page.states : [{ id: null, query: "" }]);
const viewportLabel = (viewport) => `${viewport.name} ${viewport.width}x${viewport.height}`;
const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Page URL of a state: the page path plus the state query ("?a=b" or "a=b"), merged with a query the path already carries. */
function stateUrl(baseUrl, pagePath, state) {
  return withQuery(joinUrl(baseUrl, pagePath), String(state?.query ?? "").replace(/^\?/, ""));
}

/**
 * What will be audited: visitors (one session each), the control visits, the
 * viewports, themes and non-control variants. Roles without an existing
 * storageState file are not visited (warned once).
 */
function buildPlan(root, manifest, experiments) {
  const { settings, roles, pages } = manifest;
  const viewports = settings.capture.viewports;
  if (viewports.length === 0) throw new ConfigError("settings.capture.viewports must list at least one viewport");
  const themeAttribute = settings.capture.themeAttribute;
  const themes = settings.capture.themes.length > 0 ? settings.capture.themes : ["light"];
  if (themeAttribute === null) {
    const odd = themes.filter((theme) => theme !== "light" && theme !== "dark");
    if (odd.length > 0) throw new ConfigError(`settings.capture.themes: "${odd.join('", "')}" needs settings.capture.themeAttribute (only "light" and "dark" can be emulated without it)`);
  }
  const withState = new Map();
  for (const role of roles) {
    if (role.storageState && fs.existsSync(path.resolve(root, role.storageState))) withState.set(role.id, role);
    else log.warn(`role "${role.id}" has no storageState file${role.storageState ? ` at ${role.storageState}` : ""}: its pages are visited signed out only`);
  }
  const visitors = new Map([[ANONYMOUS, { id: ANONYMOUS, role: null }]]);
  const visits = [];
  for (const page of pages) {
    const roleIds = page.roles === undefined ? [...withState.keys()] : page.roles.filter((id) => withState.has(id));
    const visitorIds = [...new Set([ANONYMOUS, ...roleIds])];
    for (const id of visitorIds) if (!visitors.has(id)) visitors.set(id, { id, role: withState.get(id) ?? null });
    for (const state of statesOf(page)) {
      visits.push({ page, state, visitId: visitIdOf(page, state), visitorIds, url: stateUrl(settings.app.baseUrl, page.path, state) });
    }
  }
  const variants = experiments.flatMap((experiment) =>
    experiment.variants
      .filter((variant) => variant !== CONTROL_VARIANT)
      .map((variant) => ({ experiment, variant, label: `${experiment.flag}:${variant}`, suffix: `@${experiment.flag}-${variant}` })),
  );
  return { viewports, themes, themeAttribute, visitors: [...visitors.values()], visits, variants };
}

/** `node_modules/axe-core/axe.min.js` of the project, or null when the project did not install axe-core. */
function resolveAxe(root) {
  try {
    return createRequire(path.join(root, "package.json")).resolve("axe-core/axe.min.js");
  } catch {
    return null;
  }
}

/** Fingerprints accepted by a human in gold/baselines/a11y-known.json ({ "known": ["<fingerprint>"] }). */
function loadKnown(root) {
  const file = path.join(root, KNOWN_FILE);
  if (!fs.existsSync(file)) return new Set();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new ConfigError(`${KNOWN_FILE} is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(data?.known) || data.known.some((entry) => typeof entry !== "string")) {
    throw new ConfigError(`${KNOWN_FILE} must be { "known": ["<fingerprint>"] }`);
  }
  return new Set(data.known);
}

// ---------------------------------------------------------------------------
// Violations -> findings
// ---------------------------------------------------------------------------

/** An axe target path (frames, shadow roots) as one selector: `#frame >>> #host >>> #button`. */
function targetSelector(target) {
  const parts = [];
  const walk = (node) => (Array.isArray(node) ? node.forEach(walk) : parts.push(String(node)));
  walk(target ?? []);
  return parts.join(" >>> ") || "(page)";
}

const issueKey = (ruleId, visitId, target) => `${ruleId}|${visitId}|${target}`;
/** The location of a page-wide finding: never ends in `:<digits>`, so finding() derives no file:line from it. */
const pageLocation = (visitId) => `${visitId} page`;

/** Adds the violations of one visit to `bucket`: one issue per rule, visit and failing target. */
function record(bucket, violations, visitId, context) {
  for (const violation of violations) {
    for (const node of violation.nodes) {
      const target = targetSelector(node.target);
      const key = issueKey(violation.id, visitId, target);
      let issue = bucket.get(key);
      if (!issue) {
        issue = {
          ruleId: violation.id,
          impact: violation.impact,
          help: violation.help,
          helpUrl: violation.helpUrl,
          visitId,
          target,
          html: node.html,
          failureSummary: node.failureSummary,
          nodeCount: 0,
          contexts: [],
        };
        bucket.set(key, issue);
      }
      issue.nodeCount = Math.max(issue.nodeCount, violation.nodeCount);
      if (!issue.contexts.includes(context)) issue.contexts.push(context);
    }
  }
}

const clip = (text, max = 300) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * A recorded issue as the finding `a11y.axe.<ruleId>`: message = `<help> (<impact>)`,
 * fix = what to do with the first target and where to read more, snippet = axe's
 * failure summary of that first node, as axe prints it and at most 300
 * characters. A fingerprint in `known` comes back isNew:false.
 */
function issueFinding(issue, known) {
  const impact = issue.impact ?? "no impact";
  const out = finding(RULE.axe(issue.ruleId), `${issue.visitId} ${issue.target}`, `${issue.help} (${impact})`, {
    severity: SEVERITY[issue.impact] ?? "info",
    page: issue.visitId,
    snippet: clip(String(issue.failureSummary ?? "").trim()),
    fix: `${issue.help} Fix the first target ${issue.target} (rule ${issue.ruleId}: see ${issue.helpUrl}).`,
  });
  out.nodeCount = issue.nodeCount;
  out.contexts = issue.contexts;
  if (known.has(out.fingerprint)) out.isNew = false;
  return out;
}

const live = (findings) => findings.filter((f) => f.isNew !== false);
const bySeverity = (findings, severity) => live(findings).filter((f) => f.severity === severity).length;

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

class AppDown extends Error {}
class NoAxe extends Error {}

/** Removes the dismiss elements and sets the theme attribute, after the page settled. */
const PREPARE_JS = `(() => {
  const invalid = [];
  for (const selector of __DISMISS__) {
    try { document.querySelectorAll(selector).forEach((el) => el.remove()); }
    catch { invalid.push(selector); }
  }
  if (__ATTRIBUTE__) document.documentElement.setAttribute(__ATTRIBUTE__, __THEME__);
  return { invalid };
})()`;

const prepareScript = (themeAttribute, theme, dismiss) =>
  PREPARE_JS.replace("__DISMISS__", JSON.stringify(dismiss ?? [])).replace("__ATTRIBUTE__", JSON.stringify(themeAttribute)).replace("__THEME__", JSON.stringify(theme));

/** Opens, settles and audits one visit. `{ unreachable }` when the page did not load. Throws AppDown when the app does not answer. */
async function auditVisit(client, { url, visit, context, theme, plan, settleMs, axePath, bucket }) {
  const nav = await client.open(url);
  if (nav.error) {
    if (APP_DOWN.test(nav.error)) throw new AppDown(nav.error);
    return { unreachable: `page could not be loaded: ${nav.error}` };
  }
  if (nav.status !== null && nav.status >= 400) return { unreachable: `page responded HTTP ${nav.status}: ${nav.finalUrl}` };
  await client.settle(settleMs);
  const prepared = await client.eval(prepareScript(plan.themeAttribute, theme, visit.page.dismiss));
  if (prepared?.invalid?.length > 0) throw new ConfigError(`page "${visit.page.id}": dismiss selector "${prepared.invalid[0]}" is not valid`);
  let axe;
  try {
    axe = await runAxe(client, axePath);
  } catch (error) {
    if (error instanceof BrowserEnvError && axePath === null && NO_AXE.test(error.message)) throw new NoAxe(error.reason);
    throw error;
  }
  record(bucket, axe.violations, visit.visitId, context);
  return { violations: axe.violations.length, axe };
}

/** One visit; when the daemon drops a response (BrowserEnvError kind "lost") the session setup is repeated and the visit runs once more. */
async function auditVisitAgain(client, { setup, ...visit }) {
  try {
    return await auditVisit(client, visit);
  } catch (error) {
    if (!(error instanceof BrowserEnvError && error.kind === "lost")) throw error;
    log.warn(`${visit.visit.visitId}: the browser session dropped (${oneLine(error.reason)}); visiting again`);
    await setup();
    return auditVisit(client, visit);
  }
}

/**
 * Control first, then every variant, with one session per visitor.
 * -> { control: Map<key, issue>, unreachable: Map<visitId, message>, experiments: [{ flag, variant, label, suffix, issues, unreachable }], visits, axe }
 */
async function auditAll({ root, settings, binary, plan, axePath, loadTimeoutMs }) {
  const control = new Map();
  const unreachable = new Map();
  const experiments = plan.variants.map((variant) => ({ ...variant, issues: new Map(), unreachable: new Map() }));
  const runs = [
    { label: "control", suffix: "", issues: control, unreachable, urlOf: (visit) => visit.url },
    ...experiments.map((variant) => ({ label: variant.label, suffix: variant.suffix, issues: variant.issues, unreachable: variant.unreachable, urlOf: (visit) => applyVariant(visit.url, variant.experiment, variant.variant) })),
  ];
  let visits = 0;
  let axe = null;
  let sessionCount = 0;
  for (const visitor of plan.visitors) {
    const mine = plan.visits.filter((visit) => visit.visitorIds.includes(visitor.id));
    if (mine.length === 0) continue;
    const client = await launch({ session: `goldberry-${process.pid}-${++sessionCount}`, cwd: root, binary, loadTimeoutMs });
    try {
      if (visitor.role) await client.cookies.load(visitor.role.storageState);
      for (const run of runs) {
        for (const viewport of plan.viewports) {
          await client.setViewport(viewport.width, viewport.height);
          for (const theme of plan.themes) {
            if (plan.themeAttribute === null) await client.setColorScheme(theme);
            for (const visit of mine) {
              const where = `${visit.visitId} ${viewport.name}/${theme}/${visitor.id}${run.suffix ? ` (${run.label})` : ""}`;
              const outcome = await auditVisitAgain(client, {
                url: run.urlOf(visit),
                visit,
                context: `${viewport.name}/${theme}/${visitor.id}`,
                theme,
                plan,
                settleMs: settings.app.settleMs,
                axePath,
                bucket: run.issues,
                // after a lost daemon response the browser may have been relaunched: the session setup is repeated
                setup: async () => {
                  if (visitor.role) await client.cookies.load(visitor.role.storageState);
                  await client.setViewport(viewport.width, viewport.height);
                  if (plan.themeAttribute === null) await client.setColorScheme(theme);
                },
              });
              if (outcome.axe) {
                visits += 1;
                axe ??= { source: outcome.axe.source, axeVersion: outcome.axe.axeVersion };
              }
              if (outcome.unreachable) {
                run.unreachable.set(visit.visitId, `${run.suffix ? `${run.suffix} ` : ""}${outcome.unreachable}`);
                log.warn(`${where}: ${outcome.unreachable}`);
              } else if (outcome.violations > 0) log.warn(`${where}: ${outcome.violations} axe rule(s) failed`);
            }
          }
        }
      }
    } finally {
      await client.close();
    }
  }
  return { control, unreachable, experiments, visits, axe };
}

// ---------------------------------------------------------------------------
// Experiments
// ---------------------------------------------------------------------------

/**
 * The exp.* findings of one variant next to the control (known fingerprints are
 * accepted in both). `control` and `controlUnreachable` are the control's issue
 * and unreachable maps; a page the control could not load either is not held against the variant.
 */
function parityFindings(variant, control, controlUnreachable, known) {
  const isNew = (issue) => issueFinding(issue, known).isNew !== false;
  const controlKeys = new Set([...control.keys()].filter((key) => isNew(control.get(key))));
  const mine = [...variant.issues.values()].filter(isNew);
  const shared = mine.filter((issue) => controlKeys.has(issueKey(issue.ruleId, issue.visitId, issue.target)));
  const findings = mine
    .filter((issue) => !control.has(issueKey(issue.ruleId, issue.visitId, issue.target)))
    .map((issue) =>
      finding("exp.parity-failed", `${issue.visitId} ${issue.target}`, `${variant.label} fails ${RULE.axe(issue.ruleId)} (${issue.help}) while the control passes`, {
        page: issue.visitId,
        snippet: issue.html,
        fix: `the ${variant.label} branch lacks what the control has; fix the variant markup: ${issue.helpUrl}`,
      }),
    );
  for (const [visitId, message] of variant.unreachable) {
    if (!controlUnreachable.has(visitId)) {
      findings.push(
        finding("exp.variant-unreachable", pageLocation(visitId), `${variant.label}: ${message} — the app did not serve the variant`, {
          page: visitId,
          fix: "wire the test-only flag override: the app must read the variant param (and header) named in the manifest",
        }),
      );
    }
  }
  if (shared.length > 0) {
    findings.push(
      finding(
        "exp.control-failed",
        `${variant.experiment.flag}/${variant.variant}`,
        `${shared.length} violation(s) also fail in the control, so ${variant.label} did not cause them: ${shared
          .slice(0, 5)
          .map((issue) => `${RULE.axe(issue.ruleId)} on ${issue.visitId} (${issue.target})`)
          .join("; ")}${shared.length > 5 ? "; …" : ""}`,
        { severity: "info", fix: "fix once under the control finding; do not count it twice" },
      ),
    );
  }
  return findings;
}

const axeLabel = (axe) => (axe ? `axe ${axe.axeVersion ?? "unknown"} (${axe.source === "project" ? "project axe-core" : "agent-browser's vendored axe-core"})` : "axe not run");

// ---------------------------------------------------------------------------
// Stage
// ---------------------------------------------------------------------------

/** The capture plan of --dry-run: the binary is looked up but never started. */
function dryRunLines({ root, settings, binary, plan, axePath, known, load }) {
  let binaryLine;
  try {
    const file = resolveBinary({ binary, cwd: root });
    binaryLine = `${file} (agent-browser ${checkVersion(file, root).join(".")})`;
  } catch (error) {
    binaryLine = `NOT FOUND — ${oneLine(error.message)}${error.hint ? ` (fix: ${error.hint})` : ""}`;
  }
  const themes = plan.themeAttribute === null ? `themes ${plan.themes.join(", ")}` : `${plan.themeAttribute}=${plan.themes.join("|")}`;
  const lines = [
    `binary: ${binaryLine}`,
    `axe: ${axePath ? `project axe-core at ${axePath}` : "agent-browser a11y (vendored axe-core)"}`,
    `known: ${known.size} fingerprint(s) in ${KNOWN_FILE}`,
    `load timeout: ${load.ms} ms (${load.from})`,
    `viewports: ${plan.viewports.map(viewportLabel).join(", ")}; ${themes}; settle ${settings.app.settleMs}ms`,
    `sessions: ${plan.visitors.map((visitor, n) => `goldberry-${process.pid}-${n + 1} ${visitor.id}${visitor.role ? ` (${visitor.role.storageState})` : ""}`).join("; ")}`,
  ];
  const list = (title, urlOf) => {
    lines.push(`${title}:`);
    for (const visitor of plan.visitors) {
      for (const viewport of plan.viewports) {
        for (const theme of plan.themes) {
          for (const visit of plan.visits.filter((v) => v.visitorIds.includes(visitor.id))) lines.push(`  ${visit.visitId} ${visitor.id} ${viewport.name} ${theme} ${urlOf(visit)}`);
        }
      }
    }
  };
  list("control", (visit) => visit.url);
  for (const variant of plan.variants) list(`variant ${variant.label}`, (visit) => applyVariant(visit.url, variant.experiment, variant.variant));
  return lines;
}

const summaryOf = (visits, violations, unreachableCount, axe) =>
  `${visits} visit(s), ${violations} violation(s)${unreachableCount > 0 ? `, ${unreachableCount} unreachable page(s)` : ""} — ${axeLabel(axe)}`;

const summaryLine = (runId, pages, violations, findings) =>
  `a11y: ${runId} pages=${pages} violations=${violations} errors=${bySeverity(findings, "error")} warns=${bySeverity(findings, "warn")}`;

async function stage({ root, base, experimentsValue, loadTimeoutValue, dryRun }) {
  const manifest = loadManifest(root);
  const { settings } = manifest;
  const load = resolveLoadTimeout(settings, loadTimeoutValue);
  const experiments = resolveExperiments(experimentsValue, manifest.experiments);
  const plan = buildPlan(root, manifest, experiments);
  const known = loadKnown(root);
  // the default binary lets $GOLDBERRY_AGENT_BROWSER (and PATH) decide; a configured one wins
  const binary = settings.browser.binary === DEFAULT_SETTINGS.browser.binary ? undefined : settings.browser.binary;
  const axePath = resolveAxe(root);

  if (dryRun) {
    const runId = process.env.GOLDBERRY_RUN_ID ?? newRunId();
    log.info("dry run: the plan is listed, nothing is captured and gold/ is not touched");
    dryRunLines({ root, settings, binary, plan, axePath, known, load }).forEach(log.info);
    log.runLine(`run ${runId} -> ${path.join(root, "gold", "runs", runId)} (dry run: not created)`);
    const line = summaryLine(runId, 0, 0, []);
    process.stdout.write(`${line}\n`);
    return { exitCode: EXIT.OK, line };
  }

  const runDir = openRun(root, settings, { base });
  let checks;
  let experimentResults = [];
  let findings = [];
  let exitCode = EXIT.OK;
  let pages = 0;
  let violations = 0;
  try {
    const audited = await auditAll({ root, settings, binary, plan, axePath, loadTimeoutMs: load.ms });
    pages = audited.visits;
    const controlFindings = [...audited.control.values()].map((issue) => issueFinding(issue, known));
    experimentResults = audited.experiments.map((variant) => {
      const findings = parityFindings(variant, audited.control, audited.unreachable, known);
      const parity = findings.filter((f) => f.rule === "exp.parity-failed").length;
      return {
        flag: variant.experiment.flag,
        variant: variant.variant,
        checks: [
          {
            id: "a11y",
            status: failingAt(findings) ? "fail" : "pass",
            summary: `${variant.label}: ${variant.issues.size} violation(s), ${parity} the control does not have, ${variant.unreachable.size} unreachable page(s)`,
          },
        ],
        findings,
      };
    });
    // check.mjs takes the exp.* findings from experiments[]: they are not repeated under checks
    const control = [
      ...[...audited.unreachable].map(([visitId, message]) => finding(RULE.unreachable, pageLocation(visitId), message, { page: visitId, fix: "the page must answer 2xx: check its path, the app server and its auth" })),
      ...controlFindings,
    ];
    findings = [...control, ...experimentResults.flatMap((experiment) => experiment.findings)];
    violations = controlFindings.length + experimentResults.flatMap((e) => e.findings).filter((f) => f.rule === "exp.parity-failed").length;
    const failingVariants = experimentResults.filter((e) => e.checks[0].status === "fail").map((e) => `${e.flag}:${e.variant} fails`);
    checks = [
      {
        id: "a11y",
        status: failingAt(findings) ? "fail" : "pass",
        summary: summaryOf(pages, controlFindings.length, audited.unreachable.size, audited.axe) + (failingVariants.length > 0 ? `; ${failingVariants.join(", ")}` : ""),
        findings: control,
      },
    ];
    if (failingAt(findings)) exitCode = EXIT.FAIL;
    writeArtifact(runDir, "a11y-result.json", { runId: runDir.runId, axe: audited.axe ?? null, checks, experiments: experimentResults });
  } catch (error) {
    let rule;
    let location;
    let message;
    let hint;
    if (error instanceof AppDown) {
      rule = RULE.unreachable;
      location = "app";
      message = `app unreachable at ${settings.app.baseUrl}: ${error.message}`;
      hint = "start the app (settings.app.startCommand) and check settings.app.baseUrl";
    } else if (error instanceof NoAxe) {
      rule = RULE.noAxe;
      location = "a11y";
      message = `no axe-core to run: the project has no node_modules/axe-core and agent-browser's a11y command cannot run here (${oneLine(error.message)})`;
      hint = NO_AXE_HINT;
    } else if (error instanceof BrowserEnvError) {
      rule = RULE.noDriver;
      location = "a11y";
      message = `agent-browser failed: ${oneLine(error.reason)}${error.command ? ` [${error.command}]` : ""}`;
      hint = error.hint ?? "run agent-browser --version and the command above by hand";
    } else throw error;
    findings = [finding(rule, location, hint ? `${message} (fix: ${hint})` : message, { page: location, fix: hint })];
    checks = [{ id: "a11y", status: "error", summary: `${rule}: ${oneLine(message)}`, reason: oneLine(message), findings }];
    exitCode = EXIT.USAGE;
    writeArtifact(runDir, "a11y-result.json", { runId: runDir.runId, axe: null, checks, experiments: [] });
  }
  printFindings(findings);
  const line = summaryLine(runDir.runId, pages, violations, findings);
  process.stdout.write(`${line}\n`);
  return { exitCode, line };
}

async function main(argv = process.argv.slice(2)) {
  const { values, unknown, help } = parseArgs(argv, SPEC);
  if (help) return EXIT.OK;
  if (unknown.length > 0) return fail(unknown[0]);
  try {
    return (
      await stage({
        root: process.cwd(),
        base: values.base,
        experimentsValue: values.experiments,
        loadTimeoutValue: values["load-timeout-ms"],
        dryRun: values["dry-run"] === true,
      })
    ).exitCode;
  } catch (err) {
    if (err instanceof ConfigError) return fail(err.message);
    throw err;
  }
}

const code = await main();
process.exitCode = code;
