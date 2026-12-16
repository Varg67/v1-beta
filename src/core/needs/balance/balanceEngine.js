import {
  ALCOHOL_BLADDER_PER_UNIT, ASLEEP_RECOVERY_FACTOR, IMPAIRED_SLEEP_FACTOR, BALANCE_VERSION, BLADDER_WAKE_POINT, DAY_HOURS, DEFAULT_BALANCE_VALUES, DEPRIVATION_NEED_IDS,
  DEPRIVATION_RULES, DESIRE_SOCIAL_LINK_WINDOW_HOURS, HEALTH_EFFECTS, HEALTH_RECOVERY_WAIT_HOURS, HOUR_MS,
  INTAKE_FACTOR_MAX, INTAKE_FACTOR_MIN, isPlainObject, MAX_DEPRIVATION_PER_HOUR, NATURAL_DESIRE_CAP, NEED_IDS,
  NEUTRAL_TRAIT_PROFILE, OVERFLOW_MESSAGE_MIN_EXCESS, PHYSIOLOGICAL_CRITICAL_LIMIT, REFERENCE_DAILY_FLUID_ML,
  resolveBalanceBand, resolveRecoveryRate, resolveSleepRecoveryCap, resolveTemporalRate, resolveTraitProfile,
  SLEEP_STATES, SOCIAL_BATTERY_POINTS,
} from './balanceParameters.js';
import {
  CONDITION_HOURS, cloneConditions, createConditions, extendCondition, isValidConditions, MAX_SOCIAL_EVENT_TIMES,
} from './balanceConditions.js';
import { collectBalanceEvents, getActivityEffect, getSocialLinkEffect, parseBalanceTimestamp } from './balanceEvents.js';
import { resolveNapExcess, resolveSleepGain, resolveSleepHalfAt, resolveWaking } from './balanceSleep.js';
import {
  advanceSubstances, applyAlcoholDrink, applyCannabisUse, applyCravingTrigger, applySubstanceModule, applyTobaccoUse,
  noteFallingAsleep, noteWaking,
} from './balanceSubstances.js';

const MAX_INTAKE_HISTORY_EVENTS = 2048;
const DAY_MS = DAY_HOURS * HOUR_MS;
// Tolerance of the comparisons with sums of fractional points (85, 15 past 100).
const EPSILON = 1e-9;

function isOptionalTimestamp(value) {
  return value === null || Number.isFinite(parseBalanceTimestamp(value));
}

