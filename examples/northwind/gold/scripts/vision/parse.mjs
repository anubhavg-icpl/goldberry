/**
 * Validate the model's raw output against the findings schema (P7: model output is data).
 *
 * Schema: one JSON object `{ "findings": [ { element, bbox, category, severity, confidence,
 * evidence, expected } ] }`. The first balanced JSON object in the text is used, so ```json
 * fences and surrounding prose are tolerated. Invalid items are dropped and described in
 * `errors`; the caller reports them as `eye.invalid-output` so a region is never mistaken for
 * clean.
 */
import { CATEGORIES, RUBRIC_BY_CATEGORY, RUBRIC_IDS, SEVERITIES } from "./types.mjs";

/**
 * @typedef {{ findings: import("./types.mjs").VisionFinding[], errors: string[] }} ParseResult
 */

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** End index (exclusive) of the balanced `{ ... }` or `[ ... ]` that starts at `start`, or -1. */
function balancedEnd(text, start) {
  const close = text[start] === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return ch === close ? i + 1 : -1;
    }
  }
  return -1;
}

/**
 * The first balanced JSON value in `text` that can be an answer, normalized to `{ findings }`:
 * a `{ ... }` object, or a `[ ... ]` list of items (a model that answered with a bare list).
 * Values are tried in order of position, so the object a fenced block holds wins over anything
 * nested inside it.
 */
function firstAnswer(text) {
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{" && text[start] !== "[") continue;
    const end = balancedEnd(text, start);
    if (end === -1) continue;
    try {
      const value = JSON.parse(text.slice(start, end));
      if (isPlainObject(value)) return value;
      if (Array.isArray(value) && value.every(isPlainObject)) return { findings: value };
    } catch {
      // Prose such as "{see below}" is balanced but not JSON: keep looking.
    }
  }
  return null;
}

/** @returns {{ ok: true, finding: import("./types.mjs").VisionFinding } | { ok: false, error: string }} */
function validateItem(item, n) {
  const label = `finding ${n}`;
  if (!isPlainObject(item)) return { ok: false, error: `${label}: not an object` };

  const category = typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
  if (!CATEGORIES.includes(category)) {
    return {
      ok: false,
      error: `${label}: unknown category ${JSON.stringify(item.category)} (expected one of ${CATEGORIES.join(", ")})`,
    };
  }
  const severity = typeof item.severity === "string" ? item.severity.trim().toLowerCase() : "";
  if (!SEVERITIES.includes(severity)) {
    return {
      ok: false,
      error: `${label}: unknown severity ${JSON.stringify(item.severity)} (expected one of ${SEVERITIES.join(", ")})`,
    };
  }

  const confidence = item.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, error: `${label}: confidence ${JSON.stringify(confidence)} is out of range 0..1` };
  }

  const rawElement = item.element;
  let element;
  if (rawElement === null || rawElement === undefined) {
    element = null;
  } else if (typeof rawElement === "number" && Number.isInteger(rawElement) && rawElement >= 0) {
    element = rawElement;
  } else {
    return { ok: false, error: `${label}: element ${JSON.stringify(rawElement)} is not an integer index` };
  }

  const rawBbox = item.bbox;
  let bbox;
  if (rawBbox === null || rawBbox === undefined) {
    bbox = null;
  } else if (
    Array.isArray(rawBbox) &&
    rawBbox.length === 4 &&
    rawBbox.every((value) => typeof value === "number" && Number.isFinite(value))
  ) {
    bbox = rawBbox;
  } else {
    return { ok: false, error: `${label}: bbox must be [x, y, width, height] or null` };
  }

  const evidence = typeof item.evidence === "string" ? item.evidence.trim() : "";
  if (!evidence) return { ok: false, error: `${label}: missing evidence` };

  // An unnamed or unknown rubric row falls back to the category's row rather than dropping a finding.
  const named = typeof item.rubric === "string" ? item.rubric.trim().toLowerCase() : "";
  const rubric = RUBRIC_IDS.includes(named) ? named : RUBRIC_BY_CATEGORY[category];
  // Theme polarity is the blocking rubric row: whatever the model called it, it is a high-severity
  // style inconsistency.
  const themeFlip = rubric === "theme";
  return {
    ok: true,
    finding: {
      element,
      bbox,
      category: themeFlip ? "inconsistent-style" : category,
      rubric,
      severity: themeFlip ? "high" : severity,
      confidence,
      evidence,
      expected: typeof item.expected === "string" ? item.expected.trim() : "",
    },
  };
}

function validateItems(items) {
  const findings = [];
  const errors = [];
  items.forEach((item, i) => {
    const result = validateItem(item, i + 1);
    if (result.ok) findings.push(result.finding);
    else errors.push(result.error);
  });
  return { findings, errors };
}

/**
 * @param {string} raw  the model's stdout
 * @returns {ParseResult}
 */
export function parseFindings(raw) {
  const text = typeof raw === "string" ? raw : "";
  const root = firstAnswer(text);
  if (!root) return { findings: [], errors: ["output contains no JSON object"] };
  const items = root.findings;
  if (!Array.isArray(items)) {
    return { findings: [], errors: [`output: "findings" must be an array, got ${items === null ? "null" : typeof items}`] };
  }
  return validateItems(items);
}
