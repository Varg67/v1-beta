import {
  ENERGY_REFERENCE_SPAN, GOOD_SLEEP_GAIN_FACTOR, GROGGY_BEFORE_SLEEP_SHARE, HOUR_MS, NAP_MAX_GAIN, NAP_MAX_HOURS,
  readBalanceTrait, SLEEP_FIRST_HALF_SHARE,
} from './balanceParameters.js';

// Sleep Episode (balance 0.8): from falling asleep to waking up. The first half
// of S recovers 60% of the reference span and the second half 40%; past S the
// second-half rate goes on (P17). `good` sleep gains 15% more. The projection of
// unconfirmed hours keeps the average rate, 80/S (P13).

function sleepHours(traits) {
  return readBalanceTrait(traits, 'sleepRequirementHours');
}

// Energy rates asleep, per hour, in the first and in the second half of S.
function halfRates(traits) {
  const hours = sleepHours(traits);
  const factor = readBalanceTrait(traits, 'sleepQuality') === 'good' ? GOOD_SLEEP_GAIN_FACTOR : 1;
  const half = hours / 2;
  return {
    half,
    first: factor * SLEEP_FIRST_HALF_SHARE * ENERGY_REFERENCE_SPAN / half,
    second: factor * (1 - SLEEP_FIRST_HALF_SHARE) * ENERGY_REFERENCE_SPAN / half,
  };
}

// Energy gained between `fromHours` and `toHours` after the episode started,
// before the recovery cap.
export function resolveSleepGain(fromHours, toHours, traits) {
  if (!(Number.isFinite(fromHours) && Number.isFinite(toHours) && fromHours >= 0 && toHours >= fromHours)) {
    throw new TypeError('Invalid sleep span.');
  }
  const { half, first, second } = halfRates(traits);
  const firstHours = Math.min(toHours, half) - Math.min(fromHours, half);
  const secondHours = Math.max(toHours, half) - Math.max(fromHours, half);
  return first * firstHours + second * secondHours;
}

// The instant in which the episode started at `startMs` changes rate.
export function resolveSleepHalfAt(startMs, traits) {
  return startMs + halfRates(traits).half * HOUR_MS;
}

// What waking at `wakeMs` from an episode started at `startMs` means: a nap
// (shorter than NAP_MAX_HOURS), whose gain is capped at NAP_MAX_GAIN, or a
// sleep that leaves the companion groggy when it ends before 75% of S.
// An episode whose start was estimated is neither (P21); an estimated wake
// preserves nap detection (no hangover on <2h nap) without spurious groggy.
export function resolveWaking(startMs, wakeMs, startEstimated, wakeEstimated, traits) {
  if (traits === undefined && typeof wakeEstimated === 'object' && wakeEstimated !== null) {
    traits = wakeEstimated;
    wakeEstimated = startEstimated;
  }
  if (startEstimated) return { nap: false, groggy: false };
  const hours = (wakeMs - startMs) / HOUR_MS;
  const nap = hours < NAP_MAX_HOURS;
  if (wakeEstimated) return { nap, groggy: false };
  return { nap, groggy: !nap && hours < GROGGY_BEFORE_SLEEP_SHARE * sleepHours(traits) };
}

// Gain a nap gives back on waking: what passed NAP_MAX_GAIN.
export function resolveNapExcess(sleepGain) {
  return Math.max(0, sleepGain - NAP_MAX_GAIN);
}
