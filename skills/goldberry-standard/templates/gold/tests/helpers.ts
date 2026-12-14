// goldberry template: adapt every [...] bracket; delete this comment when done
//
// gold/tests/** are run by the project's own runner (tests.playwrightCommand);
// goldberry itself drives the browser only through agent-browser and never runs
// these files. Exploration and triage are done with agent-browser, not Playwright.
// Shared helpers for gold/tests/**. Guard rules apply here too: no `.skip(`.
// `role()` throws when a storageState file is missing so a half-configured run can
// never look green ("storageState missing: run the login script").
import { existsSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

export const GOLD_DIR = path.resolve("gold");
export const APP_NAME = "Northwind Console";
export const TENANT_ID = "tenant-a";

/** Every string that must never appear in the DOM. Add real values through the env var. */
export const SECRET_PATTERNS: RegExp[] = [
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, // JWT
  /\bsk-[A-Za-z0-9_-]{12,}/, // API key
];
export const KNOWN_SECRETS = (process.env.GOLDBERRY_KNOWN_SECRETS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s.length >= 8);

// --- experiments -----------------------------------------------------------------
/** Variant pinned for this run, e.g. "new-nav:B" (set by `--experiments`). */
export function activeVariant(): string | null {
  const v = process.env.GOLDBERRY_VARIANT?.trim();
  return v ? v : null;
}

/** Variant query string for page URLs: "" for the control, otherwise "?gbxp=<flag>:<variant>". */
export function variantQuery(flag?: string, variant?: string): string {
  const v = variant && flag ? `${flag}:${variant}` : activeVariant();
  return v ? `?gbxp=${encodeURIComponent(v)}` : "";
}

/** Headers for API requests under a variant (the manifest `header` of the experiment). */
export function variantHeaders(flag?: string, variant?: string): Record<string, string> {
  const v = variant && flag ? `${flag}:${variant}` : activeVariant();
  return v ? { "X-Experiment": v } : {};
}

// --- manifest --------------------------------------------------------------------
// Pages, roles, endpoints and experiments come from gold/manifest.json (no YAML in
// the scripts). Adapt the field names here if you rename them in the manifest.
import manifestJson from "../manifest.json";

interface ManifestRole {
  id: string;
  storageState: string;
}

interface ManifestPage {
  id: string;
  path: string;
  roles?: string[];
  frozen?: boolean;
  dismiss?: string[];
  states?: { id: string; query?: string }[];
}

interface ManifestEndpoint {
  id: string;
  method: string;
  path: string;
  roles?: string[];
  headers?: Record<string, string>;
}

interface Manifest {
  roles: ManifestRole[];
  pages: ManifestPage[];
  endpoints: ManifestEndpoint[];
}

const manifest = manifestJson as unknown as Manifest; // cast: the manifest is validated by gold/scripts/check.mjs

export interface Role {
  id: string;
  storageState: string;
}

export interface PageEntry {
  id: string;
  path: string;
  roles: string[]; // [] = every role
  frozen: boolean;
  dismiss: string[];
  states: { id: string; query?: string }[];
}

export interface EndpointEntry {
  id: string;
  method: string;
  path: string;
  roles: string[];
  headers: Record<string, string>;
}

export const ROLES: Role[] = manifest.roles;

/** Resolves a manifest role to an absolute storageState path; throws when the file is absent. */
export function role(id: string): Role & { storageState: string } {
  const found = ROLES.find((r) => r.id === id);
  if (!found) throw new Error(`Role "${id}" is not declared in gold/manifest.json`);
  const file = path.resolve(found.storageState);
  if (!existsSync(file)) {
    throw new Error(
      `storageState missing for role "${id}": ${file}. Capture the signed-in state first (see gold/README.md, Prerequisites).`,
    );
  }
  return { ...found, storageState: file };
}

export const PAGES: PageEntry[] = manifest.pages.map((p) => ({
  id: p.id,
  path: p.path,
  roles: p.roles ?? [],
  frozen: p.frozen ?? false,
  dismiss: p.dismiss ?? [],
  states: p.states ?? [],
}));

export const ENDPOINTS: EndpointEntry[] = manifest.endpoints.map((e) => ({
  id: e.id,
  method: e.method,
  path: e.path,
  roles: e.roles ?? [],
  headers: e.headers ?? {},
}));

/** Pages that can be opened without substituting a path parameter. */
export const STATIC_PAGES = PAGES.filter((p) => !p.path.includes("{"));

/** Throws when a non-GET endpoint sneaks into the manifest (P7). */
for (const e of ENDPOINTS) {
  if (e.method !== "GET") throw new Error(`Endpoint ${e.id} is ${e.method}: goldberry only calls GET`);
}

/** Clicks the manifest `dismiss` selectors, each waited on before the click. */
export async function dismiss(page: Page, entry: PageEntry): Promise<void> {
  for (const selector of entry.dismiss) {
    const target = page.locator(selector).first();
    await target.waitFor({ state: "visible", timeout: 2000 });
    await target.click();
  }
}
