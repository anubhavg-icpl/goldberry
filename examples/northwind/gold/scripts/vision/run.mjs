/**
 * run.mjs — the vision review of one run: collect the regions to review from diff.json (the
 * changed regions of the control pages, then the experiment deltas), review each with the
 * primary provider (and optionally a second one), cross-check every model finding against the
 * DOM extract, and write eye.json.
 *
 * eye never fails a run (P1): the exit code is 0 whenever the review ran. It is 2 only when the
 * environment is unusable (a thrown VisionEnvError) or when every region is unreviewed.
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { EXIT, color, finding, log, printTable, readArtifact, writeArtifact } from "../common.mjs";
import { adjust } from "./confidence.mjs";
import { consensus } from "./consensus.mjs";
import { domCheck } from "./domcheck.mjs";
import { parseFindings } from "./parse.mjs";
import { buildPrompt, loadStandard } from "./prompt.mjs";
import { getProvider, selectProviderSettings } from "./providers-index.mjs";
import { INVALID_OUTPUT_RULE, ProviderError, RUBRIC_IDS, SEVERITY_BY_MODEL, VisionEnvError } from "./types.mjs";

/** Page statuses whose regions get reviewed ("unchanged" pages are skipped). */
const REVIEWED_STATUSES = new Set(["changed", "broken", "dimension-change", "error"]);
/** Broken and error pages are reviewed first. */
const URGENT_STATUSES = new Set(["broken", "error"]);
/** Crops of a control region, then of an experiment delta, in the order the prompt lists them. */
const CROPS = { control: ["baseline", "candidate", "annotated"], delta: ["control", "variant", "annotated"] };
const DOM_RANK = { confirmed: 0, unavailable: 1, contradicted: 2 };
const DEFAULT_TIMEOUT_MS = 120000;

const area = (box) => (Number(box.width) || 0) * (Number(box.height) || 0);

/** `pages/<pageId>/<capture>.elements.json` is keyed by viewport, theme, state and role. */
export function captureKey(page) {
  return `${page.viewport}-${page.theme}${page.state ? `-${page.state}` : ""}${page.role ? `.${page.role}` : ""}`;
}

/**
 * The regions to review, most important first: broken/error pages, then frozen pages (a visual
 * change on a frozen page is a regression), then the other changed pages by area, then the
 * experiment deltas by area. Ties keep the order of diff.json.
 *
 * A target is `{ page, region, experiment? }`: for an experiment delta, `page.id` is
 * `<page>@<flag>-<variant>` and `experiment` names the experiment.
 *
 * @param {object} diff   parsed diff.json
 * @param {string[]} [frozenIds]   ids of the manifest pages with `frozen: true`
 * @returns {{ page: object, region: object, experiment?: { flag: string, variant: string } }[]}
 */
export function collectRegions(diff, frozenIds = []) {
  const frozen = new Set(frozenIds);
  const targets = [];
  for (const page of diff.pages) {
    if (!REVIEWED_STATUSES.has(page?.status)) continue;
    const rank = [URGENT_STATUSES.has(page.status) ? 0 : 1, frozen.has(page.id) ? 0 : 1];
    for (const region of page.regions ?? []) targets.push({ page, region, rank: [...rank, -area(region)] });
  }
  for (const experiment of Array.isArray(diff.experiments) ? diff.experiments : []) {
    const origin = { flag: experiment.flag, variant: experiment.variant };
    for (const delta of experiment.deltas ?? []) {
      const page = {
        id: `${delta.page}@${origin.flag}-${origin.variant}`,
        viewport: delta.viewport,
        theme: delta.theme,
        pixelRatio: delta.pixelRatio,
      };
      for (const region of delta.regions ?? []) {
        targets.push({ page, region, experiment: origin, rank: [2, 0, -area(region)] });
      }
    }
  }
  targets.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]);
  return targets.map(({ page, region, experiment }) => (experiment ? { page, region, experiment } : { page, region }));
}

/**
 * The CLI's verdict for one region (never the model's):
 *   pass         reviewed and no finding
 *   fail         reviewed with at least one finding that stands
 *   inconclusive not reviewed, unusable model output, or every finding contradicted by the DOM
 */