function isNeedValue(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function emptyExposure() {
  return Object.fromEntries(DEPRIVATION_NEED_IDS.map((id) => [id, 0]));
}

export function isCriticalExposure(exposure) {
  return isPlainObject(exposure) && Object.keys(exposure).length === DEPRIVATION_NEED_IDS.length &&
    DEPRIVATION_NEED_IDS.every((id) => Number.isFinite(exposure[id]) && exposure[id] >= 0);
}

export function isIntakeHistory(history) {
  return Array.isArray(history) && history.length <= MAX_INTAKE_HISTORY_EVENTS && history.every((entry) =>
    isPlainObject(entry) && Object.keys(entry).length === 2 && Number.isFinite(parseBalanceTimestamp(entry.occurredAt)) &&
    Number.isFinite(entry.volumeMl) && entry.volumeMl > 0 && entry.volumeMl <= Number.MAX_SAFE_INTEGER);
}

// `criticalExposureHours`, `intakeHistory` and `fluidIntakeCoverageStartedAt`
// carry the deprivation grace and the fluid intake of the last day across a
// replay that starts later than they began (a folded Needs Journal).
export function createBalanceState({
  values = {}, sleepState = 'unknown', traitProfile = NEUTRAL_TRAIT_PROFILE, conditions = createConditions(),
  criticalExposureHours = emptyExposure(), intakeHistory = [], fluidIntakeCoverageStartedAt = null,
} = {}) {
  if (!isPlainObject(values) || Object.keys(values).some((id) => !NEED_IDS.includes(id)) ||
      !Object.values(values).every(isNeedValue) || !SLEEP_STATES.includes(sleepState) || !isValidConditions(conditions) ||
      !isCriticalExposure(criticalExposureHours) || !isIntakeHistory(intakeHistory) ||
      !isOptionalTimestamp(fluidIntakeCoverageStartedAt)) {
    throw new TypeError('Invalid initial Balance State.');
  }
  const traits = resolveTraitProfile(traitProfile);
  const initialDesire = traits.libido === 'absent' ? 0 : DEFAULT_BALANCE_VALUES.desire;
  return {
    balanceVersion: BALANCE_VERSION,
    values: { ...DEFAULT_BALANCE_VALUES, desire: initialDesire, ...values },
    sleepState, sleepStartedAt: null, sleepEndedAt: null, lastWindowEndAt: null,
    criticalExposureHours: { ...criticalExposureHours },
    intakeHistory: intakeHistory.map((entry) => ({ ...entry })), fluidIntakeCoverageStartedAt,
    conditions: cloneConditions(conditions),
  };
}

export function isValidBalanceState(state) {
  if (!isPlainObject(state) || state.balanceVersion !== BALANCE_VERSION ||
      !isPlainObject(state.values) || Object.keys(state.values).length !== NEED_IDS.length ||
      !NEED_IDS.every((id) => Object.hasOwn(state.values, id) && isNeedValue(state.values[id])) ||
      !SLEEP_STATES.includes(state.sleepState) ||
      ![state.sleepStartedAt, state.sleepEndedAt, state.lastWindowEndAt, state.fluidIntakeCoverageStartedAt].every(isOptionalTimestamp) ||
      !isCriticalExposure(state.criticalExposureHours) || !isIntakeHistory(state.intakeHistory) ||
      !isValidConditions(state.conditions)) return false;
  return state.sleepState === 'sleeping' ||
    (state.conditions.sleepStartedAt === null && !(state.conditions.sleepGain > 0) && !state.conditions.sleepStartEstimated);
}

function iso(timestamp) {
  return new Date(timestamp).toISOString();
}

function extractCriticalRange(value, rate, hours) {
  const limit = PHYSIOLOGICAL_CRITICAL_LIMIT;
  const endValue = value + rate * hours;
  if (value < limit) return { start: 0, end: endValue >= limit ? (limit - value) / rate : hours };
  if (endValue < limit) return { start: (limit - value) / rate, end: hours };
  return null;
}

function applyHealthDynamics(context, startMs, durationHours, rates, canRecover, applyDelta) {
  const { state, deprivationToHealth, criticalExposureEvidence, traits } = context;
  const criticalRanges = [];
  const penalties = [];
  const boundaries = new Set([0, durationHours]);

  for (const id of DEPRIVATION_NEED_IDS) {
    const value = state.values[id];
    const rate = rates[id] ?? 0;
    const range = extractCriticalRange(value, rate, durationHours);
    if (range) {
      criticalRanges.push(range);
      boundaries.add(range.start);
      boundaries.add(range.end);
    }

    if (!deprivationToHealth || !range || !criticalExposureEvidence.has(id)) {
      state.criticalExposureHours[id] = 0;
      continue;
    }
    const priorExposure = value < PHYSIOLOGICAL_CRITICAL_LIMIT ? state.criticalExposureHours[id] : 0;
    const rule = DEPRIVATION_RULES[id];
    const start = range.start + Math.max(0, rule.graceHours - priorExposure);
    if (start < range.end) {
      boundaries.add(start);
      penalties.push({ start, end: range.end, damagePerHour: rule.damagePerHour });
    }
    state.criticalExposureHours[id] = value + rate * durationHours < PHYSIOLOGICAL_CRITICAL_LIMIT
      ? priorExposure + (range.end - range.start)
      : 0;
  }

  if (!canRecover && penalties.length === 0) return;
  const ordered = Array.from(boundaries).sort((a, b) => a - b);
  // Rest speeds recovery up: it doubles while the companion sleeps.
  const asleepFactor = state.sleepState === 'sleeping' ? ASLEEP_RECOVERY_FACTOR : 1;
  const recoveryRate = canRecover ? resolveRecoveryRate(traits) * asleepFactor : 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const from = ordered[index - 1];
    const until = ordered[index];
    const midpoint = (from + until) / 2;
    const damagePerHour = penalties.reduce(
      (sum, penalty) => midpoint >= penalty.start && midpoint < penalty.end ? sum + penalty.damagePerHour : sum, 0,
    );
    const segmentStartMs = startMs + from * HOUR_MS;
    const segmentEndMs = startMs + until * HOUR_MS;
    if (damagePerHour > 0) {
      const rawDelta = -Math.min(MAX_DEPRIVATION_PER_HOUR, damagePerHour) * (until - from);
      applyDelta('health', 'deprivation', rawDelta, segmentEndMs, null, segmentStartMs);
    } else if (recoveryRate > 0 && state.values.health < 100 &&
        !criticalRanges.some((range) => midpoint >= range.start && midpoint < range.end)) {
      applyDelta('health', 'recovery', recoveryRate * (until - from), segmentEndMs, null, segmentStartMs);
    }
  }
}

