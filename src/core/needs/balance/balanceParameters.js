export const BALANCE_VERSION = '0.8';
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_HOURS = 24;
export const NEED_IDS = Object.freeze(['energy', 'health', 'satiety', 'hydration', 'bladder', 'desire', 'hygiene', 'social']);

const SENSITIVITY = Object.freeze(['low', 'normal', 'high']);
const SIZE = Object.freeze(['small', 'normal', 'large']);
const QUALITY = Object.freeze(['poor', 'normal', 'good']);
const INTENSITY = Object.freeze(['very_high', 'high', 'moderate', 'low', 'very_low']);
const FREQUENCY = Object.freeze(['none', 'occasional', 'regular', 'daily']);

// Balance 0.8: three traits per Need, all functional (docs/decisions/needs-traits-refinement.md).
// Each answers a different question: how much the body needs (rate), when the
// companion notices (Warning Point) and when the habit asks (its offset).
export const FUNCTIONAL_TRAITS = Object.freeze({
  sleepRequirementHours: Object.freeze([6, 7, 8, 9, 10]),
  sleepQuality: QUALITY,
  chronotype: Object.freeze(['early_bird', 'intermediate', 'night_owl']),
  recoveryCapacity: SENSITIVITY,
  generalHealth: QUALITY,
  discomfortTolerance: SENSITIVITY,
  appetite: SIZE,
  hungerSensitivity: SENSITIVITY,
  mealPattern: Object.freeze(['few_large_meals', 'regular_meals', 'frequent_small_meals', 'irregular']),
  fluidNeed: SENSITIVITY,
  thirstSensitivity: SENSITIVITY,
  drinkingHabit: Object.freeze(['infrequent', 'regular', 'frequent']),
  bladderCapacity: SIZE,
  bladderSensitivity: SENSITIVITY,
  bathroomHabit: Object.freeze(['goes_early', 'regular', 'holds_it']),
  libido: Object.freeze([...INTENSITY, 'absent']),
  desireAwareness: SENSITIVITY,
  desireRelief: Object.freeze(['short', 'normal', 'long']),
  perspiration: Object.freeze(['slow', 'normal', 'fast']),
  bathingHabit: Object.freeze(['every_other_day', 'daily', 'twice_daily', 'three_times_daily']),
  hygieneSensitivity: SENSITIVITY,
  socialNeedIntensity: INTENSITY,
  solitudeComfort: SENSITIVITY,
  socialPreference: Object.freeze(['one_to_one', 'small_group', 'large_group', 'flexible']),
  // Substance Module (stage 3): asked by its own Ask, only with the module on.
  alcoholFrequency: FREQUENCY,
  alcoholTolerance: SENSITIVITY,
  cannabisFrequency: FREQUENCY,
  cannabisTolerance: SENSITIVITY,
  tobaccoFrequency: FREQUENCY,
  tobaccoTolerance: SENSITIVITY,
});

// The neutral value of each trait reproduces the balance reference 0.7.
export const NEUTRAL_TRAIT_PROFILE = Object.freeze({
  sleepRequirementHours: 8,
  sleepQuality: 'normal',
  chronotype: 'intermediate',
  recoveryCapacity: 'normal',
  generalHealth: 'normal',
  discomfortTolerance: 'normal',
  appetite: 'normal',
  hungerSensitivity: 'normal',
  mealPattern: 'regular_meals',
  fluidNeed: 'normal',
  thirstSensitivity: 'normal',
  drinkingHabit: 'regular',
  bladderCapacity: 'normal',
  bladderSensitivity: 'normal',
  bathroomHabit: 'regular',
  libido: 'moderate',
  desireAwareness: 'normal',
  desireRelief: 'normal',
  perspiration: 'normal',
  bathingHabit: 'daily',
  hygieneSensitivity: 'normal',
  socialNeedIntensity: 'moderate',
  solitudeComfort: 'normal',
  socialPreference: 'flexible',
  // A substance not established for the companion is not used (P29).
  alcoholFrequency: 'none',
  alcoholTolerance: 'normal',
  cannabisFrequency: 'none',
  cannabisTolerance: 'normal',
  tobaccoFrequency: 'none',
  tobaccoTolerance: 'normal',
});

