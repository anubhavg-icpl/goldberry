<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->

---
version: 1
name: Northwind Console
description: Developer-grade multi-tenant security console. Calm, dense, neutral; one accent, semantic severity colours, information first.
colors:
  page-bg: "#F7F8FA"
  surface: "#FFFFFF"
  surface-raised: "#FFFFFF"
  border: "#D5DAE0"
  text-primary: "#1B2430"
  text-secondary: "#55606E"
  text-disabled: "#8A94A1"
  accent: "#1F5FD0"
  accent-hover: "#1A52B3"
  on-accent: "#FFFFFF"
  focus: "#1F5FD0"
  critical-bg: "#FDECEC"
  critical-text: "#A4232A"
  high-bg: "#FDF1E3"
  high-text: "#9A4E0B"
  medium-bg: "#FFF8D6"
  medium-text: "#6E5A05"
  low-bg: "#E8F1FD"
  low-text: "#174FA3"
  info-bg: "#ECF3F1"
  info-text: "#165D52"
  dark-page-bg: "#12161C"
  dark-surface: "#1A1F26"
  dark-surface-raised: "#22282F"
  dark-border: "#343B45"
  dark-text-primary: "#E6E9ED"
  dark-text-secondary: "#A7B0BC"
  dark-text-disabled: "#6B7481"
  dark-accent: "#6EA2FF"
  dark-accent-hover: "#8CB4FF"
  dark-on-accent: "#0F141A"
  dark-focus: "#8CB4FF"
  dark-critical-bg: "#3A1A1D"
  dark-critical-text: "#FF9B9F"
  dark-high-bg: "#3A2A14"
  dark-high-text: "#FFC27A"
  dark-medium-bg: "#35320F"
  dark-medium-text: "#EBD25A"
  dark-low-bg: "#152640"
  dark-low-text: "#8CB4FF"
  dark-info-bg: "#12302B"
  dark-info-text: "#7FD6C4"
typography:
  caption: { fontFamily: sans, fontSize: 12, fontWeight: 400, lineHeight: 16, letterSpacing: "0.01em" }
  caption-caps: { fontFamily: sans, fontSize: 12, fontWeight: 500, lineHeight: 16, letterSpacing: "0.04em" }
  body: { fontFamily: sans, fontSize: 14, fontWeight: 400, lineHeight: 20, letterSpacing: 0 }
  body-strong: { fontFamily: sans, fontSize: 14, fontWeight: 600, lineHeight: 20, letterSpacing: 0 }
  subtitle: { fontFamily: sans, fontSize: 16, fontWeight: 600, lineHeight: 24, letterSpacing: "-0.005em" }
  title: { fontFamily: sans, fontSize: 20, fontWeight: 600, lineHeight: 28, letterSpacing: "-0.01em" }
  headline: { fontFamily: sans, fontSize: 24, fontWeight: 600, lineHeight: 32, letterSpacing: "-0.015em" }
  display: { fontFamily: sans, fontSize: 32, fontWeight: 600, lineHeight: 40, letterSpacing: "-0.02em" }
  mono: { fontFamily: mono, fontSize: 13, fontWeight: 400, lineHeight: 20, letterSpacing: 0 }
rounded:
  none: 0
  xs: 2
  sm: 4
  md: 6
  lg: 8
  xl: 12
  full: 9999
spacing:
  xxs: 4
  xs: 8
  sm: 12
  md: 16
  lg: 24
  xl: 32
  xxl: 48
  section: 64
motion:
  duration-instant: 0ms
  duration-fast: 120ms
  duration-base: 200ms
  duration-slow: 320ms
  easing-standard: cubic-bezier(0.2, 0, 0, 1)
  easing-enter: cubic-bezier(0, 0, 0.2, 1)
  easing-exit: cubic-bezier(0.4, 0, 1, 1)
  reduced-motion: 0ms