function intakeFactor(state, startMs) {
  const coverageMs = parseBalanceTimestamp(state.fluidIntakeCoverageStartedAt);
  if (!(startMs - coverageMs >= DAY_MS)) return 1;
  const volume = state.intakeHistory.reduce((sum, event) =>
    parseBalanceTimestamp(event.occurredAt) > startMs - DAY_MS ? sum + event.volumeMl : sum, 0);
  const factor = INTAKE_FACTOR_MIN + (1 - INTAKE_FACTOR_MIN) * volume / REFERENCE_DAILY_FLUID_ML;
  return Math.min(INTAKE_FACTOR_MAX, Math.max(INTAKE_FACTOR_MIN, factor));
}

// Health waits after a reported deterioration before recovering (P20). The end
// of the wait, or an improvement that ends it, marks the start of the
// improvement with Health's band at that instant; a later change of band clears it.
function endRecoveryWait(conditions, atMs, healthValue) {
  conditions.recoveryWaitUntilAt = null;
  conditions.improvingSinceAt = iso(atMs);
  conditions.improvingBand = resolveBalanceBand('health', healthValue);
}

function isRecoveryWaiting(conditions, atMs) {
  return parseBalanceTimestamp(conditions.recoveryWaitUntilAt) > atMs;
}

function applyTemporalSegment(context, startMs, endMs, applyDelta) {
  if (!(startMs < endMs)) return;
  const { state, needIds, traits, hydrationToBladder } = context;
  const { conditions } = state;
  const asleep = state.sleepState === 'sleeping';
  const elapsedHours = (endMs - startMs) / HOUR_MS;
  const rates = {};
  for (const id of needIds) {
    let rate = resolveTemporalRate(id, traits, state.sleepState);
    if (id === 'energy' && asleep) {
      // The sleep curve: segments never straddle the middle of S (see the timeline).
      const fromHours = Math.max(0, (startMs - parseBalanceTimestamp(conditions.sleepStartedAt)) / HOUR_MS);
      rate = resolveSleepGain(fromHours, fromHours + elapsedHours, traits) / elapsedHours;
      // Falling asleep drunk makes the whole episode recover 20% less (P34).
      if (conditions.sleepImpaired) rate *= IMPAIRED_SLEEP_FACTOR;
    }
    if (id === 'bladder' && hydrationToBladder) rate *= intakeFactor(state, startMs);
    rates[id] = rate;
  }

  const canRecover = context.recoveryEligible && !isRecoveryWaiting(conditions, startMs);
  if (needIds.includes('health') && (canRecover || context.deprivationToHealth)) {
    applyHealthDynamics(context, startMs, elapsedHours, rates, canRecover, applyDelta);
  }
  for (const id of needIds) {
    const rawDelta = rates[id] * elapsedHours;
    if (rawDelta === 0) continue;
    let upperCap = 100;
    if (id === 'desire') upperCap = NATURAL_DESIRE_CAP;
    else if (id === 'energy' && asleep) upperCap = resolveSleepRecoveryCap(traits);
    const before = state.values[id];
    applyDelta(id, 'temporal', rawDelta, endMs, null, startMs, upperCap);
    if (id === 'energy' && asleep) {
      conditions.sleepGain = Math.min(100, Math.max(0, conditions.sleepGain + state.values.energy - before));
    }
    // The bladder wakes a sleeping companion once per episode, at the instant it reaches 85 (P22).
    if (id === 'bladder' && asleep && !conditions.bladderWokeThisSleep && rates.bladder > 0 &&
        before < BLADDER_WAKE_POINT && state.values.bladder >= BLADDER_WAKE_POINT - EPSILON) {
      const crossingMs = startMs + Math.max(0, (BLADDER_WAKE_POINT - before) / rates.bladder) * HOUR_MS;
      conditions.bladderWakeUntilAt = extendCondition(conditions.bladderWakeUntilAt, crossingMs, CONDITION_HOURS.bladderWake);
      conditions.bladderWokeThisSleep = true;
    }
  }
  advanceSubstances(conditions, startMs, endMs, { asleep, traits });
}

