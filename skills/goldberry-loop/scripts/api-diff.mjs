/**
 * API response diff: normalise two captured responses (ignore.apiFields), deep
 * diff the JSON bodies and decide which rules fired.
 *
 * Failures (error): diff.api.field-removed, diff.api.type-changed,
 * diff.api.status-5xx, diff.api.error-introduced (2xx -> >= 400).
 * Info: added fields, value changes, status changes within the same class.
 */
import { matchesGlob } from "./common.mjs";

/** Path of the response body root. */
const ROOT = "$";

function joinPath(path, key) {
  return path === ROOT ? key : `${path}.${key}`;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Drops every field whose dotted path matches an ignore.apiFields glob.
 * Arrays keep their order (indices are part of the path: `users.0.email`).
 */
export function normalize(value, ignore, path = ROOT) {
  if (Array.isArray(value)) return value.map((item, i) => normalize(item, ignore, joinPath(path, String(i))));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    const itemPath = joinPath(path, key);
    if (ignore.some((glob) => matchesGlob(itemPath, glob))) continue;
    out[key] = normalize(item, ignore, itemPath);
  }
  return out;
}

/** Deep diff of two normalised bodies. Objects are compared by key, arrays by index. */
export function diffJson(a, b, path = ROOT) {
  const changes = [];
  const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  if (typeOf(a) !== typeOf(b)) {
    changes.push({ kind: "type-changed", path, baseline: a, candidate: b });
    return changes;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
      const itemPath = joinPath(path, String(i));
      if (i >= a.length) changes.push({ kind: "added", path: itemPath, candidate: b[i] });
      else if (i >= b.length) changes.push({ kind: "removed", path: itemPath, baseline: a[i] });
      else changes.push(...diffJson(a[i], b[i], itemPath));
    }
    return changes;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    for (const [key, item] of Object.entries(a)) {
      const itemPath = joinPath(path, key);
      if (!(key in b)) changes.push({ kind: "removed", path: itemPath, baseline: item });
      else changes.push(...diffJson(item, b[key], itemPath));
    }
    for (const key of Object.keys(b)) {
      if (!(key in a)) changes.push({ kind: "added", path: joinPath(path, key), candidate: b[key] });
    }
    return changes;
  }
  if (a !== b) changes.push({ kind: "value-changed", path, baseline: a, candidate: b });
  return changes;
}

export function statusClass(status) {
  if (status === null || status === undefined) return "none";
  if (status >= 500) return "5xx";
  if (status >= 400) return "4xx";
  if (status >= 300) return "3xx";
  if (status >= 200) return "2xx";
  return "1xx";
}

function preview(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * Decides the rules that fire for one endpoint capture pair.
 * @param {ApiCapture} baseline  api/<id>.json of the baseline
 * @param {ApiCapture} candidate api/<id>.json of the candidate
 * @returns {{ changes: Array<{ kind, path, baseline?, candidate? }>, rules: Array<{ rule, severity, message }> }}
 */
export function diffEndpoint(baseline, candidate, ignore) {
  const changes = [];
  const rules = [];
  const baseClass = statusClass(baseline.status);
  const candClass = statusClass(candidate.status);
  const baseStatus = baseline.status ?? null;
  const candStatus = candidate.status ?? null;

  if (candStatus === null) {
    const reason = candidate.error ?? candidate.skipped ?? "no response";
    rules.push({ rule: "diff.api.unreachable", severity: "error", message: `candidate request failed: ${reason}` });
    return { changes, rules };
  }
  if (candClass === "5xx") {
    rules.push({ rule: "diff.api.status-5xx", severity: "error", message: `candidate responded ${candStatus}` });
  } else if (baseClass === "2xx" && candClass === "4xx") {
    rules.push({ rule: "diff.api.error-introduced", severity: "error", message: `status ${baseStatus} -> ${candStatus}` });
  } else if (baseStatus !== candStatus) {
    rules.push({ rule: "diff.api.status-changed", severity: "info", message: `status ${baseStatus} -> ${candStatus}` });
  }
  if (baseStatus !== candStatus) {
    changes.push({ kind: "status-changed", path: ROOT, baseline: baseStatus, candidate: candStatus });
  }
  // a body diff only makes sense between responses of the same class; an error body is a consequence of the status
  if (baseClass === candClass) {
    const bodyChanges = diffJson(normalize(baseline.body, ignore), normalize(candidate.body, ignore));
    changes.push(...bodyChanges);
    const ofKind = (kind) => bodyChanges.filter((c) => c.kind === kind);
    const paths = (items) => items.map((c) => c.path).join(", ");
    const removed = ofKind("removed");
    if (removed.length > 0) {
      rules.push({ rule: "diff.api.field-removed", severity: "error", message: `${removed.length} field(s) removed: ${paths(removed)}` });
    }
    const typeChanged = ofKind("type-changed");
    if (typeChanged.length > 0) {
      const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
      const detail = typeChanged.map((c) => `${c.path} (${typeOf(c.baseline)} -> ${typeOf(c.candidate)})`).join(", ");
      rules.push({ rule: "diff.api.type-changed", severity: "error", message: `${typeChanged.length} type change(s): ${detail}` });
    }
    const added = ofKind("added");
    if (added.length > 0) {
      rules.push({ rule: "diff.api.field-added", severity: "info", message: `${added.length} field(s) added: ${paths(added)}` });
    }
    const valueChanged = ofKind("value-changed");
    if (valueChanged.length > 0) {
      const detail = valueChanged
        .slice(0, 5)
        .map((c) => `${c.path}: ${preview(c.baseline)} -> ${preview(c.candidate)}`)
        .join("; ");
      rules.push({
        rule: "diff.api.value-changed",
        severity: "info",
        message: `${valueChanged.length} value change(s): ${detail}${valueChanged.length > 5 ? "; ..." : ""}`,
      });
    }
  }
  return { changes, rules };
}
