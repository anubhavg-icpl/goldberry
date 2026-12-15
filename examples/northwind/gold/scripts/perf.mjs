/**
 * Performance budgets (control run only; variants are not measured).
 *
 * After the page settles, one `eval` reads the Performance API: ttfb = navigation
 * entry responseStart, fcp = the first-contentful-paint entry, lcp = the last
 * largest-contentful-paint entry, cls = the sum of layout-shift entries without
 * hadRecentInput. Every layout shift is also recorded with its sources (tag, id,
 * selector, text, the rects before and after) and an `interactive` flag: a shift
 * that moved a button, link, form control or anything with role=button or
 * tabindex, or an element containing one, moved a control. Such a shift is
 * `perf.cls-interactive-moved` (warn) once it matters: the control moved at least
 * 8 px in either axis, or the shift's value is at least 0.01. Every perf rule is
 * warn: measurements are noisy review items that never deduct Karat.
 */

export const PERF_METRICS = ["lcp", "cls", "ttfb", "fcp"];

export const PERF_DEFAULTS = { lcp: 2500, cls: 0.1, ttfb: 800, fcp: 1800, regressionRatio: 1.25 };

/** A control that moves less than this (in either axis) is load noise, unless the shift's value says otherwise. */
export const MOVED_PX = 8;
export const SHIFT_VALUE = 0.01;
/** A regression needs the ratio and this much absolute change: two loads of one build differ by tens of ms (LCP, FCP, TTFB in ms, CLS unitless). */
export const REGRESSION_MIN_MS = 100;
export const REGRESSION_MIN_CLS = 0.05;

/** Manifest settings.perf merged over the defaults. */
export function perfSettings(settings) {
  return { ...PERF_DEFAULTS, ...(settings.perf ?? {}) };
}

const round = (value, digits) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/**
 * Async IIFE evaluated in the page. PerformanceObserver with `buffered: true`
 * is the only way to read LCP and layout-shift entries after the fact. A layout
 * shift's sources are described in the page (a node cannot leave it): tag, id,
 * selector, text, the rects before and after, and whether the node is or contains
 * a control.
 */
export const PERF_JS = String.raw`(async () => {
  const nav = performance.getEntriesByType("navigation")[0];
  const fcp = performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint");
  const observed = (type) =>
    new Promise((resolve) => {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) return resolve([]);
      const entries = [];
      const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
      observer.observe({ type, buffered: true });
      setTimeout(() => {
        observer.disconnect();
        resolve(entries);
      }, 50);
    });
  const CONTROL = "button, a, input, select, textarea, [role=button], [tabindex]";
  const clean = (text) => {
    const full = (text ?? "").replace(/\s+/g, " ").trim();
    return full.length <= 60 ? full : full.slice(0, 60).replace(/\S+$/, "").trimEnd() + "…";
  };
  const rect = (r) =>
    r ? { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 } : null;
  // the selector form of diff.mjs's elements index (#id, [data-testid="..."], else a body > tag:nth-child(n) > ... path up to
  // the nearest anchor), repeated here because this script is serialised on its own
  const escape = (value) => (globalThis.CSS ? CSS.escape(value) : String(value).replace(/([^\w-])/g, "\\$1"));
  const testIdSelector = (value) => '[data-testid="' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"]';
  const selectorOf = (node) => {
    if (node.id) return "#" + escape(node.id);
    const own = node.getAttribute("data-testid");
    if (own !== null) return testIdSelector(own);
    const parts = [];
    for (let cur = node; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.id) {
        parts.unshift("#" + escape(cur.id));
        break;
      }
      const testId = cur.getAttribute("data-testid");
      if (testId !== null) {
        parts.unshift(testIdSelector(testId));
        break;
      }
      const parent = cur.parentElement;
      parts.unshift(
        parent && parent.children.length > 1 && cur.localName !== "body"
          ? cur.localName + ":nth-child(" + (Array.prototype.indexOf.call(parent.children, cur) + 1) + ")"
          : cur.localName,
      );
    }
    return parts.join(" > ");
  };
  const named = (node) => ({ tag: node.localName, id: node.id || null, selector: selectorOf(node), text: clean(node.textContent) });
  const describe = (node) => {
    if (!node || node.nodeType !== 1) return { tag: null, id: null, selector: null, text: null, interactive: false, controls: [] };
    const control = node.matches(CONTROL);
    return {
      ...named(node),
      interactive: control || node.querySelector(CONTROL) !== null,
      // the controls a shifted container holds (the first three); a source that is a control itself lists none
      controls: control ? [] : [...node.querySelectorAll(CONTROL)].slice(0, 3).map(named),
    };
  };
  const [lcp, shifts] = await Promise.all([observed("largest-contentful-paint"), observed("layout-shift")]);
  const last = lcp[lcp.length - 1];
  const layoutShifts = shifts.map((e) => {
    const sources = e.sources.map((s) => ({ ...describe(s.node), from: rect(s.previousRect), to: rect(s.currentRect) }));
    return { value: e.value, startTime: e.startTime, hadRecentInput: e.hadRecentInput, interactive: sources.some((s) => s.interactive), sources };
  });
  return {
    ttfb: nav ? nav.responseStart : null,
    fcp: fcp ? fcp.startTime : null,
    lcp: last ? last.startTime : null,
    cls: shifts.filter((e) => !e.hadRecentInput).reduce((sum, e) => sum + e.value, 0),
    shifts: layoutShifts,
  };
})()`;

