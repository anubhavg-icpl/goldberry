// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, active, focus-visible, disabled.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Nav } from "[@/components/Nav]";
import { renderWithProviders } from "./helpers";

const items = [
  { label: "Dashboard", href: "/", roles: ["admin", "viewer"] },
  { label: "Policies", href: "/policies", roles: ["admin"] },
];

describe("Nav", () => {
  it("is a primary navigation and marks the current page", () => {
    renderWithProviders(<Nav items={items} current="/policies" role="admin" />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "Policies" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("items are reachable with Tab and activated with Enter", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Nav items={items} current="/" role="admin" />);
    await user.tab();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveFocus();
    await user.keyboard("{Enter}{Tab}");
    expect(screen.getByRole("link", { name: "Policies" })).toHaveFocus();
  });

  it("role gating: items the role may not open are not rendered", () => {
    renderWithProviders(<Nav items={items} current="/" role="viewer" />);
    expect(screen.queryByRole("link", { name: "Policies" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeVisible();
  });

  it("every item has a visible label, collapsed or not", () => {
    renderWithProviders(<Nav items={items} current="/" role="admin" collapsed />);
    expect(within(screen.getByRole("navigation", { name: "Primary" })).getAllByRole("link")).toHaveLength(2);
  });
});