// A Sleep State transition at `atMs`. Waking from an episode settles it: a nap
// gives back what passed its cap, and a sleep cut short leaves the companion groggy.
function updateSleepState(context, sleepState, occurredAt, estimated, applyDelta) {
  const { state, traits, needIds } = context;
  if (state.sleepState === sleepState) return;
  const { conditions } = state;
  const atMs = parseBalanceTimestamp(occurredAt);
  if (state.sleepState === 'sleeping') {
    if (sleepState === 'awake') {
      // A sleep whose start is not known is neither a nap nor cut short (P21).
      const waking = conditions.sleepStartedAt === null ? { nap: false, groggy: false }
        : resolveWaking(parseBalanceTimestamp(conditions.sleepStartedAt), atMs, conditions.sleepStartEstimated, estimated, traits);
      const excess = waking.nap ? resolveNapExcess(conditions.sleepGain) : 0;
      if (excess > 0 && needIds.includes('energy')) applyDelta('energy', 'temporal', -excess, atMs, null);
      if (waking.groggy && state.values.energy < 80) {
        conditions.groggyUntilAt = extendCondition(conditions.groggyUntilAt, atMs, CONDITION_HOURS.groggy);
      }
      noteWaking(conditions, atMs, waking, traits);
    }
    conditions.sleepStartedAt = null;
    conditions.sleepStartEstimated = false;
    conditions.sleepGain = 0;
    conditions.sleepImpaired = false;
    conditions.bladderWokeThisSleep = false;
  }
  if (sleepState === 'sleeping') {
    state.sleepStartedAt = occurredAt;
    state.sleepEndedAt = null;
    conditions.sleepStartedAt = occurredAt;
    conditions.sleepStartEstimated = estimated;
    conditions.sleepGain = 0;
    conditions.bladderWokeThisSleep = false;
    noteFallingAsleep(conditions, atMs, traits);
  } else if (sleepState === 'awake' && state.sleepState === 'sleeping') {
    state.sleepEndedAt = occurredAt;
  }
  state.sleepState = sleepState;
}

function recordIntake(state, occurredAt, volumeMl) {
  state.intakeHistory.push({ occurredAt, volumeMl });
  if (state.intakeHistory.length > MAX_INTAKE_HISTORY_EVENTS) {
    const discarded = state.intakeHistory.shift();
    if (!(parseBalanceTimestamp(state.fluidIntakeCoverageStartedAt) >= parseBalanceTimestamp(discarded.occurredAt))) {
      state.fluidIntakeCoverageStartedAt = discarded.occurredAt;
    }
  }
}

// Social Battery: an event that takes Social past the companion's point, from below.
function noteSocialBattery(context, before, atMs) {
  const rule = SOCIAL_BATTERY_POINTS[context.traits.solitudeComfort];
  if (!rule) return;
  const reached = (value) => (rule.exceeds ? value > rule.point + EPSILON : value >= rule.point - EPSILON);
  const { conditions } = context.state;
  if (reached(context.state.values.social) && !reached(before)) {
    conditions.socialBatteryUntilAt = extendCondition(conditions.socialBatteryUntilAt, atMs, CONDITION_HOURS.socialBattery);
  }
}

