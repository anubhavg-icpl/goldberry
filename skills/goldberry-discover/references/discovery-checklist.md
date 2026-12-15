# Discovery checklist

Work top to bottom. For every item: look in the listed places in order, stop at the first that answers, and record the fact with a `file:line` citation in `gold/DISCOVERY.md`. If no place answers, write `unknown:` and name who can answer. Never guess.

Search tool-agnostically: "search the repo" means whatever file search your harness offers. Never print the contents of `.env*` files; list their variable names only (for example the key before `=`).

---

## 1. Framework, build tool, package manager

Places, in order:
1. `package.json`: `dependencies`, `devDependencies`, `scripts` (install, build, start, test), `packageManager`, `engines`.
2. Lockfile: `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`, `bun.lockb`.
3. Config presence: `next.config.*` (Next), `vite.config.*` (Vite), `remix.config.*` or `app/root.tsx` (Remix), `svelte.config.*` (Svelte/SvelteKit), `vue.config.*` or `nuxt.config.*` (Vue/Nuxt), `angular.json` (Angular), `craco.config.*`/`react-scripts` in dependencies (CRA), `astro.config.*` (Astro), `gatsby-config.*` (Gatsby), `webpack.config.*`, `tsconfig.json` (compiler options, path aliases).
4. Monorepo: `workspaces` in the root `package.json`, `pnpm-workspace.yaml`, Turborepo `turbo.json`, Nx `nx.json`, Lerna `lerna.json`, `composer.json`, `Cargo.toml` workspace members.
5. Backend alongside the frontend: `requirements.txt`, `pyproject.toml`, `go.mod`, `Gemfile`, `composer.json`, `pom.xml`, `build.gradle`.

Record: framework + version, bundler, TypeScript or not, package manager, install command, start command (dev), build command, output directory.
Record `surfaces`: every surface the product has and which one is primary, for example `surfaces: web UI (primary), CLI, API, mobile web`. goldberry judges the web UI only; each other surface is handed to the project's own tooling (its CLI tests, API contract tests, native test runner) and named as such under "Not verified".

## 2. Router and route list

Places, in order:
1. File-based routers: list every file under `app/` (Next App Router: `page.tsx`, `route.ts`, layouts), `pages/` (Next/Pages, Remix, SvelteKit `src/routes/`, Astro `src/pages/`), `src/routes/`, `app/routes/`.
2. Router config arrays: search for `createBrowserRouter`, `<Route path=`, `routes: [`, `createRouter`, `RouterConfig`, `defineRoutes`, `RouterModule.forRoot`, `createRouter(` in Vue, `pages/api`.
3. Sitemap and robots: `sitemap.xml`, `sitemap.ts`, `app/sitemap.ts`, `public/sitemap.xml`.
4. SPA fallback: `public/index.html`, `404.html`, `_redirects`, `vercel.json` rewrites, `netlify.toml`.
5. If a dev server can be started: open it with agent-browser (`agent-browser open <url>`, `agent-browser snapshot -i`, `agent-browser click @e1`, `agent-browser get url`) and follow in-app links. Only for confirming that a cited route renders; see `agent-browser.md`. Never Playwright MCP, Selenium or Puppeteer.

Record for each route: `path`, `file:line`, whether it is public or behind auth, and whether it has a state worth testing (`?tab=`, `?fixture=`, `?page=`). Dynamic segments (`[id]`, `:id`) are recorded with a concrete id only if seed data or a fixture file provides one; otherwise as `unknown: concrete id for <route>`.

When the app has more routes than one pass can cite, order them by churn and map the top first: `git log --format= --name-only <since> -- <route dir> | sort | uniq -c | sort -rn` (most-changed first). The routes not reached are `unknown: <n> routes not mapped (beyond the churn cutoff at <count> commits since <since>)`, with the count.

## 3. Component inventory and design system

