import { createCommandProvider } from "./providers-command.mjs";

/**
 * Claude CLI as the second opinion: `claude -p "<prompt text>"`. No image flag is documented, so
 * the image paths are named inside the prompt text ("Images:" lines with absolute paths), which
 * Claude Code accepts. The CLI uses the model its own login is configured for, so `{model}` is
 * only passed when a command template asks for it.
 */
export const CLAUDE_INSTALL_HINT = "npm i -g @anthropic-ai/claude-code";
export const CLAUDE_DEFAULT_ARGV = "claude -p {prompt}";
export const CLAUDE_DEFAULT_MODEL = "";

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
  });
}
