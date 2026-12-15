/**
 * changed-lines.mjs — the `+` and `-` lines of every changed file against `--base`.
 *
 *   changedLines(root, base, files) -> Map<file, { added: [{ line, text }], removed: [{ line, text }], hunks: [{ newStart, newCount }], untracked }>
 *
 * `git diff --unified=0 <base> -- <file>` (the working tree against the base: committed, staged and
 * unstaged changes). An untracked, non-ignored file (`git ls-files --others --exclude-standard`) is a
 * file the change set adds: every line is `added`. Binary and missing files give empty lists.
 * `hunks` carries each hunk's new-side start and line count (count 0 = lines deleted there).
 * Throws GitError when git fails for a reason other than "no diff".
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { GitError } from "../common.mjs";

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

const gitText = (root, args) => {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new GitError(`git ${args[0]}: ${result.error.message}`);
  if (result.status !== 0) throw new GitError((result.stderr || "").trim() || `git ${args.join(" ")} exited with code ${result.status}`);
  return result.stdout;
};

export function changedLines(root, base, files) {
  const out = new Map();
  if (files.length === 0) return out;
  const untracked = new Set(gitText(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean));
  for (const file of files) {
    const entry = { added: [], removed: [], hunks: [], untracked: untracked.has(file) };
    out.set(file, entry);
    if (entry.untracked) {
      const text = readText(root, file);
      if (text === null) continue;
      const lines = text.split("\n");
      if (lines[lines.length - 1] === "") lines.pop(); // the empty piece after the final newline
      lines.forEach((line, i) => entry.added.push({ line: i + 1, text: line }));
      entry.hunks.push({ newStart: 1, newCount: entry.added.length });
      continue;
    }
    const diff = gitText(root, ["diff", "--no-color", "--unified=0", base, "--", file]);
    if (diff.startsWith("Binary files") || diff.includes("\0")) continue;
    let newLine = 0;
    let oldLine = 0;
    for (const raw of diff.split("\n")) {
      const hunk = HUNK.exec(raw);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        entry.hunks.push({ newStart: newLine, newCount: hunk[3] === undefined ? 1 : Number(hunk[3]) });
        continue;
      }
      if (newLine === 0 && oldLine === 0) continue;
      if (raw.startsWith("+")) entry.added.push({ line: newLine++, text: raw.slice(1) });
      else if (raw.startsWith("-")) entry.removed.push({ line: oldLine++, text: raw.slice(1) });
      else if (raw.startsWith(" ")) {
        newLine += 1;
        oldLine += 1;
      }
    }
  }
  return out;
}

/** utf8 text of a file, or null when it is missing or looks binary. */
function readText(root, file) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) return null;
  const bytes = fs.readFileSync(full);
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return bytes.toString("utf8");
}
