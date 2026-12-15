#!/usr/bin/env node
/**
 * eye.mjs — vision review of the changed regions of a run.
 *
 *   node gold/scripts/eye.mjs [--run ID] [--regions N] [--consensus] [--provider pi|claude] [--dry-run]
 *
 * Reads diff.json, crops/ and the elements files (written by diff.mjs), asks the vision provider
 * about every changed region, cross-checks each model finding against the DOM and writes
 * eye.json. Model output only flags (P1): findings are review items, the exit code is 0 whenever
 * the review ran and 2 only for a usage or environment problem.
 *
 * The last stdout line is the summary of the review:
 *   eye: <runId> regions=<reviewed> findings=<n> unreviewed=<n> inconclusive=<n>[ confirmed=<n>][ deltas=<d>]
 * findings counts every finding in eye.json, confirmed only what consensus confirmed, unreviewed
 * every region not reviewed (cap reached, provider error, unusable output).
 *
 * Re-running is safe: eye.json of the same run is overwritten. eye never creates a run dir: it
 * reviews an existing one (named with --run or GOLDBERRY_RUN_ID, else the newest open run).
 * --dry-run checks what a run needs (the run and its diff.json, the provider) and prints what it
 * would review, without calling the provider or writing anything.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXIT,
  ArtifactError,
  ConfigError,
  fail,
  loadManifest,
  log,
  newestOpenRunId,
  openRun,
  parseArgs,
  readArtifact,
} from "./common.mjs";
import { modelLabel, planEye, printSummary, runEye } from "./vision/run.mjs";
import { VisionEnvError } from "./vision/types.mjs";

const NAME = "eye";
const SPEC = {
  name: NAME,
  summary: [
    "Vision review of the changed regions of a run. Every finding is a review item: eye never fails a run.",
    "Writes gold/runs/<runId>/eye.json (regions with verdict pass|fail|inconclusive, findings with domCheck, flags and triage).",
    "Exit codes here: 0 = reviewed, 2 = usage or environment error (provider missing, no diff.json, every region unreviewed). Never 1 or 3.",
  ].join("\n"),
  flags: {
    help: { type: "bool", short: "h", meaning: "show this help and exit" },
    run: { type: "string", meaning: "review this run dir (default: GOLDBERRY_RUN_ID, else the newest open run)" },
    regions: { type: "int", meaning: "review at most N regions, most important first (default: settings.vision.maxRegions)" },
    consensus: {
      type: "bool",
      meaning: "also run the second provider: an item both flag is a finding, an item one flags is a review",
    },
    provider: {
      type: "string",
      meaning: "pi or claude: the primary provider, or the second one together with --consensus",
    },
    "dry-run": {
      type: "bool",
      meaning: "check the run and the provider and print what would be reviewed; call nothing, write nothing (exit 0)",
    },
  },
  examples: ["--run 20261214-101500-ab12", "--regions 5", "--consensus --provider claude", "--provider claude", "--dry-run --provider claude"],
};

/**
 * `--dry-run`: what a real run would do, as text. `plan` is everything the review needs, so the
 * plan is the real selection: the regions, most important first, cut to the cap.
 */
function dryRunReport(run, plan) {
  const providers = [plan.primary, ...(plan.second ? [plan.second] : [])];
  const names = plan.selected.map((target) => `${target.page.id}/${target.region.id}`);
  const lines = [
    "goldberry eye — dry run: no provider is called, eye.json is not written",
    `${plan.all.length} region(s) to review in ${path.relative(run.root, run.runDir)}` +
      (plan.all.length > plan.limit ? `; the cap (${plan.limit}) would review the ${plan.selected.length} most important` : ""),
    `would review: ${names.join(", ") || "nothing"}`,
  ];
  for (const provider of providers) lines.push(`would ask ${provider.name} once per region: ${provider.template}`);
  lines.push(`would write ${path.join(path.relative(run.root, run.runDir), "eye.json")}`);
  return lines.join("\n");
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} the exit code
 */
export async function main(argv = process.argv.slice(2)) {
  const { values, unknown, help } = parseArgs(argv, SPEC);
  if (help) return EXIT.OK;
  if (unknown.length) return fail(`invalid arguments: ${unknown.join("; ")}`);

  if (values.regions !== undefined && values.regions < 1) {
    return fail(`--regions must be 1 or more (got ${values.regions})`);
  }
  if (values.provider !== undefined && !["pi", "claude"].includes(values.provider)) {
    return fail(`--provider must be pi or claude (got "${values.provider}")`);
  }
  const root = process.cwd();
  const runsDir = path.join(root, "gold", "runs");
  const named =
    values.run !== undefined
      ? { id: values.run, missing: `--run needs an existing run dir: gold/runs/${values.run} not found` }
      : process.env.GOLDBERRY_RUN_ID
        ? { id: process.env.GOLDBERRY_RUN_ID, missing: `GOLDBERRY_RUN_ID names a run dir that does not exist: gold/runs/${process.env.GOLDBERRY_RUN_ID}` }
        : null;
  let runId;
  if (named) {
    if (!fs.existsSync(path.join(runsDir, named.id, "pipeline.json"))) return fail(named.missing);
    runId = named.id;
  } else {
    runId = newestOpenRunId(runsDir);
    if (!runId) return fail("no open run to review: run the diff first, or pass --run ID");
  }

  let manifest;
  try {
    manifest = loadManifest(root);
  } catch (err) {
    if (err instanceof ConfigError) return fail(err.message);
    throw err;
  }

  try {
    const run = openRun(root, manifest.settings, { runId });
    const opts = {
      run,
      pages: manifest.pages,
      maxRegions: values.regions,
      consensus: values.consensus,
      provider: values.provider,
    };
    if (values["dry-run"] === true) {
      const plan = planEye(opts);
      log.info(dryRunReport(run, plan));
      log.flush();
      const providers = [plan.primary, ...(plan.second ? [plan.second] : [])];
      process.stdout.write(
        `${NAME}: ${run.runId} DRY-RUN would-review=${plan.selected.length} of=${plan.all.length}` +
          ` provider=${providers.map((provider) => provider.name).join("+")} model=${providers.map((provider) => modelLabel(provider)).join("+")}\n`,
      );
      return EXIT.OK;
    }
    const previous = readArtifact(run, "eye.json");
    if (previous) log.info(`already reviewed ${previous.summary?.regions ?? 0} region(s), re-reviewing`);
    const { exitCode, result } = await runEye(opts);
    if (exitCode === EXIT.OK) {
      printSummary(result);
      // The success line (stdout, no colours): eye reviews, it never fails.
      const s = result.summary;
      process.stdout.write(
        `${NAME}: ${run.runId} regions=${s.reviewed} findings=${result.findings.length} unreviewed=${s.unreviewed}` +
          ` inconclusive=${s.verdicts.inconclusive}${s.finding > 0 ? ` confirmed=${s.finding}` : ""}${`deltas` in s ? ` deltas=${s.deltas}` : ""}\n`,
      );
      return EXIT.OK;
    }
    // Nothing was reviewed: an error, the table with the per-region causes, the verdict line last.
    fail(`none of the ${result.summary.regions} region(s) could be reviewed (provider or output errors, see the table and eye.json)`);
    printSummary(result);
    return EXIT.USAGE;
  } catch (err) {
    if (err instanceof ConfigError || err instanceof VisionEnvError || err instanceof ArtifactError) return fail(err.message);
    throw err;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await main();
  process.exitCode = code;
}