components:
  button-primary: { backgroundColor: "{colors.accent}", textColor: "{colors.on-accent}", typography: body-strong, rounded: md, padding: "0 12", height: 32, border: none }
  button-secondary: { backgroundColor: "{colors.surface}", textColor: "{colors.text-primary}", typography: body-strong, rounded: md, padding: "0 12", height: 32, border: "1px solid {colors.border}" }
  button-danger: { backgroundColor: "{colors.critical-text}", textColor: "{colors.surface}", typography: body-strong, rounded: md, padding: "0 12", height: 32, border: none }
  input: { backgroundColor: "{colors.surface}", textColor: "{colors.text-primary}", typography: body, rounded: md, padding: "0 8", height: 32, border: "1px solid {colors.border}" }
  card: { backgroundColor: "{colors.surface}", textColor: "{colors.text-primary}", typography: body, rounded: lg, padding: 16, border: "1px solid {colors.border}" }
  table-row: { backgroundColor: "{colors.surface}", textColor: "{colors.text-primary}", typography: body, rounded: none, padding: "0 12", height: 36, border: "1px solid {colors.border}" }
  modal: { backgroundColor: "{colors.surface-raised}", textColor: "{colors.text-primary}", typography: body, rounded: lg, padding: 24, border: "1px solid {colors.border}" }
  toast: { backgroundColor: "{colors.surface-raised}", textColor: "{colors.text-primary}", typography: body, rounded: lg, padding: "12 16", border: "1px solid {colors.border}" }
---

# Northwind Console: design system

## Overview

Developer-grade security console for a multi-tenant SOC. Mood: calm, exact, trustworthy. Information first, chrome last. Visual metaphor: the paper audit log. Rows align, numbers tabulate, severity is colour plus shape plus word. Nothing moves unless it explains a state change.

- Density: 36 px table rows, 14 px body text, 12 px minimum.
- Never: gradients as decoration, glassmorphism, glow, emoji, illustrations in data views, hero areas.
- Design tokens file: [src/styles/tokens.css] (CSS custom properties mirroring the front matter; point `settings.slop.tokensFile` at it).

## Colors

Neutral surfaces, one blue accent, semantic severity colours. Pairs below are WCAG 2.1 AA checked (4.5:1 body text). Disabled text is exempt and never carries information alone.

| Role | Light | On light | Dark | On dark |
| --- | --- | --- | --- | --- |
| Page background | {colors.page-bg} | - | {colors.dark-page-bg} | - |
| Surface (cards, tables) | {colors.surface} | {colors.text-primary} 15.7:1 | {colors.dark-surface} | {colors.dark-text-primary} 13.6:1 |
| Surface raised (modal, toast) | {colors.surface-raised} | {colors.text-primary} 15.7:1 | {colors.dark-surface-raised} | {colors.dark-text-secondary} 6.8:1 |
| Border | {colors.border} | - | {colors.dark-border} | - |
| Text primary | {colors.text-primary} | 15.7:1 | {colors.dark-text-primary} | 13.6:1 |
| Text secondary | {colors.text-secondary} | 6.4:1 | {colors.dark-text-secondary} | 6.8:1 |
| Text disabled | {colors.text-disabled} | 3.1:1 | {colors.dark-text-disabled} | 3.5:1 |
| Accent | {colors.accent} | {colors.on-accent} 5.8:1 | {colors.dark-accent} | {colors.dark-on-accent} 7.3:1 |
| Accent hover | {colors.accent-hover} | {colors.on-accent} 7.2:1 | {colors.dark-accent-hover} | {colors.dark-on-accent} 8.9:1 |
| Focus ring | {colors.focus} | - | {colors.dark-focus} | - |

### Severity palette

Semantic success, warning and danger reuse the low, high and critical rows.

| Severity | Light bg | Light text | Dark bg | Dark text | Icon shape |
| --- | --- | --- | --- | --- | --- |
| critical | {colors.critical-bg} | {colors.critical-text} 6.4:1 | {colors.dark-critical-bg} | {colors.dark-critical-text} 7.8:1 | filled octagon |
| high | {colors.high-bg} | {colors.high-text} 5.4:1 | {colors.dark-high-bg} | {colors.dark-high-text} 8.7:1 | filled triangle |
| medium | {colors.medium-bg} | {colors.medium-text} 6.3:1 | {colors.dark-medium-bg} | {colors.dark-medium-text} 8.6:1 | filled diamond |
| low | {colors.low-bg} | {colors.low-text} 6.9:1 | {colors.dark-low-bg} | {colors.dark-low-text} 7.3:1 | outline circle |
| info | {colors.info-bg} | {colors.info-text} 6.9:1 | {colors.dark-info-bg} | {colors.dark-info-text} 8.3:1 | outline square |

