/**
 * ARIA snapshot diff: a line diff (longest common subsequence) of the two
 * accessibility snapshot texts, split into name losses (errors) and structural
 * changes (info). Only name losses fail the run.
 */

/** Roles whose accessible name is part of the UI contract. */
export const NAME_ROLES = {
  button: true,
  link: true,
  textbox: true,
  checkbox: true,
  radio: true,
  menuitem: true,
  tab: true,
  heading: true,
  img: true,
  image: true,
};

/**
 * Line format of the snapshot text (owned by the driver wrapper, `ab.snapshot()`):
 * `- role "name" [attributes] hint="...": value`, one node per line, indentation
 * marks nesting (refs are already stripped by the driver wrapper). A control
 * without an accessible name has no quoted name (`- link`); non-ARIA node kinds
 * keep their driver names (`StaticText`, `LabelText`).
 */
const SNAPSHOT_LINE = /^(\s*)-\s+([A-Za-z][A-Za-z-]*)(?:\s+"((?:[^"\\]|\\.)*)")?/;

export function parseSnapshotLine(line) {
  const m = SNAPSHOT_LINE.exec(line);
  if (!m) return { raw: line, indent: line.length - line.trimStart().length, role: null, name: null };
  // names are quoted like JSON strings: \" and \\ are the only escapes
  const name = m[3] === undefined ? null : m[3].replace(/\\(["\\])/g, "$1");
  return { raw: line, indent: m[1].length, role: m[2], name: name === "" ? null : name };
}

/** Longest-common-subsequence diff of two line arrays. */
export function diffLines(a, b) {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  // l[i * w + j] = LCS length of a[i..] and b[j..]
  const l = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      l[i * w + j] = a[i] === b[j] ? l[(i + 1) * w + j + 1] + 1 : Math.max(l[(i + 1) * w + j], l[i * w + j + 1]);
    }
  }
  const added = [];
  const removed = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (l[(i + 1) * w + j] >= l[i * w + j + 1]) {
      removed.push(a[i++]);
    } else {
      added.push(b[j++]);
    }
  }
  while (i < n) removed.push(a[i++]);
  while (j < m) added.push(b[j++]);
  return { added, removed };
}

function namedRoleCount(lines, role) {
  let count = 0;
  for (const line of lines) {
    const parsed = parseSnapshotLine(line);
    if (parsed.role === role && parsed.name !== null) count++;
  }
  return count;
}

/**
 * @returns {{ added: string[], removed: string[], nameLosses: string[] }}
 *   `nameLosses` is the subset of `removed` that fails the run.
 */
export function diffAriaSnapshots(baselineText, candidateText) {
  const a = baselineText.split("\n");
  const b = candidateText.split("\n");
  const { added, removed } = diffLines(a, b);
  const nameLosses = removed.filter((line) => {
    const parsed = parseSnapshotLine(line);
    if (parsed.role === null || parsed.name === null || NAME_ROLES[parsed.role] !== true) return false;
    // a rename or a replacement keeps the number of named controls of that role; a real loss drops it
    return namedRoleCount(b, parsed.role) < namedRoleCount(a, parsed.role);
  });
  return { added, removed, nameLosses };
}
