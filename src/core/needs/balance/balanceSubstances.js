import { parseBalanceTimestamp } from './balanceEvents.js';
import {
  ALCOHOL_ABSORPTION_HOURS, ALCOHOL_DRUNK_LEVEL, ALCOHOL_ELIMINATION_PER_HOUR, ALCOHOL_LEVEL_UNITS, ALCOHOL_LEVELS,
  ALCOHOL_ML_PER_UNIT, ALCOHOL_STRENGTHS, CANNABIS_AFTER_HOURS, CANNABIS_DOSE_UNITS, CANNABIS_EDIBLE_ONSET_HOURS,
  CANNABIS_ELIMINATION_PER_HOUR, CANNABIS_LEVEL_UNITS, CANNABIS_LEVELS, HANGOVER_HOURS, HOUR_MS, readBalanceTrait,
  TOBACCO_CRAVING_PER_HOUR, TOBACCO_DECAY_PER_HOUR, TOBACCO_DIZZY_HOURS, TOBACCO_DIZZY_LIMITS,
  TOBACCO_DIZZY_WINDOW_HOURS, TOBACCO_LEVEL_POINTS, TOBACCO_LEVELS, TOBACCO_POST_SMOKE_HOURS,
  TOBACCO_TRIGGER_POINTS_BY_FREQUENCY,
} from './balanceParameters.js';

// Substance Module (balance 0.8, stage 3): the amounts in the body between the
// hours. Each amount changes linearly between the instants where a rate
// changes (an absorption ends, an edible starts, a pool empties), so every
// level is reached at an exact instant. The amounts are kept in the Body
// Conditions with the instant they refer to (`substancesAt`).

// Tolerance of the comparisons with sums of fractional units.
const EPSILON = 1e-9;
// Longest projection of a level's end, past any real elimination.
const MAX_PROJECTION_HOURS = 72;
// Highest amount kept: far past any level, so that a stored number stays bounded.
export const MAX_UNITS = 1000;
// Limits of the lists kept in the Body Conditions.
export const MAX_ALCOHOL_ABSORBING = 16;
export const MAX_CANNABIS_ONSETS = 8;
export const MAX_CIGARETTE_TIMES = 8;

export const SUBSTANCE_CONDITION_DEFAULTS = Object.freeze({
  substancesOn: false,
  substancesAt: null,
  alcoholUnits: 0,
  alcoholAbsorbingList: Object.freeze([]),
  alcoholDrunkReached: false,
  sleepImpaired: false,
  hangoverUntilAt: null,
  cannabisSmokedUnits: 0,
  cannabisEdibleUnits: 0,
  cannabisOnsetList: Object.freeze([]),
  cannabisAfterUntilAt: null,
  tobaccoCraving: 0,
  cigaretteAtList: Object.freeze([]),
  dizzyUntilAt: null,
  postSmokeUntilAt: null,
});

function iso(timeMs) {
  return new Date(timeMs).toISOString();
}

function clampUnits(value) {
  return Math.min(MAX_UNITS, Math.max(0, value));
}

function extendClock(untilAt, atMs, hours) {
  const endMs = atMs + hours * HOUR_MS;
  return Date.parse(untilAt) >= endMs ? untilAt : iso(endMs);
}

// Resets the substance state, keeping whether the module is on.
export function clearSubstances(conditions, substancesOn = conditions.substancesOn) {
  for (const [field, value] of Object.entries(SUBSTANCE_CONDITION_DEFAULTS)) {
    conditions[field] = Array.isArray(value) ? [] : value;
  }
  conditions.substancesOn = substancesOn;
}

export function isAlcoholicBeverage(beverageType) {
  return Object.hasOwn(ALCOHOL_STRENGTHS, beverageType);
}

// Units of a drink: volume × strength ÷ 10.
export function resolveAlcoholUnits(beverageType, volumeMl) {
  return isAlcoholicBeverage(beverageType) ? volumeMl * ALCOHOL_STRENGTHS[beverageType] / ALCOHOL_ML_PER_UNIT : 0;
}

export function getCannabisUnits(conditions) {
  return conditions.cannabisSmokedUnits + conditions.cannabisEdibleUnits;
}

function levelThresholds(substanceId, traits) {
  switch (substanceId) {
    case 'alcohol': return ALCOHOL_LEVEL_UNITS[readBalanceTrait(traits, 'alcoholTolerance')];
    case 'cannabis': return CANNABIS_LEVEL_UNITS[readBalanceTrait(traits, 'cannabisTolerance')];
    case 'tobacco': return TOBACCO_LEVEL_POINTS;
    default: throw new TypeError('Invalid substance.');
  }
}