### Data-viz palette

- Categorical (series 1-6): #1F5FD0, #C2410C, #0F766E, #6D28D9, #B45309, #4B5563.
- Sequential (low to high): #E8F1FD, #9CC0F5, #5B93EA, #2A6BD8, #174FA3.
- Dark categorical: #6EA2FF, #F59E6B, #3FBFAE, #A78BFA, #E3A24A, #9CA3AF.
- Never encode severity or status by colour alone: pair with a shape or a text label.

## Typography

- sans: ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif.
- mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace, for ids, keys and timestamps.

| Level | Size / line | Weight | Spacing | Use |
| --- | --- | --- | --- | --- |
| {typography.caption} | 12 / 16 | 400 | 0.01em | timestamps, helper text |
| {typography.caption-caps} | 12 / 16 | 500 | 0.04em | table headers, eyebrows |
| {typography.body} | 14 / 20 | 400 | 0 | default text, table cells |
| {typography.body-strong} | 14 / 20 | 600 | 0 | labels, row titles |
| {typography.subtitle} | 16 / 24 | 600 | -0.005em | card titles, section heads |
| {typography.title} | 20 / 28 | 600 | -0.01em | page section |
| {typography.headline} | 24 / 32 | 600 | -0.015em | page title (h1) |
| {typography.display} | 32 / 40 | 600 | -0.02em | KPI numbers |

Numbers in tables use tabular figures. Prose lines are capped at 72 characters; data tables are exempt.

## Layout

- App shell: fixed sidebar 240 px (56 px icon rail below 1024 px, off-canvas below 640 px), header 48 px, content with 24 px gutters and a 1440 px max width.
- Grid: 12 columns at >= 1024 px, 6 at >= 640 px, 1 below; gap {spacing.lg}.
- Spacing scale (4-based): {spacing.xxs}, {spacing.xs}, {spacing.sm}, {spacing.md}, {spacing.lg}, {spacing.xl}, {spacing.xxl}, {spacing.section}.
- Page anatomy: title row (headline left, exactly one primary action right), filters row, content.
- The content area scrolls; the sidebar and header do not. No page scrolls horizontally at 390, 768 or 1440 px.

## Elevation & Depth

- Level 0: flat, 1 px {colors.border} (cards, tables, inputs).
- Level 1: {colors.surface-raised}, 1 px border, shadow 0 4px 12px rgba(15, 20, 26, 0.12) (dropdowns, modals, toasts). The dark theme uses the raised surface instead of a visible shadow.
- z-index layers: base 0, sticky header 10, sidebar 20, dropdown / select popup 30, modal backdrop 40, modal 41, toast 50, tooltip 60.

## Shapes

- Controls (buttons, inputs, selects, tabs): {rounded.md}.
- Cards, modals, toasts: {rounded.lg}.
- Badges: {rounded.full}. Tooltips: {rounded.sm}.
- Nothing else is rounded; radii are never invented outside the `rounded` scale.

## Motion & Micro-interaction

Only opacity and transform are animated; never layout properties.

| Token | Value | Use |
| --- | --- | --- |
| {motion.duration-instant} | 0 ms | state swap |
| {motion.duration-fast} | 120 ms | hover, focus |
| {motion.duration-base} | 200 ms | toast, tooltip |
| {motion.duration-slow} | 320 ms | modal, sidebar |
| {motion.easing-standard} | cubic-bezier(0.2, 0, 0, 1) | default |
| {motion.easing-enter} | cubic-bezier(0, 0, 0.2, 1) | entering elements |
| {motion.easing-exit} | cubic-bezier(0.4, 0, 1, 1) | leaving elements |

`prefers-reduced-motion: reduce` sets every duration to {motion.reduced-motion} and removes transforms. If the product prefers gentler motion over none under reduced motion, change the token values here and record why and who decided. An animation loop pauses when off-screen and when the tab is hidden; no state updates happen inside requestAnimationFrame.

## Voice & Content Strategy

