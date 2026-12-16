import {
  BEVERAGE_FACTORS, HEALTH_EFFECTS, HYGIENE_CARE_EFFECTS, MEAL_EFFECTS, SOCIAL_EFFECTS,
} from './balance/balanceParameters.js';
import { parseBalanceTimestamp } from './balance/balanceEvents.js';

const ESTIMATED_VOLUMES_ML = new Set([50, 100, 150, 250, 330, 500, 1000]);
const MAX_EVENTS_PER_NEED = 4;
const POLAR_QUESTIONS = Object.freeze({
  energy: 'Can you confirm periods of wakefulness or actual sleep within this window?',
  health: 'Can you confirm a new change in your fictional physical condition or a period of ordinary recovery?',
  satiety: 'Did you complete any eating occasions?',
  hydration: 'Did you drink any beverages?',
  bladder: 'Did you urinate?',
  desire: 'Did your abstract level of desire change for an established reason?',
  hygiene: 'Did you complete any personal cleaning or hygiene care?',
  social: 'Did a completed social interaction meaningfully affect your satisfaction?',
});

const CLOSED_RULES = Object.freeze({
  energy: 'energy: array of {sleepState: awake|sleeping, startAt, endAt} for confirmed intervals only',
  health: `health: events with category ${Object.keys(HEALTH_EFFECTS).join('|')}. Optionally add healthRecovery: "eligible" only for the whole window with positive evidence of recovery and no known aggravation; otherwise "unknown".`,
  satiety: `satiety: events with mealSize ${Object.keys(MEAL_EFFECTS).join('|')}`,
  hydration: `hydration: events with beverageType ${Object.keys(BEVERAGE_FACTORS).join('|')} and volumeMl ${[...ESTIMATED_VOLUMES_ML].join('|')}`,
  bladder: 'bladder: completed events, with timing only',
  desire: 'desire: events with direction increased|decreased and magnitude slight|moderate|substantial, no intimate details',
  hygiene: `hygiene: events with category ${[...Object.keys(HYGIENE_CARE_EFFECTS), 'full_bath'].join('|')}`,
  social: `social: events with socialEffect ${Object.keys(SOCIAL_EFFECTS).join('|')}; any companion interaction counts if confirmed`,
});

const EVENT_TYPES = Object.freeze({
  health: 'health_change', satiety: 'meal', hydration: 'drink', bladder: 'urination',
  desire: 'desire_change', hygiene: 'hygiene', social: 'social',
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describeWindow(window) {
  return `Use only ${window.windowStartAt} inclusive to ${window.windowEndAt} exclusive (UTC).`;
}

export function buildBalancePolarPrompt(needIds, window) {
  return [
    'Polar Balance Assessment. Return one JSON object with yes/no/unknown for each requested key.',
    describeWindow(window),
    'Use yes only for verified narrative evidence of completed events or known intervals, no for confirmed absence, and unknown if unsure. Do not invent events.',
    ...needIds.map((needId) => `${needId}: ${POLAR_QUESTIONS[needId]}`),
  ].join('\n');
}

export function parseBalancePolarResponse(needIds, response) {
  return Object.fromEntries(needIds.map((needId) => {
    const answer = isObject(response) && Object.hasOwn(response, needId) ? response[needId] : undefined;
    return [needId, answer === 'yes' || answer === 'no' ? answer : 'unknown'];
  }));
}

export function buildBalanceClosedPrompt(needIds, window) {
  return [
    'Closed Balance Assessment. You answered yes for these needs. Return a compact JSON object with arrays for the listed needs.',
    describeWindow(window),
    `Report up to ${MAX_EVENTS_PER_NEED} established completed events per need, in chronological order. Use "status":"completed" and "occurredAt" UTC timestamps. Omit uncertain timing, intentions, narrative, IDs, scores and deltas. Sleep/wake intervals use startAt and endAt instead.`,
    ...needIds.map((needId) => CLOSED_RULES[needId]),
  ].join('\n');
}

function parseSleepIntervals(intervals, start, end) {
  const ordered = [];
  for (const interval of intervals) {
    if (!isObject(interval) || !['awake', 'sleeping'].includes(interval.sleepState) ||
        Object.keys(interval).some((field) => !['startAt', 'endAt', 'sleepState'].includes(field))) return null;
    const from = parseBalanceTimestamp(interval.startAt);
    const to = parseBalanceTimestamp(interval.endAt);
    if (!(from >= start && from < to && to <= end)) return null;
    ordered.push({ from, to, sleepState: interval.sleepState });
  }
  ordered.sort((a, b) => a.from - b.from);
  if (ordered.some((interval, index) => index > 0 && interval.from < ordered[index - 1].to)) return null;
  return ordered.flatMap(({ from, to, sleepState }, index) => [
    { type: 'sleep_state', occurredAt: new Date(from).toISOString(), sleepState },
    ...(to < end && to !== ordered[index + 1]?.from
      ? [{ type: 'sleep_state', occurredAt: new Date(to).toISOString(), sleepState: 'unknown' }]
      : []),
  ]);
}

export function parseBalanceClosedResponse(needIds, response, window) {
  const events = [];
  let incomplete = !isObject(response);
  const recoveryEligible = needIds.includes('health') && isObject(response) &&
    Object.hasOwn(response, 'healthRecovery') && response.healthRecovery === 'eligible';
  for (const needId of needIds) {
    const entries = isObject(response) && Object.hasOwn(response, needId) ? response[needId] : undefined;
    const confirmsRecovery = needId === 'health' && recoveryEligible;
    if (!Array.isArray(entries) || (!entries.length && !confirmsRecovery) || entries.length > MAX_EVENTS_PER_NEED) {
      incomplete = true;
      continue;
    }
    if (needId === 'energy') {
      const transitions = parseSleepIntervals(entries, window.windowStartMs, window.windowEndMs);
      if (transitions) events.push(...transitions);
      else incomplete = true;
      continue;
    }
    for (const event of entries) {
      if (!isObject(event) || event.status !== 'completed' ||
          (needId === 'hydration' && !ESTIMATED_VOLUMES_ML.has(event.volumeMl))) {
        incomplete = true;
        continue;
      }
      events.push({ ...event, type: EVENT_TYPES[needId] });
    }
  }
  return { events, recoveryEligible, incomplete };
}
