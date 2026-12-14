/**
 * guard.mjs — P3 and P6 guards over the changeset (changedFiles(root, base)).
 *
 *   guard.gold-and-app-mixed (error)  the changeset touches both a protected path and a non-protected one
 *   guard.test-weakened   (error)  `.only(`, `.skip(`, `.fixme(`, `test.skip(` in gold/tests/** or gold/unit/**
 *
 *   runGuard(root, settings, { base, failOn }) -> the `guard` check result
 */
import fs from "node:fs";
import path from "node:path";
import { failingAt, finding, git, isRuntimePath, matchesGlob } from "./common.mjs";

export const TEST_DIRS = ["gold/tests/**", "gold/unit/**"];
const WEAKENED = /\.(?:only|skip|fixme)\s*\(/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|\{\/\*)/;

/**
 * Splits a changeset into protected, app and runtime files.
 * Runtime files are goldberry's own output (gold/runs, gold/state.json, …): never app code.
 */
export function classifyChangeset(files, protectedGlobs) {
  const out = { protected: [], app: [], runtime: [] };
  for (const file of files) {
    if (protectedGlobs.some((glob) => matchesGlob(file, glob))) out.protected.push(file);
    else if (isRuntimePath(file)) out.runtime.push(file);
    else out.app.push(file);
  }
  return out;
}

/** Lines of a test file that focus, skip or fixme a test. */
export function weakenedLines(text) {
  const hits = [];
  text.split("\n").forEach((line, index) => {
    if (!COMMENT.test(line) && WEAKENED.test(line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""'))) hits.push({ line: index + 1, snippet: line.trim() });
  });
  return hits;
}

/**
 * runGuard(root, settings, { base, failOn }) -> { id, status, summary, reason?, findings, changeset }
 * Skipped outside a git repository (there is no changeset to judge).
 */
export function runGuard(root, settings, { base = null, failOn = "error" } = {}) {
  const id = "guard";
  if (!git.isRepo(root)) return { id, status: "skipped", summary: "skipped — not a git repository (guard judges a changeset)", reason: "not a git repository", findings: [], changeset: null };

  const files = git.changedFiles(root, base);
  const parts = classifyChangeset(files, settings.protected);
  const findings = [];

  if (parts.protected.length > 0 && parts.app.length > 0) {
    const list = (names) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
    findings.push(
      finding(
        "guard.gold-and-app-mixed",
        "changeset",
        `the change edits ${parts.protected.length} protected file(s) and ${parts.app.length} other file(s) (protected: ${list(parts.protected)}; app: ${list(parts.app)})`,
        {
          fix: "split it: a gold-only change (reviewed by the standard owner) and an app-only change — never grade your own work",
        },
      ),
    );
  }

  for (const file of files) {
    if (!TEST_DIRS.some((glob) => matchesGlob(file, glob))) continue;
    const full = path.join(root, file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    for (const hit of weakenedLines(fs.readFileSync(full, "utf8"))) {
      findings.push(
        finding("guard.test-weakened", `${file}:${hit.line}`, `weakened test (${hit.snippet.slice(0, 80)})`, {
          snippet: hit.snippet.slice(0, 160),
          fix: "remove .only / re-enable the test; repair the locator via goldberry-heal in a gold-only change, or fix the app when it regressed",
        }),
      );
    }
  }

  const summary =
    files.length === 0
      ? "empty changeset"
      : `${files.length} changed file(s): ${parts.protected.length} protected, ${parts.app.length} app` +
        (parts.protected.length > 0 && parts.app.length > 0 ? " — MIXED" : parts.protected.length > 0 ? " (gold-only)" : " (app-only)") +
        (parts.runtime.length > 0 ? `, ${parts.runtime.length} goldberry runtime file(s) ignored` : "");
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings, changeset: { total: files.length, protected: parts.protected, app: parts.app, runtime: parts.runtime } };
}
