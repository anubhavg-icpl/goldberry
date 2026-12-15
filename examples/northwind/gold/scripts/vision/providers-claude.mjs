import { createCommandProvider } from "./providers-command.mjs";

/**
 * Claude CLI as the second opinion: `claude -p --output-format json "<prompt text>"`. No image
 * flag is documented, so the image paths are named inside the prompt text ("Images:" lines with
 * absolute paths), which Claude Code accepts. The CLI uses the model its own login is configured
 * for, so `{model}` is only passed when a command template asks for it; the model it did use is
 * read from the JSON envelope (parseClaudeOutput).
 */
export const CLAUDE_INSTALL_HINT = "npm i -g @anthropic-ai/claude-code";
export const CLAUDE_DEFAULT_ARGV = "claude -p --output-format json {prompt}";
export const CLAUDE_DEFAULT_MODEL = "";

/**
 * `claude -p --output-format json` prints one JSON object: `type: "result"`, `result` is the
 * answer and `modelUsage` is keyed by the model name(s) the CLI used (verified with Claude Code
 * 2.1.346). Any other output — a custom command without the flag, an older CLI — is the answer
 * itself and names no model.
 * @param {string} stdout
 * @returns {import("./types.mjs").AnalyzeResult}
 */
export function parseClaudeOutput(stdout) {
  let envelope = null;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    // not JSON: the answer as text
  }
  if (envelope?.type !== "result" || typeof envelope.result !== "string") return { text: stdout, model: null };
  const models = Object.keys(envelope.modelUsage ?? {}).filter((name) => name);
  return { text: envelope.result, model: models.length > 0 ? models.join(",") : null };
}

/**
 * @param {{ provider?: string, model?: string|null, command?: string|null }} settings
 * @param {string} [setting]  config path, for error messages
 */
export function createClaudeProvider(settings, setting = "vision.second.command") {
  return createCommandProvider({
    name: "claude",
    model: settings.model || CLAUDE_DEFAULT_MODEL,
    command: settings.command,
    defaultArgv: CLAUDE_DEFAULT_ARGV,
    setting,
    installHint: CLAUDE_INSTALL_HINT,
    imagesInPrompt: true,
    parseOutput: parseClaudeOutput,
  });
 }