const LEVEL_NAMES = Object.freeze({ alcohol: ALCOHOL_LEVELS, cannabis: CANNABIS_LEVELS, tobacco: TOBACCO_LEVELS });

// Index of the level an amount is in (-1 below the first). A level's start belongs to it.
export function resolveLevelIndex(substanceId, amount, traits) {
  return levelThresholds(substanceId, traits).findLastIndex((start) => amount >= start - EPSILON);
}

export function resolveLevelName(substanceId, index) {
  return index < 0 ? null : LEVEL_NAMES[substanceId][index];
}

export function levelIndexOf(substanceId, levelName) {
  return LEVEL_NAMES[substanceId].indexOf(levelName);
}

function absorbingRate(conditions, atMs) {
  return conditions.alcoholAbsorbingList.reduce((sum, entry) => (Date.parse(entry.untilAt) > atMs ? sum + entry.unitsPerHour : sum), 0);
}

// Cannabis in the body `hours` after now, without new doses or onsets.
function cannabisAfter(smoked, edible, hours) {
  return Math.max(0, smoked - CANNABIS_ELIMINATION_PER_HOUR.smoked * hours) +
    Math.max(0, edible - CANNABIS_ELIMINATION_PER_HOUR.edible * hours);
}

// First instant in (0, hours] at which cannabis falls below `threshold`, or null.
function cannabisCrossing(smoked, edible, hours, threshold) {
  const breaks = [0, smoked / CANNABIS_ELIMINATION_PER_HOUR.smoked, edible / CANNABIS_ELIMINATION_PER_HOUR.edible, hours]
    .filter((at) => at >= 0 && at <= hours).sort((a, b) => a - b);
  for (let index = 1; index < breaks.length; index += 1) {
    const from = breaks[index - 1];
    const until = breaks[index];
    const start = cannabisAfter(smoked, edible, from);
    const end = cannabisAfter(smoked, edible, until);
    if (start >= threshold - EPSILON && end < threshold - EPSILON) {
      return Math.max(from, from + (until - from) * (start - threshold) / (start - end));
    }
  }
  return null;
}

// Alcohol `hours` after now at a constant absorption `rate`: it never goes below 0.
function alcoholAfter(units, rate, hours) {
  return Math.max(0, units + (rate - ALCOHOL_ELIMINATION_PER_HOUR) * hours);
}

function noteDrunk(conditions, traits) {
  if (resolveLevelIndex('alcohol', conditions.alcoholUnits, traits) >= levelIndexOf('alcohol', ALCOHOL_DRUNK_LEVEL)) {
    conditions.alcoholDrunkReached = true;
  }
}

export function projectTobaccoCraving(craving, hours, { asleep = false, frequency = 'none' } = {}) {
  if (!(hours > 0)) return Math.min(100, Math.max(0, craving));
  const deltaPerHour = asleep || frequency === 'occasional'
    ? -TOBACCO_DECAY_PER_HOUR[frequency]
    : TOBACCO_CRAVING_PER_HOUR[frequency];
  return Math.min(100, Math.max(0, craving + deltaPerHour * hours));
}

function stepSubstances(conditions, fromMs, toMs, traits) {
  const mellow = CANNABIS_LEVEL_UNITS[readBalanceTrait(traits, 'cannabisTolerance')][0];
  let stepMs = fromMs;
  while (stepMs < toMs) {
    applyCannabisOnsets(conditions, stepMs);
    conditions.alcoholAbsorbingList = conditions.alcoholAbsorbingList.filter((entry) => Date.parse(entry.untilAt) > stepMs);
    const endMs = Math.min(toMs, ...conditions.alcoholAbsorbingList.map((entry) => Date.parse(entry.untilAt)),
      ...conditions.cannabisOnsetList.map((entry) => Date.parse(entry.onsetAt)));
    const hours = (endMs - stepMs) / HOUR_MS;
    conditions.alcoholUnits = clampUnits(alcoholAfter(conditions.alcoholUnits, absorbingRate(conditions, stepMs), hours));
    noteDrunk(conditions, traits);
    const { cannabisSmokedUnits: smoked, cannabisEdibleUnits: edible } = conditions;
    const crossing = cannabisCrossing(smoked, edible, hours, mellow);
    if (crossing !== null) {
      conditions.cannabisAfterUntilAt = extendClock(conditions.cannabisAfterUntilAt, stepMs + crossing * HOUR_MS,
        CANNABIS_AFTER_HOURS);
    }
    conditions.cannabisSmokedUnits = Math.max(0, smoked - CANNABIS_ELIMINATION_PER_HOUR.smoked * hours);
    conditions.cannabisEdibleUnits = Math.max(0, edible - CANNABIS_ELIMINATION_PER_HOUR.edible * hours);
    stepMs = endMs;
  }
  conditions.alcoholAbsorbingList = conditions.alcoholAbsorbingList.filter((entry) => Date.parse(entry.untilAt) > toMs);
  applyCannabisOnsets(conditions, toMs);
}

