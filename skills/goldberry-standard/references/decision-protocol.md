# Decision protocol (draining `needs-decision`)

Procedure of `../SKILL.md`, run between `check --only trace` and the approval gate. Adopted from the grilling protocol of `mattpocock/skills` (MIT), restated in goldberry's words. Goal: the approval meeting becomes a yes/no list instead of an open discussion.

## 1. Fact or decision

For each open `needs-decision` item ask: is this a fact or a decision?

- A **fact** is the agent's job: look it up (code, `gold/DISCOVERY.md`, the spec), cite `file:line`, close the item. Never ask a human for something you could read.
- A **decision** is the user's: two acceptable answers and a trade-off between them. It stays a question.

A needs-decision that turns out to be a fact was an unfinished lookup, not an ambiguity: say so when you close it.

## 2. Order the decisions as a tree

Write each item on its own line and mark what it needs settled first. An item that depends on an open item waits for a later round; it is never asked next to the item it depends on. The **frontier** is every item whose prerequisites are settled.

## 3. Ask in rounds

One round = the whole frontier at once. Number every question across rounds and write it in this shape:

```
Q3. <title>: <question, with the choices>
Recommended: <answer from references/design-gold-standard.md, or the project's own convention at file:line>
Decider: <the requester, or a role that is not in the room>
Why it matters: <one line>
```

- Word each question so that "yes" accepts the recommendation; the human's cheapest correct answer is a yes.
- One idea per question. Most important first.
- Stop for the answers, recompute the frontier, ask the next round.

## 4. Name the decider per item

- The **requester** answers in the round.
- A **role not in the room** (legal, security, brand) gets the same question as a block to be forwarded, with the decider named on it, and is not waited for: `- needs-decision: <question> (ask: <role>; recommended: <answer>; why it matters: <one line>)`.

## 5. When to stop

Stop when the frontier is empty, or when every remaining item names an absent decider. Until then nothing that depends on an open item is written as a settled rule; it keeps its `needs-decision:` line and blocks generation (P5). Do not restate what the human already answered.

## 6. Record only hard-to-reverse decisions

A settled decision gets one line in STANDARD.md `## Decisions` (format in `standard-format.md`) only when all three hold: hard to reverse, surprising without context, the result of a real trade-off. The line names the alternative that was rejected. Everything else is just the rule.

## Worked round

```
Q1. Reduced motion: do we keep the template's zero-duration rule or replace it with gentler motion?
Recommended: keep the template's zero-duration rule (gold/DESIGN.md, Motion & Micro-interaction); a gentler variant is a product decision recorded under ## Decisions. Decider: you. Why it matters: the DESIGN.md template zeroes all durations today.
Q2. Focus ring in dark theme: `ring-focus` (2 px, src/theme.ts:88) or the brand's 3 px outline?
Recommended: `ring-focus`. Decider: you. Why it matters: AX-021 asserts a visible ring, not a width.
Not asked yet: Q3 (toast position) depends on Q1.
Forwarded: Q4 data-retention copy (ask: legal; recommended: 90 days, as the policy PDF states; why it matters: shown on the export dialog)
```
