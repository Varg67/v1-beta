// Reads a companion's answer as one of the options it was shown. A companion
// may write an option the way it would say it: another case, spaces or hyphens
// for underscores ("small group"), a plural ("small groups"), the brackets of
// the template ("[high]"), or a usual word for the middle option ("medium" for
// "normal" or "moderate"). Anything else is not an option.

// Words a companion uses for the middle of a scale: they stand for whichever of
// them the options hold, when they hold exactly one.
const MIDDLE_WORDS = Object.freeze(['normal', 'moderate', 'medium', 'average']);

function normalizeWord(value) {
  return value.trim().toLowerCase()
    .replace(/^["'[<(]+|["'\]>).]+$/gu, '')
    .trim()
    .replace(/[\s-]+/gu, '_');
}

export function matchOption(value, options) {
  if (typeof value === 'number') return options.includes(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = normalizeWord(value);
  if (options.includes(text)) return text;
  // A numeric option may come back as text, such as "8".
  if (/^\d+$/u.test(text) && options.includes(Number(text))) return Number(text);
  if (text.endsWith('s') && options.includes(text.slice(0, -1))) return text.slice(0, -1);
  if (MIDDLE_WORDS.includes(text)) {
    const middle = options.filter((option) => MIDDLE_WORDS.includes(option));
    if (middle.length === 1) return middle[0];
  }
  return null;
}