/** Measurement as stored in `<name>.perf.json` (milliseconds; CLS unitless; null = entry unavailable; `shifts` = every layout shift with its sources). */
export function parsePerf(raw) {
  const num = (v, digits) => (typeof v === "number" && Number.isFinite(v) ? round(v, digits) : null);
  const described = (src) => ({ tag: src.tag ?? null, id: src.id ?? null, selector: src.selector ?? null, text: src.text ?? null });
  return {
    ttfb: num(raw.ttfb, 1),
    fcp: num(raw.fcp, 1),
    lcp: num(raw.lcp, 1),
    cls: num(raw.cls, 4),
    shifts: (Array.isArray(raw.shifts) ? raw.shifts : []).map((s) => ({
      value: num(s.value, 4),
      startTime: num(s.startTime, 1),
      hadRecentInput: s.hadRecentInput === true,
      interactive: s.interactive === true,
      sources: (Array.isArray(s.sources) ? s.sources : []).map((src) => ({
        ...described(src),
        interactive: src.interactive === true,
        controls: (Array.isArray(src.controls) ? src.controls : []).map(described),
        from: src.from ?? null,
        to: src.to ?? null,
      })),
    })),
  };
}

/** The selector the page gave (`#cta`), else `button#cta "Get started"` from what an older capture recorded. */
const controlName = (src) => src.selector ?? `${src.tag}${src.id ? `#${src.id}` : ""}${src.text ? ` "${src.text}"` : ""}`;
/** What moved that a user could touch: the source itself when it is a control, else the controls it holds. */
const controlsOf = (shift) => [...new Set(shift.sources.filter((src) => src.interactive).flatMap((src) => (src.controls?.length > 0 ? src.controls.map(controlName) : [controlName(src)])))];

/** How far the controls of a shift moved: the largest |dx| and |dy| over its interactive sources' rects before and after. */
export function movementOf(shift) {
  return shift.sources
    .filter((src) => src.interactive)
    .reduce(
      (moved, src) => ({
        x: Math.max(moved.x, Math.abs((src.to?.x ?? 0) - (src.from?.x ?? 0))),
        y: Math.max(moved.y, Math.abs((src.to?.y ?? 0) - (src.from?.y ?? 0))),
      }),
      { x: 0, y: 0 },
    );
}

/** The shifts after paint that moved a control far enough to matter: 8 px in either axis, or a value of 0.01. */
export function interactiveShifts(candidate) {
  return (candidate.shifts ?? [])
    .filter((s) => s.interactive && !s.hadRecentInput)
    .map((shift) => ({ shift, ...movementOf(shift) }))
    .filter((m) => m.x >= MOVED_PX || m.y >= MOVED_PX || m.shift.value >= SHIFT_VALUE);
}

/**
 * Rules for one page capture pair. `perf.cls-interactive-moved` fires on the
 * candidate alone: a control that moved after it was painted is a defect whether
 * or not the baseline had it too. `where` ({ page, viewport }) is named in that
 * message when given.
 * @returns {Array<{ rule: string, severity: "warn", message: string, metric: string }>}
 */
export function perfRules(baseline, candidate, perf, where = {}) {
  const rules = [];
  for (const metric of PERF_METRICS) {
    const base = baseline[metric];
    const cand = candidate[metric];
    if (cand === null) continue;
    if (cand > perf[metric]) {
      const unit = metric === "cls" ? "" : "ms";
      rules.push({
        rule: `perf.${metric}-budget`,
        severity: "warn",
        metric,
        message: `${metric} ${cand}${unit} is over the budget of ${perf[metric]}${unit}`,
      });
    }
    const minDelta = metric === "cls" ? REGRESSION_MIN_CLS : REGRESSION_MIN_MS;
    if (base !== null && cand > base * perf.regressionRatio && cand - base > minDelta) {
      const unit = metric === "cls" ? "" : "ms";
      rules.push({
        rule: `perf.${metric}-regressed`,
        severity: "warn",
        metric,
        message: `${metric} regressed: ${base}${unit} -> ${cand}${unit} (baseline x ${perf.regressionRatio}, +${round(cand - base, metric === "cls" ? 3 : 0)}${unit})`,
      });
    }
  }
  const moved = interactiveShifts(candidate);
  if (moved.length > 0) {
    const px = (n) => String(Math.round(n * 10) / 10);
    const score = round(moved.reduce((sum, m) => sum + m.shift.value, 0), 4);
    const each = moved.slice(0, 3).map((m) => `moved ${px(m.x)}x${px(m.y)} px, shift value ${m.shift.value}: ${controlsOf(m.shift).slice(0, 3).join(", ")}`);
    rules.push({
      rule: "perf.cls-interactive-moved",
      severity: "warn",
      metric: "cls",
      message:
        `${moved.length} layout shift${moved.length === 1 ? "" : "s"} after paint moved a control (cls ${score}; ${each.join("; ")}` +
        `${moved.length > 3 ? `; and ${moved.length - 3} more` : ""})${where.page ? ` on ${where.page} at ${where.viewport}` : ""}`,
    });
  }
  return rules;
}