See gold/copy.md. In short: say what happened, why, and what to do next. Errors name the thing, the cause and one next step. Empty states say what the list is for. Confirmations name the exact target. Buttons are verbs in sentence case. No emoji, no exclamation marks, no ALL CAPS outside table headers.

## Components

Shared rules: 1 px {colors.border}; focus ring 2 px ({colors.focus} / {colors.dark-focus}) with 2 px offset, visible only on `:focus-visible`; every control has a visible label. Every state below is unit-tested in `gold/unit/<name>.test.tsx`.

### Button

Variants: primary ({components.button-primary}), secondary ({components.button-secondary}), ghost (no fill, no border), danger ({components.button-danger}). Height 32 px desktop, 40 px on mobile.
- default: fill per variant, label {typography.body-strong}.
- hover: primary uses {colors.accent-hover}; danger darkens 8%; secondary border darkens.
- active: background darkens 12%, no scaling.
- focus-visible: 2 px ring, offset 2 px.
- disabled: opacity 0.5, cursor not-allowed, no hover change, out of the tab order.
- loading: 14 px leading spinner, label kept, `aria-busy="true"`, pointer events none.
- empty/error: not carried by the button; the result is shown by Toast or an inline alert.

### Input

Text, email, password, search ({components.input}). Label above ({typography.body-strong}), helper text below ({typography.caption}).
- default: surface fill, 14 px text.
- hover: border darkens.
- active: caret visible, no background change.
- focus-visible: border {colors.accent} plus 2 px ring.
- disabled: {colors.page-bg} fill, {colors.text-disabled}, no ring.
- loading: trailing spinner during async validation; stays editable.
- empty: placeholder in {colors.text-disabled}, never a replacement for the label.
- error: 1 px {colors.critical-text} border, message below in {colors.critical-text} naming the field and the fix.

### Select

Native select styled like Input ({components.input}), trailing chevron; listbox above 12 options.
- default, hover, active, focus-visible, disabled: as Input.
- loading: single option "Loading...", `aria-busy="true"`.
- empty: single option "No options".
- error: as Input.

### Table

- default: {components.table-row}; header {typography.caption-caps}; numeric cells right-aligned and tabular.
- hover: row background {colors.page-bg}.
- active (pressed row): accent at 10% overlay.
- focus-visible: ring on the focused cell or row action.
- disabled: row actions keep their names with `aria-disabled="true"`.
- loading: skeleton rows equal to the previous row count, `aria-busy="true"`, no layout shift.
- empty: heading "No alerts yet" plus one sentence of what alerts are, and a primary action when the role may create one.
- error: inline alert with what failed, why, next step and a Retry button.
- Above 100 rows the body is virtualised: only the visible window is in the DOM, row height fixed at 36 px.
- Below 640 px secondary columns collapse into the first cell; the table never widens the page.

### Card

- default: {components.card}.
- hover: none, unless the card is a link (border {colors.accent}).
- active, focus-visible: as a link only.
- loading: skeleton blocks with the content's dimensions, `aria-busy="true"`.
- empty: one sentence, no illustration.
- error: inline alert inside the body.

### Nav

- default: items 36 px, {colors.text-secondary}; current item {colors.accent} with a 2 px left bar.
- hover: {colors.page-bg} fill.
- active: `aria-current="page"`.
- focus-visible: 2 px ring inside the item.
- disabled: items the role may not open are not rendered at all (INV-003).
- loading/empty/error: not applicable.
- Collapsed (640-1023 px): 56 px icon rail with tooltips; below 640 px: off-canvas behind a menu button. Every item keeps a visible label when expanded.

### Modal

Centered {components.modal}, 480 px wide (viewport width minus 24 px on mobile), backdrop rgba(15, 20, 26, 0.5). Title {typography.subtitle}, body {typography.body}, footer with Cancel (secondary) left of the confirming action.
- default: as described.
- hover, active: follow Button.
- focus-visible: focus moves to the safest control on open, is trapped, returns to the trigger on close; Escape closes unless a destructive request is in flight.
- disabled: Cancel is disabled while the request is pending.
- loading: confirming button shows a spinner, `aria-busy="true"`.
- empty/error: inline alert inside the body.

