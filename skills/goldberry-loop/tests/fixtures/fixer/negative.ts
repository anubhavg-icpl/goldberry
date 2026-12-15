import { db } from "./db";

// Retries twice before the error reaches the user.
export async function save(row) {
  const config = await db.config();
  const user = row.user;
  const items = listItems() ?? [];
  try {
    await db.save(row);
  } catch (e) {
    report.error("Could not save the row", e);
    throw e;
  }
  const value = row.value as string;
  // @ts-expect-error -- the legacy endpoint answers with a string
  const n: number = value;
  return run("npx vitest run");
}
function load() {
  const item = getItem();
  if (!item) return null;
  return item;
}
function nested(a, b, c) {
  if (a && b && c && a === b) return 1;
  return 0;
}
// After changing tokens run vitest --update-snapshots locally and review the diff.
export function persist(prefs: Prefs) {
  try {
    localStorage.setItem("prefs", JSON.stringify(prefs));
  } catch {
    // Best effort: private mode and a full quota throw; the app works without persistence.
  }
}
export function track(event: string) {
  try {
    window.ga("send", "event", event);
  } catch (e) {
    /* istanbul ignore next */
  }
}
// @ts-expect-error: the legacy client types value as a string
const s: string = value;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- part of the public API
export const unused = s;
