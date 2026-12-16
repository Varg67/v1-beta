import { FUNCTIONAL_TRAITS, NEUTRAL_TRAIT_PROFILE } from './balance/balanceParameters.js';
import { buildInterviewTemplate } from './needsPrompts.js';
import { matchOption } from './needsOptions.js';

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

// Each option the companion is shown: the word it picks, what it means, and
// the value of the balance catalog it stands for. The words say which way a
// scale runs ("late", "bothers_me_a_lot"), so the companion never has to guess
// what "low" means for a trait (docs: "Entrevista fechada da Kin").
function option(label, note = '', value = label) {
  return Object.freeze({ label, note, value });
}

function defineTrait(kind, values, question, options) {
  const shown = options ?? values.map((value) => option(String(value), '', value));
  const mapped = shown.map(({ value }) => value);
  if (mapped.length !== values.length || values.some((value) => !mapped.includes(value))) {
    throw new TypeError(`The options of "${question}" do not cover the trait's values.`);
  }
  return Object.freeze({ kind, values: Object.freeze([...values]), question, options: Object.freeze(shown) });
}

function functional(traitId, question, options) {
  return defineTrait(TRAIT_KIND.FUNCTIONAL, FUNCTIONAL_TRAITS[traitId], question, options);
}

function substance(traitId, question, options) {
  return defineTrait(TRAIT_KIND.SUBSTANCE, FUNCTIONAL_TRAITS[traitId], question, options);
}

// When a signal (hunger, thirst, the need to pee, desire) gets the companion's attention.
const NOTICE_OPTIONS = Object.freeze([
  option('late', 'only when it is strong', 'low'),
  option('average', 'like most people', 'normal'),
  option('early', 'at the first small signs', 'high'),
]);
const FREQUENCY_OPTIONS = Object.freeze([
  option('never', '', 'none'),
  option('a_few_times_a_month', '', 'occasional'),
  option('a_few_times_a_week', '', 'regular'),
  option('daily', 'every day'),
]);
const TOLERANCE_OPTIONS = Object.freeze([
  option('quickly', 'a little affects you', 'low'),
  option('average', 'like most people', 'normal'),
  option('it_takes_a_lot', 'it takes a lot to affect you', 'high'),
]);

