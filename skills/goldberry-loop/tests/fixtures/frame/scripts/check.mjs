import { artifact, exitWith, setup } from "./_fake.mjs";

const { plan, runDir } = setup("check", process.argv.slice(2));
if (plan.checkJson !== false) {
  const { errors = 0, warnings = 0 } = plan.findings ?? {};
  const findings = [
    ...Array.from({ length: errors }, (_, i) => ({ id: `f-e${i + 1}`, severity: "error" })),
    ...Array.from({ length: warnings }, (_, i) => ({ id: `f-w${i + 1}`, severity: "warn" })),
  ];
  artifact(runDir, "check.json", { findings });
}
exitWith(plan.check);
