/**
 * selftest.mjs — runs every skills/goldberry-loop/tests/*.mjs as a child process.
 *
 * Each test file is a plain Node script (node:assert, non-zero exit on failure):
 * no test runner, no dependency. One line per file; non-zero when any file fails.
 *
 *   node skills/goldberry-loop/scripts/selftest.mjs [tests-dir]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const testsDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(HERE, "..", "tests");
const files = fs.existsSync(testsDir) ? fs.readdirSync(testsDir).filter((name) => name.endsWith(".mjs")).sort() : [];

if (files.length === 0) {
  process.stdout.write(`selftest: no test files found in ${testsDir}\n`);
  process.exitCode = 2;
} else {
  let failed = 0;
  for (const file of files) {
    const started = Date.now();
    const result = spawnSync(process.execPath, [path.join(testsDir, file)], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    const ok = result.status === 0;
    if (!ok) {
      failed += 1;
      process.stdout.write(result.stdout ?? "");
      process.stderr.write(result.stderr ?? "");
    }
    process.stdout.write(`${ok ? "PASS" : "FAIL"} ${file} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
  }
  process.stdout.write(failed === 0 ? `selftest: ${files.length} file(s) passed\n` : `selftest: ${failed} of ${files.length} file(s) failed\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}
