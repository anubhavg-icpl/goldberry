# Slop rules

Severity is the scripts default. Override key: `slop.rules: { "<rule>": "off" | "warn" | "error" }` in the `settings` block of `gold/manifest.json` — a gold-file change that needs a human decision.

| Rule | Sev | Meaning | Regex intuition | Why it looks machine-made | Replacement |
|---|---|---|---|---|---|
| `slop.gradient-text` | error | Text filled with a gradient (`background-clip: text` + gradient background, or gradient text fill). | `background-clip:\s*text` with `linear-gradient`/`radial-gradient` nearby; `-webkit-text-fill-color: transparent` | The default "make the hero pop" move of every generated landing page. | Solid token colour from the type scale (`text-fg`, `text-fg-muted`). |
| `slop.default-gradient` | error | The stock purple/blue/pink gradient (`from-purple-* to-pink-*`, `#667eea`->`#764ba2`, `violet`->`fuchsia`). | known Tailwind pairs, known hex pairs, `to-r from-… via-…` on heroes/buttons | Identical on thousands of generated sites. | Flat surface token, or the brand gradient from the tokens file if one exists (gray zone). |
| `slop.glassmorphism` | error | `backdrop-filter: blur` + semi-transparent background + light border on a card/nav. | `backdrop-filter:\s*blur` with `rgba(255,255,255,0\.\d)` background | Copied from the same examples everywhere; usually hurts contrast. | Flat surface token with a 1px border token and the elevation token. |
| `slop.glow` | error | Coloured box-shadow or text-shadow blur around text or a box. | `box-shadow:\s*0 0 .*(rgba|#)` with non-zero blur; `text-shadow` with blur | The "neon" look. | Remove it; use `shadow-md` elevation token when depth is needed. |
| `slop.placeholder-name` | error | Product or feature names like "Acme", "Foo", "MyApp", "Landing", "Section", "Component", "Test User", "Untitled". | word list on strings in headings, titles, `alt`, nav labels | The agent never learned the real nouns. | Real nouns from the spec; if the spec has none -> needs-decision (P5). |
| `slop.lorem-ipsum` | error | Lorem ipsum / placeholder paragraphs. | `lorem ipsum`, `dolor sit amet`, `consectetur adipiscing`, repeated "placeholder text" | Filler that ships. | Real copy from the spec; needs-decision when copy is unspecified. |
| `slop.vague-error` | error | Error messages that say nothing actionable: "Something went wrong", "An error occurred", "Oops!". | string match on error strings and toast/alert texts | Generated handlers never describe the failure. | Say what failed and what to do: "Could not save the report: the title is required." |
| `slop.generic-heading` | error | Headings such as "Welcome", "Our Features", "Why Choose Us", "Get Started Today", "Unlock the power of …", "Supercharge your …", "Seamless …". | phrase list matched in `h1`-`h3` text | SEO-boilerplate produced from training data. | A heading that names the page content: "Your open invoices". |
| `slop.emoji-in-ui` | error (unless `allowEmoji`) | Emoji used as icons in JSX/HTML (🚀 ✨ 💡 in buttons, headings, nav). | Unicode emoji ranges in string literals of UI files | The quickest way to get an "icon" without importing one. | Icon component from the project set; human may set `allowEmoji` for consumer apps. |
| `slop.raw-color` | error (only with `slop.tokensFile`) | Hard-coded hex/rgb/hsl colours instead of tokens, in UI code. | `#[0-9a-f]{3,8}\b`, `rgb(a\()?`, `hsl(a\)?` in style/JSX values | Tokens exist but were bypassed. | The matching token from `slop.tokensFile`; propose a new token when none fits. |
| `slop.heading-skip` | error | `h1` -> `h3`, `h2` -> `h4` etc. | heading level sequence in JSX/HTML | Chosen for size, not structure. | The next level in order; style size via classes. |
| `slop.animated-layout` | warn | Animating `width`, `height`, `top`, `left`, `margin`, `padding` (layout properties) in transitions/keyframes. | `transition:.*\b(width|height|top|left|margin)`; keyframes on those props | Janky by construction. | `transform` / `opacity` only. |
| `a11y.img-alt` | error | `<img>` without `alt` (decorative images need `alt=""`). | `<img` without `alt=` | Generated markup omits it. | Meaningful `alt`, or `alt=""` plus `aria-hidden` for decorative. |
| `a11y.icon-button-name` | error | `<button>` with only an icon/SVG and no accessible name. | button whose content is only `svg`/`i` and no `aria-label`/`title`/visually hidden text | Icon buttons copied from examples. | `aria-label` naming the action. |
| `a11y.positive-tabindex` | error | `tabIndex` > 0. | `tabIndex=\{?[1-9]`, `tabindex="[1-9]` | Breaks tab order. | Remove it, or `tabIndex={0}` to make a custom control focusable. |
| `a11y.outline-none` | warn | `outline: none` / `focus:outline-none` without a replacement focus style. | `outline:\s*none`, `outline-none` without `ring`/`focus-visible` on the same selector | Kills keyboard focus. | `focus-visible:` ring token. |
| `a11y.placeholder-as-label` | warn | Input with `placeholder` but no `<label>`/`aria-label`. | `placeholder=` on input without label/aria-label | Placeholder disappears on typing. | A visible `<label for>`. |
| `slop.parse-error` | warn | A changed UI file could not be parsed; rules were skipped for it. | parser error | The file may be a syntax error. | Fix the syntax, or report the file as not linted. |

## Gray zone (needs a human decision to allowlist)

- Brand gradients on a hero or logo where the brand guide defines them (`slop.default-gradient`, `slop.gradient-text`).
- Emoji in a consumer or social product where emoji are content, not icons (`slop.emoji-in-ui` via `allowEmoji`).
- A decorative glow that is part of an illustration, not UI chrome (`slop.glow`).
- Glass panels on top of imagery in a media product, with contrast verified (`slop.glassmorphism`).
- Hard-coded colour in a chart library theme that cannot take a token (`slop.raw-color`).
- `outline: none` replaced by a custom focus style in a different selector (`a11y.outline-none`).

Allowlisting is done by a human in the `settings` block of `gold/manifest.json` (`slop.rules`, `allowEmoji`) or in DESIGN.md "Do's and Don'ts", in a gold-only MR. The agent proposes the entry and the reason; it never adds it in the app MR.
