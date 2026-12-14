import { createClaudeProvider } from "./providers-claude.mjs";
import { createPiProvider } from "./providers-pi.mjs";
import { VisionEnvError } from "./types.mjs";

const PROVIDERS = Object.freeze({ pi: createPiProvider, claude: createClaudeProvider });
const SLOTS = Object.freeze(["primary", "second"]);
const PLACEHOLDER_HINT = "placeholders: {promptFile}, {prompt}, {images}, {model}";

/**
 * Pick the settings for a config slot, or for the first slot that configures the given provider
 * kind. A kind nobody configured (`configured: false`) runs with the provider's own defaults and
 * the primary's timeout.
 * @param {import("./types.mjs").VisionSettings} vision
 * @param {"primary"|"second"|"pi"|"claude"} [which]
 * @returns {{ settings: { provider: "pi"|"claude", model?: string|null, command?: string|null, timeoutMs?: number|null }, slot: "primary"|"second", configured: boolean }}
 */
export function selectProviderSettings(vision, which = "primary") {
  if (which === "primary" || which === "second") {
    const settings = vision[which];
    if (!settings) {
      throw new VisionEnvError(
        `vision.${which} is not configured; add a { provider, model, command, timeoutMs } entry under settings.vision.${which} in gold/manifest.json`,
      );
    }
    return { settings, slot: which, configured: true };
  }
  const slot = SLOTS.find((candidate) => vision[candidate]?.provider === which);
  if (slot) return { settings: vision[slot], slot, configured: true };
  return {
    settings: { provider: which, model: null, command: null, timeoutMs: vision.primary.timeoutMs ?? 120000 },
    slot: "primary",
    configured: false,
  };
}

/**
 * Build the selected provider. Throws a VisionEnvError when the provider is unknown, its command
 * template is invalid, or its binary cannot be found (the message says how to configure the
 * command).
 * @param {import("./types.mjs").VisionSettings} vision
 * @param {"primary"|"second"|"pi"|"claude"} [which]
 * @returns {import("./types.mjs").VisionProvider}
 */
export function getProvider(vision, which = "primary") {
  const { settings, slot, configured } = selectProviderSettings(vision, which);
  const kind = settings.provider;
  const setting = `vision.${slot}.command`;
  const create = PROVIDERS[kind];
  if (!create) {
    throw new VisionEnvError(
      `unknown vision provider ${JSON.stringify(kind)} in settings.vision.${slot}.provider (expected "pi" or "claude")`,
    );
  }
  const provider = create(settings, setting);
  const bin = provider.resolveBinary();
  if (bin) return provider;
  const override = process.env.GOLDBERRY_VISION_BIN?.trim();
  const where = configured
    ? `set settings.vision.${slot}.command in gold/manifest.json`
    : `add a "${kind}" entry with a command under settings.vision.primary or settings.vision.second in gold/manifest.json`;
  const found = override ? `was not found (GOLDBERRY_VISION_BIN=${override}); unset it or point it at an executable` : "was not found on PATH";
  throw new VisionEnvError(
    `vision provider "${kind}" is selected but its binary "${provider.executable}" ${found}. ` +
      `Install it with \`${provider.installHint}\`, or ${where} to an argv template that runs your vision CLI (${PLACEHOLDER_HINT}).`,
  );
}
