# DESIGN.md references

## What was distilled

goldberry's design gold standard ([skills/goldberry-standard/references/design-gold-standard.md](../skills/goldberry-standard/references/design-gold-standard.md)) was distilled from [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md), a corpus of 134 `DESIGN.md` files that each capture a site's visual language in a form an agent can read. The rules are in our own words; each states how many corpus files follow it, so a human can see what is a convention and what is one site's taste.

## From where

- Source commit `f263c872e7ca1d41581cfee762df0017ce9018cc` (2026-12-11), MIT.
- Name note: `goldberry` is free on npm; 33 GitHub repositories contain the name, none a UI gold-standard tool. The closest existing work is DigitalSmile/goldberry, a Java UI toolkit, which is unrelated.
- The corpus is **marketing-site analysis**: heroes, pricing pages, docs chrome. It informs visual language (type, colour, elevation, button states, Do's and Don'ts), not application behaviour. Our standard adds the product-side rules the corpus lacks: empty, loading and error states, tables, forms, accessibility.
- **Licence split.** About 84 files are permissive; about 50 carry the "getdesign.md License", which forbids republishing in a public repository. Those were read for patterns only. **We never copy from a restricted file** and we vendor only the permissive set.

## What we vendor

Ten files under [`references/design-md/`](../references/design-md/README.md): `linear.app`, `sentry`, `vercel`, `stripe`, `posthog`, `ibm`, `notion`, `mongodb`, `raycast`, `supabase`. Each was checked to carry no `getdesign.md License` line before copying. They are unedited; do not change them.

## How to use a reference

When the `goldberry-standard` skill proposes design rules, ask it for a reference and it copies one file:

```bash
cp references/design-md/linear.app/DESIGN.md gold/DESIGN.ref.md
```

- Use the path where the goldberry skills are installed in place of `references/design-md/`.
- `gold/DESIGN.ref.md` is a gold file: the `goldberry-standard` skill reads it when it proposes design rules for `STANDARD.md`; a human approves the result.
- Only one reference is active at a time; copy another to switch.
- Without a reference, the standard is proposed from the corpus counts alone.

A reference steers the proposal; it never decides a verdict. A rule only judges a run once it is in `STANDARD.md` and a human approved it.
