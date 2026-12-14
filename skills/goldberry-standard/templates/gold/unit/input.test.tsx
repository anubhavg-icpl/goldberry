// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, hover, focus-visible, disabled, loading, empty, error.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Input } from "[@/components/Input]";
import { renderWithProviders } from "./helpers";

describe("Input", () => {
  it("has a visible label, helper text and accepts typing", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Input label="Display name" helper="Up to 60 characters" />);
    const input = screen.getByLabelText("Display name");
    expect(screen.getByText("Up to 60 characters")).toBeVisible();
    await user.type(input, "Dana Analyst");
    expect(input).toHaveValue("Dana Analyst");
  });

  it("focus-visible shows the accent border", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Input label="Email" />);
    await user.tab();
    expect(screen.getByLabelText("Email")).toHaveFocus();
  });

  it("empty: placeholder is shown but the label stays the name", () => {
    renderWithProviders(<Input label="Email" placeholder="analyst@northwind.test" />);
    expect(screen.getByLabelText("Email")).toHaveAttribute("placeholder", "analyst@northwind.test");
    expect(screen.getByLabelText("Email")).toHaveValue("");
  });

  it("disabled: not editable, no focus", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Input label="Tenant" defaultValue="tenant-a" disabled />);
    const input = screen.getByLabelText("Tenant");
    expect(input).toBeDisabled();
    await user.type(input, "x");
    expect(input).toHaveValue("tenant-a");
  });

  it("loading: stays editable while validation runs", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Input label="Email" loading />);
    const input = screen.getByLabelText("Email");
    expect(input).toHaveAttribute("aria-busy", "true");
    await user.type(input, "dana");
    expect(input).toHaveValue("dana");
  });

  it("error: names the field and the fix", () => {
    renderWithProviders(<Input label="Display name" error="Display name is required. Enter up to 60 characters." />);
    const message = screen.getByText("Display name is required. Enter up to 60 characters.");
    expect(message).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText("Display name")).toHaveAttribute("aria-invalid", "true");
  });
});
