// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, active, focus-visible (arrows), disabled, loading, empty, error.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Tabs } from "[@/components/Tab]";
import { renderWithProviders } from "./helpers";

const base = [
  { id: "all", label: "All", panel: <p>All alerts</p> },
  { id: "open", label: "Open", panel: <p>Open alerts</p> },
];

describe("Tab", () => {
  it("renders a tablist, marks the selected tab and shows its panel", () => {
    renderWithProviders(<Tabs items={base} activeId="open" onChange={() => {}} />);
    const list = screen.getByRole("tablist");
    expect(within(list).getAllByRole("tab")).toHaveLength(2);
    expect(within(list).getByRole("tab", { name: "Open" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Open" })).toHaveTextContent("Open alerts");
  });

  it("arrow keys move the selection and Home/End jump", async () => {
    const user = userEvent.setup();
    const changed: string[] = [];
    renderWithProviders(<Tabs items={[...base, { id: "resolved", label: "Resolved", panel: <p>Resolved</p> }]} activeId="open" onChange={(id: string) => changed.push(id)} />);
    within(screen.getByRole("tablist")).getByRole("tab", { name: "Open" }).focus();
    await user.keyboard("{ArrowRight}{Home}{End}");
    expect(changed).toEqual(["resolved", "all", "resolved"]);
  });

  it("is reachable with Tab", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Tabs items={base} activeId="all" onChange={() => {}} />);
    await user.tab();
    expect(within(screen.getByRole("tablist")).getByRole("tab", { name: "All" })).toHaveFocus();
  });

  it("disabled: not focusable", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Tabs items={[base[0], { ...base[1], disabled: true }]} activeId="all" onChange={() => {}} />);
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(within(screen.getByRole("tablist")).getByRole("tab", { name: "Open" })).not.toHaveFocus();
  });

  it("loading: panel shows a skeleton and keeps the label", () => {
    renderWithProviders(<Tabs items={base.map((t) => ({ ...t, loading: true }))} activeId="all" onChange={() => {}} />);
    expect(screen.getByTestId("tab-skeleton")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
  });

  it("empty: panel shows the content's empty state", () => {
    renderWithProviders(<Tabs items={base.map((t) => ({ ...t, empty: "No alerts match these filters." }))} activeId="all" onChange={() => {}} />);
    expect(screen.getByRole("tabpanel", { name: "All" })).toHaveTextContent("No alerts match these filters.");
  });

  it("error: the tab is flagged and its panel shows an alert", () => {
    renderWithProviders(<Tabs items={base.map((t) => ({ ...t, error: "We couldn't load this view." }))} activeId="all" onChange={() => {}} />);
    expect(within(screen.getByRole("tablist")).getByRole("tab", { name: "All" })).toHaveAttribute("data-error", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't load this view.");
  });
});
