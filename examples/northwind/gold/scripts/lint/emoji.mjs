/**
 * slop.emoji-in-ui — emoji used as icons or decoration in UI files.
 */
const inEmojiRange = (cp) => (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27bf);
const BRACED = /\\u\{([0-9a-fA-F]{4,6})\}/;
const SURROGATES = /\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/;

/** First emoji of a line: the character itself or its `\u{…}` / surrogate-pair escape. */
export function firstEmoji(line) {
  for (const ch of line) {
    if (inEmojiRange(ch.codePointAt(0))) return ch;
  }
  const braced = BRACED.exec(line);
  if (braced && inEmojiRange(Number.parseInt(braced[1], 16))) return braced[0];
  const pair = SURROGATES.exec(line);
  if (pair) {
    const cp = (Number.parseInt(pair[1], 16) - 0xd800) * 0x400 + (Number.parseInt(pair[2], 16) - 0xdc00) + 0x10000;
    if (inEmojiRange(cp)) return pair[0];
  }
  return null;
}

export const emojiInUi = {
  id: "slop.emoji-in-ui",
  severity: "error",
  fix: "use an icon component from the project set (a human may allow emoji with slop.allowEmoji)",
  scan(ctx) {
    ctx.eachCodeLine((line, text) => {
      const emoji = firstEmoji(text);
      if (emoji) ctx.emit(line, `emoji in UI (${emoji})`);
    });
  },
};
