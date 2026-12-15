/**
 * guard.mjs — P3 and P6 guards over the changeset (changedFiles(root, base)).
 *
 *   guard.gold-and-app-mixed (error)  the changeset touches both a protected path and a non-protected one
 *   guard.test-weakened   (error)  `.only(`, `.skip(`, `.fixme(`, `test.skip(` in gold/tests/** or gold/unit/**
 *   diff.devex-config-touched (warn)  the change set touches what a developer runs or configures
 *   diff.devex-config-touched (warn)  the change set touches what a developer runs or configures
 *
 *   runGuard(root, settings, { base, failOn }) -> the `guard` check result
 *   devexTouched(root, base, settings, roles, files) -> [] or the diff.devex-config-touched finding
 *   devexTouched(root, base, settings, roles, files) -> the diff.devex-config-touched finding (0 or 1)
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

const DEVEX_FILE = /^(?:\.env\.example|docker-compose[^/]*\.ya?ml|Procfile|Makefile)$/;
const LOCK_FILE = /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|Cargo\.lock|Gemfile\.lock|Pipfile\.lock|composer\.lock)$/;
const stable = (value) => (value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value);
const scriptsAt = (text) => {
  try {
    return JSON.stringify(stable(JSON.parse(text)?.scripts));
  } catch {
    return null;
  }
};

/**
 * diff.devex-config-touched (warn; mechanism from cursor/plugins thermos, MIT): the change set touches what a
 * developer runs or configures — package.json scripts, .env.example, docker-compose, Procfile, Makefile, a lock
 * file together with a script change, or a file gold/manifest.json names (app.startCommand, roles[].storageState).
 */
export function devexTouched(root, base, settings, roles, files) {
  const touched = [];
  const scriptsBefore = scriptsAt(git.fileAtRef(root, base, "package.json") ?? "null");
  const scriptsAfter = scriptsAt(fs.existsSync(path.join(root, "package.json")) ? fs.readFileSync(path.join(root, "package.json"), "utf8") : "null");
  const scriptsChanged = scriptsBefore !== null && scriptsAfter !== null && scriptsBefore !== scriptsAfter;
  for (const file of files) {
    if (DEVEX_FILE.test(file)) touched.push(file);
    else if (file === "package.json" && scriptsChanged) touched.push("package.json (scripts)");
    else if (LOCK_FILE.test(file) && scriptsChanged) touched.push(`${file} (with a package.json script change)`);
  }
  const named = [settings.app?.startCommand, ...roles.map((role) => role.storageState)]
    .filter((value) => typeof value === "string")
    .flatMap((value) => value.split(/\s+/))
    .filter((token) => /^(?:[\w@./-]+\/)?[\w.-]+\.[cm]?[jt]s$|^(?:[\w./-]+\/)?[\w.-]+\.(?:py|sh|rb|js|json)$/.test(token));
  for (const file of files) if (named.includes(file)) touched.push(`${file} (named in gold/manifest.json)`);
  if (touched.length === 0) return [];
  return [
    finding("diff.devex-config-touched", "changeset:devex", `developer surface changed (${touched.join(", ")}): say in the MR description what a developer must do differently`, {
      source: "diff",
      severity: "warn",
      fix: "say in the MR description what a developer must do differently (a new env var, a renamed script, a new port) and update the run steps",
    }),
  ];
}

// --- a11y stage ------------------------------------------------------------------------------