export const DEFAULT_BALANCE_VALUES = Object.freeze({
  energy: 100, health: 100, satiety: 85, hydration: 85, bladder: 15, desire: 20, hygiene: 100, social: 100,
});
export const SLEEP_STATES = Object.freeze(['awake', 'sleeping', 'unknown']);
export const ENERGY_REFERENCE_SPAN = 80;
// Hygiene reference loss; `perspiration` sets the actual rate. The bath
// reference (Warning Point) always uses the reference loss.
export const HYGIENE_LOSS_PER_HOUR = 1.25;
export const PERSPIRATION_LOSS_PER_HOUR = Object.freeze({ slow: 1, normal: 1.25, fast: 1.56 });
export const HYGIENE_PARTIAL_CAP = 90;
export const HYGIENE_CARE_EFFECTS = Object.freeze({ basic_care: 5, partial_wash: 15 });
// Sweat and dirt reported as an event, beyond the day covered by `perspiration`.
export const HYGIENE_SOILED_CAUSES = Object.freeze(['exercise', 'heat', 'physical_work', 'messy']);
export const HYGIENE_SOILED_EFFECTS = Object.freeze({ slight: -10, moderate: -20, substantial: -35 });
export const BATH_PREFERENCE_HOURS = Object.freeze({ every_other_day: 48, daily: 24, twice_daily: 12, three_times_daily: 8 });
export const REFERENCE_DAILY_FLUID_ML = 2000;
export const HYDRATION_DAILY_LOSS = 80;
export const HYDRATION_POINTS_PER_ML = HYDRATION_DAILY_LOSS / REFERENCE_DAILY_FLUID_ML;
// Daily Hydration loss by `fluidNeed`: 1.6, 2 and 2.4 liters, at 2:1 awake/asleep.
export const FLUID_NEED_DAILY_LOSS = Object.freeze({ low: 64, normal: 80, high: 96 });
export const HYDRATION_AWAKE_SLEEP_RATIO = 2;
// Alcoholic drinks hydrate as before: fermented 50% and 0%, distilled −50% (stage 3).
export const BEVERAGE_FACTORS = Object.freeze({
  water: 1, coffee_tea: 1, soft_drink: 1, juice: 1, milk: 1, beer: 0.5, wine: 0, spirits: -0.5,
});
export const REFERENCE_DAILY_URINE_ML = 1500;
export const REFERENCE_BLADDER_CAPACITY_ML = 400;
// Urine per day follows `fluidNeed`; the bladder size follows `bladderCapacity`.
export const DAILY_URINE_ML = Object.freeze({ low: 1200, normal: 1500, high: 1800 });
export const BLADDER_CAPACITY_ML = Object.freeze({ small: 300, normal: 400, large: 500 });
export const REFERENCE_BLADDER_FILL_RATE_PER_HOUR = REFERENCE_DAILY_URINE_ML * 100 /
  (REFERENCE_BLADDER_CAPACITY_ML * DAY_HOURS);
