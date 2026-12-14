/**
 * Merge the findings of two vision providers into review items.
 */
import { intersectionArea } from "./domcheck.mjs";

/**
 * @typedef {"primary"|"second"} Flag
 * @typedef {"finding"|"review"} Triage
 */

/**
 * Anything that references an element index and/or a page-coordinate bbox.
 * @typedef {{ element: number|null, bbox: import("./types.mjs").BBox|null }} ConsensusInput
 */

/**
 * @template T
 * @typedef {{ finding: T, flags: Flag[], triage: Triage }} ConsensusItem
 */

/**
 * @param {ConsensusInput} finding
 * @param {import("./domcheck.mjs").DomElement[]} elements
 * @returns {import("./types.mjs").BBox|null} the box the finding is about
 */
function footprint(finding, elements) {
  if (finding.bbox) return finding.bbox;
  return elements.find((element) => element.index === finding.element)?.bbox ?? null;
}

/**
 * Two findings are about the same thing when they name the same element. When one side named no
 * element, the boxes they are about (their own bbox, or the named element's) must overlap.
 */
function sameTarget(a, b, elements) {
  if (a.element !== null && b.element !== null) return a.element === b.element;
  const boxA = footprint(a, elements);
  const boxB = footprint(b, elements);
  return boxA !== null && boxB !== null && intersectionArea(boxA, boxB) > 0;
}

/**
 * With no second provider (`second` null) every primary finding is a "review" item: a single
 * model never promotes its own flags. With two providers, an item both flag is a "finding"; an
 * item only one flags is a "review" in both-flag mode and a "finding" in any-flag mode.
 * Primary findings come first, unmatched second findings after.
 *
 * @template T extends ConsensusInput
 * @param {T[]} primary
 * @param {T[]|null} second   null = no second provider ran
 * @param {import("./domcheck.mjs").DomElement[]} elements
 * @param {"both-flag"|"any-flag"} mode
 * @returns {ConsensusItem<T>[]}
 */
export function consensus(primary, second, elements, mode) {
  if (!second) {
    return primary.map((finding) => ({ finding, flags: ["primary"], triage: "review" }));
  }
  const solo = mode === "both-flag" ? "review" : "finding";
  const matched = new Array(second.length).fill(false);
  const items = [];
  for (const finding of primary) {
    const index = second.findIndex((candidate, i) => !matched[i] && sameTarget(finding, candidate, elements));
    if (index === -1) {
      items.push({ finding, flags: ["primary"], triage: solo });
      continue;
    }
    matched[index] = true;
    items.push({ finding, flags: ["primary", "second"], triage: "finding" });
  }
  second.forEach((finding, i) => {
    if (!matched[i]) items.push({ finding, flags: ["second"], triage: solo });
  });
  return items;
}
