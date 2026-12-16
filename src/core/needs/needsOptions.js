// Reads a companion's answer as one of the options it was shown. A companion
// may write an option the way it would say it: another case, spaces or hyphens
// for underscores ("small group"), a plural ("small groups"), the brackets of
// the template ("[high]"), or a usual word for the middle option ("medium" for
// "normal" or "moderate"), a usual name for an option ("coffee" for
// "coffee_tea", "shower" for "full_bath"). Anything else is not an option.
// A volume is read by matchVolume, which also takes its unit ("500ml", "0.5 L").

// Words a companion uses for the middle of a scale: they stand for whichever of
// them the options hold, when they hold exactly one.
const MIDDLE_WORDS = Object.freeze(['normal', 'moderate', 'medium', 'average']);

// Usual names for an option: each stands for it only where it is offered.
const SYNONYMS = Object.freeze({
  coffee: 'coffee_tea', tea: 'coffee_tea', 'coffee/tea': 'coffee_tea', 'coffee_or_tea': 'coffee_tea', espresso: 'coffee_tea',
  latte: 'coffee_tea', cappuccino: 'coffee_tea',
  soda: 'soft_drink', cola: 'soft_drink', coke: 'soft_drink', pop: 'soft_drink',
  shower: 'full_bath', bath: 'full_bath', bathe: 'full_bath', full_wash: 'full_bath',
  meal: 'regular_meal', regular: 'regular_meal', normal_meal: 'regular_meal', medium_meal: 'regular_meal',
  breakfast: 'regular_meal', lunch: 'regular_meal', dinner: 'regular_meal', medium: 'regular_meal',
  normal: 'regular_meal', average: 'regular_meal',
  big_meal: 'large_meal', large: 'large_meal', big: 'large_meal', feast: 'large_meal',
  light: 'light_meal', small_meal: 'light_meal',
  bite: 'small_bite',
});

const VOLUME = /^(\d+(?:[.,]\d+)?)_*(ml|milliliters?|millilitres?|cl|l|liters?|litres?)?$/u;
const UNIT_ML = Object.freeze({ ml: 1, cl: 10, l: 1000 });

// A volume in millilitres written as a number with or without its unit, or null.
function readVolume(text) {
  const match = VOLUME.exec(text);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  const unit = match[2] === undefined ? 'ml' : match[2].startsWith('m') ? 'ml' : match[2].startsWith('c') ? 'cl' : 'l';
  return Number.isFinite(amount) && amount > 0 ? amount * UNIT_ML[unit] : null;
}

// The offered volume closest to `volume`, when it is within half to twice it.
function closestVolume(volume, options) {
  const volumes = options.filter((option) => typeof option === 'number');
  if (!volumes.length || volume === null) return null;
  const closest = volumes.reduce((best, option) => (Math.abs(option - volume) < Math.abs(best - volume) ? option : best));
  return closest / volume <= 2 && volume / closest <= 2 ? closest : null;
}

function normalizeWord(value) {
  return value.trim().toLowerCase()
    .replace(/^["'[<(]+|["'\]>).!]+$/gu, '')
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
  const singular = text.endsWith('s') ? text.slice(0, -1) : null;
  if (singular !== null && options.includes(singular)) return singular;
  if (MIDDLE_WORDS.includes(text)) {
    const middle = options.filter((option) => MIDDLE_WORDS.includes(option));
    if (middle.length === 1) return middle[0];
    if (middle.length > 1) return null;
  }
  for (const word of [text, singular]) {
    const synonym = word === null ? undefined : SYNONYMS[word];
    if (synonym !== undefined && options.includes(synonym)) return synonym;
  }
  return null;
}

// One of the volumes in millilitres of `options`: a number or a text with or
// without its unit ("500ml", "0.5 L", "33 cl"), taken as the closest volume
// offered when it is within half to twice it. Null for anything else.
export function matchVolume(value, options) {
  if (typeof value === 'number') return closestVolume(value, options);
  if (typeof value !== 'string') return null;
  return closestVolume(readVolume(normalizeWord(value)), options);
}
