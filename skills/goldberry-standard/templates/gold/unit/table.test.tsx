// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, hover, focus-visible, disabled, loading, empty, error.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Table } from "[@/components/Table]";
import { renderWithProviders } from "./helpers";

const columns = [{ key: "name", header: "Endpoint" }, { key: "severity", header: "Severity" }];
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `endpoint-${i}.tenant-a`, severity: i % 2 ? "high" : "low" }));

describe("Table", () => {
  it("renders a named table with column headers and row actions that name their target", () => {
    renderWithProviders(
      <Table label="Endpoints" columns={columns} rows={rows(2)} actions={[{ label: "Isolate", onClick: () => {} }]} />,
    );
    const table = screen.getByRole("table", { name: "Endpoints" });
    expect(within(table).getAllByRole("columnheader").map((h: HTMLElement) => h.textContent)).toEqual(["Endpoint", "Severity"]);
    expect(within(table).getByRole("button", { name: "Isolate endpoint-0.tenant-a" })).toBeInTheDocument();
  });

  it("row actions are reachable with Tab in row order", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Table label="Endpoints" columns={columns} rows={rows(2)} actions={[{ label: "Isolate", onClick: () => {} }]} />);
    await user.tab();
    expect(screen.getByRole("button", { name: "Isolate endpoint-0.tenant-a" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Isolate endpoint-1.tenant-a" })).toHaveFocus();
  });

  it("disabled row actions keep their name", () => {
    renderWithProviders(
      <Table label="Endpoints" columns={columns} rows={rows(1)} actions={[{ label: "Isolate", onClick: () => {}, disabled: true }]} />,
    );
    const action = screen.getByRole("button", { name: "Isolate endpoint-0.tenant-a" });
    expect(action).toHaveAttribute("aria-disabled", "true");
  });

  it("hover state is exposed through data attributes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Table label="Endpoints" columns={columns} rows={rows(1)} actions={[]} />);
    await user.hover(screen.getByRole("row", { name: /endpoint-0\.tenant-a/ }));
    expect(screen.getByRole("row", { name: /endpoint-0\.tenant-a/ })).toHaveAttribute("data-hover", "true");
  });

  it("loading: skeleton rows, busy, no data rows", () => {
    renderWithProviders(<Table label="Endpoints" columns={columns} rows={[]} loading previousRowCount={3} actions={[]} />);
    const table = screen.getByRole("table", { name: "Endpoints" });
    expect(table).toHaveAttribute("aria-busy", "true");
    expect(within(table).queryAllByRole("button")).toHaveLength(0);
    expect(within(table).getAllByTestId("skeleton-row")).toHaveLength(3);
  });

  it("empty: says what the list is for", () => {
    renderWithProviders(<Table label="Alerts" columns={columns} rows={[]} emptyTitle="No alerts yet" actions={[]} />);
    expect(screen.getByRole("heading", { name: "No alerts yet" })).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("error: inline alert with a Retry button", () => {
    renderWithProviders(<Table label="Alerts" columns={columns} rows={[]} error="We couldn't load alerts." actions={[]} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("We couldn't load alerts.");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("10,000 rows: only a window is in the DOM", () => {
    renderWithProviders(<Table label="Alerts" columns={columns} rows={rows(10_000)} rowHeight={36} viewportHeight={360} actions={[]} />);
    const window = screen.getByTestId("table-window");
    const rendered = within(window).getAllByRole("row").length - 1; // minus the header
    expect(rendered).toBeGreaterThan(10);
    expect(rendered).toBeLessThan(40);
    expect(window).toHaveStyle({ height: "360000px" }); // fixed row height: no layout shift
  });
});
