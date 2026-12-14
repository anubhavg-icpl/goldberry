<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->
<!-- Skeleton the triage step fills from gold/runs/<id>/report.json. One comment per run.
     First line: ONE mark + the Karat number. No praise bullets. -->

## [🟢|🟡|🔴] [KARAT]K

**Verdict:** [PASS|FIX|PARKED|ENV-ERROR] - [one sentence: what the human needs to decide or do]
**Run:** `gold/runs/[run-id]` - base `[base-ref]` - level `[quick|standard|full]` - variant `[control|flag:variant]`

### Regressions

| Finding | Severity | Page / endpoint | Evidence | Attempt |
| --- | --- | --- | --- | --- |
| [diff.page.changed] | [error|warn] | [alerts] | [gold/runs/<id>/pages/...] | [1/2] |

### Slop

| File | Rule | Line | Suggestion |
| --- | --- | --- | --- |
| [src/Alerts.tsx] | [raw-color] | [42] | [use --accent] |

### Needs review

| Region | Why it needs a human | Crop |
| --- | --- | --- |
| [alerts table header] | [new badge, not in DESIGN.md] | [gold/runs/<id>/crops/...] |

### Coverage

| Area | Examples | Automated | Manual | Unautomated |
| --- | --- | --- | --- | --- |
| Acceptance (AX) | [27] | [22] | [5] | [0] |
| Standard rules | [35] | [30] | [5] | [0] |
| Components with unit tests | [9/9] | [9] | - | [0] |

### Experiments and performance

| Check | Control | Variant | Result |
| --- | --- | --- | --- |
| Experiment parity | [PASS] | [new-nav:B PASS, alert-layout:C FAIL] | [exp.parity-failed: ...] |
| Performance | [lcp 1.9 s, cls 0.03] | [lcp 2.9 s, cls 0.12] | [perf.lcp-budget, perf.cls-budget (warn)] |

### Skipped checks
- [eye: no vision provider configured]

### Parked (human required)
- [finding-id: 2 failed fix attempts, last error ...]

### Not verified
- [AX-014 dark theme contrast (manual)]
- [eye never deducts; it only adds items to Needs review]

### Asks (at most 7)
1. [ ] [Human: decide ...]
2. [ ] [Agent: fix ... in app code only]
