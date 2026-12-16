import { isConditionActive } from './balance/balanceConditions.js';
import { isPastWarningPoint, resolveBalanceBand, resolveWarningPoint } from './balance/balanceParameters.js';
import { levelIndexOf, resolveSubstanceLevels } from './balance/balanceSubstances.js';

// Need warnings (balance 0.8). The first warning of a Need comes at its Warning
// Point, set by the traits and moved by a Warning Shift; the later warnings come
// with the worse bands, as in the reference 0.7. A warning is named after the
// band whose text it uses, so the first warning of a Need whose point lies in
// a better band still carries the first band's name (Satiety warns "peckish"
// from 75 for a sensitive eater).

// `bands`: the bands told, from the first to the worst; `always`: told whatever
// the Warning Point; `first`: the warning told past the point while the band
// itself is not told.
const WARNING_POLICY = Object.freeze({
  energy: { first: 'low', bands: ['low', 'critical'], always: ['critical'] },
  health: {
    first: 'slightly_unwell', bands: ['slightly_unwell', 'unwell', 'debilitated', 'critical'], always: ['debilitated', 'critical'],
  },
  satiety: { first: 'peckish', bands: ['peckish', 'hungry', 'very_hungry'], always: ['hungry', 'very_hungry'] },
  hydration: { first: 'thirsty', bands: ['thirsty', 'very_thirsty', 'severely_depleted'], always: ['severely_depleted'] },
  bladder: { first: 'pressing', bands: ['pressing', 'urgent', 'bursting'], always: ['urgent', 'bursting'] },
  desire: { first: 'elevated', bands: ['elevated', 'intense'], always: ['intense'] },
  hygiene: {
    first: 'needs_freshening', bands: ['needs_freshening', 'unclean', 'very_unclean'], always: ['unclean', 'very_unclean'],
  },
  social: {
    first: 'seeking_connection',
    bands: ['seeking_connection', 'socially_unsatisfied', 'very_unsatisfied'],
    always: ['socially_unsatisfied', 'very_unsatisfied'],
  },
});

export const WARNING_IDS = Object.freeze(Object.fromEntries(
  Object.entries(WARNING_POLICY).map(([needId, { bands }]) => [needId, Object.freeze([...bands])]),
));

const HYSTERESIS_NEED_IDS = Object.freeze(['satiety', 'hydration', 'social']);
const L1_EXIT_HYSTERESIS_POINTS = 5;

export function isFirstLevelWarning(needId, tellId) {
  return HYSTERESIS_NEED_IDS.includes(needId) && WARNING_POLICY[needId]?.first === tellId;
}

// The warning a Need is in at `value`, or null. `traits` is the resolved
// profile (resolveNeedsTraits); `localHour` places the chronotype windows and
// `shifts[needId]` is the Need's Warning Shift (0 without one).
export function resolveWarningLevel(needId, value, traits, { localHour = null, shifts = {}, activeTellId = null } = {}) {
  const band = resolveBalanceBand(needId, value);
  const policy = WARNING_POLICY[needId];
  if (policy.always.includes(band)) return band;
  const point = resolveWarningPoint(needId, traits, { localHour, shift: shifts[needId] ?? 0 });
  if (!isPastWarningPoint(needId, value, point)) {
    if (isFirstLevelWarning(needId, activeTellId) && value < point + L1_EXIT_HYSTERESIS_POINTS) {
      return policy.first;
    }
    return null;
  }
  return policy.bands.includes(band) ? band : policy.first;
}

// Warning Shifts from the Body Conditions and the other Needs (stage 2). A
// shift moves only the first warning; the bands always told stay (P18).
export const WARNING_SHIFTS = Object.freeze({
  // Coffee or tea masks tiredness: Energy warns 15 points later for three hours.
  caffeine: -15,
  // Exhaustion or illness: Desire warns 15 points later.
  fatigue: -15,
  // Substance Module (stage 3, P37). Cannabis from `high`: hunger 15 points earlier.
  cannabisHunger: 15,
  // An hour after a cigarette: hunger 10 points later.
  postSmoke: -10,
  // Cannabis from `mellow`, or a hangover: thirst 10 points earlier each.
  cannabisThirst: 10,
  hangover: 10,
  // Alcohol: desire earlier at `tipsy` and `drunk`; `buzzed` and `wasted` do nothing.
  alcoholDesire: Object.freeze({ tipsy: 10, drunk: 15 }),
});
// P16: exhaustion is Energy below 20; illness is a Health warning in place with Health below 75.
const EXHAUSTION_BELOW = 20;
const ILLNESS_BELOW = 75;

// The Warning Shifts at `currentTimeMs`. `healthWarned`: whether a Health
// warning is in place (needsTells.isWarningTellId on the Tell communicated);
// `traits`: the resolved profile, for the substance levels. Shifts of one Need
// add up; the limits of P1 apply to the point they give (P37).
export function resolveWarningShifts({ values, conditions, healthWarned, currentTimeMs, traits, asleep = false }) {
  const shifts = {};
  const add = (needId, shift) => {
    shifts[needId] = (shifts[needId] ?? 0) + shift;
  };
  if (isConditionActive(conditions.caffeineUntilAt, currentTimeMs)) add('energy', WARNING_SHIFTS.caffeine);
  if (values.energy < EXHAUSTION_BELOW || (healthWarned && values.health < ILLNESS_BELOW)) add('desire', WARNING_SHIFTS.fatigue);
  if (conditions.substancesOn && traits) {
    const levels = resolveSubstanceLevels(conditions, currentTimeMs, traits, { asleep });
    if (levels.cannabis !== null) {
      add('hydration', WARNING_SHIFTS.cannabisThirst);
      if (levelIndexOf('cannabis', levels.cannabis) >= levelIndexOf('cannabis', 'high')) add('satiety', WARNING_SHIFTS.cannabisHunger);
    }
    if (isConditionActive(conditions.hangoverUntilAt, currentTimeMs)) add('hydration', WARNING_SHIFTS.hangover);
    if (isConditionActive(conditions.postSmokeUntilAt, currentTimeMs)) add('satiety', WARNING_SHIFTS.postSmoke);
    const alcoholShift = WARNING_SHIFTS.alcoholDesire[levels.alcohol] ?? 0;
    if (alcoholShift) add('desire', alcoholShift);
  }
  return shifts;
}
