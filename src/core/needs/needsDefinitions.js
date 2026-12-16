import {
  ALCOHOL_STRENGTHS, BEVERAGE_FACTORS, CANNABIS_DOSE_UNITS, CANNABIS_METHODS, DESIRE_AROUSAL_CAUSES, DESIRE_AROUSAL_EFFECTS, DESIRE_COOLED_EFFECTS, DESIRE_RELIEF_CAUSES,
  DESIRE_RELIEF_EFFECTS, getBalanceBands, HEALTH_EFFECTS, HYGIENE_CARE_EFFECTS, HYGIENE_SOILED_CAUSES,
  HYGIENE_SOILED_EFFECTS, MEAL_EFFECTS, resolveBalanceBand, resolveBalanceGrade, SOCIAL_EFFECTS, SUBSTANCE_IDS,
} from './balance/balanceParameters.js';

export { SUBSTANCE_IDS };

export const NEED_POLARITY = Object.freeze({
  HIGHER_IS_BETTER: 'higher_is_better',
  HIGHER_IS_PRESSURE: 'higher_is_pressure',
});

export const DELTA_TYPE = Object.freeze({ TEMPORAL: 'temporal', ACTIVITY: 'activity' });
export const HOUR_MS = 60 * 60 * 1000;

const BETTER = NEED_POLARITY.HIGHER_IS_BETTER;
const PRESSURE = NEED_POLARITY.HIGHER_IS_PRESSURE;

function defineNeed(needId, defaultValue, polarity, polarQuestion) {
  return Object.freeze({ needId, minValue: 0, maxValue: 100, defaultValue, polarity, polarQuestion });
}

// Rates, effects and Warning Points come from the balance catalog
// (balance/balanceParameters.js). Polar questions follow the balance reference
// 0.7, with those of Desire and Hygiene of balance 0.8; the prompt states the
// Need Period they refer to.
export const NEED_DEFINITIONS = Object.freeze({
  // Energy starts at 100 (balance 0.8): with 80 a night's sleep only repaid the day.
  energy: defineNeed('energy', 100, BETTER, 'Did you sleep at any time during this period?'),
  health: defineNeed('health', 100, BETTER, 'Did any new event meaningfully worsen or improve your physical condition?'),
  satiety: defineNeed('satiety', 85, BETTER, 'Have you eaten anything, including a meal-replacement drink?'),
  hydration: defineNeed('hydration', 85, BETTER, 'Have you consumed any beverages?'),
  bladder: defineNeed('bladder', 15, PRESSURE, 'Have you urinated?'),
  desire: defineNeed('desire', 20, PRESSURE, 'Has anything changed your level of desire in this period, such as ' +
    'flirting, a date, intimacy with a partner or relieving it on your own?'),
  hygiene: defineNeed('hygiene', 90, BETTER,
    'Have you washed or cared for your hygiene, or gotten sweaty or dirty, in this period?'),
  social: defineNeed('social', 80, BETTER,
    'Did any social interaction, with anyone, meaningfully affect how socially satisfied you feel?'),
});
export const NEED_IDS = Object.freeze(Object.keys(NEED_DEFINITIONS));

// Substance Module (stage 3): the substances asked about in the assessments,
// each with its Polar question (P4, P47). Alcohol is asked about every cycle
// for a companion who drinks (P46).
export const SUBSTANCE_POLAR_QUESTIONS = Object.freeze({
  alcohol: 'Have you drunk any alcohol in this period?',
  cannabis: 'Have you used cannabis in this period?',
  tobacco: 'Have you smoked in this period?',
});
export const ASSESSED_SUBSTANCE_IDS = Object.freeze(Object.keys(SUBSTANCE_POLAR_QUESTIONS));
// Assessment Subjects: what a Polar and a Closed Assessment ask about, the
// Needs and the substances in use. Each has its own period.
export const ASSESSMENT_SUBJECT_IDS = Object.freeze([...NEED_IDS, ...ASSESSED_SUBSTANCE_IDS]);

export function isSubstanceSubject(subjectId) {
  return ASSESSED_SUBSTANCE_IDS.includes(subjectId);
}

// A companion who drinks reports alcohol under `alcohol`, so Hydration asks
// only about the other beverages (P49). While asleep, Energy asks whether the
// companion woke up during the period.
const HYDRATION_POLAR_WITH_ALCOHOL = 'Have you consumed any non-alcoholic beverages?';
export const ENERGY_POLAR_ASLEEP = 'Did you wake up at any time during this period?';

