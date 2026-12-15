test("passes for the stated reason", async () => {
  await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
});

test("the debounce timer fires once", () => {
  vi.useFakeTimers();
  schedule(() => saved(), 500);
  vi.advanceTimersByTime(500);
  expect(saved).toHaveBeenCalledTimes(1);
  setTimeout(clear, 0);
  await sleep(10);
});
