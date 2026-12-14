// goldberry template: adapt every [...] bracket; delete this comment when done
import { defineConfig } from "vitest/config";

// Run by `tests.unitCommand` (part of `goldberry check`). One file per component in
// DESIGN.md `## Components`; `trace.component-without-unit-test` fails when one is missing.
export default defineConfig({
  test: {
    environment: "jsdom",
    setupFiles: ["./setup.ts"],
    include: ["**/*.test.tsx"],
    css: false,
  },
});