### Toast

Bottom right, {components.toast}, icon plus text, 5 s auto-dismiss.
- default: success (low row), error (critical row), info (info row).
- hover: dismiss timer pauses; Close button shown.
- active, focus-visible: Close button has a ring; success and info are `role="status"`, errors `role="alert"`.
- disabled/loading/empty/error: not applicable; the toast reports them.

### Tab

Horizontal, underline style, 36 px.
- default: {colors.text-secondary}, 2 px transparent underline.
- hover: {colors.text-primary}.
- active: accent text and underline, `aria-selected="true"`.
- focus-visible: 2 px ring; arrow keys move, Home and End jump.
- disabled: {colors.text-disabled}, not focusable.
- loading: panel shows a skeleton; the tab keeps its label.
- empty: panel shows the content's empty state.
- error: critical dot on the tab; its panel shows the inline alert.

## Do's and Don'ts

Do's
- Use one accent colour for the primary action of each view.
- Show severity with colour plus a shape or word.
- Keep table rows 36 px and numbers tabular.
- Put the page title top-left and the primary action top-right.
- Use {spacing.lg} gutters and the 4 px spacing scale everywhere.
- Write errors as what failed, why, and what to do next.
- Keep every control labelled with visible text.
- Use the type scale in the front matter only.
- Show a skeleton that matches the content it replaces.
- Dismiss toasts automatically after 5 seconds.
- Keep modals 480 px wide with Cancel left of the action.
- Collapse secondary table columns below 640 px.

Don'ts
- Don't use gradients, glassmorphism, glow or drop shadows on cards.
- Don't use colour alone for status or severity.
- Don't use emoji or decorative illustration in data views.
- Don't use raw hex values outside the tokens file.
- Don't use placeholder text as a label.
- Don't add more than one primary button per view.
- Don't animate layout properties or exceed 320 ms.
- Don't use all-caps outside table headers.
- Don't use text below 12 px or lines longer than 72 characters for prose.
- Don't hide destructive actions behind an unlabelled icon.
- Don't nest scroll areas inside tables.
- Don't invent component variants outside the Components section.

A rule that came from a human's correction of your work carries its why and the quote, so the next agent does not argue with it:
**Keep toasts 320 px wide, never full width.** Why: a full-width toast covers the table's row actions. <!-- 2026-10-14: "the toast hid the Isolate button twice today" -->
Never write a why the human did not give; mark it *inferred* and ask.

## Agent Prompt Guide

Prompts an implementation agent can use verbatim. Reference component names and tokens directly; do not paraphrase them.

1. "Build the Alerts page from DESIGN.md Layout and Components: filters row (Select "Status", Input "Search"), a virtualised Table, one primary Button "Create alert rule". Use tokens only and give every row action an accessible name that includes the endpoint."
2. "Add the Isolate confirmation Modal for the Endpoints table: title 'Isolate endpoint', body naming the endpoint, Cancel left of a danger Button 'Isolate', focus trap, Escape closes, focus returns to the trigger."
3. "Implement the Table loading, empty and error states from DESIGN.md Components: skeleton with the same row count, empty heading 'No alerts yet', error alert with what failed, why and Retry. Wire them to /api/v1/alerts."
4. "Build the app shell from DESIGN.md Layout: 240 px sidebar with the manifest pages, 48 px header with the account menu, {spacing.lg} gutters, 1440 px max content. Off-canvas below 640 px, icon rail from 640 px."
5. "Add the dark theme: map every `dark-*` color in the front matter to a data-theme=\"dark\" block in the tokens file. Body text keeps 4.5:1, controls 3:1."
6. "Write gold/unit/toast.test.tsx for every Toast state in DESIGN.md Components: assert auto-dismiss within 6 seconds with fake timers and the live-region role."

Responsive: breakpoints 640 (mobile to tablet), 1024 (tablet to desktop), 1440 (max content). Below 640 px: single column, full-width forms, touch targets 44 x 44 CSS px recommended for primary targets (24 x 24 CSS px is the WCAG 2.5.8 AA minimum), table shows two columns plus a details row. From 640 px: 6-column grid, 44 x 44 CSS px recommended. From 1024 px: 12-column grid, 32 px controls.
