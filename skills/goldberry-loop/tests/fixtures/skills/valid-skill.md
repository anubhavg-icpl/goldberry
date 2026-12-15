---
name: valid-skill
description: Fixture for the skill pack's structure check, not a skill to install. Use when asked to "lint the skills" or "check SKILL.md" and before proposing a new skill; this description is a single-line plain scalar (no colon-space, no angle brackets).
license: MIT
---

# valid-skill

Positive fixture of `tests/skills.mjs`: everything an installed skill needs, plus one reference one level deep, `references/notes.md`, which this file names so it is no orphan. Stored as `valid-skill.md` (never a SKILL.md, which an installer would ship as a skill); the test lays it out as `valid-skill/SKILL.md`.
