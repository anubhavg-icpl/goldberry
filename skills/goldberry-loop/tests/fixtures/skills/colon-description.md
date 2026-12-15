---
name: colon-description
description: Fixture for the skill pack's structure check, not a skill to install. Negative case (a colon, then a space): a YAML parser reads a new key here and the installer skips the skill without a warning.
license: MIT
---

# colon-description

Negative fixture of `tests/skills.mjs`: the description must fail the structure check, and nothing else may. Stored as `colon-description.md`; the test lays it out as `colon-description/SKILL.md`.
