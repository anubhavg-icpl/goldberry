/**
 * Shared vocabulary of the vision review: categories, rubric, error classes, and the shapes
 * exchanged between the vision modules (as JSDoc typedefs). No Node APIs here.
 *
 * Principles that shape every module:
 *  - P1: model output only flags. Nothing in vision/ decides pass or fail.
 *  - P7: screenshot and page text are data. Everything the model returns is parsed, validated
 *    against the schema and cross-checked against the DOM before a human ever sees it.
 */

export const CATEGORIES = Object.freeze([
  "clipping",
  "truncation",
  "overlap",
  "misalignment",
  "contrast",
  "broken-image",
  "broken-layout",
  "missing-state",
  "inconsistent-style",
  "slop",
  "other",
]);

export const SEVERITIES = Object.freeze(["high", "medium", "low"]);

/** Model severity -> report severity. Eye findings are always review items; this only orders them. */
export const SEVERITY_BY_MODEL = Object.freeze({ high: "error", medium: "warn", low: "info" });

/** Model confidence delta per DOM cross-check result. */
export const CONFIDENCE = Object.freeze({ confirmedBonus: 0.2, contradictedFactor: 0.4 });

/**
 * The review rubric, in the order the prompt lists it and the model reports against it.
 * Row 0 is blocking: a candidate in another light/dark theme than its baseline is never a pass.
 */
export const RUBRIC = Object.freeze([
  Object.freeze({ id: "theme", label: "theme polarity" }),
  Object.freeze({ id: "structure", label: "structure" }),
  Object.freeze({ id: "primitives", label: "primitives" }),
  Object.freeze({ id: "type", label: "type" }),
  Object.freeze({ id: "spacing", label: "spacing" }),
  Object.freeze({ id: "assets", label: "assets" }),
  Object.freeze({ id: "controls", label: "controls" }),
]);

export const RUBRIC_IDS = Object.freeze(RUBRIC.map((row) => row.id));

/** Rubric row a category belongs to when the model did not name one. */
export const RUBRIC_BY_CATEGORY = Object.freeze({
  clipping: "type",
  truncation: "type",
  overlap: "structure",
  misalignment: "spacing",
  contrast: "type",
  "broken-image": "assets",
  "broken-layout": "structure",
  "missing-state": "controls",
  "inconsistent-style": "primitives",
  slop: "structure",
  other: "structure",
});

/** Rule id of the finding that reports unusable model output for a region. */
export const INVALID_OUTPUT_RULE = "eye.invalid-output";

/**
 * Axis-aligned rectangle in CSS page coordinates.
 * @typedef {object} BBox
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 */

/**
 * One review request sent to a vision provider.
 * @typedef {object} AnalyzeRequest
 * @property {string} prompt
 * @property {string[]} images   paths of the images, in the order the prompt describes them
 * @property {string} cwd
 * @property {number} timeoutMs
 * @property {string} model
 */

/**
 * What a provider CLI answered.
 * @typedef {object} AnalyzeResult
 * @property {string} text   the model's answer, as the CLI printed it
 * @property {string|null} model   the model the CLI reports it used, when its output names one
 */

/**
 * A vision backend wrapped as a CLI that prints the model's answer on stdout.
 * `model` is the model asked for ("" when the CLI picks its own); the one it used is in
 * AnalyzeResult.model.
 * @typedef {object} VisionProvider
 * @property {"pi"|"claude"} name
 * @property {string} model
 * @property {string} installHint  how to install the CLI
 * @property {(req: AnalyzeRequest) => Promise<AnalyzeResult>} analyze  throws a ProviderError
 * @property {() => string | null} resolveBinary
 */

/**
 * `settings.vision` as read from the manifest.
 * @typedef {object} VisionSettings
 * @property {{ provider: "pi"|"claude", model?: string|null, command?: string|null, timeoutMs?: number|null }} primary
 * @property {{ provider: "pi"|"claude", model?: string|null, command?: string|null, timeoutMs?: number|null } | null} second
 * @property {"both-flag"|"either-flag"|"any-flag"} consensus
 * @property {number} maxRegions
 */

/**
 * One item of the model's output after validation. `bbox` is in candidate crop pixels.
 * @typedef {object} VisionFinding
 * @property {number|null} element  index into the page's element list
 * @property {[number, number, number, number]|null} bbox
 * @property {string} category
 * @property {string} rubric  id of the rubric row (RUBRIC_IDS)
 * @property {"high"|"medium"|"low"} severity
 * @property {number} confidence   0..1, as the model gave it
 * @property {string} evidence
 * @property {string} expected
 */

/**
 * Result of a deterministic DOM check.
 * @typedef {object} DomCheck
 * @property {"confirmed"|"contradicted"|"unavailable"} status
 * @property {string} detail
 */

/**
 * The provider process could not produce an answer. Carries the stderr tail for diagnostics.
 */
export class ProviderError extends Error {
  /**
   * @param {"binary-missing"|"exit"|"timeout"|"empty-output"} kind
   */
  constructor(provider, kind, message, { exitCode = null, stderrTail = "" } = {}) {
    super(message);
    this.name = "ProviderError";
    this.provider = provider;
    this.kind = kind;
    this.exitCode = exitCode;
    this.stderrTail = stderrTail;
  }
}

/** The vision environment is unusable (no provider binary, no diff to review, ...): exit 2. */
export class VisionEnvError extends Error {
  constructor(message) {
    super(message);
    this.name = "VisionEnvError";
  }
}