export function regionVerdict(region) {
  if (region.status !== "reviewed") return "inconclusive";
  const findings = region.findings;
  if (findings.some((f) => f.rule === INVALID_OUTPUT_RULE)) return "inconclusive";
  if (findings.length === 0) return "pass";
  return findings.every((f) => f.domCheck.status === "contradicted") ? "inconclusive" : "fail";
}

/**
 * Totals over the listed regions. `unreviewed` counts every region of the run that was not
 * reviewed: the listed ones that failed (provider error, unusable output, missing crop) and the
 * `total - regions.length` the cap left out. `deltas` counts the experiment deltas (only when
 * there are experiments).
 * @param {object[]} regions   the regions eye.json lists (the ones attempted)
 * @param {boolean} [hasExperiments]
 * @param {number} [total]   regions the run had to review, before the cap
 */
export function summarize(regions, hasExperiments = false, total = regions.length) {
  const summary = {
    regions: regions.length,
    total,
    reviewed: 0,
    unreviewed: total - regions.length,
    finding: 0,
    review: 0,
    verdicts: { pass: 0, fail: 0, inconclusive: 0 },
    ...(hasExperiments ? { deltas: 0 } : {}),
  };
  for (const region of regions) {
    summary[region.status === "reviewed" ? "reviewed" : "unreviewed"] += 1;
    summary.verdicts[regionVerdict(region)] += 1;
    summary.finding += region.findings.filter((f) => f.triage === "finding").length;
    summary.review += region.findings.filter((f) => f.triage !== "finding").length;
    if (hasExperiments && region.experiment) summary.deltas += 1;
  }
  return summary;
}

/**
 * The model a provider slot used, for eye.json and the summary line: what the CLI reported
 * (distinct names, comma-separated), else the model it was asked for, else "cli-default" —
 * never an empty string.
 * @param {import("./types.mjs").VisionProvider} provider
 * @param {Set<string>} [reported]
 */
export function modelLabel(provider, reported = new Set()) {
  return (reported.size > 0 ? [...reported].join(",") : provider.model) || "cli-default";
}

function timeoutOf(vision, which) {
  return selectProviderSettings(vision, which).settings.timeoutMs ?? DEFAULT_TIMEOUT_MS;
}

