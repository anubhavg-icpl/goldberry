import { CONFIDENCE } from "./types.mjs";

/**
 * Adjust a model confidence with what the deterministic DOM check established: the DOM agrees
 * (+0.2, capped at 1), disagrees (x0.4: almost always a false alarm), or has no rule (unchanged).
 * The result only orders review items; it never decides pass or fail (P1).
 * @param {number} confidence
 * @param {"confirmed"|"contradicted"|"unavailable"} domStatus
 * @returns {number}
 */
export function adjust(confidence, domStatus) {
  const value =
    domStatus === "confirmed"
      ? Math.min(1, confidence + CONFIDENCE.confirmedBonus)
      : domStatus === "contradicted"
        ? confidence * CONFIDENCE.contradictedFactor
        : confidence;
  // Drop binary noise such as 0.24000000000000002 from the JSON.
  return Math.round(value * 1e4) / 1e4;
}
