/**
 * slop.emoji-in-ui — emoji used as icons or decoration in UI files.
 */
// Emoji_Presentation only: a character that renders as emoji by itself (✨ 🚀 💡 ⭐). Text glyphs that share the old
// code-point ranges (✓ → © ® ™) are not emoji; one forced into emoji presentation with U+FE0F (`©️`) still is.
const EMOJI = /\p{Emoji_Presentation}/u;
const TEXT_EMOJI = /\p{Emoji}\uFE0F/u;
const inEmojiRange = (cp) => EMOJI.test(String.fromCodePoint(cp));
const BRACED = /\\u\{([0-9a-fA-F]{4,6})\}/;
const SURROGATES = /\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/;

/** First emoji of a line: the character itself or its `\u{…}` / surrogate-pair escape. */
export function firstEmoji(line) {
  let i = 0;
  for (const ch of line) {
    if (inEmojiRange(ch.codePointAt(0))) return ch;
    const withSelector = line.slice(i, i + ch.length + 1);
    if (TEXT_EMOJI.test(withSelector)) return withSelector;
    i += ch.length;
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