Places, in order:
1. Directories named `components/`, `ui/`, `shared/components`, `packages/ui`, `src/lib/components`, `design-system/`.
2. `package.json` dependencies for a library: `@radix-ui/*`, `@base-ui-components/react`, `@ark-ui/react`, `react-aria`, `@headlessui/react`, `@mui/material`, `@angular/material`, `@mantine/core`, `@chakra-ui/react`, `antd`, `@mantine/*`, `@geist/*`, `@carbon/react`, `@shopify/polaris`, `@fluentui/*`, `components.json` (shadcn/ui config; the copied components are then under its `aliases.ui`).
3. `components.json` aliases, `tailwind.config.*` (theme extensions), CSS/SCSS/Less files with tokens (search `--color`, `:root`, `$primary`, `@primary`), Design Token JSON (`tokens.json`, `*.tokens.json`), Style Dictionary config.
4. Storybook: `.storybook/main.js` (the `stories` glob), `*.stories.tsx`.

Record: library, where components live, a list of components with one file each, the token file path and the names of the colour, type, spacing and radius tokens.

## 4. API surface

Places, in order:
1. OpenAPI files: `openapi.yaml`, `openapi.json`, `swagger.*`, `api/openapi.*`, `docs/api/*`, a `swagger` script in `package.json`.
2. Search for `baseURL`, `BASE_URL`, `NEXT_PUBLIC_API`, `VITE_API_URL`, `API_BASE`, `fetch(`, `axios.create`, `graphql` endpoint, `/api/v1`.
3. Framework API directories: `app/api/`, `pages/api/`, `server/routes/`, `routes/`.
4. Generated clients: `openapi-generator`, `orval`, `graphql-codegen` config and the generated directory.

Record: spec path, REST or GraphQL, base path, and a list of endpoints the UI calls with method, path and `file:line`. Non-GET endpoints are listed, never called.

## 5. Auth model and storageState

Places, in order:
1. Dependencies: `next-auth`, `@auth/*`, `passport`, `lucia`, `better-auth`, `@clerk/*`, `@supabase/auth-helpers`, `auth0`, `@okta/*`, `msal`, `keycloak-js`, `jose`, `jsonwebtoken`, `iron-session`.
2. Files named `auth.*`, `middleware.*`, `session.*`, `login.*`, `signin.*`; search for `httpOnly`, `Set-Cookie`, `authorization`, `Bearer`, `localStorage.setItem`, `credentials: "include"`.
3. Env var names in `.env.example`, `.env.sample`, `README`: `AUTH_SECRET`, `NEXTAUTH_SECRET`, `JWT_SECRET`, `SSO_ISSUER`, `SAML_*`, `OIDC_*`. Names only.
4. Existing Playwright/Cypress setup: `globalSetup`, `storageState`, a `login` helper. For SSO, the signed-in state is saved with agent-browser from a `--cdp`-attached Chrome: `agent-browser state save gold/auth/<role>.json`.

Decide: cookie/session (a `storageState` file captures it), JWT in localStorage (capturable if it is in `localStorage`, not if in `httpOnly` cookies with refresh rotation), SSO/SAML (cannot be captured automatically; ask for a test identity and a login flow script, or a session cookie exported by a human into `gold/auth/`).

Record: model, the env var names involved, and the plan for a login script under `gold/auth/` for each role.

## 6. Roles and tenants

Places, in order:
1. Search for `role`, `roles`, `permission`, `can(`, `isAdmin`, `requireRole`, `hasPermission`, `Ability`, `CASL`.
2. Search for `tenant`, `tenantId`, `organizationId`, `orgId`, `workspaceId`, `accountId`, `X-Tenant`, `subdomain`.
3. Route guards and middleware: `redirect("/login")`, `403`, `Forbidden`, `notAuthorized`.
4. Seed and fixture files: names of roles and tenant ids that exist in test data.

Record: role ids (from the enum or guard), which pages each role can reach (from the guard code), the tenant marker field, and the concrete tenant and user fixtures available in the seed data (ids, never passwords).

## 7. Environments

