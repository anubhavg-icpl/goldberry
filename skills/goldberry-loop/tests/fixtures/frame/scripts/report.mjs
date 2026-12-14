import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { artifact, exitWith, setup } from "./_fake.mjs";

const argv = process.argv.slice(2);
const { plan, runDir } = setup("report", argv);
const karat = plan.karat ?? 24;
artifact(runDir, "report.json", { karat });
writeFileSync(path.join(runDir, "report.md"), `# Report\n\nKarat ${karat}/24\n`);
const out = argv.indexOf("--out");
if (out !== -1) {
  mkdirSync(path.dirname(path.resolve(argv[out + 1])), { recursive: true });
  writeFileSync(path.resolve(argv[out + 1]), `Karat ${karat}/24\n`);
}
exitWith(plan.report);
