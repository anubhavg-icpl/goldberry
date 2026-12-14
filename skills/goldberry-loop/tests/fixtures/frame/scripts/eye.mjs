import { artifact, exitWith, setup } from "./_fake.mjs";

const { plan, runDir } = setup("eye", process.argv.slice(2));
artifact(runDir, "eye.json", { findings: [] });
exitWith(plan.eye);
