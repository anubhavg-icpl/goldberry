#!/usr/bin/env node
/**
 * eye.mjs — vision review of the changed regions of a run.
 *
 *   node gold/scripts/eye.mjs [--run ID] [--regions N] [--consensus] [--provider pi|claude]
 *
 * Reads diff.json, crops/ and the elements files (written by diff.mjs), asks the vision provider
 * about every changed region, cross-checks each model finding against the DOM and writes
 * eye.json. Model output only flags (P1): findings are review items, the exit code is 0 whenever
 * the review ran and 2 only for a usage or environment problem.
 *
 * Re-running is safe: eye.json of the same run is overwritten. eye never creates a run dir: it
 * reviews an existing one (named with --run or GOLDBERRY_RUN_ID, else the newest open run).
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
  openRun,
  parseArgs,
  readArtifact,
} from "./common.mjs";
import { printSummary, runEye } from "./vision/run.mjs";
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
  },
  examples: ["--run 20261214-101500-ab12", "--regions 5", "--consensus --provider claude", "--provider claude"],
};

/** A run older than this is not resumed any more (the same limit common.mjs applies). */
const RUN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The newest run dir whose pipeline.json is still "open" and younger than 24 h — the run eye
 * reviews when nobody named one. common.mjs keeps its equivalent private and would create a new
 * run instead; eye must never create one.
 */
function newestOpenRunId(runsDir) {
  if (!fs.existsSync(runsDir)) return null;
  const now = Date.now();
  let newest = null;
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runsDir, entry.name);
    const mtime = fs.statSync(dir).mtimeMs;
    if (now - mtime >= RUN_TTL_MS) continue;
    let pipeline;
    try {
      pipeline = JSON.parse(fs.readFileSync(path.join(dir, "pipeline.json"), "utf8"));
    } catch {
      continue; // no (or unreadable) pipeline.json: not a run
    }
    if (pipeline?.status !== "open") continue;
    if (!newest || mtime > newest.mtime) newest = { id: entry.name, mtime };
  }
  return newest ? newest.id : null;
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
    const previous = readArtifact(run, "eye.json");
    if (previous) log.info(`already reviewed ${previous.summary?.regions ?? 0} region(s), re-reviewing`);
    const { exitCode, result } = await runEye({
      run,
      pages: manifest.pages,
      maxRegions: values.regions,
      consensus: values.consensus,
      provider: values.provider,
    });
    if (exitCode === EXIT.OK) {
      printSummary(result);
      // The success line (stdout, no colours): eye reviews, it never fails.
      const { regions, finding, verdicts, ...rest } = result.summary;
      const deltas = `deltas` in rest ? ` deltas=${rest.deltas}` : "";
      process.stdout.write(
        `${NAME}: ${run.runId} regions=${regions} findings=${finding} inconclusive=${verdicts.inconclusive}${deltas}\n`,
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
