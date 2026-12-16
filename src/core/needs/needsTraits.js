import { FUNCTIONAL_TRAITS, NEUTRAL_TRAIT_PROFILE } from './balance/balanceParameters.js';
import { buildInterviewTemplate } from './needsPrompts.js';

// The companion did not know the trait: it takes the neutral value.
export const UNKNOWN_TRAIT = 'unknown';

export const TRAIT_KIND = Object.freeze({
  // Decides whether Desire is simulated at all.
  GATE: 'gate',
  // Changes a rate, a weight or a Warning Point of the balance catalog.
  FUNCTIONAL: 'functional',
  // Asked by the Substance Module's own Ask (Ask 3), only with the module on (stage 3).
  SUBSTANCE: 'substance',
});

const SENSITIVITY_NOTES = Object.freeze({ low: 'notice late', high: 'notice early' });
const FREQUENCY_NOTES = Object.freeze({ occasional: 'a few times a month', regular: 'a few times a week', daily: 'every day' });
const TOLERANCE_NOTES = Object.freeze({ low: 'it affects you quickly', high: 'it takes a lot to affect you' });

function defineTrait(kind, values, question, optionNotes = {}) {
  return Object.freeze({ kind, values: Object.freeze([...values]), question, optionNotes: Object.freeze(optionNotes) });
}

function functional(traitId, question, optionNotes) {
  return defineTrait(TRAIT_KIND.FUNCTIONAL, FUNCTIONAL_TRAITS[traitId], question, optionNotes);
}

function substance(traitId, question, optionNotes) {
  return defineTrait(TRAIT_KIND.SUBSTANCE, FUNCTIONAL_TRAITS[traitId], question, optionNotes);
}

// Questions of the Needs Interview, in the order they are asked: three per
// Need (balance 0.8, docs/decisions/needs-traits-refinement.md), after `adult`,
// which gates Desire.
export const NEEDS_TRAITS = Object.freeze({
  adult: defineTrait(TRAIT_KIND.GATE, ['yes', 'no'], 'Are you an adult (18 or older)?'),
  sleepRequirementHours: functional('sleepRequirementHours',
    'How many hours of sleep do you normally need to feel fully rested?'),
  sleepQuality: functional('sleepQuality', 'How would you describe your usual sleep quality?'),
  chronotype: functional('chronotype', 'What is your natural sleep schedule preference?'),
  recoveryCapacity: functional('recoveryCapacity',
    'How would you describe your usual capacity to recover from ordinary physical setbacks?'),
  generalHealth: functional('generalHealth', 'How would you describe your general physical health?'),
  discomfortTolerance: functional('discomfortTolerance', 'How much do minor aches or illnesses usually bother you?',
    { low: 'they bother you a lot', high: 'they barely bother you' }),
  appetite: functional('appetite', 'How big is your usual appetite?'),
  hungerSensitivity: functional('hungerSensitivity', 'How readily do you notice that you are hungry?', SENSITIVITY_NOTES),
  mealPattern: functional('mealPattern', 'What is your usual eating pattern?'),
  fluidNeed: functional('fluidNeed', 'How much do you usually need to drink in a day to feel well?',
    { low: 'about 1.5 liters', normal: 'about 2 liters', high: '2.5 liters or more' }),
  thirstSensitivity: functional('thirstSensitivity', 'How readily do you notice that you are thirsty?', SENSITIVITY_NOTES),
  drinkingHabit: functional('drinkingHabit', 'How often do you usually have something to drink during the day?'),
  bladderCapacity: functional('bladderCapacity',
    'How often do you usually need to use the bathroom compared with most people?',
    { small: 'more often', large: 'less often' }),
  bladderSensitivity: functional('bladderSensitivity', 'How easily do you notice that you need to urinate?',
    SENSITIVITY_NOTES),
  bathroomHabit: functional('bathroomHabit', 'When you feel the need to urinate, do you usually go right away or hold it?'),
  perspiration: functional('perspiration', 'How quickly do you usually start to feel less fresh during the day?'),
  bathingHabit: functional('bathingHabit', 'How often do you normally prefer to take a full bath or shower?'),
  hygieneSensitivity: functional('hygieneSensitivity', 'How much does feeling less than fresh bother you?',
    { low: 'barely', high: 'a lot' }),
  socialNeedIntensity: functional('socialNeedIntensity',
    'How frequently do you usually want meaningful social contact to feel socially satisfied?', {
      very_high: 'several times a day', high: 'daily', moderate: 'every couple of days',
      low: 'every few days', very_low: 'about weekly or less',
    }),
  solitudeComfort: functional('solitudeComfort', 'How comfortable are you spending long periods on your own?'),
  socialPreference: functional('socialPreference', 'Which kind of social setting do you usually prefer?'),
  // Asked only after the companion confirms being an adult.
  libido: functional('libido', 'How would you describe your usual level of sexual desire?'),
  desireAwareness: functional('desireAwareness', 'How readily do you notice your own desire building up?',
    SENSITIVITY_NOTES),
  desireRelief: functional('desireRelief',
    'After intimacy or relieving it on your own, how long does your desire usually stay low?'),
  // Substance Module (P28): frequency and tolerance of each substance, in Ask 3.
  alcoholFrequency: substance('alcoholFrequency', 'How often do you usually drink alcohol?', FREQUENCY_NOTES),
  alcoholTolerance: substance('alcoholTolerance', 'How well do you usually handle alcohol?', TOLERANCE_NOTES),
  cannabisFrequency: substance('cannabisFrequency', 'How often do you usually use cannabis?', FREQUENCY_NOTES),
  cannabisTolerance: substance('cannabisTolerance', 'How well do you usually handle cannabis?', TOLERANCE_NOTES),
  tobaccoFrequency: substance('tobaccoFrequency', 'How often do you usually smoke tobacco?', FREQUENCY_NOTES),
  tobaccoTolerance: substance('tobaccoTolerance', 'How well do you usually handle smoking?', TOLERANCE_NOTES),
});