// Advances the substances over [fromMs, toMs], step by step between the
// instants where a rate changes (an absorption ends, an edible starts), so that
// alcohol moves one way inside each step and its peak falls on a step end.
// Unsimulated gaps before `fromMs` sync alcohol and cannabis without growing
// awake tobacco craving. Cannabis falling below `mellow` starts the drowsy
// hour at the exact instant it happens (P40).
export function advanceSubstances(conditions, fromMs, toMs, { asleep, traits }) {
  if (!conditions.substancesOn || !(fromMs <= toMs)) return;
  const subAtMs = parseBalanceTimestamp(conditions.substancesAt);
  if (fromMs === toMs && !(Number.isFinite(subAtMs) && subAtMs < fromMs)) return;
  if (Number.isFinite(subAtMs) && subAtMs < fromMs) {
    stepSubstances(conditions, subAtMs, fromMs, traits);
  }
  if (fromMs < toMs) {
    stepSubstances(conditions, fromMs, toMs, traits);
    const frequency = readBalanceTrait(traits, 'tobaccoFrequency');
    conditions.tobaccoCraving = projectTobaccoCraving(conditions.tobaccoCraving, (toMs - fromMs) / HOUR_MS,
      { asleep, frequency });
  }
  conditions.cigaretteAtList = conditions.cigaretteAtList
    .filter((at) => Date.parse(at) > toMs - TOBACCO_DIZZY_WINDOW_HOURS * HOUR_MS);
  conditions.substancesAt = iso(toMs);
}

// Edibles whose effect starts at or before `atMs` enter the body.
export function applyCannabisOnsets(conditions, atMs) {
  if (!conditions.substancesOn) return;
  const started = conditions.cannabisOnsetList.filter((entry) => Date.parse(entry.onsetAt) <= atMs);
  if (!started.length) return;
  conditions.cannabisEdibleUnits = clampUnits(
    conditions.cannabisEdibleUnits + started.reduce((sum, entry) => sum + entry.units, 0),
  );
  conditions.cannabisOnsetList = conditions.cannabisOnsetList.filter((entry) => Date.parse(entry.onsetAt) > atMs);
}

// A tobacco trigger (P38): every smoker has the alcohol trigger; only a
// `regular` or `daily` smoker has those of a meal, coffee and waking.
function addCraving(conditions, traits, trigger) {
  const frequency = readBalanceTrait(traits, 'tobaccoFrequency');
  if (frequency === 'none' || (frequency === 'occasional' && trigger !== 'alcohol')) return;
  conditions.tobaccoCraving = Math.min(100, conditions.tobaccoCraving + TOBACCO_TRIGGER_POINTS_BY_FREQUENCY[frequency]);
}

// An alcoholic drink at `atMs`: its units, spread over the absorption window of
// the beverage, and the alcohol trigger. Returns the units, for Bladder (P8).
export function applyAlcoholDrink(conditions, event, atMs, traits) {
  if (!conditions.substancesOn || !isAlcoholicBeverage(event.beverageType)) return 0;
  const units = resolveAlcoholUnits(event.beverageType, event.volumeMl);
  const hours = ALCOHOL_ABSORPTION_HOURS[event.beverageType];
  conditions.alcoholAbsorbingList = conditions.alcoholAbsorbingList.filter((entry) => Date.parse(entry.untilAt) > atMs);
  // A full list absorbs at once: no person drinks sixteen glasses within an absorption window.
  if (hours === 0 || conditions.alcoholAbsorbingList.length >= MAX_ALCOHOL_ABSORBING) {
    conditions.alcoholUnits = clampUnits(conditions.alcoholUnits + units);
  } else {
    conditions.alcoholAbsorbingList.push({ untilAt: iso(atMs + hours * HOUR_MS), unitsPerHour: clampUnits(units / hours) });
  }
  noteDrunk(conditions, traits);
  addCraving(conditions, traits, 'alcohol');
  return units;
}

export function applyCravingTrigger(conditions, trigger, traits) {
  if (conditions.substancesOn) addCraving(conditions, traits, trigger);
}

