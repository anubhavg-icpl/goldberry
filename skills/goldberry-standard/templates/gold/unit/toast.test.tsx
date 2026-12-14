// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, hover (pause + Close), focus-visible.
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toast } from "[@/components/Toast]";
import { renderWithProviders } from "./helpers";

const message = 'Alert rule "CPU above 90%" saved.';

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is a status live region for success and an alert for errors", () => {
    renderWithProviders(<Toast tone="success" message={message} onDismiss={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent(message);
  });

  it("error tone uses role alert", () => {
    renderWithProviders(<Toast tone="error" message="We couldn't save the rule." onDismiss={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't save the rule.");
  });

  it("auto-dismisses within 6 seconds: still visible at 4 s, gone at 6 s", () => {
    const onDismiss = vi.fn();
    renderWithProviders(<Toast tone="success" message={message} onDismiss={onDismiss} />);
    act(() => vi.advanceTimersByTime(4_000));
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("Close button dismisses at once and is focusable", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDismiss = vi.fn();
    renderWithProviders(<Toast tone="success" message={message} onDismiss={onDismiss} />);
    await user.tab();
    expect(screen.getByRole("button", { name: "Dismiss notification" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("hover pauses the dismiss timer", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<Toast tone="success" message={message} onDismiss={() => {}} />);
    await user.hover(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("status")).toBeInTheDocument();
    await user.unhover(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
