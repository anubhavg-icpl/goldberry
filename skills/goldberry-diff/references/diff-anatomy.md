# Anatomy of `diff.json` and the run directory

Run dir: `gold/runs/<runId>/`. After `diff.mjs` it holds `diff.json`, `capture.json`, `pages/`, `api/`, `crops/`, `baseline/`.

## Top level

```
{
  "runId": "…", "base": "main",
  "candidate": { "url": "http://localhost:4100" },
  "baseline": { "url": "http://localhost:4000", "sha": "<commit>" },   // or { "dir": "gold/baselines/x", "savedTo": "…" }; remote mode: { "remote": true, "dir": "…" | null, "savedTo"? }
  "pages": [ Page ], "endpoints": [ Endpoint ], "perf": [ Perf ], "experiments": [ Experiment ],
  "noiseMask": false, "findings": [ Finding ], "summary": [ "…" ], "parked": [ Finding ], "checks": [ … ],
  "exitCode": 1
}
```

### Page

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Page id; experiment variants carry `@<flag>-<variant>` |
| `role`, `viewport`, `theme`, `state` | string / `{ width, height }` | Capture combination (`state` is a manifest page state such as `loading`) |
| `status` | `unchanged \| changed \| broken \| dimension-change \| error` | Overall status |
| `pixelRatio` | number | Fraction of pixels that differ |
| `dimensions` | `{ baseline, candidate }` | Captured width/height/scroll height of both |
| `overflow` | boolean | Horizontal overflow present (`scrollWidth > clientWidth + 1`) |
| `frozen` | boolean | Human-approved page; any pixel change fails |
| `regions` | Region[] | Changed areas, clustered from the pixel mask |
| `noiseRegions` | Region[] | Regions excluded by `--noise-mask` |
| `status` `login-redirect` | — | The capture ended on the login page: no screenshot, not compared; listed in top-level `envErrors` (`{ page, visitor, kind, side, url, finalUrl, message, contexts }`, kinds `login-redirect` and `no-auth-state`) |
| `maskRegions` | Region[] | Regions excluded by the manifest page `mask` (measured in the baseline and the candidate; each has `selector`, null for a fixed region) |
| `aria` | `{ added: string[], removed: string[], nameLosses: { selector, name }[] }` | Accessibility tree diff |
| `worst` | `Worst case` | Only with `settings.diff.worstCase`: the page judged after long text and 12-row lists were injected (light theme); absent otherwise |

### Region

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Region id, also the crop file name |
| `x`, `y`, `width`, `height`, `area` | number | Box in CSS pixels and its area |
| `crops` | `{ baseline, candidate, annotated }` | Paths under the run dir (experiment deltas: `{ control, variant }`) |
| `elementsFile`, `elementIndexes` | string, number[] | Candidate elements JSON and the indexes intersecting the region |
| `baselineElementsFile`, `baselineElementIndexes` | string, number[] | Same for the baseline |

### Worst case

`{ injectedTexts, clonedRows, overflowPx, widest, clipped }`. `injectedTexts` text nodes were lengthened and `clonedRows` rows or list items cloned in place. `overflowPx` is how far the injected document scrolls sideways (`scrollWidth - clientWidth`, 0 when it fits); `worst-overflow` is a finding when it is above 1. `widest` is `{ selector, tag, text, rect: { x, y, width, height }, right, past }`, the element that makes the page scroll: the one whose box or text reaches furthest past the viewport among those no ancestor clips or scrolls on the x axis (`right` and `past` in px), or null. `clipped` lists up to 10 `{ selector, tag, text, overflowX, overflowY, scrollWidth, clientWidth, scrollHeight, clientHeight, clippedPx }`: elements whose box cuts their text off and unreachable (`overflow: hidden` or `clip` on that axis), worst first; a scroll region (`auto`, `scroll`) is never listed. Each entry of `clipped` is one `diff.page.worst-clipped` finding. The injected page is `pages/<page>[@suffix]/<combo>.worst.png`; the numbers describe the candidate only and are never compared with the baseline.

### Endpoint

`{ id, role, method, status: { baseline, candidate }, changes: [{ kind, path }], skipped? }`. `kind` is `added | removed | type-changed | value-changed`; `skipped: true` marks a non-GET request to a host outside `safeHosts`.

### Perf (control only, lab estimates)

`{ page, role, viewport, theme, state, baseline: { ttfb, fcp, lcp, cls }, candidate: { ttfb, fcp, lcp, cls } }`.

### Experiment