export function applyCannabisUse(conditions, event, atMs) {
  if (!conditions.substancesOn) return;
  const units = CANNABIS_DOSE_UNITS[event.dose];
  if (event.method === 'smoked') {
    conditions.cannabisSmokedUnits = clampUnits(conditions.cannabisSmokedUnits + units);
    return;
  }
  applyCannabisOnsets(conditions, atMs);
  const onsetAt = iso(atMs + CANNABIS_EDIBLE_ONSET_HOURS * HOUR_MS);
  // A full list adds the dose to the latest edible: it starts no later than this one.
  if (conditions.cannabisOnsetList.length >= MAX_CANNABIS_ONSETS) {
    conditions.cannabisOnsetList.at(-1).units = clampUnits(conditions.cannabisOnsetList.at(-1).units + units);
  } else {
    conditions.cannabisOnsetList.push({ onsetAt, units });
  }
}

// A cigarette clears the craving, counts towards dizziness (P39) and delays the
// first hunger warning for an hour.
export function applyTobaccoUse(conditions, event, atMs, traits) {
  if (!conditions.substancesOn) return;
  conditions.tobaccoCraving = 0;
  const windowStartMs = atMs - TOBACCO_DIZZY_WINDOW_HOURS * HOUR_MS;
  conditions.cigaretteAtList = [...conditions.cigaretteAtList.filter((at) => Date.parse(at) > windowStartMs), event.occurredAt]
    .slice(-MAX_CIGARETTE_TIMES);
  if (conditions.cigaretteAtList.length > TOBACCO_DIZZY_LIMITS[readBalanceTrait(traits, 'tobaccoTolerance')]) {
    conditions.dizzyUntilAt = extendClock(conditions.dizzyUntilAt, atMs, TOBACCO_DIZZY_HOURS);
  }
  conditions.postSmokeUntilAt = extendClock(conditions.postSmokeUntilAt, atMs, TOBACCO_POST_SMOKE_HOURS);
}

// The module turned on or off at `atMs` (P30): off clears the substance state.
export function applySubstanceModule(conditions, enabled, atMs) {
  if (enabled === conditions.substancesOn) return;
  clearSubstances(conditions, enabled);
  if (enabled) conditions.substancesAt = iso(atMs);
}

function pendingAbsorbing(conditions, atMs) {
  return conditions.alcoholAbsorbingList.reduce((sum, entry) => {
    const remainingHours = Math.max(0, (Date.parse(entry.untilAt) - atMs) / HOUR_MS);
    return sum + entry.unitsPerHour * remainingHours;
  }, 0);
}

// Falling asleep at `drunk` or above (including alcohol still absorbing) impairs the episode (P34).
export function noteFallingAsleep(conditions, atMs, traits) {
  if (traits === undefined && typeof atMs === 'object' && atMs !== null) {
    traits = atMs;
    atMs = Date.parse(conditions.substancesAt);
  }
  const pending = Number.isFinite(atMs) ? pendingAbsorbing(conditions, atMs) : 0;
  conditions.sleepImpaired = conditions.substancesOn &&
    resolveLevelIndex('alcohol', conditions.alcoholUnits + pending, traits) >= levelIndexOf('alcohol', ALCOHOL_DRUNK_LEVEL);
}

// Waking: a hangover after a sleep (not a nap, P9) if the companion reached
// `drunk` since it last woke (P33), and the waking trigger of tobacco (P38).
// A `<2h` nap preserves `alcoholDrunkReached`.
export function noteWaking(conditions, atMs, { nap }, traits) {
  conditions.sleepImpaired = false;
  if (!conditions.substancesOn) return;
  if (conditions.alcoholDrunkReached && !nap) {
    conditions.hangoverUntilAt = extendClock(conditions.hangoverUntilAt, atMs, HANGOVER_HOURS);
  }
  if (!nap) conditions.alcoholDrunkReached = false;
  noteDrunk(conditions, traits);
  addCraving(conditions, traits, 'waking');
}