export function getPolarQuestion(subjectId, { alcoholAsked = false, energyAsleep = false } = {}) {
  if (subjectId === 'energy' && energyAsleep) return ENERGY_POLAR_ASLEEP;
  if (subjectId === 'hydration' && alcoholAsked) return HYDRATION_POLAR_WITH_ALCOHOL;
  return isSubstanceSubject(subjectId) ? SUBSTANCE_POLAR_QUESTIONS[subjectId] : NEED_DEFINITIONS[subjectId].polarQuestion;
}

// ---- Closed Assessment items (T2) ----

export const HYDRATION_VOLUMES_ML = Object.freeze([50, 100, 150, 250, 330, 500, 1000]);
export const SLEEP_TRANSITIONS = Object.freeze({ fell_asleep: 'sleeping', woke_up: 'awake' });

function defineKind(type, fields, balanceFields = Object.keys(fields), fixedFields = null) {
  return Object.freeze({
    type,
    fields: Object.freeze(Object.fromEntries(Object.entries(fields).map(([field, options]) => [field, Object.freeze(options)]))),
    balanceFields: Object.freeze(balanceFields),
    fixedFields: fixedFields === null ? null : Object.freeze({ ...fixedFields }),
  });
}

// A Need with one kind of item: its fields need no `type`.
function defineItem(activity, request, kind) {
  return Object.freeze({ activity, request, typed: false, kinds: Object.freeze({ [kind.type]: kind }) });
}

// A Need with several kinds of item (balance 0.8): each item names its kind in
// `type` and fills only that kind's fields. An item that carries a retired
// field of an earlier template is discarded: its meaning is no longer known.
function defineTypedItem(activity, request, kinds, retiredFields = [], typeAliasField = null) {
  return Object.freeze({
    activity, request, typed: true, kinds: Object.freeze(kinds), retiredFields: Object.freeze(retiredFields), typeAliasField,
  });
}

// The item a companion lists for each Need in the Closed Assessment: its kinds,
// each with the fields it fills besides its local time `at` and the balance
// event it becomes, and the request shown in the prompt. The app adds the
// activity, the status and the instant. Energy's activity is the transition itself.
export const CLOSED_ITEMS = Object.freeze({
  energy: defineItem(null, 'each time you fell asleep or woke up, or [] if you slept through the whole period',
    defineKind('sleep_state', { transition: Object.keys(SLEEP_TRANSITIONS) }, [])),
  health: defineItem('health_change', 'each new event that worsened or improved your physical condition',
    defineKind('health_change', { category: Object.keys(HEALTH_EFFECTS).filter((category) => HEALTH_EFFECTS[category] !== 0) })),
  satiety: defineItem('eating', 'what you ate', defineKind('meal', { mealSize: Object.keys(MEAL_EFFECTS) })),
  hydration: defineItem('drinking', 'what you drank',
    defineKind('drink', { beverageType: Object.keys(BEVERAGE_FACTORS), volumeMl: HYDRATION_VOLUMES_ML })),
  bladder: defineItem('urinating', 'each time you urinated', defineKind('urination', {})),
  desire: defineTypedItem('desire_change', 'each change in your desire, as one of these items', {
    arousal: defineKind('desire_arousal', { cause: DESIRE_AROUSAL_CAUSES, magnitude: Object.keys(DESIRE_AROUSAL_EFFECTS) }),
    relief: defineKind('desire_relief', { cause: DESIRE_RELIEF_CAUSES, satisfaction: Object.keys(DESIRE_RELIEF_EFFECTS) }),
    cooled: defineKind('desire_cooled', { magnitude: Object.keys(DESIRE_COOLED_EFFECTS) }),
  }, ['direction']),
  hygiene: defineTypedItem('hygiene_care',
    'each time you washed or cared for your hygiene, or got sweaty or dirty, as one of these items', {
      care: defineKind('hygiene', { category: [...Object.keys(HYGIENE_CARE_EFFECTS), 'full_bath'] }),
      soiled: defineKind('hygiene_soiled', { cause: HYGIENE_SOILED_CAUSES, magnitude: Object.keys(HYGIENE_SOILED_EFFECTS) }),
    }),
  social: defineItem('socializing', 'each interaction that affected how socially satisfied you feel',
    defineKind('social', { socialEffect: Object.keys(SOCIAL_EFFECTS) })),
  // Alcoholic drinks are the `drink` event of Hydration, listed only here (P47, P48),
  // typed by beverage so spirits only offer 50 or 100 ml.
  alcohol: defineTypedItem('drinking', 'each alcoholic drink you had, as one of these items', {
    beer: defineKind('drink', { volumeMl: [250, 330, 500, 1000] }, ['volumeMl'], { beverageType: 'beer' }),
    wine: defineKind('drink', { volumeMl: [100, 150, 250, 500] }, ['volumeMl'], { beverageType: 'wine' }),
    spirits: defineKind('drink', { volumeMl: [50, 100] }, ['volumeMl'], { beverageType: 'spirits' }),
  }, [], 'beverageType'),
  cannabis: defineItem('cannabis_use', 'each time you used cannabis',
    defineKind('cannabis_use', { method: CANNABIS_METHODS, dose: Object.keys(CANNABIS_DOSE_UNITS) })),
  tobacco: defineItem('tobacco_use', 'each cigarette you smoked', defineKind('tobacco_use', {})),
});