// Questions of the Needs Interview, in the order they are asked: three per
// Need (balance 0.8, docs/decisions/needs-traits-refinement.md), after `adult`,
// which gates Desire.
export const NEEDS_TRAITS = Object.freeze({
  adult: defineTrait(TRAIT_KIND.GATE, ['yes', 'no'], 'Are you 18 or older?'),
  sleepRequirementHours: functional('sleepRequirementHours',
    'How many hours of sleep do you need per night to feel fully rested?'),
  sleepQuality: functional('sleepQuality', 'How well do you usually sleep?', [
    option('poor', 'you often wake during the night or wake up tired'),
    option('normal', 'you usually sleep through and wake mostly rested'),
    option('good', 'you fall asleep easily, sleep deeply and wake fully rested'),
  ]),
  chronotype: functional('chronotype', 'What is your natural sleep schedule?', [
    option('early_bird', 'asleep before 22:00, up before 6:30'),
    option('intermediate', 'asleep around 23:00, up around 07:00'),
    option('night_owl', 'asleep after midnight, up late'),
  ]),
  recoveryCapacity: functional('recoveryCapacity',
    'When you catch a cold or get a small injury, how fast do you recover compared with most people?', [
      option('slow', 'slower than most people', 'low'),
      option('average', 'like most people', 'normal'),
      option('fast', 'faster than most people', 'high'),
    ]),
  generalHealth: functional('generalHealth', 'How is your general physical health?', [
    option('poor', 'you are often ill or have a condition that limits you'),
    option('normal', 'you have an occasional minor illness'),
    option('good', 'you are rarely ill and feel fit'),
  ]),
  discomfortTolerance: functional('discomfortTolerance', 'How much do minor aches or a cold bother you?', [
    option('bothers_me_a_lot', '', 'low'),
    option('average', 'like most people', 'normal'),
    option('barely_bothers_me', '', 'high'),
  ]),
  appetite: functional('appetite', 'How much do you usually eat compared with most adults?', [
    option('small', 'less than most; small portions satisfy you'),
    option('normal', 'about the same as most adults'),
    option('large', 'more than most; you need big portions'),
  ]),
  hungerSensitivity: functional('hungerSensitivity', 'When does hunger get your attention?', NOTICE_OPTIONS),
  mealPattern: functional('mealPattern', 'How do you usually eat during the day?', [
    option('few_large_meals', '1 or 2 big meals'),
    option('regular_meals', 'about 3 meals at set times'),
    option('frequent_small_meals', '5 or more small meals or snacks'),
    option('irregular', 'no fixed times'),
  ]),
  fluidNeed: functional('fluidNeed', 'How much do you need to drink in a day to feel well?', [
    option('low', 'about 1.5 liters'),
    option('normal', 'about 2 liters'),
    option('high', '2.5 liters or more'),
  ]),
  thirstSensitivity: functional('thirstSensitivity', 'When does thirst get your attention?', NOTICE_OPTIONS),
  drinkingHabit: functional('drinkingHabit', 'How often do you drink something during the day?', [
    option('rarely', 'a few times a day; you often forget', 'infrequent'),
    option('regular', 'with meals and a few times between'),
    option('often', 'you sip all day, a drink always at hand', 'frequent'),
  ]),
  bladderCapacity: functional('bladderCapacity', 'Compared with most people, how often do you need to pee?', [
    option('more_often', '', 'small'),
    option('average', 'like most people', 'normal'),
    option('less_often', '', 'large'),
  ]),
  bladderSensitivity: functional('bladderSensitivity', 'When does the need to pee get your attention?', NOTICE_OPTIONS),
  bathroomHabit: functional('bathroomHabit', 'When you feel the need to pee, what do you usually do?', [
    option('right_away', 'you go at once', 'goes_early'),
    option('soon', 'you go within a while', 'regular'),
    option('hold_it', 'you wait until it is convenient', 'holds_it'),
  ]),
  perspiration: functional('perspiration', 'On an ordinary day without exercise, how fast do you stop feeling fresh?', [
    option('slow', 'you still feel fresh at the end of the day'),
    option('normal', 'by the evening'),
    option('fast', 'within a few hours; you sweat easily'),
  ]),
  bathingHabit: functional('bathingHabit', 'How often do you prefer to take a full bath or shower?'),
  hygieneSensitivity: functional('hygieneSensitivity', 'How much does feeling less than fresh bother you?', [
    option('barely', '', 'low'),
    option('average', 'like most people', 'normal'),
    option('a_lot', '', 'high'),
  ]),
  socialNeedIntensity: functional('socialNeedIntensity', 'How often do you need real social contact to feel satisfied?', [
    option('several_times_a_day', '', 'very_high'),
    option('daily', '', 'high'),
    option('every_couple_of_days', '', 'moderate'),
    option('every_few_days', '', 'low'),
    option('weekly_or_less', '', 'very_low'),
  ]),
  solitudeComfort: functional('solitudeComfort', 'How do you feel after a whole day alone?', [
    option('lonely', 'you miss people quickly', 'low'),
    option('fine', 'it does not bother you either way', 'normal'),
    option('happy', 'you enjoy long time alone', 'high'),
  ]),
  socialPreference: functional('socialPreference', 'Which social setting do you prefer?', [
    option('one_to_one', 'one person at a time'),
    option('small_group', '2 to 5 people'),
    option('large_group', '6 or more, parties'),
    option('flexible', 'no clear preference'),
  ]),
  // Asked only after the companion confirms being an adult.
  libido: functional('libido', 'How often do you usually feel sexual desire?', [
    option('several_times_a_day', '', 'very_high'),
    option('about_daily', '', 'high'),
    option('a_few_times_a_week', '', 'moderate'),
    option('a_few_times_a_month', '', 'low'),
    option('rarely', '', 'very_low'),
    option('never', '', 'absent'),
  ]),
  desireAwareness: functional('desireAwareness', 'When does your own desire building up get your attention?', NOTICE_OPTIONS),
  desireRelief: functional('desireRelief', 'After sexual release, how soon does desire start to return?', [
    option('within_hours', '', 'short'),
    option('about_a_day', '', 'normal'),
    option('several_days', '', 'long'),
  ]),
  // Substance Module (P28): frequency and tolerance of each substance, in Ask 3.
  alcoholFrequency: substance('alcoholFrequency', 'How often do you drink alcohol?', FREQUENCY_OPTIONS),
  alcoholTolerance: substance('alcoholTolerance', 'How quickly does alcohol affect you?', TOLERANCE_OPTIONS),
  cannabisFrequency: substance('cannabisFrequency', 'How often do you use cannabis?', FREQUENCY_OPTIONS),
  cannabisTolerance: substance('cannabisTolerance', 'How quickly does cannabis affect you?', TOLERANCE_OPTIONS),
  tobaccoFrequency: substance('tobaccoFrequency', 'How often do you smoke tobacco?', FREQUENCY_OPTIONS),
  tobaccoTolerance: substance('tobaccoTolerance', 'How quickly does smoking affect you?', TOLERANCE_OPTIONS),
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

// Closed template: each question with its options and what they mean.
export function buildInterviewPrompt(traitIds) {
  return buildInterviewTemplate(traitIds.map((id) => ({
    id, question: NEEDS_TRAITS[id].question, options: NEEDS_TRAITS[id].options,
  })));
}

// The companion's word, or the catalog value itself (as answered before the
// closed Interview), read as the value it stands for.
function normalizeTraitValue(traitId, value) {
  const { options, values } = NEEDS_TRAITS[traitId];
  const labels = options.map(({ label }) => label);
  const picked = matchOption(value, [...labels, UNKNOWN_TRAIT]);
  if (picked === UNKNOWN_TRAIT) return UNKNOWN_TRAIT;
  if (picked !== null) return options[labels.indexOf(picked)].value;
  return matchOption(value, values);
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