// The amounts at `atMs`, projected without new events from `substancesAt`.
// `onStep(fromMs, toMs, start, end)` sees each linear step.
function project(conditions, atMs, onStep) {
  let fromMs = Date.parse(conditions.substancesAt);
  let state = {
    alcohol: conditions.alcoholUnits,
    smoked: conditions.cannabisSmokedUnits,
    edible: conditions.cannabisEdibleUnits,
    absorbing: conditions.alcoholAbsorbingList.map((entry) => ({ untilMs: Date.parse(entry.untilAt), rate: entry.unitsPerHour })),
    onsets: conditions.cannabisOnsetList.map((entry) => ({ atMs: Date.parse(entry.onsetAt), units: entry.units })),
  };
  if (!Number.isFinite(fromMs)) return state;
  while (fromMs < atMs) {
    for (const onset of state.onsets.filter((entry) => entry.atMs <= fromMs)) state.edible += onset.units;
    state.onsets = state.onsets.filter((entry) => entry.atMs > fromMs);
    state.absorbing = state.absorbing.filter((entry) => entry.untilMs > fromMs);
    const toMs = Math.min(atMs, ...state.absorbing.map((entry) => entry.untilMs), ...state.onsets.map((entry) => entry.atMs));
    const hours = (toMs - fromMs) / HOUR_MS;
    const rate = state.absorbing.reduce((sum, entry) => sum + entry.rate, 0);
    const next = {
      ...state,
      alcohol: alcoholAfter(state.alcohol, rate, hours),
      smoked: Math.max(0, state.smoked - CANNABIS_ELIMINATION_PER_HOUR.smoked * hours),
      edible: Math.max(0, state.edible - CANNABIS_ELIMINATION_PER_HOUR.edible * hours),
    };
    if (onStep && onStep(fromMs, toMs, state, next, rate)) return next;
    state = next;
    fromMs = toMs;
  }
  for (const onset of state.onsets.filter((entry) => entry.atMs <= atMs)) state.edible += onset.units;
  state.onsets = state.onsets.filter((entry) => entry.atMs > atMs);
  return state;
}

// Levels of alcohol, cannabis and tobacco at `atMs` (null below the first).
export function resolveSubstanceLevels(conditions, atMs, traits, { asleep = false } = {}) {
  if (!conditions.substancesOn) return { alcohol: null, cannabis: null, tobacco: null };
  const state = project(conditions, atMs);
  const subAtMs = Date.parse(conditions.substancesAt);
  const tobaccoCraving = Number.isFinite(subAtMs) && atMs > subAtMs
    ? projectTobaccoCraving(conditions.tobaccoCraving, (atMs - subAtMs) / HOUR_MS,
      { asleep, frequency: readBalanceTrait(traits, 'tobaccoFrequency') })
    : conditions.tobaccoCraving;
  return {
    alcohol: resolveLevelName('alcohol', resolveLevelIndex('alcohol', state.alcohol, traits)),
    cannabis: resolveLevelName('cannabis', resolveLevelIndex('cannabis', state.smoked + state.edible, traits)),
    tobacco: resolveLevelName('tobacco', resolveLevelIndex('tobacco', tobaccoCraving, traits)),
  };
}

// Whether any alcohol is in the body or still being absorbed at `atMs`.
export function hasAlcohol(conditions, atMs) {
  if (!conditions.substancesOn) return false;
  const state = project(conditions, atMs);
  return state.alcohol > EPSILON || state.absorbing.some((entry) => entry.untilMs > atMs);
}

// Whether cannabis is in the body or an edible is still to start at `atMs`.
export function hasCannabis(conditions, atMs) {
  if (!conditions.substancesOn) return false;
  const state = project(conditions, atMs);
  return state.smoked + state.edible > EPSILON || state.onsets.length > 0;
}

// The instant alcohol or cannabis leaves `levelName` and every level above it,
// without new events (P36): the end of a message of that level.
export function resolveLevelEndMs(conditions, substanceId, levelName, atMs, traits) {
  if (substanceId !== 'alcohol' && substanceId !== 'cannabis') throw new TypeError('Invalid substance.');
  const levelIndex = levelIndexOf(substanceId, levelName);
  if (levelIndex < 0) throw new TypeError('Invalid substance.');
  const threshold = levelThresholds(substanceId, traits)[levelIndex];
  if (!conditions.substancesOn || !Number.isFinite(Date.parse(conditions.substancesAt))) return atMs;
  const horizonMs = atMs + MAX_PROJECTION_HOURS * HOUR_MS;
  let endMs = horizonMs;
  project(conditions, horizonMs, (fromMs, toMs, start, next, rate) => {
    if (toMs <= atMs) return false;
    const hours = (toMs - fromMs) / HOUR_MS;
    let crossing = null;
    if (substanceId === 'alcohol') {
      if (start.alcohol >= threshold - EPSILON && next.alcohol < threshold - EPSILON) {
        crossing = Math.max(0, (start.alcohol - threshold) / (ALCOHOL_ELIMINATION_PER_HOUR - rate));
      }
    } else {
      crossing = cannabisCrossing(start.smoked, start.edible, hours, threshold);
    }
    if (crossing === null) return false;
    endMs = Math.max(atMs, fromMs + crossing * HOUR_MS);
    return true;
  });
  return endMs;
}