export const BLADDER_AWAKE_SLEEP_RATIO = 3;
export const INTAKE_FACTOR_MIN = 0.5;
export const INTAKE_FACTOR_MAX = 1.5;
export const SATIETY_RATES = Object.freeze({ awake: -6, sleeping: -2 });
// Satiety loss by `appetite`, awake and asleep.
export const APPETITE_RATES = Object.freeze({
  small: Object.freeze({ awake: -4.5, sleeping: -1.5 }),
  normal: SATIETY_RATES,
  large: Object.freeze({ awake: -7.5, sleeping: -2.5 }),
});
export const MEAL_EFFECTS = Object.freeze({ small_bite: 5, snack: 10, light_meal: 20, regular_meal: 38, large_meal: 50 });
export const DESIRE_REFERENCE_GAIN = 60;
export const NATURAL_DESIRE_CAP = 80;
export const LIBIDO_REFERENCE_DAYS = Object.freeze({ very_high: 1, high: 3, moderate: 7, low: 14, very_low: 30 });
// Desire events (balance 0.8): what raised desire, a relief by its outcome, or
// a cooling without relief. `desireRelief` weighs only the decreases of a relief.
export const DESIRE_AROUSAL_CAUSES = Object.freeze(['flirting', 'date', 'closeness', 'sight', 'thoughts', 'other']);
export const DESIRE_AROUSAL_EFFECTS = Object.freeze({ slight: 10, moderate: 20, substantial: 30 });
export const DESIRE_RELIEF_CAUSES = Object.freeze(['partner', 'self']);
export const DESIRE_RELIEF_EFFECTS = Object.freeze({ full: -60, partial: -15, none: 10 });
export const DESIRE_COOLED_EFFECTS = Object.freeze({ slight: -10, moderate: -20 });
// Social Link: Desire events that also count in Social, unless a Social event is
// reported within DESIRE_SOCIAL_LINK_WINDOW_HOURS of them.
export const DESIRE_SOCIAL_LINK_EFFECTS = Object.freeze({
  desire_arousal: Object.freeze({ flirting: 10, date: 25, closeness: 10 }),
  desire_relief: Object.freeze({ partner: 10 }),
});
export const DESIRE_SOCIAL_LINK_WINDOW_HOURS = 1;
export const SOCIAL_REFERENCE_SPAN = 60;
export const SOCIAL_REFERENCE_HOURS = Object.freeze({ very_high: 18, high: 24, moderate: 48, low: 96, very_low: 168 });
export const SOCIAL_EFFECTS = Object.freeze({
  neutral: 0, slightly_satisfying: 10, moderately_satisfying: 25, highly_satisfying: 45, disappointing: -10, conflict: -20,
});
// Social Battery: an event that takes Social past this value, coming from below,
// makes the companion want some time alone (`exceeds`: strictly above it).
export const SOCIAL_BATTERY_POINTS = Object.freeze({
  high: Object.freeze({ point: 90, exceeds: true }), normal: null, low: null,
});
export const RECOVERY_RATES = Object.freeze({ low: 0.25, normal: 0.5, high: 0.75 });
// Weight of reported Health deteriorations by `generalHealth`; improvements keep their value.
export const GENERAL_HEALTH_WEIGHTS = Object.freeze({ poor: 1.25, normal: 1, good: 0.75 });
// Weight of reported Desire decreases by `desireRelief`; increases keep their value.
export const DESIRE_RELIEF_WEIGHTS = Object.freeze({ short: 0.75, normal: 1, long: 1.25 });
// Sleep recovery by `sleepQuality`: `poor` keeps the 100 cap (but warns earlier), `good` gains more.
export const POOR_SLEEP_RECOVERY_CAP = 100;
export const POOR_SLEEP_WARNING_SHIFT = 15;
export const GOOD_SLEEP_GAIN_FACTOR = 1.15;
// Sleep curve (balance 0.8): the first half of S recovers this share of the
// reference span, the second half the rest; past S the second-half rate goes on (P17).
export const SLEEP_FIRST_HALF_SHARE = 0.6;
// A sleep episode shorter than this is a nap, which recovers at most NAP_MAX_GAIN.
export const NAP_MAX_HOURS = 2;
export const NAP_MAX_GAIN = 20;
// Waking from a sleep before this share of S leaves the companion groggy.
export const GROGGY_BEFORE_SLEEP_SHARE = 0.75;
// Health recovers this many times faster while the companion sleeps.
export const ASLEEP_RECOVERY_FACTOR = 2;
// Wait after a reported deterioration before Health may recover again.
export const HEALTH_RECOVERY_WAIT_HOURS = Object.freeze({
  slight_deterioration: 6, moderate_deterioration: 24, substantial_deterioration: 48,
});
// A meal or drink this far past 100 is too much: it leaves a message, not a value.
export const OVERFLOW_MESSAGE_MIN_EXCESS = 15;
// Bladder value that wakes a sleeping companion with its own message.
export const BLADDER_WAKE_POINT = 85;
export const HEALTH_EFFECTS = Object.freeze({
  unchanged: 0,
  slight_deterioration: -5,
  moderate_deterioration: -15,
  substantial_deterioration: -30,
  slight_improvement: 5,
  moderate_improvement: 15,
  substantial_improvement: 30,
});
export const PHYSIOLOGICAL_CRITICAL_LIMIT = 20;
export const MAX_DEPRIVATION_PER_HOUR = 2;
export const DEPRIVATION_RULES = Object.freeze({
  hydration: Object.freeze({ graceHours: 6, damagePerHour: 1 }),
  energy: Object.freeze({ graceHours: 12, damagePerHour: 0.5 }),
  satiety: Object.freeze({ graceHours: 24, damagePerHour: 0.5 }),
});
export const DEPRIVATION_NEED_IDS = Object.freeze(Object.keys(DEPRIVATION_RULES));

