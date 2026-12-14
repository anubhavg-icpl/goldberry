// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, focus-visible, disabled, loading, empty, error.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Select } from "[@/components/Select]";
import { renderWithProviders } from "./helpers";

const options = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
];

describe("Select", () => {
  it("has a label and lets the keyboard change the value", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Select label="Status" options={options} defaultValue="open" />);
    const select = screen.getByLabelText("Status");
    select.focus();
    await user.keyboard("{ArrowDown}");
    expect(select).toHaveValue("resolved");
  });

  it("focus-visible moves to the select with Tab", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Select label="Status" options={options} defaultValue="open" />);
    await user.tab();
    expect(screen.getByLabelText("Status")).toHaveFocus();
  });

  it("disabled: no change possible", () => {
    renderWithProviders(<Select label="Status" options={options} defaultValue="open" disabled />);
    expect(screen.getByLabelText("Status")).toBeDisabled();
  });

  it("loading: options pending", () => {
    renderWithProviders(<Select label="Status" options={[]} loading />);
    const select = screen.getByLabelText("Status");
    expect(select).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("option", { name: "Loading..." })).toBeInTheDocument();
  });

  it("empty: single No options entry", () => {
    renderWithProviders(<Select label="Status" options={[]} />);
    expect(screen.getAllByRole("option")).toEqual([screen.getByRole("option", { name: "No options" })]);
  });

  it("error: message is an alert and the field is invalid", () => {
    renderWithProviders(<Select label="Status" options={options} error="Choose a status." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a status.");
    expect(screen.getByLabelText("Status")).toHaveAttribute("aria-invalid", "true");
  });
});
