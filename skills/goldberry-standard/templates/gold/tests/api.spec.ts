// goldberry template: adapt every [...] bracket; delete this comment when done
//
// API contract: every manifest endpoint answers 200 with the list shape for its
// roles and 401 signed out. GET only. goldberry never sends anything else (P7).
import { test, expect, request, type APIRequestContext } from "@playwright/test";
import { role, ROLES, ENDPOINTS, variantHeaders } from "./helpers";

const BASE_URL = process.env.GOLDBERRY_BASE_URL ?? "http://localhost:5173";
const headers = { Accept: "application/json", ...variantHeaders() };

async function ctx(r?: { storageState: string }): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE_URL, storageState: r?.storageState, extraHTTPHeaders: headers });
}

/** Resolves `{id}` from the first item of the alerts list; falls back to a probe id. */
async function resolve(path: string, request: APIRequestContext): Promise<string> {
  if (!path.includes("{")) return path;
  const list = await request.get("/api/v1/alerts");
  const id = (await list.json().catch(() => ({})))?.items?.[0]?.id ?? "[alert-id]";
  return path.replace("{id}", encodeURIComponent(id));
}

for (const entry of ENDPOINTS) {
  test(`AX-007 GET ${entry.path} returns 200 with the list shape for allowed roles`, async () => {
    expect(entry.method).toBe("GET");
    const allowed = entry.roles.length ? entry.roles : ROLES.map((r) => r.id);
    for (const id of allowed) {
      const request = await ctx(role(id));
      const res = await request.get(await resolve(entry.path, request));
      expect(res.status(), `${id} on ${entry.path}`).toBe(200);
      const body = await res.json();
      expect(typeof body, `${entry.path} is JSON`).toBe("object");
      if (entry.path.includes("{")) expect(body.id).toBeTruthy();
      else {
        expect(Array.isArray(body.items)).toBe(true);
        expect(body.nextCursor === null || typeof body.nextCursor === "string").toBe(true);
      }
      await request.dispose();
    }
  });

  test(`AX-020 GET ${entry.path} is 401 signed out and 403 for other roles`, async () => {
    const anon = await ctx();
    expect((await anon.get(entry.path)).status()).toBe(401);
    await anon.dispose();
    for (const r of ROLES.filter((x) => entry.roles.length && !entry.roles.includes(x.id))) {
      const request = await ctx(role(r.id));
      const res = await request.get(await resolve(entry.path, request));
      expect(res.status(), `${r.id} on ${entry.path}`).toBe(403);
      await request.dispose();
    }
  });
}
