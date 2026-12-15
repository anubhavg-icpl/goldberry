# The pipeline

End to end, from an empty repo to one merge-request comment. Each step is a skill the agent runs; every verdict comes from a script under `gold/scripts/`.

```mermaid
flowchart LR
  D[discover] --> S[standard\nhuman approval gate]
  S --> G[generate]
  G --> C[check]
  C --> F[diff]
  F --> E[eye]
  E --> R[report]
  R --> T[triage\none MR comment, Karat score]
  S -. needs-decision .-> H([Human])
  C -. exit 3 parked .-> H
```

## Steps

| Step | Skill | Script | Who decides |
|---|---|---|---|
| 1. Discover | `goldberry-discover` | `node gold/scripts/check.mjs --only trace` to validate the manifest | Agent writes `gold/manifest.json`; every page and endpoint cites a `file:line`. |
| 2. Standard | `goldberry-standard` | `node gold/scripts/doctor.mjs`, then one `node gold/scripts/frame.mjs --level quick --base <ref>` to prove the scaffold (its setup step copies `gold/` and `gold/scripts/` in) | **Human.** The agent proposes `STANDARD.md` and `ACCEPTANCE.md`, drains needs-decision in numbered rounds (decision protocol), and a human approves them once (P2). Ambiguous rules are marked needs-decision and block step 3 (P5). |
| 3. Generate | `goldberry-generate` | `node gold/scripts/check.mjs --only trace` | Scripts. Examples become tests under `gold/tests/`; an example without a test is `trace.acceptance-unautomated`. |
| 4. Check | `goldberry-check` | `node gold/scripts/check.mjs` | Scripts. Exit 0/1/2/3. With `app.startCommand` set, always starts the app itself (a busy port is exit 2); with it null, tests the app answering at `settings.app.baseUrl`. |
| 5. Diff | `goldberry-diff` | `node gold/scripts/diff.mjs` | Scripts. Baseline vs candidate, pages and API. |
| 6. Eye | `goldberry-eye` | `node gold/scripts/eye.mjs` | Review only. Never deducts. |
| 7. Report | part of every skill | `node gold/scripts/report.mjs` | Scripts. Karat score and Coverage table. |
| 8. Triage | `goldberry-triage` | none | Agent writes **one** MR comment from `triage-input.md`. |

With `app.startCommand` set, `check.mjs` always starts the candidate app itself (`app.startCommand` on `ports.candidate`) and stops it afterwards, so no server has to be running for the frame; a server already on that port is an environment error (exit 2) that names the process, not a server goldberry tests. With `app.startCommand` null, the server answering at `settings.app.baseUrl` is tested as it runs.

`goldberry-heal` is used whenever a finding needs a fix, `goldberry-slop` when the slop gate fires, and `goldberry-loop` to run steps 4 to 7 as one frame: `node gold/scripts/frame.mjs` ([loop.md](loop.md)).

## Human gates

| Gate | When | What the human does |
|---|---|---|
| Approve the standard | Once, after discover/standard | Review `STANDARD.md` and `ACCEPTANCE.md`; approve or send back. |
| needs-decision | Any time a rule is ambiguous | Answer the question; generation unblocks. |
| Parked (exit 3) | After 2 failed fix attempts for a finding | Decide: accept, change the standard, or `node gold/scripts/frame.mjs --reset`. |
| Gold file change | Any change to `gold/` | Apply it personally. A change mixing app code and gold files fails `guard.gold-and-app-mixed` (P3). |
| Merge | After triage | Read the one comment; merge only at the Karat score the team requires. |

## Try it on the example

`examples/northwind/` is a static four-page console app with `gold/` set up from the templates, a dependency-free `server.js` and a `regression.patch` of five seeded regressions.

```bash
cd examples/northwind && git init -b main && git add -A && git commit -m baseline
node gold/scripts/frame.mjs --base HEAD                                  # PASS, 24K
git apply regression.patch && node gold/scripts/frame.mjs --base HEAD    # FIX, five findings
git apply -R regression.patch && node gold/scripts/frame.mjs --reset     # PASS
```

`--experiments nav` shows the variant delta; `--eye` needs a vision provider. Details: `examples/northwind/README.md`.

## CI wiring

`goldberry-standard` copies `skills/goldberry-standard/templates/ci/github-actions.yml` or `skills/goldberry-standard/templates/ci/gitlab-ci.yml`. To wire goldberry into an existing pipeline by hand:

1. Prerequisites: Node >= 20 and `npm install -g agent-browser && agent-browser install --with-deps`. No `npm install` for goldberry.
2. On every pull request: `node gold/scripts/frame.mjs --base "$BASE_SHA" --eye` and let the step fail on exit 1 or 3. Upload `gold/runs` as an artifact.
3. Post the comment: `node gold/scripts/report.mjs --format md` writes `report.md`; the triage skill or a small step posts it using `skills/goldberry-standard/templates/triage-comment.md`.
4. Nightly, on the default branch: `node gold/scripts/frame.mjs --level full --experiments all --eye --out reports/nightly`. It never fixes and files one issue per non-PASS run.

The Karat score and deductions are in the [README](../README.md#the-karat-score); the exit-code playbook is in [reliability.md](reliability.md).
