## What changed

## Why

## Checklist

- [ ] Tests for every new rule: one positive and one negative
- [ ] Docs updated (README.md, docs/scripts.md and the matching skill)
- [ ] No LLM in the scripts (except the `eye` provider); nothing a model says changes an exit code
- [ ] Skills touched stay at or under 250 lines, long material in `references/`
- [ ] Third-party code has a licence and attribution
- [ ] `node skills/goldberry-loop/scripts/selftest.mjs` passes locally
- [ ] Exit codes kept: 0 pass, 1 veto, 2 environment, 3 parked
