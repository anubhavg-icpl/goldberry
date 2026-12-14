# Vendored DESIGN.md collection

`references/design-md/<site>/DESIGN.md`: ten DESIGN.md files vendored from [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md).

- **Source commit:** `f263c872e7ca1d41581cfee762df0017ce9018cc` (2026-12-11), MIT, see [LICENSE](LICENSE). Third-party analysis by VoltAgent, not affiliated with the brands.
- **Do not edit the vendored files.** To update, re-copy from a newer commit and change the sha above.
- **What they are:** analysis of each product's **marketing site** (hero, pricing, docs chrome), not its application UI. They are references for visual language: type scales, colour, elevation, button states, Do's and Don'ts.
- **Our own standard** is [skills/goldberry-standard/references/design-gold-standard.md](../../skills/goldberry-standard/references/design-gold-standard.md): rules in our own words, with counts from this corpus.

## Why these ten

The corpus has 134 files. About 50 carry a restrictive "getdesign.md License" that forbids republishing in a public repository (for example github, gitlab, storybook, retool, prisma, anthropic). We **never copy from those**; we only vendored files whose front matter is permissive. Among the rest, these are the deepest developer-tool and SaaS files:

| Site | Lines | Why |
|---|---|---|
| `linear.app` | 548 | Dark `surface-1..4` ladder, hairlines, hover/pressed/focused variants, known gaps listed honestly |
| `sentry` | 551 | Elevation table, two canvas worlds, button-pressed/disabled, input focus |
| `vercel` | 736 | Elevation levels with real shadow values, inset ring, input sizes, nav CTA specs |
| `stripe` | 487 | Tabular numerals, dashboard mockups, pill CTA + pressed, concise Do/Don'ts |
| `posthog` | 690 | Tabs and pills selected states, badge family, callout banners, code-block tokens |
| `ibm` | 550 | Carbon: danger buttons, text-input error, tab-selected underline, 48px targets |
| `notion` | 821 | 67 components, 8 state variants, two-tier radius, pastel card tints |
| `mongodb` | 767 | 62 components, docs/product mix, category accents scoped to tags |
| `raycast` | 669 | Dark-only surface ladder, command palette, keycap glyphs |
| `supabase` | 462 | Smallest complete dev-platform file; 6px controls, dark-on-green CTA |

## How to use

```bash
npx goldberry init --design-ref linear.app
```

copies `references/design-md/linear.app/DESIGN.md` to `gold/DESIGN.ref.md`, where the `goldberry-standard` skill reads it as a reference when it proposes the design rules. Only one reference is active at a time. See [docs/design-md.md](../../docs/design-md.md).
