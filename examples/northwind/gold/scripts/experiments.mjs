/**
 * Experiment variants (A/B, A/B/C). "A" is always the control: a variant is every
 * other entry of a manifest experiment flag.
 *
 * Applying a variant = append `?<param>=<flag>:<variant>` to every page and
 * endpoint URL (`applyVariant`), send `header: <flag>:<variant>` on endpoint
 * requests when the experiment names a header, and give spawned app commands the
 * variant environment (`variantEnvFor`). Variant artifacts carry the
 * `@<flag>-<variant>` suffix (`variantSuffix`). URL, env and suffix helpers live
 * in common.mjs; this module only expands flags into variants.
 */

/** The control variant: never captured as an experiment of its own. */
export const CONTROL_VARIANT = "A";

/**
 * Every non-control variant of the selected experiments, in manifest order.
 * @returns {Array<{ experiment: object, variant: string, suffix: string }>}
 */
export function variantsFor(experiments) {
  return experiments.flatMap((experiment) =>
    experiment.variants
      .filter((variant) => variant !== CONTROL_VARIANT)
      .map((variant) => ({ experiment, variant, suffix: `@${experiment.flag}-${variant}` })),
  );
}

/** Extra request headers for endpoint calls (`{}` when the experiment has no header). */
export function variantHeaders({ experiment, variant }) {
  return experiment.header ? { [experiment.header]: `${experiment.flag}:${variant}` } : {};
}
