/**
 * Loop state machine for the goldberry frame (`frame.mjs`).
 *
 * `gold/loop.json` is written by the frame and only read by agents: the agent
 * reads the loop state, it never decides it. Everything here is pure except
 * `loadLoop` and `saveLoop`, which read and write that one file.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ConfigError } from "./common.mjs";

const STATES = ["idle", "fix", "env-error", "parked", "done"];
const INVALID = "gold/loop.json is invalid";
// `fail()` appends the `--reset` invocation to this message.
const REMEDY = "Fix it, delete it, or reset it";

/**
 * The loop after a frame that ended with `exit`:
 *   0 -> done
 *   1 -> fix, one frame used; parked when no frame is left
 *   2 -> env-error, no frame used (the environment is not the code)
 *   3 -> parked; any other code needs a human too
 * Returns the new `state` and `frameCount`; the caller merges them.
 */
export function nextState(prev, exit, maxFrames) {
  switch (exit) {
    case 0:
      return { state: "done", frameCount: prev.frameCount };
    case 1: {
      const frameCount = prev.frameCount + 1;
      return { state: frameCount >= maxFrames ? "parked" : "fix", frameCount };
    }
    case 2:
      return { state: "env-error", frameCount: prev.frameCount };
    default:
      return { state: "parked", frameCount: prev.frameCount };
  }
}

/** A fresh loop in state `idle`: id `lp-YYYYMMDD-HHMMSS-xxxxxxxx` (UTC), `maxFrames` = `settings.attempts.max + 1`. */
export function newLoop(maxFrames, now = new Date()) {
  const at = now.toISOString();
  const stamp = at.slice(0, 19).replace(/[-:T]/g, "");
  return {
    loopId: `lp-${stamp.slice(0, 8)}-${stamp.slice(8)}-${randomBytes(4).toString("hex")}`,
    state: "idle",
    frameCount: 0,
    maxFrames,
    lastExit: null,
    lastRunId: null,
    lastKarat: null,
    history: [],
    startedAt: at,
    updatedAt: at,
  };
}

/** Throws ConfigError (exit 2) unless `value` is a loop state written by `saveLoop`. */
export function validateLoop(value) {
  const bad = (why) => {
    throw new ConfigError(`${INVALID} (${why}). ${REMEDY}`);
  };
  const isInt = (n) => Number.isInteger(n);
  const isKarat = (n) => n === null || (typeof n === "number" && Number.isFinite(n));
  if (typeof value !== "object" || value === null || Array.isArray(value)) bad("not an object");
  if (typeof value.loopId !== "string" || !value.loopId) bad("loopId must be a non-empty string");
  if (!STATES.includes(value.state)) bad(`state must be one of ${STATES.join("|")}`);
  if (!isInt(value.frameCount) || value.frameCount < 0) bad("frameCount must be an integer >= 0");
  if (!isInt(value.maxFrames) || value.maxFrames < 1) bad("maxFrames must be an integer >= 1");
  if (value.lastExit !== null && !isInt(value.lastExit)) bad("lastExit must be an exit code or null");
  if (value.lastRunId !== null && typeof value.lastRunId !== "string") bad("lastRunId must be a string or null");
  if (!isKarat(value.lastKarat)) bad("lastKarat must be a number or null");
  if (!Array.isArray(value.history)) bad("history must be an array");
  for (const h of value.history) {
    if (typeof h !== "object" || h === null || Array.isArray(h)) bad("history entries must be objects");
    if (typeof h.at !== "string" || typeof h.runId !== "string" || !isInt(h.exit) || !isKarat(h.karat)) {
      bad("history entries must be { at, runId, exit, karat }");
    }
  }
  if (typeof value.startedAt !== "string" || typeof value.updatedAt !== "string") {
    bad("startedAt and updatedAt must be strings");
  }
  return value;
}

/** Null when there is no loop yet. Throws ConfigError when the file is unreadable. */
export function loadLoop(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  try {
    return validateLoop(JSON.parse(text));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    throw new ConfigError(`${INVALID} (not JSON). ${REMEDY}`);
  }
}

export function saveLoop(file, loop) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(loop, null, 2)}\n`);
}