// ---- Substance Module (balance 0.8, stage 3) ----
// Optional, for adults only. Doses are abstract units; the substances move
// values only where the decision says so (alcohol on Bladder and on sleep),
// and otherwise only the warnings.
export const SUBSTANCE_IDS = Object.freeze(['alcohol', 'cannabis', 'tobacco']);
// Alcohol: units = volume (ml) × strength ÷ 10. Beer and wine are absorbed
// evenly over an hour, spirits at once (P32); the body eliminates one unit an hour.
export const ALCOHOL_STRENGTHS = Object.freeze({ beer: 0.05, wine: 0.12, spirits: 0.4 });
export const ALCOHOL_ML_PER_UNIT = 10;
export const ALCOHOL_ABSORPTION_HOURS = Object.freeze({ beer: 0.5, wine: 0.5, spirits: 0.25 });
export const ALCOHOL_ELIMINATION_PER_HOUR = 1;
export const ALCOHOL_BLADDER_PER_UNIT = 5;
export const ALCOHOL_LEVELS = Object.freeze(['buzzed', 'tipsy', 'drunk', 'wasted']);
// Units at which each level starts, by `alcoholTolerance`.
export const ALCOHOL_LEVEL_UNITS = Object.freeze({
  low: Object.freeze([1, 2, 3.5, 5]), normal: Object.freeze([1.5, 3, 5, 8]), high: Object.freeze([2.5, 5, 8, 12]),
});
// Falling asleep at this level or above makes the episode recover 20% less (P34),
// and reaching it since waking brings a hangover after a sleep (P33).
export const ALCOHOL_DRUNK_LEVEL = 'drunk';
export const IMPAIRED_SLEEP_FACTOR = 0.8;
export const HANGOVER_HOURS = 3;
// Cannabis: 2, 4 or 6 units. Smoked acts at once and the body eliminates one
// unit an hour; an edible starts an hour later and goes at half a unit an hour.
export const CANNABIS_METHODS = Object.freeze(['smoked', 'edible']);
export const CANNABIS_DOSE_UNITS = Object.freeze({ small: 2, moderate: 4, large: 6 });
export const CANNABIS_EDIBLE_ONSET_HOURS = 1;
export const CANNABIS_ELIMINATION_PER_HOUR = Object.freeze({ smoked: 1, edible: 0.5 });
export const CANNABIS_LEVELS = Object.freeze(['mellow', 'high', 'stoned', 'too_high']);
export const CANNABIS_LEVEL_UNITS = Object.freeze({
  low: Object.freeze([1, 2, 3, 5]), normal: Object.freeze([1.5, 3, 4.5, 7]), high: Object.freeze([2.5, 4.5, 7, 10]),
});
export const CANNABIS_AFTER_HOURS = 1;
// Tobacco: craving grows while awake by `tobaccoFrequency` (P2) and a cigarette
// clears it; a meal, coffee, an alcoholic drink or waking adds to it (P38).
export const TOBACCO_CRAVING_PER_HOUR = Object.freeze({ none: 0, occasional: 0, regular: 4, daily: 20 });
export const TOBACCO_DECAY_PER_HOUR = Object.freeze({ none: 0, occasional: 10, regular: 5, daily: 0 });
export const TOBACCO_TRIGGER_POINTS = 20;
export const TOBACCO_TRIGGER_POINTS_BY_FREQUENCY = Object.freeze({ none: 0, occasional: 50, regular: 15, daily: 20 });
export const TOBACCO_LEVELS = Object.freeze(['urge', 'craving', 'strong_craving', 'intense_craving']);
export const TOBACCO_LEVEL_POINTS = Object.freeze([40, 60, 80, 95]);
// More cigarettes than this within TOBACCO_DIZZY_WINDOW_HOURS leave the companion dizzy (P39).
export const TOBACCO_DIZZY_LIMITS = Object.freeze({ low: 1, normal: 2, high: 3 });
export const TOBACCO_DIZZY_WINDOW_HOURS = 2;
export const TOBACCO_DIZZY_HOURS = 1;
export const TOBACCO_POST_SMOKE_HOURS = 1;

