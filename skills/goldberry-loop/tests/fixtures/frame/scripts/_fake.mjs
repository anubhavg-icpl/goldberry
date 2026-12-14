// Shared by the fake stage scripts in this directory (test doubles for frame.mjs).
// A fake reads its plan from gold/frame-test-plan.json in the project it is run
// in (cwd = project root), records its call in gold/frame-test-calls.jsonl and
// writes the artifact the real stage would leave in the run directory.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const gold = path.join(process.cwd(), "gold");

export function setup(stage, argv) {
  let plan = {};
  try {
    plan = JSON.parse(readFileSync(path.join(gold, "frame-test-plan.json"), "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const runDir = path.join(gold, "runs", process.env.GOLDBERRY_RUN_ID ?? "no-run-id");
  mkdirSync(runDir, { recursive: true });
  appendFileSync(
    path.join(gold, "frame-test-calls.jsonl"),
    `${JSON.stringify({ stage, argv, runId: process.env.GOLDBERRY_RUN_ID ?? null, frame: process.env.GOLDBERRY_FRAME ?? null })}\n`,
  );
  if (plan[stage] === "crash") throw new Error(`${stage}.mjs (fake) crashed on purpose`);
  return { plan, runDir };
}

export function artifact(runDir, name, data) {
  writeFileSync(path.join(runDir, name), `${JSON.stringify(data, null, 2)}\n`);
}

// A number is the exit code; a signal name makes the stage die from that signal.
export function exitWith(code) {
  if (typeof code === "string") process.kill(process.pid, code);
  process.exitCode = code ?? 0;
}