`{ flag, variant, pages: Page[], endpoints: Endpoint[], deltas: Delta[], findings: Finding[] }` with `Delta = { page, role, viewport, theme, state, status, pixelRatio, regions: [{ …region fields, crops: { control, variant }, elementsFile }] }`.

### Findings

`{ id, source: "diff", rule, severity, page?, endpoint?, message, snippet?, isNew, fingerprint, attempts, status: open|parked, fix? }`.

| Rule | Severity | Status of the item |
|---|---|---|
| `diff.page.broken` | error | fix |
| `diff.page.frozen-changed` | error | fix, or human approval via gold-only MR |
| `diff.page.changed` | info | review |
| `diff.page.dimension-change` | warn | review / fix |
| `diff.page.horizontal-overflow` | error when new, warn when pre-existing | fix |
| `diff.page.worst-overflow` | warn | review; only with `settings.diff.worstCase`; never deducts Karat |
| `diff.page.worst-clipped` | warn | review; only with `settings.diff.worstCase`; never deducts Karat |
| `diff.aria.name-loss` | error | fix |
| `diff.aria.structure-changed` | info | review |
| `diff.api.field-removed` / `type-changed` / `status-5xx` / `error-introduced` / `unreachable` | error | regression (or needs-decision) |
| `diff.api.field-added` / `value-changed` / `status-changed` | info | review |
| `diff.api.write-skipped` | info | not verified |
| `diff.no-baseline` | error | no baseline capture: provide `--base` or `--baseline` |
| `exp.delta` | info | review (experiment variant vs control) |
| `perf.lcp-budget`, `perf.cls-budget`, `perf.ttfb-budget`, `perf.fcp-budget` | warn | review; never deducts Karat |
| `perf.<metric>-regressed` | warn | review; never deducts Karat; needs the ratio and more than 100 ms (0.05 for CLS) |

## Directory layout

```
diff.json  capture.json
pages/<page>[@flag-variant]/<viewport>-<theme>[-state][.role].png
                               …  .annotated.png   (changed regions boxed)
                               …  .aria.yml        (accessibility tree)
                               …  .elements.json   (visible elements: selector, role, name, bbox, flat fields such as scrollWidth, color, effectiveBackground)
                               …  .perf.json       (baseline vs candidate ttfb/fcp/lcp/cls, control only)
api/<endpoint>[@flag-variant][.role].json
crops/[exp/<flag>/<variant>/]<page>[@suffix]/<combo>/<region>-{baseline,candidate,annotated}.png
crops/exp/<flag>/<variant>/…/<region>-{control,variant}.png
baseline/{ capture.json, pages/, api/[, noise/] }      (the baseline capture, kept for --save-baseline and the noise mask)
```

`<combo>` is `<viewport>-<theme>[-state][.role]`, the same string as the page's capture files.

## Worked example

A change restyles the primary button and turns the "Save" button into an unnamed icon.

```json
{
  "pages": [
    { "id": "settings", "role": "admin", "viewport": { "width": 1280, "height": 720 }, "theme": "light", "state": "default",
      "status": "changed", "pixelRatio": 0.012, "overflow": false, "frozen": false,
      "regions": [ { "id": "r1", "x": 640, "y": 318, "width": 132, "height": 40, "area": 5280,
        "crops": { "baseline": "crops/settings/1280-light-admin/r1-baseline.png",
                   "candidate": "crops/settings/1280-light-admin/r1-candidate.png",
                   "annotated": "crops/settings/1280-light-admin/r1-annotated.png" },
        "elementsFile": "pages/settings/1280-light-admin.elements.json", "elementIndexes": [17] } ],
      "noiseRegions": [],
      "aria": { "added": ["button"], "removed": ["button \"Save\""],
                "nameLosses": [ { "selector": "#save-btn", "name": "Save" } ] } },
    { "id": "login", "status": "unchanged", "pixelRatio": 0, "frozen": true, "regions": [], "noiseRegions": [],
      "aria": { "added": [], "removed": [], "nameLosses": [] } }
  ],
  "endpoints": [
    { "id": "GET /api/settings", "role": "admin", "method": "GET", "status": { "baseline": 200, "candidate": 200 },
      "changes": [ { "kind": "value-changed", "path": "/updatedAt" } ] }
  ]
}
```

Reading it: `login` is frozen and unchanged — pass. `settings` changed in one region and lost the name "Save": a regression (`diff.aria.name-loss`), fix by restoring `aria-label="Save"`; open `crops/settings/1280-light-admin/r1-candidate.png` to review the new button style (`diff.page.changed`, review item). `/updatedAt` is a volatile field: propose `ignore.apiFields: ["/updatedAt"]` for a human, or use `--noise-mask`-style handling for pixels; do not add it yourself.