// Warning Points (balance 0.8): the value at which the companion gets the first
// warning of a Need. A sensitivity sets the base and a habit offsets it.
const SENSITIVITY_POINTS = Object.freeze({
  satiety: Object.freeze({ low: 50, normal: 65, high: 75 }),
  hydration: Object.freeze({ low: 45, normal: 60, high: 70 }),
  bladder: Object.freeze({ low: 75, normal: 62.5, high: 50 }),
});
const HABIT_OFFSETS = Object.freeze({
  mealPattern: Object.freeze({ frequent_small_meals: 10, regular_meals: 0, irregular: 0, few_large_meals: -10 }),
  drinkingHabit: Object.freeze({ frequent: 10, regular: 0, infrequent: -10 }),
  bathroomHabit: Object.freeze({ goes_early: -10, regular: 0, holds_it: 10 }),
  hygieneSensitivity: Object.freeze({ low: -10, normal: 0, high: 10 }),
});
const ENERGY_TIRED_POINT = 40;
// Local hours [from, to) in which the chronotype moves the tired warning.
const CHRONOTYPE_WINDOWS = Object.freeze({
  early_bird: Object.freeze([{ from: 20, to: 5, point: 55 }, { from: 5, to: 12, point: 30 }]),
  night_owl: Object.freeze([{ from: 22, to: 4, point: 30 }, { from: 6, to: 11, point: 55 }]),
  intermediate: Object.freeze([]),
});
const HEALTH_WARNING_POINTS = Object.freeze({ low: 95, normal: 86, high: 78 });
const DESIRE_WARNING_POINTS = Object.freeze({ low: 70, normal: 60, high: 50 });
const SOCIAL_WARNING_POINTS = Object.freeze({ low: 70, normal: 60, high: 50 });
// Limits of a Warning Point from the traits alone.
const TRAIT_POINT_LIMITS = Object.freeze({
  satiety: Object.freeze({ min: 0, max: 75 }), hydration: Object.freeze({ min: 35, max: 75 }),
  // Bladder: from 80 (`urgent`) the warning goes out whatever the point, so a later point would do nothing.
  bladder: Object.freeze({ min: 50, max: 80 }), hygiene: Object.freeze({ min: 0, max: 88 }),
});
// Limits once a Warning Shift moves the point (proposal P1). Desire's shift is
// itself limited to 15 points either way.
const SHIFTED_POINT_LIMITS = Object.freeze({
  energy: Object.freeze({ min: 20, max: 60 }), satiety: Object.freeze({ min: 30, max: 85 }),
  hydration: Object.freeze({ min: 20, max: 75 }), desire: Object.freeze({ min: 40, max: 95 }),
});
export const DESIRE_MAX_WARNING_SHIFT = 15;
// Whether a Need warns when its value is above its Warning Point (pressure) or
// below it. Satiety's point belongs to the warning, as in the reference 0.7.
const WARNS_ABOVE = new Set(['bladder', 'desire']);
const WARNS_AT_POINT = new Set(['satiety', 'bladder', 'desire']);

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function limit(value, { min, max }) {
  return Math.min(max, Math.max(min, value));
}

