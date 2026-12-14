import { artifact, exitWith, setup } from "./_fake.mjs";

const { plan, runDir } = setup("diff", process.argv.slice(2));
artifact(runDir, "diff.json", { pages: [], api: [], findings: [] });
exitWith(plan.diff);