Places, in order:
1. README "Getting started".
2. `package.json` scripts, `Procfile`, `Makefile`, `docker-compose.yml` (ports), `Dockerfile` (EXPOSE, start command).
3. `.env.example` (names such as `PORT`, `NEXT_PUBLIC_SITE_URL`, `STAGING_URL`).
4. Deploy config: `vercel.json`, `netlify.toml`, `render.yaml`, `fly.toml`, `k8s/`, `helm/`, `.gitlab-ci.yml` environment blocks, GitHub Environments.
5. The host's ports in use if a dev server is already running.

Record: install command, start command, default port, dev URL, staging URL if written in a config (never production as a test target), build command.

Record `isolation`: whether a second instance of the app can run side by side with the one a person is using, and through what: `isolation: second instance possible via port (PORT)`, `via data dir (DATA_DIR)`, `via browser profile (agent-browser --session <name> --profile <dir>)`, or `unknown: no disposable port, data dir or profile found (ask: <who runs the app>)`. Two drives of one instance are never assumed to be isolated.

## 8. Existing tests

Places: `playwright.config.*`, `cypress.config.*` and `cypress/`, `vitest.config.*`, `jest.config.*`, `*.spec.ts`, `*.test.ts`, `e2e/`, `tests/`, `__tests__/`, test scripts in `package.json`.

Record: runners in use, config paths, base URL setting, where tests live, how auth is handled, and whether an axe or lighthouse plugin is already present.

## 9. CI

Places: `.gitlab-ci.yml`, `.github/workflows/*.yml`, `.circleci/config.yml`, `Jenkinsfile`, `.buildkite/`, `azure-pipelines.yml`, `.travis.yml`, `bitbucket-pipelines.yml`.

Record: CI system, the job that runs tests, the Node version, how env vars are injected (names only), and where a `node gold/scripts/check.mjs` step would go.

## 10. Tokens and theme

Places: `tailwind.config.*`, `styles/`, `src/styles`, `tokens/`, `theme/`, `*.css` with `:root`, CSS-in-JS theme objects (`theme.ts`, `createTheme`), Style Dictionary, `prefers-color-scheme` / `data-theme` / `.dark` selectors.

Record: token file paths, colour role names, type scale, spacing scale, radius, elevation, whether dark mode exists and how it is toggled.

## 11. i18n

Places: dependencies (`i18next`, `react-intl`, `next-intl`, `vue-i18n`, `@lingui`, `formatjs`, `ngx-translate`), locale directories (`locales/`, `messages/`, `i18n/`, `public/locales`), `defaultLocale`, `locales` config, `dir="rtl"`, `RTL` search.

Record: library, locale list, default locale, where strings live, RTL support.

## 12. Seed and fixture data

Places: `seed.*`, `fixtures/`, `__fixtures__`, `prisma/seed.ts`, `migrations/`, `mocks/`, MSW handlers (`handlers.ts`), factory libraries (`@faker`, `factory-bot`, `fishery`), Storybook args.

Record: how to reset data, which fixtures exist (an empty tenant, a large list, a forbidden role, an expired session), and any fixture query parameters (`?fixture=empty`).

---

## DISCOVERY.md format

```markdown
# Discovery: <repo>

## 1. Framework and commands
- framework: Next.js 14 (package.json:12)
- install: `pnpm install` (package.json:7)
- start: `pnpm dev`, port 3000 (package.json:9)
unknown: production build command not documented

## 2. Routes
| id | path | file | auth |
| dashboard | /dashboard | app/dashboard/page.tsx:1 | session |

## 3. Components and design system
...
## 13. Agent compatibility            (only when the optional scan was run)
- score 81/100: startup compatible; validation loop missing; docs reliable

## 14. Open questions
- unknown: ...

## Learned Workspace Facts           (at most 12 bullets; durable, net-new, no secrets)
- The dev server needs port 5173 free; the seeds must be run before any role can sign in.
- isolation: second instance possible via port (package.json:9)      (section 7)
- surfaces: web UI (primary), REST API                                 (section 1)
- not verified on the real target: staging SSO was replaced by a seeded local admin login   (written by goldberry-standard, outside the 12)
```
