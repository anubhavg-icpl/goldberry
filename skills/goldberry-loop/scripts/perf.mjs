/**
 * Performance budgets (control run only; variants are not measured).
 *
 * After the page settles, one `eval` reads the Performance API: ttfb = navigation
 * entry responseStart, fcp = the first-contentful-paint entry, lcp = the last
 * largest-contentful-paint entry, cls = the sum of layout-shift entries without
 * hadRecentInput. Every perf rule is warn: measurements are noisy review items
 * that never deduct Karat.
 */

export const PERF_METRICS = ["lcp", "cls", "ttfb", "fcp"];

export const PERF_DEFAULTS = { lcp: 2500, cls: 0.1, ttfb: 800, fcp: 1800, regressionRatio: 1.25 };

/** Manifest settings.perf merged over the defaults. */
export function perfSettings(settings) {
  return { ...PERF_DEFAULTS, ...(settings.perf ?? {}) };
}

const round = (value, digits) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/**
 * Async IIFE evaluated in the page. PerformanceObserver with `buffered: true`
 * is the only way to read LCP and layout-shift entries after the fact.
 */
export const PERF_JS = `(async () => {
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
  const [lcp, shifts] = await Promise.all([observed("largest-contentful-paint"), observed("layout-shift")]);
  const last = lcp[lcp.length - 1];
  return {
    ttfb: nav ? nav.responseStart : null,
    fcp: fcp ? fcp.startTime : null,
    lcp: last ? last.startTime : null,
    cls: shifts.filter((e) => !e.hadRecentInput).reduce((sum, e) => sum + e.value, 0),
  };
})()`;

/** Measurement as stored in `<name>.perf.json` (milliseconds; CLS unitless; null = entry unavailable). */
export function parsePerf(raw) {
  const num = (v, digits) => (typeof v === "number" && Number.isFinite(v) ? round(v, digits) : null);
  return {
    ttfb: num(raw.ttfb, 1),
    fcp: num(raw.fcp, 1),
    lcp: num(raw.lcp, 1),
    cls: num(raw.cls, 4),
  };
}

/**
 * Rules for one page capture pair.
 * @returns {Array<{ rule: string, severity: "warn", message: string, metric: string }>}
 */
export function perfRules(baseline, candidate, perf) {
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
    const minDelta = metric === "cls" ? 0.05 : 100;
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
  return rules;
}