// Traits of Desire: asked, stored and used only for a confirmed adult.
export const DESIRE_TRAIT_IDS = Object.freeze(['libido', 'desireAwareness', 'desireRelief']);
// Traits of the Substance Module: asked by Ask 3, stored only for a confirmed adult.
export const SUBSTANCE_TRAIT_IDS = Object.freeze(Object.keys(NEEDS_TRAITS)
  .filter((id) => NEEDS_TRAITS[id].kind === TRAIT_KIND.SUBSTANCE));
// The Needs Interview: every trait but those of the Substance Module.
export const INTERVIEW_TRAIT_IDS = Object.freeze(Object.keys(NEEDS_TRAITS)
  .filter((id) => NEEDS_TRAITS[id].kind !== TRAIT_KIND.SUBSTANCE));
const FUNCTIONAL_TRAIT_IDS = Object.freeze(Object.keys(NEEDS_TRAITS).filter((id) => NEEDS_TRAITS[id].kind !== TRAIT_KIND.GATE));

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isTraitValue(traitId, value) {
  return Object.hasOwn(NEEDS_TRAITS, traitId) && (value === UNKNOWN_TRAIT || NEEDS_TRAITS[traitId].values.includes(value));
}

// Desire is simulated, asked about and told only for a companion who confirmed
// being an adult (balance reference 0.7 and the App Library rules of the GUIDE).
export function isDesireEnabled(traitProfile) {
  return traitProfile?.adult === 'yes';
}

export function isNeedEnabled(needId, traitProfile) {
  return needId !== 'desire' || isDesireEnabled(traitProfile);
}

// A stored Trait Profile holds only listed options or `unknown`, and holds
// the Desire and Substance Module traits only for a confirmed adult.
export function isTraitProfile(traitProfile) {
  return isRecord(traitProfile) &&
    Object.entries(traitProfile).every(([id, value]) => isTraitValue(id, value)) &&
    (isDesireEnabled(traitProfile) ||
      [...DESIRE_TRAIT_IDS, ...SUBSTANCE_TRAIT_IDS].every((id) => !Object.hasOwn(traitProfile, id)));
}

// The Needs Interview runs within a window of 5 minutes, spread over several
// short action runs. Each Ask covers a small batch of questions, so the
// companion answers it quickly, and a question left out or unreadable is asked
// once more before it stays `unknown`.
export const INTERVIEW_WINDOW_MS = 5 * 60_000;
export const INTERVIEW_BATCH_SIZE = 7;
export const INTERVIEW_MAX_TRAIT_ASKS = 2;

// Interview questions the companion is asked: the Desire traits only for a
// confirmed adult.
export function getInterviewTraitIds(traitProfile) {
  return INTERVIEW_TRAIT_IDS.filter((id) => !DESIRE_TRAIT_IDS.includes(id) || isDesireEnabled(traitProfile));
}

// Interview questions still without an answer. The Desire traits wait for
// `adult: yes`; the Substance Module asks its own.
export function getPendingInterviewTraits(traitProfile) {
  return getInterviewTraitIds(traitProfile).filter((id) => !Object.hasOwn(traitProfile, id));
}

// The functional profile the balance catalog computes with: the neutral value
// in place of `unknown` (`none` for a substance's frequency, P29), and an absent
// libido unless Desire is enabled. The catalog resolves rates, weights and
// Warning Points from it at calculation time.
export function resolveNeedsTraits(traitProfile) {
  const resolved = Object.fromEntries(FUNCTIONAL_TRAIT_IDS.map((id) => {
    const value = traitProfile?.[id];
    return [id, NEEDS_TRAITS[id].values.includes(value) ? value : NEUTRAL_TRAIT_PROFILE[id]];
  }));
  if (!isDesireEnabled(traitProfile)) resolved.libido = 'absent';
  return resolved;
}

function describeNotes(traitId) {
  const { optionNotes } = NEEDS_TRAITS[traitId];
  return Object.entries(optionNotes).map(([value, note]) => `${value}: ${note}`).join(', ');
}

// Cloze template (T2): the keys and options of today, in the common block.
export function buildInterviewPrompt(traitIds) {
  return buildInterviewTemplate(traitIds.map((id) => ({
    id, question: NEEDS_TRAITS[id].question, notes: describeNotes(id), options: NEEDS_TRAITS[id].values,
  })));
}

function normalizeTraitValue(traitId, value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (text === UNKNOWN_TRAIT) return UNKNOWN_TRAIT;
  const { values } = NEEDS_TRAITS[traitId];
  if (values.includes(text)) return text;
  // A numeric option may come back as text, such as "8".
  if (typeof text === 'string' && /^\d+$/u.test(text) && values.includes(Number(text))) return Number(text);
  return null;
}

// Reads an answer to the Interview: each requested key with one of its options
// or `unknown`, regardless of case and surrounding spaces; an exact key takes
// precedence over a variant. Omitted keys and other values are left out.
export function readInterviewAnswer(traitIds, response) {
  if (!isRecord(response)) return {};
  const answers = new Map();
  for (const [key, value] of Object.entries(response)) {
    const normalizedKey = key.trim().toLowerCase();
    const traitId = traitIds.find((id) => id.toLowerCase() === normalizedKey);
    if (traitId !== undefined && (!answers.has(traitId) || key === traitId)) answers.set(traitId, value);
  }
  return Object.fromEntries([...answers].flatMap(([traitId, value]) => {
    const option = normalizeTraitValue(traitId, value);
    return option === null ? [] : [[traitId, option]];
  }));
}
