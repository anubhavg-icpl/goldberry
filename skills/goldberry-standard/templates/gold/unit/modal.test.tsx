// goldberry template: adapt every [...] bracket; delete this comment when done
// States from DESIGN.md `## Components`: default, focus-visible (trap), disabled, loading, error.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Modal } from "[@/components/Modal]";
import { Button } from "[@/components/Button]";
import { renderWithProviders } from "./helpers";

function IsolateDialog({ pending = false, error }: { pending?: boolean; error?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Isolate endpoint</Button>
      <Modal
        open={open}
        title="Isolate endpoint"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={pending} onClick={() => setOpen(false)}>
              Isolate
            </Button>
          </>
        }
      >
        Isolate endpoint <strong>db-primary.tenant-a</strong>? It stops answering checks until you release it.
        {error ? <p role="alert">{error}</p> : null}
      </Modal>
    </>
  );
}

async function openDialog() {
  const user = userEvent.setup();
  renderWithProviders(<IsolateDialog />);
  await user.click(screen.getByRole("button", { name: "Isolate endpoint" }));
  const dialog = await screen.findByRole("dialog", { name: "Isolate endpoint" });
  return { user, dialog };
}

describe("Modal", () => {
  it("names its title and its target", async () => {
    const { dialog } = await openDialog();
    expect(dialog).toHaveTextContent("db-primary.tenant-a");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("moves focus to the safest control and traps it", async () => {
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it("Escape closes and returns focus to the trigger", async () => {
    const { user } = await openDialog();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Isolate endpoint" })).toHaveFocus();
  });

  it("pending: Cancel is disabled and the action is busy", async () => {
    const user = userEvent.setup();
    renderWithProviders(<IsolateDialog pending />);
    await user.click(screen.getByRole("button", { name: "Isolate endpoint" }));
    const dialog = await screen.findByRole("dialog", { name: "Isolate endpoint" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Isolate" })).toHaveAttribute("aria-busy", "true");
  });

  it("error: shown inside the body and the dialog stays open", async () => {
    const user = userEvent.setup();
    renderWithProviders(<IsolateDialog error="The endpoint did not acknowledge the isolation request. Try again." />);
    await user.click(screen.getByRole("button", { name: "Isolate endpoint" }));
    const dialog = await screen.findByRole("dialog", { name: "Isolate endpoint" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("did not acknowledge");
  });
});
