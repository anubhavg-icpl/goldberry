// goldberry template: adapt every [...] bracket; delete this comment when done
//
// Unit-test helpers for the component states declared in DESIGN.md `## Components`.
// goldberry sets GOLDBERRY_VARIANT="<flag>:<variant>" when it runs a variant.
import { render, renderHook } from "@testing-library/react";
import type { ReactElement } from "react";

declare global {
  interface Window {
    __GOLDBERRY_VARIANT__?: string;
  }
}

interface Options {
  /** Experiment variant the components read, e.g. "alert-layout:C". Defaults to the env var. */
  variant?: string;
  theme?: "light" | "dark";
}

/** Renders inside the providers the app uses (theme, experiment flag) and resets them after. */
export function renderWithProviders(ui: ReactElement, options: Options = {}) {
  window.__GOLDBERRY_VARIANT__ = options.variant ?? process.env.GOLDBERRY_VARIANT;
  document.body.dataset.theme = options.theme ?? "light";
  return render(ui);
}

/** The active variant letter of an experiment flag: "A" unless the run pinned another one. */
export function variant(flag: string): "A" | "B" | "C" {
  const pinned = window.__GOLDBERRY_VARIANT__;
  const [name, letter] = (pinned ?? "").split(":");
  if (name === flag && (letter === "B" || letter === "C")) return letter;
  return "A";
}

/** Hook form for components that read the variant during render. */
export function useVariant(flag: string) {
  return renderHook(() => variant(flag)).result.current;
}