const ALCOHOLIC_BEVERAGES = Object.freeze(Object.keys(ALCOHOL_STRENGTHS));

const HYDRATION_REQUEST_WITH_ALCOHOL = 'what you drank, other than alcohol';
const HYDRATION_BEVERAGES = Object.freeze(CLOSED_ITEMS.hydration.kinds.drink.fields.beverageType
  .filter((type) => !ALCOHOLIC_BEVERAGES.includes(type)));

// The Closed items of a companion. Hydration never offers an alcoholic drink:
// they are listed under `alcohol`, asked only with the Substance Module on and
// an alcohol frequency other than `none` (P48). For such a companion the
// Hydration request names the other beverages (P49).
export function resolveClosedItems({ alcoholAsked = false } = {}) {
  return Object.freeze({
    ...CLOSED_ITEMS,
    hydration: defineItem('drinking', alcoholAsked ? HYDRATION_REQUEST_WITH_ALCOHOL : CLOSED_ITEMS.hydration.request,
      defineKind('drink', { beverageType: HYDRATION_BEVERAGES, volumeMl: HYDRATION_VOLUMES_ML })),
  });
}
// Sleep State of a companion: confirmed by the companion, never presumed. It
// starts awake and changes only with a confirmed answer. The balance engine's
// own SLEEP_STATES (balance/balanceParameters.js) also holds `unknown`, which
// a stored record or journal never does.
export const CONFIRMED_SLEEP_STATES = Object.freeze(['awake', 'sleeping']);
export const RECONCILIATION_CYCLE_COUNT = 3;
export const RECONCILIATION_ASLEEP_CYCLE_COUNT = 6;
export const NEED_TELL_TTL_HOURS = 24;
export const NEED_TELL_RENEWAL_HOURS = 1;
// Hours a Needs Cycle may recover after missed or unconfirmed runs, and the
// longest time a worsening Tell is held while assessments stay unconfirmed.
export const NEEDS_MAX_CATCH_UP_HOURS = 24;
// A confirmed sleep holds the warnings that would not wake anyone for at most
// this long after it started: a longer one is no longer a reliable state.
export const NEEDS_SLEEP_HOLD_MAX_HOURS = 24;
// Safeguard for periods without a confirmed assessment, measured from their start:
// normal decay up to the floor threshold, decay bounded by a floor up to the
// freeze threshold, and no further change after it.
export const NEEDS_UNCONFIRMED_FLOOR_AFTER_HOURS = 3;
export const NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS = 12;
// Longest Need Period: each Need is asked about the time since it was last
// assessed, at most this many hours back (T2).
export const NEEDS_PERIOD_MAX_HOURS = 12;
// A recovered Closed Assessment accepts one event per this many hours, up to the maximum.
export const NEEDS_RECOVERY_HOURS_PER_EVENT = 3;
export const NEEDS_MAX_RECOVERY_EVENTS = 3;
// Events one Closed Assessment may ask for across all its Needs. Up to 15 total
// items across all 11 subjects keeps the formatted answer under the ~1,900-char
// Ask budget. The baseline target is 10, growing up to the hard cap 15 to fit
// the minimums below.
export const NEEDS_MAX_CLOSED_EVENTS = 10;
export const NEEDS_MAX_CLOSED_TOTAL_ITEMS = 15;
// Items a Need always accepts per period, whatever its length: a pair of sleep
// transitions (a nap), three drinks, two bathroom visits, a rise in desire and
// its relief, sweat and the bath after it (P26), two alcoholic drinks (P50)
// and two cigarettes (P6). One
// for the others. Hydration takes three: with two, drinks were still lost in
// periods of five or six hours (harness of balance 0.8, stage 1).
export const NEEDS_MIN_CLOSED_EVENTS = Object.freeze({
  energy: 2, hydration: 3, bladder: 2, desire: 2, hygiene: 2, alcohol: 2, tobacco: 2,
});
// Reasons for a `skipped` Communication Result decided by the Needs layer, not by the Communication Service.
export const NEEDS_SKIP_REASON = Object.freeze({
  RUN_BUDGET_EXHAUSTED: 'RUN_BUDGET_EXHAUSTED',
  KIN_ROSTER_UNAVAILABLE: 'KIN_ROSTER_UNAVAILABLE',
});

