// goldberry template: adapt every [...] bracket; delete this comment when done
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  delete window.__GOLDBERRY_VARIANT__;
});