function inLocalWindow(hour, { from, to }) {
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

function resolveTraitPoint(needId, traitProfile, localHour) {
  if (localHour !== null && localHour !== undefined && (!Number.isInteger(localHour) || localHour < 0 || localHour > 23)) {
    throw new TypeError('Invalid local hour.');
  }
  switch (needId) {
    case 'energy': {
      const window = localHour === null || localHour === undefined
        ? null
        : CHRONOTYPE_WINDOWS[readTrait(traitProfile, 'chronotype')].find((entry) => inLocalWindow(localHour, entry));
      const base = window ? window.point : ENERGY_TIRED_POINT;
      const point = readTrait(traitProfile, 'sleepQuality') === 'poor' ? base + POOR_SLEEP_WARNING_SHIFT : base;
      return limit(point, SHIFTED_POINT_LIMITS.energy);
    }
    case 'health': return HEALTH_WARNING_POINTS[readTrait(traitProfile, 'discomfortTolerance')];
    case 'satiety': return limit(SENSITIVITY_POINTS.satiety[readTrait(traitProfile, 'hungerSensitivity')] +
      HABIT_OFFSETS.mealPattern[readTrait(traitProfile, 'mealPattern')], TRAIT_POINT_LIMITS.satiety);
    case 'hydration': return limit(SENSITIVITY_POINTS.hydration[readTrait(traitProfile, 'thirstSensitivity')] +
      HABIT_OFFSETS.drinkingHabit[readTrait(traitProfile, 'drinkingHabit')], TRAIT_POINT_LIMITS.hydration);
    case 'bladder': return limit(SENSITIVITY_POINTS.bladder[readTrait(traitProfile, 'bladderSensitivity')] +
      HABIT_OFFSETS.bathroomHabit[readTrait(traitProfile, 'bathroomHabit')], TRAIT_POINT_LIMITS.bladder);
    case 'desire': return DESIRE_WARNING_POINTS[readTrait(traitProfile, 'desireAwareness')];
    case 'hygiene': return limit(100 - HYGIENE_LOSS_PER_HOUR * BATH_PREFERENCE_HOURS[readTrait(traitProfile, 'bathingHabit')] +
      HABIT_OFFSETS.hygieneSensitivity[readTrait(traitProfile, 'hygieneSensitivity')], TRAIT_POINT_LIMITS.hygiene);
    case 'social': return SOCIAL_WARNING_POINTS[readTrait(traitProfile, 'solitudeComfort')];
    default: throw new TypeError('Invalid balance need.');
  }
}

// Warning Point of a Need. `localHour` (0–23, the run's time zone) places the
// chronotype windows; without it Energy uses 40. `shift` is the Warning Shift,
// in points earlier (positive) or later (negative) than the traits alone.
export function resolveWarningPoint(needId, traitProfile = NEUTRAL_TRAIT_PROFILE, { localHour = null, shift = 0 } = {}) {
  const point = resolveTraitPoint(needId, traitProfile, localHour);
  if (!Number.isFinite(shift)) throw new TypeError('Invalid Warning Shift.');
  if (shift === 0) return point;
  const applied = needId === 'desire' ? limit(shift, { min: -DESIRE_MAX_WARNING_SHIFT, max: DESIRE_MAX_WARNING_SHIFT }) : shift;
  const moved = WARNS_ABOVE.has(needId) ? point - applied : point + applied;
  return limit(moved, SHIFTED_POINT_LIMITS[needId] ?? { min: 0, max: 100 });
}

// Whether `currentValue` is past the Warning Point of the Need.
export function isPastWarningPoint(needId, currentValue, point) {
  if (WARNS_ABOVE.has(needId)) return WARNS_AT_POINT.has(needId) ? currentValue >= point : currentValue > point;
  return WARNS_AT_POINT.has(needId) ? currentValue <= point : currentValue < point;
}

const BAND_CATALOG = Object.freeze({
  energy: { starts: [0, 20, 40, 60, 80], bands: ['critical', 'low', 'moderate', 'good', 'optimal'] },
  health: { starts: [0, 25, 50, 75, 90], bands: ['critical', 'debilitated', 'unwell', 'slightly_unwell', 'healthy'] },
  satiety: { starts: [0, 20, 40, 70, 90], bands: ['very_hungry', 'hungry', 'peckish', 'satisfied', 'sated'] },
  hydration: { starts: [0, 20, 40, 60, 80], bands: ['severely_depleted', 'very_thirsty', 'thirsty', 'comfortable', 'well_hydrated'] },
  bladder: { starts: [0, 40, 60, 80, 95], bands: ['empty', 'comfortable', 'pressing', 'urgent', 'bursting'] },
  desire: { starts: [0, 20, 40, 60, 80], bands: ['minimal', 'low', 'moderate', 'elevated', 'intense'] },
  hygiene: { starts: [0, 20, 40, 60, 80], bands: ['very_unclean', 'unclean', 'needs_freshening', 'comfortable', 'fresh'] },
  social: { starts: [0, 20, 40, 60, 80], bands: ['very_unsatisfied', 'socially_unsatisfied', 'seeking_connection', 'content', 'fulfilled'] },
});

const GRADES = Object.freeze(['critical', 'low', 'moderate', 'good', 'optimal']);
const PRESSURE_IDS = new Set(['bladder', 'desire']);

function readTrait(profile, name) {
  const value = profile?.[name] ?? NEUTRAL_TRAIT_PROFILE[name];
  if (!FUNCTIONAL_TRAITS[name].includes(value)) throw new TypeError(`Invalid balance trait: ${name}.`);
  return value;
}

export function resolveTraitProfile(profile = {}) {
  if (!isPlainObject(profile)) throw new TypeError('Invalid balance trait profile.');
  return Object.fromEntries(Object.keys(FUNCTIONAL_TRAITS).map((name) => [name, readTrait(profile, name)]));
}

function resolveBandIndex(needId, currentValue) {
  if (!Object.hasOwn(BAND_CATALOG, needId) || !Number.isFinite(currentValue) || currentValue < 0 || currentValue > 100) {
    throw new TypeError('Invalid balance need or value.');
  }
  return BAND_CATALOG[needId].starts.findLastIndex((min) => currentValue >= min);
}

// The five bands of a Need, from the lowest value up, with the value at which each starts.
export function getBalanceBands(needId) {
  if (!Object.hasOwn(BAND_CATALOG, needId)) throw new TypeError('Invalid balance need.');
  const { starts, bands } = BAND_CATALOG[needId];
  return bands.map((band, index) => Object.freeze({ band, start: starts[index] }));
}

export function resolveBalanceBand(needId, currentValue) {
  const index = resolveBandIndex(needId, currentValue);
  return BAND_CATALOG[needId].bands[index];
}

export function resolveBalanceGrade(needId, currentValue) {
  const index = resolveBandIndex(needId, currentValue);
  return GRADES[PRESSURE_IDS.has(needId) ? GRADES.length - 1 - index : index];
}

export function resolveTemporalRate(needId, traitProfile = NEUTRAL_TRAIT_PROFILE, sleepState = 'unknown') {
  if (!SLEEP_STATES.includes(sleepState)) throw new TypeError('Invalid sleep state.');
  switch (needId) {
    case 'energy': {
      const hours = readTrait(traitProfile, 'sleepRequirementHours');
      if (sleepState === 'unknown') return 0;
      if (sleepState === 'awake') return -ENERGY_REFERENCE_SPAN / (DAY_HOURS - hours);
      const gain = ENERGY_REFERENCE_SPAN / hours;
      return readTrait(traitProfile, 'sleepQuality') === 'good' ? gain * GOOD_SLEEP_GAIN_FACTOR : gain;
    }
    case 'health': return 0;
    case 'satiety': {
      const rates = APPETITE_RATES[readTrait(traitProfile, 'appetite')];
      if (sleepState !== 'unknown') return rates[sleepState];
      // Without a confirmed Sleep State, the daily average (as Hydration and Bladder).
      const hours = readTrait(traitProfile, 'sleepRequirementHours');
      return (rates.awake * (DAY_HOURS - hours) + rates.sleeping * hours) / DAY_HOURS;
    }
    case 'hydration': {
      const loss = FLUID_NEED_DAILY_LOSS[readTrait(traitProfile, 'fluidNeed')];
      if (sleepState === 'unknown') return -loss / DAY_HOURS;
      const hours = readTrait(traitProfile, 'sleepRequirementHours');
      const adjustedHours = HYDRATION_AWAKE_SLEEP_RATIO * (DAY_HOURS - hours) + hours;
      const sleepRate = -loss / adjustedHours;
      return sleepState === 'sleeping' ? sleepRate : HYDRATION_AWAKE_SLEEP_RATIO * sleepRate;
    }
    case 'bladder': {
      const hours = readTrait(traitProfile, 'sleepRequirementHours');
      const dailyFill = DAILY_URINE_ML[readTrait(traitProfile, 'fluidNeed')] * 100 /
        BLADDER_CAPACITY_ML[readTrait(traitProfile, 'bladderCapacity')];
      if (sleepState === 'unknown') return dailyFill / DAY_HOURS;
      const adjustedHours = BLADDER_AWAKE_SLEEP_RATIO * (DAY_HOURS - hours) + hours;
      const sleepRate = dailyFill / adjustedHours;
      return sleepState === 'sleeping' ? sleepRate : BLADDER_AWAKE_SLEEP_RATIO * sleepRate;
    }
    case 'desire': {
      const libido = readTrait(traitProfile, 'libido');
      return libido === 'absent' ? 0 : DESIRE_REFERENCE_GAIN / (LIBIDO_REFERENCE_DAYS[libido] * DAY_HOURS);
    }
    case 'hygiene': return -PERSPIRATION_LOSS_PER_HOUR[readTrait(traitProfile, 'perspiration')];
    case 'social': return sleepState === 'sleeping'
      ? 0
      : -SOCIAL_REFERENCE_SPAN / SOCIAL_REFERENCE_HOURS[readTrait(traitProfile, 'socialNeedIntensity')];
    default: throw new TypeError('Invalid balance need.');
  }
}

export function resolveRecoveryRate(traitProfile = NEUTRAL_TRAIT_PROFILE) {
  return RECOVERY_RATES[readTrait(traitProfile, 'recoveryCapacity')];
}

// Highest value sleep recovers Energy to: 100 for all sleep qualities (`poor` warns earlier).
// A value already above it is kept, never lowered.
export function resolveSleepRecoveryCap(traitProfile = NEUTRAL_TRAIT_PROFILE) {
  return readTrait(traitProfile, 'sleepQuality') === 'poor' ? POOR_SLEEP_RECOVERY_CAP : 100;
}

export function resolveDeteriorationWeight(traitProfile = NEUTRAL_TRAIT_PROFILE) {
  return GENERAL_HEALTH_WEIGHTS[readTrait(traitProfile, 'generalHealth')];
}

export function resolveDesireReliefWeight(traitProfile = NEUTRAL_TRAIT_PROFILE) {
  return DESIRE_RELIEF_WEIGHTS[readTrait(traitProfile, 'desireRelief')];
}

export function readBalanceTrait(traitProfile, name) {
  return readTrait(traitProfile, name);
}