// What an accepted event leaves in the Body Conditions and in other Needs:
// the messages of eating or drinking too much, the caffeine effect, the Health
// wait, the relief message, the Social Link and the Social Battery, and with the
// Substance Module on, alcohol, Bladder's share of it and the tobacco triggers.
function applyEventConditions(context, event, before, atMs, applyDelta) {
  const { state, needIds } = context;
  const { conditions } = state;
  const excess = () => state.values[event.needId] === 100 &&
    before + getActivityEffect(event, before, context.traits).rawDelta - 100 >= OVERFLOW_MESSAGE_MIN_EXCESS - EPSILON;
  switch (event.type) {
    case 'meal':
      applyCravingTrigger(conditions, 'meal', context.traits);
      if (excess()) {
        conditions.overfullUntilAt = extendCondition(conditions.overfullUntilAt, atMs, CONDITION_HOURS.overfull);
        conditions.mealSleepyUntilAt = extendCondition(conditions.mealSleepyUntilAt, atMs, CONDITION_HOURS.mealSleepy);
      }
      break;
    case 'drink':
      if (excess()) conditions.bloatedUntilAt = extendCondition(conditions.bloatedUntilAt, atMs, CONDITION_HOURS.bloated);
      // Another cup renews the three hours without adding to them.
      if (event.beverageType === 'coffee_tea') {
        conditions.caffeineUntilAt = extendCondition(conditions.caffeineUntilAt, atMs, CONDITION_HOURS.caffeine);
        applyCravingTrigger(conditions, 'coffee', context.traits);
      }
      {
        // Alcohol fills the bladder by its units, at the instant of the drink (P8).
        const units = applyAlcoholDrink(conditions, event, atMs, context.traits);
        if (units > 0 && needIds.includes('bladder')) {
          applyDelta('bladder', 'activity', units * ALCOHOL_BLADDER_PER_UNIT, atMs, event.sourceEventId);
        }
      }
      break;
    case 'health_change': {
      const effect = HEALTH_EFFECTS[event.category];
      if (effect < 0) {
        conditions.recoveryWaitUntilAt = extendCondition(conditions.recoveryWaitUntilAt, atMs,
          HEALTH_RECOVERY_WAIT_HOURS[event.category]);
        conditions.improvingSinceAt = null;
        conditions.improvingBand = null;
      } else if (effect > 0 && isRecoveryWaiting(conditions, atMs)) {
        endRecoveryWait(conditions, atMs, state.values.health);
      }
      break;
    }
    case 'desire_relief':
      conditions.reliefOutcome = event.satisfaction;
      conditions.reliefUntilAt = new Date(atMs + CONDITION_HOURS.relief * HOUR_MS).toISOString();
      break;
    case 'social':
      conditions.socialEventAtList.push(event.occurredAt);
      noteSocialBattery(context, before, atMs);
      break;
    default:
      break;
  }
  // Social Link: a Desire event that also counts in Social, when the journal found
  // no Social event reported within an hour of it (context.socialLinkIds).
  const linkEffect = getSocialLinkEffect(event);
  if (linkEffect !== 0 && needIds.includes('social') && context.socialLinkIds.has(event.sourceEventId)) {
    applyDelta('social', 'activity', linkEffect, atMs, event.sourceEventId);
  }
}

// Events of the Substance Module itself, which change no Need (stage 3).
// Returns whether `event` was one of them.
function applySubstanceEvent(context, event, atMs) {
  const { conditions } = context.state;
  switch (event.type) {
    case 'substance_module': applySubstanceModule(conditions, event.enabled, atMs); return true;
    case 'cannabis_use': applyCannabisUse(conditions, event, atMs); return true;
    case 'tobacco_use': applyTobaccoUse(conditions, event, atMs, context.traits); return true;
    default: return false;
  }
}