export function clampNeedValue(value) {
  if (!Number.isFinite(value)) throw new TypeError('Need values must be finite.');
  return Math.max(0, Math.min(100, value));
}

// Initial Need Value at the end of the Interview. Desire starts at 0 when the
// companion's libido is absent, which is also the case while Desire is off.
export function resolveInitialValue(needId, traits) {
  return needId === 'desire' && traits.libido === 'absent' ? 0 : NEED_DEFINITIONS[needId].defaultValue;
}

// ---- Need Bands and Need Grades ----

const GRADE_SEVERITY = Object.freeze({ optimal: 0, good: 1, moderate: 2, low: 3, critical: 4 });

// Each Need Band of the balance reference 0.7 with its Need Grade: one of the
// five global levels, from optimal to critical, that order severity and
// colour the Screen.
const BAND_GRADES = Object.freeze(Object.fromEntries(NEED_IDS.map((needId) => [needId, Object.freeze(
  Object.fromEntries(getBalanceBands(needId).map(({ band, start }) => [band, resolveBalanceGrade(needId, start)])),
)])));

export function resolveNeedBand(needId, value) {
  return resolveBalanceBand(needId, value);
}

export function resolveNeedGrade(needId, value) {
  return resolveBalanceGrade(needId, value);
}

export function isNeedBand(needId, band) {
  return Object.hasOwn(BAND_GRADES, needId) && typeof band === 'string' && Object.hasOwn(BAND_GRADES[needId], band);
}

export function resolveBandSeverity(needId, band) {
  return GRADE_SEVERITY[BAND_GRADES[needId][band]];
}

// ---- Need Status Tells ----
// The warnings and their texts are in needsWarnings.js and needsTells.js.

// Whether told `tellId` is worse than `referenceTellId`, by the severity of
// their bands. Nothing told (null) is never worse; anything told is worse than nothing.
export function isWorseWarning(needId, tellId, referenceTellId) {
  if (tellId === null) return false;
  return referenceTellId === null || resolveBandSeverity(needId, tellId) > resolveBandSeverity(needId, referenceTellId);
}

// ---- Unconfirmed safeguard ----

// Worst value an unconfirmed Need may reach from `baselineValue`: the far end of
// the band next to the baseline's band, on the worse side. The start of a band
// belongs to it, so a pressure Need stops one point before the following band.
export function resolveUnconfirmedLimit(needId, baselineValue) {
  const bands = getBalanceBands(needId);
  const index = bands.findLastIndex(({ start }) => baselineValue >= start);
  if (NEED_DEFINITIONS[needId].polarity === PRESSURE) {
    const following = bands[index + 2];
    return following ? following.start - 1 : 100;
  }
  return bands[Math.max(index - 1, 0)].start;
}

// The worse of two values of a Need.
export function worseNeedValue(needId, first, second) {
  return NEED_DEFINITIONS[needId].polarity === PRESSURE ? Math.max(first, second) : Math.min(first, second);
}

// Bounds `value` so that it is no worse than `limit`.
export function applyUnconfirmedLimit(needId, value, limit) {
  return NEED_DEFINITIONS[needId].polarity === PRESSURE ? Math.min(value, limit) : Math.max(value, limit);
}
