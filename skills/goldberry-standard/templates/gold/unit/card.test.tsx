// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, loading, empty, error.
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Card } from "[@/components/Card]";
import { renderWithProviders } from "./helpers";

describe("Card", () => {
  it("renders its title as a heading and its body", () => {
    renderWithProviders(<Card title="Open alerts">312</Card>);
    expect(screen.getByRole("heading", { name: "Open alerts" })).toBeVisible();
    expect(screen.getByText("312")).toBeVisible();
  });

  it("loading: busy with a skeleton that keeps the content area", () => {
    renderWithProviders(<Card title="Open alerts" loading />);
    const card = screen.getByRole("region", { name: "Open alerts" });
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(within(card).getByTestId("card-skeleton")).toBeInTheDocument();
  });

  it("empty: one sentence, no illustration", () => {
    renderWithProviders(<Card title="Alerts by endpoint" empty="No endpoint has fired an alert in this window." />);
    const card = screen.getByRole("region", { name: "Alerts by endpoint" });
    expect(card).toHaveTextContent("No endpoint has fired an alert in this window.");
    expect(card.querySelector("svg")).toBeNull();
  });

  it("error: inline alert inside the body", () => {
    renderWithProviders(<Card title="Open alerts" error="We couldn't load this count. Try again." />);
    expect(within(screen.getByRole("region", { name: "Open alerts" })).getByRole("alert")).toHaveTextContent(
      "We couldn't load this count. Try again.",
    );
  });
});
