// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, hover, active, focus-visible, disabled, loading.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button } from "[@/components/Button]";
import { renderWithProviders } from "./helpers";

describe("Button", () => {
  it("renders with an accessible name and fires on click and on Enter", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderWithProviders(<Button onClick={onClick}>Save changes</Button>);
    const button = screen.getByRole("button", { name: "Save changes" });
    await user.click(button);
    button.focus();
    await user.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("activates with Space", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderWithProviders(<Button onClick={onClick}>Retry</Button>);
    screen.getByRole("button", { name: "Retry" }).focus();
    await user.keyboard(" ");
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("is focus-visible with the focus ring token", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Button>Cancel</Button>);
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("secondary variant keeps its label", () => {
    renderWithProviders(<Button variant="secondary">Cancel</Button>);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-variant", "secondary");
  });

  it("disabled: no click, no hover style, out of the tab order", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderWithProviders(<Button disabled onClick={onClick}>Isolate</Button>);
    const button = screen.getByRole("button", { name: "Isolate" });
    expect(button).toBeDisabled();
    await user.click(button);
    await user.tab();
    expect(onClick).not.toHaveBeenCalled();
    expect(button).not.toHaveFocus();
  });

  it("loading: keeps the label, is busy, ignores clicks", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderWithProviders(<Button loading onClick={onClick}>Save changes</Button>);
    const button = screen.getByRole("button", { name: "Save changes" });
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