function rect(box) {
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

/** The error text of a failed provider call, with whatever it wrote to stderr. */
function providerFailure(err) {
  return err.stderrTail && err.kind !== "exit" ? `${err.message} (stderr: ${err.stderrTail})` : err.message;
}

function fileExists(file) {
  try {
    return statSync(file).isFile();
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

/** `<runDir>/pages/<pageId>/<viewport>-<theme>[-<state>][.<role>].elements.json`, the contract's fallback. */
function derivedElementsFile(runDir, page) {
  const dir = path.join(runDir, "pages", page.id);
  const base = `${page.viewport}-${page.theme}${page.state ? `-${page.state}` : ""}`;
  const exact = path.join(dir, `${base}${page.role ? `.${page.role}` : ""}.elements.json`);
  if (fileExists(exact)) return exact;
  if (!fileExists(dir)) return null;
  // A capture saved under a variant of the naming (e.g. a suffix): take the file that starts
  // with `<viewport>-<theme>`.
  const match = readdirSync(dir)
    .sort()
    .find((name) => name.startsWith(base) && name.endsWith(".elements.json"));
  return match ? path.join(dir, match) : null;
}

/** The elements of one region, in page coordinates. */
function regionElements(run, page, region) {
  const shown = `${page.id}/${region.id}`;
  let file = null;
  if (region.elementsFile) {
    file = path.resolve(run.runDir, region.elementsFile);
    if (!fileExists(file)) {
      log.warn(`eye: ${shown}: elementsFile ${region.elementsFile} is missing; DOM checks are unavailable`);
      return [];
    }
  } else {
    file = derivedElementsFile(run.runDir, page);
    if (!file) {
      log.warn(`eye: ${page.id}/${captureKey(page)} has no elements.json; DOM checks are unavailable`);
      return [];
    }
  }
  const all = readArtifact(run, path.relative(run.runDir, file));
  if (!Array.isArray(all)) {
    log.warn(`eye: ${shown}: elements file is not a list; DOM checks are unavailable`);
    return [];
  }
  const wanted = new Set(region.elementIndexes ?? []);
  return all.filter((element) => element !== null && typeof element === "object" && wanted.has(element.index));
}

function toEyeFinding({ page, region, experiment, elements, item }) {
  const f = item.finding;
  const check = domCheck(f, elements, region);
  const where = f.element !== null ? `e${f.element}` : f.bbox ? `@${[f.bbox.x, f.bbox.y, f.bbox.width, f.bbox.height].map(Math.round).join(",")}` : "-";
  return {
    ...finding(`eye.${f.category}`, `${page.id}/${captureKey(page)}/${region.id}/${where}`, f.evidence, {
      severity: SEVERITY_BY_MODEL[f.severity],
      page: page.id,
    }),
    viewport: page.viewport,
    theme: page.theme,
    ...(experiment ? { experiment } : {}),
    region: rect(region),
    element: f.element,
    category: f.category,
    rubric: f.rubric,
    confidence: adjust(f.confidence, check.status),
    evidence: f.evidence,
    expected: f.expected,
    domCheck: check,
    flags: item.flags,
    triage: item.triage,
  };
}

/** unusable model output, reported so the region is never mistaken for clean */
function invalidOutputFinding({ page, region, experiment }, error, flags) {
  return {
    ...finding(INVALID_OUTPUT_RULE, `${page.id}/${captureKey(page)}/${region.id}/output`, error, {
      severity: "warn",
      page: page.id,
    }),
    viewport: page.viewport,
    theme: page.theme,
    ...(experiment ? { experiment } : {}),
    region: rect(region),
    element: null,
    category: "other",
    rubric: null,
    confidence: 1,
    evidence: error,
    expected: "one JSON object matching the findings schema",
    domCheck: { status: "unavailable", detail: "model output did not match the schema" },
    flags,
    triage: "review",
  };
}

/** Model bbox (crop pixels) -> page coordinates. */
function toPage(bbox, region, scale) {
  if (!bbox) return null;
  return { x: region.x + bbox[0] / scale, y: region.y + bbox[1] / scale, width: bbox[2] / scale, height: bbox[3] / scale };
}

/** Confirmed first, then unavailable, contradicted last; confidence descending within a band. */
function orderByStrength(findings) {
  const rubricIndex = (f) => RUBRIC_IDS.indexOf(f.rubric);
  const element = (f) => (f.element === null ? Infinity : f.element);
  return findings.sort(
    (a, b) =>
      DOM_RANK[a.domCheck.status] - DOM_RANK[b.domCheck.status] ||
      b.confidence - a.confidence ||
      rubricIndex(a) - rubricIndex(b) ||
      element(a) - element(b),
  );
}

async function reviewTarget({ run, page, region, experiment, primary, second, vision, standard, timeouts, reported }) {
  const kind = experiment ? "delta" : "control";
  const required = kind === "delta" ? "variant" : "candidate";
  const result = {
    id: region.id,
    page: page.id,
    viewport: page.viewport,
    theme: page.theme,
    status: "reviewed",
    findings: [],
    ...(experiment ? { experiment } : {}),
  };
  const where = `${page.id}/${region.id}`;

  const crops = region.crops ?? {};
  const images = [];
  const skippedCrops = [];
  for (const crop of CROPS[kind]) {
    const file = crops[crop] ? path.resolve(run.runDir, crops[crop]) : null;
    if (file && fileExists(file)) images.push({ crop, file });
    else skippedCrops.push(crop);
  }
  if (skippedCrops.length) {
    result.skippedCrops = skippedCrops;
    if (skippedCrops.includes("annotated")) result.annotated = false;
    log.warn(`eye: ${where}: ${skippedCrops.join(", ")} crop missing; reviewing without ${skippedCrops.length > 1 ? "them" : "it"}`);
  }
  if (!images.some((image) => image.crop === required)) {
    return { ...result, status: "unreviewed", error: `${required} crop is missing (${crops[required] ?? "none in diff.json"})` };
  }

  const elements = regionElements(run, page, region);
  const scale = page.pixelRatio > 0 ? page.pixelRatio : 1; // crop pixels per CSS pixel
  const hasBox = (element) => element.bbox && [element.bbox.x, element.bbox.y, element.bbox.width, element.bbox.height].every(Number.isFinite);
  const prompt = buildPrompt({
    page,
    viewport: page.viewport,
    theme: page.theme,
    standard,
    region: rect(region),
    images: images.map((image) => image.crop),
    compare: kind === "delta" ? "control-variant" : "baseline-candidate",
    elements: elements
      .filter(hasBox)
      .map((element) => ({
        index: element.index,
        role: element.role ?? element.tag ?? "element",
        name: element.name ?? "",
        text: element.text ?? "",
        bbox: {
          x: (element.bbox.x - region.x) * scale,
          y: (element.bbox.y - region.y) * scale,
          width: element.bbox.width * scale,
          height: element.bbox.height * scale,
        },
      })),
  });
  const request = { prompt, images: images.map((image) => image.file), cwd: run.root };
  const target = { page, region, experiment };

  let raw;
  try {
    const answer = await primary.analyze({ ...request, model: primary.model, timeoutMs: timeouts.primary });
    raw = answer.text;
    if (answer.model) reported.primary.add(answer.model);
  } catch (err) {
    if (err instanceof ProviderError) return { ...result, status: "unreviewed", error: providerFailure(err) };
    throw err;
  }
  const primaryParsed = parseFindings(raw);
  const primaryFindings = primaryParsed.findings.map((f) => ({ ...f, bbox: toPage(f.bbox, region, scale) }));

  let secondParsed = { findings: [], errors: [] };
  let secondError;
  if (second) {
    try {
      const answer = await second.analyze({ ...request, model: second.model, timeoutMs: timeouts.second });
      secondParsed = parseFindings(answer.text);
      if (answer.model) reported.second.add(answer.model);
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      secondError = providerFailure(err);
    }
  }
  const secondFindings = secondParsed.findings.map((f) => ({ ...f, bbox: toPage(f.bbox, region, scale) }));

  // A second provider that failed on this target leaves every primary item a review item. An
  // experiment delta is an intentional difference the human judges: its items are always reviews.
  const items = consensus(primaryFindings, second && !secondError ? secondFindings : null, elements, vision.consensus).map(
    (item) => (experiment ? { ...item, triage: "review" } : item),
  );
  const invalid = [
    ...primaryParsed.errors.map((error) => invalidOutputFinding(target, error, ["primary"])),
    ...secondParsed.errors.map((error) => invalidOutputFinding(target, error, ["second"])),
  ];
  result.findings = orderByStrength([...items.map((item) => toEyeFinding({ ...target, elements, item })), ...invalid]);

  const errors = [...primaryParsed.errors, ...secondParsed.errors];
  if (errors.length) result.error = `model output did not match the schema: ${errors.join("; ")}`;
  if (secondError) {
    result.secondError = secondError;
    log.warn(`eye: ${where}: second provider failed; its opinion is missing here: ${secondError}`);
  }
  // Nothing usable from the primary provider: the region was not reviewed.
  if (primaryParsed.errors.length && primaryParsed.findings.length === 0) result.status = "unreviewed";
  return result;
}

/**
 * Everything the review needs before the first provider call: the diff to review, the providers
 * and the regions to review, most important first, cut to the cap. Throws VisionEnvError when
 * the environment is unusable (no diff.json, a provider that cannot start).
 * @param {{
 *   run: object,
 *   pages?: { id: string, frozen?: boolean }[],   manifest pages (frozen ones are reviewed first)
 *   maxRegions?: number,
 *   consensus?: boolean,
 *   provider?: "pi"|"claude",
 * }} opts
 * @returns {{ vision: object, primary: import("./types.mjs").VisionProvider, second: import("./types.mjs").VisionProvider | null,
 *   timeouts: { primary: number, second: number }, hasExperiments: boolean, all: object[], selected: object[], limit: number }}
 */
export function planEye({ run, pages = [], maxRegions, consensus: withSecond = false, provider }) {
  const vision = run.settings.vision;
  const diff = readArtifact(run, "diff.json");
  if (diff === undefined) throw new VisionEnvError(`run ${run.runId} has no diff.json — produced by \`node gold/scripts/diff.mjs --base <ref>\`; run the diff first`);
  if (!Array.isArray(diff?.pages)) throw new VisionEnvError(`diff.json in run ${run.runId} has no pages[]; run the diff again`);

  const primaryWhich = provider && !withSecond ? provider : "primary";
  const primary = getProvider(vision, primaryWhich);
  let second = null;
  if (withSecond) {
    // With --consensus, --provider names the second provider (the primary comes from the manifest).
    const which = provider ?? (vision.second ? "second" : null);
    if (!which) {
      throw new VisionEnvError(
        "--consensus needs a second provider: set settings.vision.second in gold/manifest.json or name one with --provider",
      );
    }
    second = getProvider(vision, which);
  }
  const timeouts = {
    primary: timeoutOf(vision, primaryWhich),
    second: second ? timeoutOf(vision, provider ?? "second") : DEFAULT_TIMEOUT_MS,
  };

  const hasExperiments = Array.isArray(diff.experiments);
  const all = collectRegions(diff, pages.filter((page) => page?.frozen === true).map((page) => page.id));
  const limit = maxRegions ?? vision.maxRegions;
  return { vision, primary, second, timeouts, hasExperiments, all, selected: all.slice(0, limit), limit };
}

/**
 * Review the changed regions of `run` and write eye.json.
 * @param {{
 *   run: object,
 *   pages?: { id: string, frozen?: boolean }[],   manifest pages (frozen ones are reviewed first)
 *   maxRegions?: number,
 *   consensus?: boolean,
 *   provider?: "pi"|"claude",
 * }} opts
 * @returns {Promise<{ exitCode: number, result: object }>}
 */
export async function runEye(opts) {
  const { run } = opts;
  const { vision, primary, second, timeouts, hasExperiments, all, selected, limit } = planEye(opts);
  if (all.length > limit) {
    log.info(
      `eye: ${all.length} region(s) to review; reviewing the ${limit} most important (raise the cap with --regions or settings.vision.maxRegions)`,
    );
  }
  log.step(`eye: reviewing ${selected.length} region(s) with ${primary.name}${second ? ` + ${second.name}` : ""}`);

  const standard = loadStandard(path.join(run.root, run.goldDir));
  // The models the CLIs reported they used (a slot's provider is asked once per region).
  const reported = { primary: new Set(), second: new Set() };
  const context = { run, primary, second, vision, standard, timeouts, reported };
  const regions = [];
  for (const target of selected) {
    const reviewed = await reviewTarget({ ...context, ...target });
    reviewed.verdict = regionVerdict(reviewed);
    regions.push(reviewed);
    const outcome =
      reviewed.status === "reviewed"
        ? `reviewed, ${reviewed.findings.length} finding(s), ${color.status(regionVerdict(reviewed))}`
        : "unreviewed";
    log.raw(`  eye: ${target.page.id}/${target.region.id} ${outcome}`);
  }

  const summary = summarize(regions, hasExperiments, all.length);
  const exitCode = regions.length > 0 && summary.reviewed === 0 ? EXIT.USAGE : EXIT.OK;
  const result = {
    runId: run.runId,
    providers: { primary: primary.name, ...(second ? { second: second.name } : {}) },
    models: { primary: modelLabel(primary, reported.primary), ...(second ? { second: modelLabel(second, reported.second) } : {}) },
    regions,
    findings: regions.flatMap((region) => region.findings),
    summary,
    exitCode,
  };
  writeArtifact(run, "eye.json", result, { done: "" });
  return { exitCode, result };
}

/**
 * The per-region table (stderr) and, printed last, the verdict line
 * `eye: <n> region(s): <p> pass, <f> fail, <i> inconclusive[ deltas=<d>]`.
 */
export function printSummary(result) {
  const rows = [["region", "verdict", "findings", "dom check", "note"]];
  for (const region of result.regions) {
    const counts = summarize([region]);
    const dom = ["confirmed", "unavailable", "contradicted"].map(
      (status) => `${region.findings.filter((f) => f.domCheck.status === status).length} ${status}`,
    );
    const note = [
      region.error,
      region.skippedCrops?.length ? `without ${region.skippedCrops.join(", ")} crop` : "",
      region.secondError ? `second provider failed: ${region.secondError}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    const reviewed = region.status === "reviewed";
    rows.push([
      `${region.page}/${region.id}`,
      color.status(regionVerdict(region)),
      reviewed ? `${region.findings.length} (${counts.finding} finding, ${counts.review} review)` : "—",
      reviewed ? dom.join(", ") : "—",
      note,
    ]);
  }
  printTable(rows);
  const { verdicts: v } = result.summary;
  log.raw(
    `eye: ${result.summary.regions} region(s): ${v.pass} pass, ${v.fail} fail, ${v.inconclusive} inconclusive` +
      (`deltas` in result.summary ? ` deltas=${result.summary.deltas}` : ""),
  );
}