export function processBalanceWindow(previousState, {
  windowStartAt,
  windowEndAt,
  traitProfile = NEUTRAL_TRAIT_PROFILE,
  events = [],
  needIds = NEED_IDS,
  recoveryEligible = false,
  crossNeedEffects = {},
  fluidIntakeCoverage = 'unknown',
  criticalExposureEvidence = [],
  socialLinkIds = [],
}) {
  if (!isValidBalanceState(previousState)) throw new TypeError('Invalid Balance State.');
  const startMs = parseBalanceTimestamp(windowStartAt);
  const endMs = parseBalanceTimestamp(windowEndAt);
  if (!(startMs < endMs && endMs - startMs <= HOUR_MS) || !Array.isArray(events) ||
      !Array.isArray(needIds) || new Set(needIds).size !== needIds.length ||
      !needIds.every((id) => NEED_IDS.includes(id)) || !isPlainObject(crossNeedEffects) ||
      !['known', 'unknown'].includes(fluidIntakeCoverage) || !Array.isArray(criticalExposureEvidence) ||
      !criticalExposureEvidence.every((id) => DEPRIVATION_NEED_IDS.includes(id)) || typeof recoveryEligible !== 'boolean' ||
      !(Array.isArray(socialLinkIds) || socialLinkIds instanceof Set) ||
      ![...socialLinkIds].every((id) => typeof id === 'string')) {
    throw new TypeError('Invalid Balance Window.');
  }
  const traits = resolveTraitProfile(traitProfile);
  const lastEndMs = parseBalanceTimestamp(previousState.lastWindowEndAt);
  if (startMs < lastEndMs) {
    return { state: previousState, deltas: [], acceptedEventCount: 0, duplicateEventCount: 0, rejectedEventCount: 0 };
  }

  const state = {
    ...previousState, values: { ...previousState.values },
    criticalExposureHours: { ...previousState.criticalExposureHours },
    intakeHistory: [...previousState.intakeHistory],
    conditions: cloneConditions(previousState.conditions),
  };
  const { conditions } = state;
  // A sleep whose start is not known counts from the first instant seen asleep (P21).
  if (state.sleepState === 'sleeping' && conditions.sleepStartedAt === null) {
    conditions.sleepStartedAt = iso(startMs);
    conditions.sleepStartEstimated = true;
    conditions.sleepGain = 0;
    conditions.bladderWokeThisSleep = false;
  }
  const hydrationToBladder = crossNeedEffects.hydrationToBladder === true && needIds.includes('bladder');
  const deprivationToHealth = crossNeedEffects.deprivationToHealth === true && needIds.includes('health');
  const hasGap = previousState.lastWindowEndAt !== null && startMs !== lastEndMs;
  // An unsimulated gap (Pause, Stop) keeps the last confirmed sleep state:
  // only a reported transition changes it.
  if (hasGap || !deprivationToHealth) state.criticalExposureHours = emptyExposure();
  if (hydrationToBladder && fluidIntakeCoverage === 'known') {
    if (hasGap || state.fluidIntakeCoverageStartedAt === null) {
      state.fluidIntakeCoverageStartedAt = iso(startMs);
      state.intakeHistory = [];
    }
    state.intakeHistory = state.intakeHistory.filter((entry) => parseBalanceTimestamp(entry.occurredAt) > startMs - DAY_MS);
  } else {
    state.fluidIntakeCoverageStartedAt = null;
    state.intakeHistory = [];
  }

  const orderedNeedIds = NEED_IDS.filter((id) => needIds.includes(id));
  const collected = collectBalanceEvents(events, startMs, endMs,
    ({ needId }) => needId === null || orderedNeedIds.includes(needId) || (hydrationToBladder && needId === 'hydration'));
  const explicitlyImproved = collected.normalized.some((event) =>
    event.type === 'health_change' && HEALTH_EFFECTS[event.category] > 0);
  const context = {
    state, traits, needIds: orderedNeedIds, hydrationToBladder, deprivationToHealth,
    recoveryEligible: recoveryEligible && !explicitlyImproved,
    criticalExposureEvidence: new Set(criticalExposureEvidence),
    socialLinkIds: new Set(socialLinkIds),
  };
  const deltas = [];
  let acceptedEventCount = 0;
  let rejectedEventCount = collected.rejectedEventCount;

  function applyDelta(needId, deltaType, rawDelta, occurredAtMs, sourceEventId, segmentStartMs, upperCap = 100) {
    if (!Number.isFinite(rawDelta)) throw new TypeError('Invalid Balance Delta.');
    const previous = state.values[needId];
    const ceiling = Math.max(previous, upperCap);
    const next = Math.min(ceiling, Math.max(0, previous + rawDelta));
    state.values[needId] = next;
    // The improvement lasts while Health stays in the band it had when it began.
    if (needId === 'health' && conditions.improvingBand !== null &&
        resolveBalanceBand('health', next) !== conditions.improvingBand) {
      conditions.improvingSinceAt = null;
      conditions.improvingBand = null;
    }
    deltas.push({
      needId, deltaType, rawDelta: rawDelta || 0, effectiveDelta: next - previous,
      occurredAt: iso(occurredAtMs), sourceEventId,
      ...(segmentStartMs === undefined ? {} : { segmentStartAt: iso(segmentStartMs) }),
    });
  }

  // A wait that ended before this window ends at its own instant.
  const waitUntilMs = parseBalanceTimestamp(conditions.recoveryWaitUntilAt);
  if (orderedNeedIds.includes('health') && waitUntilMs <= startMs) {
    endRecoveryWait(conditions, waitUntilMs, state.values.health);
  }

  const timeline = new Map();
  for (const event of collected.normalized) {
    if (!timeline.has(event.occurredAtMs)) timeline.set(event.occurredAtMs, []);
    timeline.get(event.occurredAtMs).push(event);
  }
  timeline.set(endMs, []);
  const addBoundary = (boundary) => {
    if (startMs < boundary && boundary < endMs && !timeline.has(boundary)) timeline.set(boundary, []);
  };
  if (hydrationToBladder && fluidIntakeCoverage === 'known') {
    const coverageAtMs = parseBalanceTimestamp(state.fluidIntakeCoverageStartedAt) + DAY_MS;
    const expiryBoundaries = [coverageAtMs, ...state.intakeHistory.map((entry) => parseBalanceTimestamp(entry.occurredAt) + DAY_MS)];
    for (const boundary of expiryBoundaries) addBoundary(boundary);
  }
  // The end of the Health wait, and the middle of S for each episode under way
  // or started here (the curve changes rate there).
  if (orderedNeedIds.includes('health')) addBoundary(waitUntilMs);
  const episodeStarts = [parseBalanceTimestamp(conditions.sleepStartedAt), ...collected.normalized
    .filter((event) => event.type === 'sleep_state' && event.sleepState === 'sleeping').map((event) => event.occurredAtMs)];
  for (const episodeStartMs of episodeStarts) {
    if (Number.isFinite(episodeStartMs)) addBoundary(resolveSleepHalfAt(episodeStartMs, traits));
  }

  if (conditions.substancesOn && parseBalanceTimestamp(conditions.substancesAt) < startMs) {
    advanceSubstances(conditions, startMs, startMs, { asleep: state.sleepState === 'sleeping', traits });
  }

  let cursorMs = startMs;
  for (const atMs of Array.from(timeline.keys()).sort((a, b) => a - b)) {
    applyTemporalSegment(context, cursorMs, atMs, applyDelta);
    if (orderedNeedIds.includes('health') && parseBalanceTimestamp(conditions.recoveryWaitUntilAt) <= atMs) {
      endRecoveryWait(conditions, atMs, state.values.health);
    }
    const group = timeline.get(atMs);
    const sleepEvents = group.filter((event) => event.type === 'sleep_state');
    if (sleepEvents.length > 1) {
      updateSleepState(context, 'unknown', iso(atMs), true, applyDelta);
      rejectedEventCount += sleepEvents.length;
    } else if (sleepEvents.length === 1) {
      updateSleepState(context, sleepEvents[0].sleepState, sleepEvents[0].occurredAt,
        sleepEvents[0].origin === 'estimated', applyDelta);
      acceptedEventCount += 1;
    }
    for (const event of group) {
      if (event.type === 'sleep_state') continue;
      if (applySubstanceEvent(context, event, atMs)) {
        acceptedEventCount += 1;
        continue;
      }
      if (event.type === 'drink' && hydrationToBladder && fluidIntakeCoverage === 'known') {
        recordIntake(state, event.occurredAt, event.volumeMl);
      }
      if (orderedNeedIds.includes(event.needId)) {
        const before = state.values[event.needId];
        const { rawDelta, upperCap } = getActivityEffect(event, before, traits);
        applyDelta(event.needId, event.needId === 'health' ? 'event' : 'activity', rawDelta, atMs,
          event.sourceEventId, undefined, upperCap);
        if (Object.hasOwn(state.criticalExposureHours, event.needId) &&
            state.values[event.needId] >= PHYSIOLOGICAL_CRITICAL_LIMIT) {
          state.criticalExposureHours[event.needId] = 0;
        }
        applyEventConditions(context, event, before, atMs, applyDelta);
      }
      acceptedEventCount += 1;
    }
    cursorMs = atMs;
  }
  // Social events of the last hour stay for the Social Link of later Desire events.
  const linkWindowMs = DESIRE_SOCIAL_LINK_WINDOW_HOURS * HOUR_MS;
  conditions.socialEventAtList = conditions.socialEventAtList
    .filter((occurredAt) => parseBalanceTimestamp(occurredAt) >= endMs - linkWindowMs)
    .slice(-MAX_SOCIAL_EVENT_TIMES);
  state.lastWindowEndAt = iso(endMs);
  return { state, deltas, acceptedEventCount, duplicateEventCount: collected.duplicateEventCount, rejectedEventCount };
}
