import { createCommandProvider } from "./providers-command.mjs";

/**
 * Pi CLI facts (verified 2026-12-14, `@earendil-works/pi-coding-agent` 1.10.0, Node >= 22.19):
 *  - `pi -p` prints the final assistant text and exits; there is no JSON-output flag, so the
 *    prompt asks for one JSON object in prose and stdout is parsed.
 *  - images are passed as `@path` arguments (no `--image` flag); `{promptFile}` and `{images}`
 *    are therefore emitted as `@file`.
 *  - `--model` accepts `provider/id`; `--provider` would require `--model` anyway. Only
 *    glm-5.3-flash (cost option) and glm-5.4 accept images in the zai Coding-Plan catalog.
 *  - `--no-session --no-extensions --no-mcp --no-context-files --tools read` make the call
 *    ephemeral and read-only. API key: env ZAI_API_KEY.
 * This is the single place to correct the default command or the model.
 */
export const PI_INSTALL_HINT = "npm i -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0";
export const PI_DEFAULT_ARGV =
  "pi -p --no-session --no-extensions --no-mcp --no-context-files --tools read --model {model} {promptFile} {images}";
export const PI_DEFAULT_MODEL = "zai/glm-5.4";

/**
 * @param {{ provider?: string, model?: string|null, command?: string|null }} settings
 * @param {string} [setting]  config path, for error messages
 */
export function createPiProvider(settings, setting = "vision.primary.command") {
  return createCommandProvider({
    name: "pi",
    model: settings.model || PI_DEFAULT_MODEL,
    command: settings.command,
    defaultArgv: PI_DEFAULT_ARGV,
    setting,
    installHint: PI_INSTALL_HINT,
    mention: "@",
  });
}
