import { NATURAL_DESIRE_CAP, resolveSleepRecoveryCap, resolveTemporalRate } from './balance/balanceParameters.js';
import {
  applyUnconfirmedLimit, NEED_IDS, NEEDS_UNCONFIRMED_FLOOR_AFTER_HOURS,
  NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS, resolveUnconfirmedLimit, worseNeedValue,
} from './needsDefinitions.js';

// Temporal value of a Need after `hours` at `rate`, bounded to 0–100. Desire
// rises on its own only up to its natural cap, and Energy asleep up to the
// sleep recovery cap; neither cap lowers a higher value.
function projectValue(value, rate, hours, cap = 100) {
  const ceiling = Math.max(value, cap);
  return Math.min(ceiling, Math.max(0, value + rate * hours));
}

function resolveCap(needId, sleepState, traits) {
  if (needId === 'desire') return NATURAL_DESIRE_CAP;
  return needId === 'energy' && sleepState === 'sleeping' ? resolveSleepRecoveryCap(traits) : 100;
}

// Unconfirmed projection (safeguard) from the values at the start of the
// unconfirmed period, `spanHours` later: Temporal Deltas at the rate of the
// last confirmed Sleep State, normal up to the floor threshold, then no worse
// than one band beyond the baseline's band, and frozen after the freeze
// threshold. Health does not recover without a confirmed assessment.
export function projectUnconfirmedValues(baseline, { sleepState, traits, spanHours }) {
  if (!Number.isFinite(spanHours) || spanHours < 0) throw new TypeError('Invalid projection span.');
  const decayHours = Math.min(spanHours, NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS);
  return Object.fromEntries(NEED_IDS.map((id) => {
    const rate = resolveTemporalRate(id, traits, sleepState);
    const cap = resolveCap(id, sleepState, traits);
    const value = projectValue(baseline[id], rate, decayHours, cap);
    if (spanHours <= NEEDS_UNCONFIRMED_FLOOR_AFTER_HOURS) return [id, value];
    // The limit never lies short of the value already reached, so a Need never climbs back.
    const shortTierValue = projectValue(baseline[id], rate, NEEDS_UNCONFIRMED_FLOOR_AFTER_HOURS, cap);
    const limit = worseNeedValue(id, resolveUnconfirmedLimit(id, baseline[id]), shortTierValue);
    return [id, applyUnconfirmedLimit(id, value, limit)];
  }));
}
