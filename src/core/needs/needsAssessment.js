import { isConditionActive } from './balance/balanceConditions.js';
import { hasCannabis, resolveSubstanceLevels } from './balance/balanceSubstances.js';
import {
  ASSESSED_SUBSTANCE_IDS, HOUR_MS, isSubstanceSubject, NEED_IDS, NEEDS_MAX_CLOSED_TOTAL_ITEMS,
  NEEDS_MAX_RECOVERY_EVENTS, NEEDS_MIN_CLOSED_EVENTS, NEEDS_RECOVERY_HOURS_PER_EVENT, RECONCILIATION_ASLEEP_CYCLE_COUNT,
  RECONCILIATION_CYCLE_COUNT, resolveClosedItems, SLEEP_TRANSITIONS,
} from './needsDefinitions.js';
import { resolveLocalTime } from './needsLocalTime.js';
import { matchOption, matchVolume } from './needsOptions.js';
import { buildClosedPrompt, buildPolarPrompt } from './needsPrompts.js';
import { askNeeds, isRecord, parseTimestamp, recordDiagnostic } from './needsState.js';
import { isAlcoholAsked, isSubstanceInUse } from './needsSubstances.js';
import { isWarningTellId } from './needsTells.js';

const MINUTE_MS = 60_000;
import { isNeedEnabled } from './needsTraits.js';
import { resolveWarningLevel } from './needsWarnings.js';

// Energy is assessed every cycle while the companion sleeps or below this value.
const ENERGY_ASSESSED_BELOW = 60;

// Assessment Subjects in use: the Needs in use (Desire only for a confirmed
// adult) and, with the Substance Module on, the substances the companion uses.
export function getAssessmentSubjectIds(record) {
  return [...NEED_IDS.filter((id) => isNeedEnabled(id, record.traitProfile)),
    ...ASSESSED_SUBSTANCE_IDS.filter((id) => isSubstanceInUse(record, id))];
}

// Whether a substance has an effect or a Tell in place: it is then asked about every cycle.
function isSubstanceActive(record, substanceId, conditions, timeMs, traits) {
  if (record.substances[substanceId].lastCommunicatedTellId !== null) return true;
  if (substanceId === 'cannabis') return hasCannabis(conditions, timeMs) || isConditionActive(conditions.cannabisAfterUntilAt, timeMs);
  return resolveSubstanceLevels(conditions, timeMs, traits, { asleep: record.sleepState === 'sleeping' }).tobacco !== null ||
    isConditionActive(conditions.dizzyUntilAt, timeMs);
}

// Subjects asked about in this cycle. Reconciliation, a window longer than one
// cycle (recovered hours) and a pending assessment all leave every subject
// unconfirmed for some period, so they ask about every subject in use.
// `warningContext` holds the local hour and the Warning Shifts the warnings are
// decided with (resolveWarningLevel); the Body Conditions of the last cycle
// (`conditions`) tell whether a substance is active.
export function selectAssessmentNeeds(record, provisionalValues, traits, window, warningContext = {}) {
  const enabledIds = getAssessmentSubjectIds(record);
  const reconCount = record.sleepState === 'sleeping' ? RECONCILIATION_ASLEEP_CYCLE_COUNT : RECONCILIATION_CYCLE_COUNT;
  if ((record.processedCycleCount + 1) % reconCount === 0 ||
      window.windowEndMs - window.windowStartMs > HOUR_MS || isAssessmentPending(record)) return enabledIds;
  const conditions = warningContext.conditions ?? record.conditions;
  return enabledIds.filter((id) => {
    // A substance with an effect or a Tell in place at any moment of the window
    // is asked every cycle. Without new events the amounts only fall and the
    // craving only grows, so the window's start and end cover it.
    // Alcohol, for a companion who drinks, is asked every cycle (P46): a drink is
    // known in the cycle after it, and each period holds one hour.
    // Cannabis is asked every awake cycle so daytime use is caught promptly.
    if (id === 'alcohol') return true;
    if (id === 'cannabis' && record.sleepState !== 'sleeping') return true;
    if (isSubstanceSubject(id)) {
      return [window.windowStartMs, window.windowEndMs].some((timeMs) => isSubstanceActive(record, id, conditions, timeMs, traits));
    }
    const need = record.needs[id];
    // A Need with a warning in place is consulted every cycle: the warning
    // itself prompts the companion to act, and that action must be seen. An
    // Event Tell (a message of fixed duration) does not (P19). Unrenewed
    // `desire.elevated` stops forcing hourly polling once its Tell expires.
    const desireElevatedExpired = id === 'desire' && need.lastCommunicatedTellId === 'elevated' &&
      Number.isFinite(parseTimestamp(need.tellExpiresAt)) && parseTimestamp(need.tellExpiresAt) <= window.windowEndMs;
    if (isWarningTellId(id, need.lastCommunicatedTellId) && !desireElevatedExpired) return true;
    // Otherwise Desire waits for the reconciliation.
    if (id === 'desire') return false;
    const values = [need.currentValue, provisionalValues[id]];
    // A Need past its Warning Point, or in a band always told.
    if (values.some((value) => resolveWarningLevel(id, value, traits, warningContext) !== null)) return true;
    if (id === 'energy') return record.sleepState === 'sleeping' || values.some((value) => value < ENERGY_ASSESSED_BELOW);
    if (id === 'health') return values.some((value) => value < 100);
    return false;
  });
}

export function isAssessmentPending(record) {
  return Number.isFinite(parseTimestamp(record.assessmentPendingSinceAt));
}

// Keeps the oldest unconfirmed period: the next assessment covers it, and the
// engine projects the Needs from the journal at its start.
function markAssessmentPending(record, pendingFromAt) {
  if (!isAssessmentPending(record)) record.assessmentPendingSinceAt = pendingFromAt;
}

function clearAssessmentPending(record) {
  record.assessmentPendingSinceAt = null;
}

// Over the total, items are taken first from what weighs least on the body:
// eating, drinking and sleep keep theirs longest.
const CLOSED_CAP_TRIM_PRIORITY = Object.freeze([
  'desire', 'hygiene', 'tobacco', 'alcohol', 'cannabis', 'health', 'social', 'bladder', 'hydration', 'energy', 'satiety',
]);

// Items each Need of a Closed Assessment may list: its minimum, or one per
// NEEDS_RECOVERY_HOURS_PER_EVENT hours of its period up to
// NEEDS_MAX_RECOVERY_EVENTS when that is more. When the Needs together pass
// NEEDS_MAX_CLOSED_TOTAL_ITEMS, items are taken away in CLOSED_CAP_TRIM_PRIORITY
// order, each Need keeping at least one, so a long recovered period still
// holds the meals, drinks and sleep of those hours.
export function resolveClosedLimits(needIds, periods) {
  const perEventMs = NEEDS_RECOVERY_HOURS_PER_EVENT * HOUR_MS;
  const limits = Object.fromEntries(needIds.map((id) => {
    const byPeriod = Math.ceil((periods[id].endMs - periods[id].startMs) / perEventMs);
    return [id, Math.max(NEEDS_MIN_CLOSED_EVENTS[id] ?? 1, Math.min(NEEDS_MAX_RECOVERY_EVENTS, byPeriod))];
  }));
  let total = needIds.reduce((sum, id) => sum + limits[id], 0);
  for (const id of CLOSED_CAP_TRIM_PRIORITY) {
    while (total > NEEDS_MAX_CLOSED_TOTAL_ITEMS && (limits[id] ?? 0) > 1) {
      limits[id] -= 1;
      total -= 1;
    }
  }
  return limits;
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

// Usual ways of saying yes or no, and JSON booleans.
const POLAR_WORDS = Object.freeze({
  y: 'yes', yeah: 'yes', yep: 'yes', yup: 'yes', sure: 'yes', true: 'yes', affirmative: 'yes', of_course: 'yes',
  n: 'no', nope: 'no', nah: 'no', false: 'no', not_at_all: 'no',
});

function readPolarAnswer(value) {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  const option = matchOption(value, ['yes', 'no']);
  if (option !== null || typeof value !== 'string') return option;
  return POLAR_WORDS[value.trim().toLowerCase().replace(/[.!]+$/u, '').trim().replace(/\s+/gu, '_')] ?? null;
}

// Keys and answers are read regardless of case and surrounding spaces ("Yes",
// " no "), and so are the usual ways of saying yes or no ("yep", true); an
// exact key takes precedence over a variant, and two variants that disagree
// count as "unknown". Anything else, a copied placeholder included, counts as "unknown".
function parsePolarResponses(needIds, response) {
  const answers = new Map();
  const exact = new Set();
  if (isRecord(response)) {
    for (const [key, value] of Object.entries(response)) {
      const needId = normalizeText(key);
      const answer = readPolarAnswer(value) ?? 'unknown';
      if (key === needId) {
        answers.set(needId, answer);
        exact.add(needId);
      } else if (!exact.has(needId)) {
        answers.set(needId, answers.has(needId) && answers.get(needId) !== answer ? 'unknown' : answer);
      }
    }
  }
  return Object.fromEntries(needIds.map((id) => [id, answers.get(id) ?? 'unknown']));
}

// A field of an item, by its exact key or by a variant in case or spaces.
function readField(item, field) {
  if (Object.hasOwn(item, field)) return item[field];
  const key = Object.keys(item).find((candidate) => candidate.trim().toLowerCase() === field.toLowerCase());
  return key === undefined ? undefined : item[key];
}

// One of `options`, read as needsOptions.js describes. Null for anything else:
// a description or a copied placeholder.
function readOption(value, options) {
  return matchOption(value, options);
}

// The kind of a listed item: the one named in `type`, or for an item without
// `type` the single kind whose fields it has (P7). Null when `type` names no
// kind, when no kind or several kinds fit, or when the item has a field of
// another kind: fields of two kinds discard the item.
function resolveItemKind(rule, item) {
  const names = Object.keys(rule.kinds);
  if (!rule.typed) return names[0];
  const has = (field) => readField(item, field) !== undefined;
  // T2's Desire item named its sign in `direction`: read as a kind of today it could invert the change.
  if (rule.retiredFields.some(has)) return null;
  const othersHave = (name) => names.some((other) => other !== name &&
    Object.keys(rule.kinds[other].fields).some((field) => !Object.hasOwn(rule.kinds[name].fields, field) && has(field)));
  const typeValue = readField(item, 'type');
  const typeName = typeValue === undefined ? undefined : readOption(typeValue, names);
  if (typeName === null) return null;
  let aliasName;
  if (rule.typeAliasField !== null) {
    const aliasValue = readField(item, rule.typeAliasField);
    if (aliasValue !== undefined) {
      aliasName = readOption(aliasValue, names);
      if (aliasName === null) return null;
    }
  }
  if (typeName !== undefined && aliasName !== undefined && typeName !== aliasName) return null;
  const explicitName = typeName ?? aliasName;
  // Without `type`, an item whose fields could also be an incomplete item of
  // another kind is unclear: {magnitude} alone is cooled, or arousal without its cause.
  const fieldsOf = (name) => Object.keys(rule.kinds[name].fields);
  const couldBeOther = (name) => names.some((other) => other !== name &&
    fieldsOf(name).filter(has).every((field) => Object.hasOwn(rule.kinds[other].fields, field)));
  const name = explicitName !== undefined
    ? explicitName
    : names.filter((candidate) => fieldsOf(candidate).every(has) && !othersHave(candidate) && !couldBeOther(candidate))
      .reduce((found, candidate, index, matches) => (matches.length === 1 ? candidate : found), null);
  return name === null || othersHave(name) ? null : name;
}

// One listed item, validated against its kind's fields and the Need's period,
// as the balance event it becomes. The app adds the activity, the status and
// the instant of the local time `at`. Other keys are ignored. Null when the
// kind is unclear, a field is missing or invalid, or the time is outside the period.
function readClosedItem(needId, item, period, timeZone, items = resolveClosedItems()) {
  if (!isRecord(item)) return null;
  const rule = items[needId];
  const kindName = resolveItemKind(rule, item);
  if (kindName === null) return null;
  const kind = rule.kinds[kindName];
  const values = {};
  for (const [field, options] of Object.entries(kind.fields)) {
    const reported = readField(item, field);
    const value = field === 'volumeMl' ? matchVolume(reported, options) : readOption(reported, options);
    if (value === null) return null;
    values[field] = value;
  }
  const occurredAtMs = resolveLocalTime(readField(item, 'at'), period.startMs, period.endMs, timeZone);
  if (occurredAtMs === null) return null;
  const occurredAt = new Date(occurredAtMs).toISOString();
  // The evidence names the minute: "13:00" told as the end of one period and
  // again as the start of the next is the same event (see readNeedEvents).
  const evidenceAt = new Date(Math.ceil(occurredAtMs / MINUTE_MS) * MINUTE_MS).toISOString();
  const activity = rule.activity ?? values.transition;
  const fixedValues = kind.fixedFields
    ? Object.values(kind.fixedFields).filter((value) => !(rule.typed && value === kindName))
    : [];
  const categories = rule.activity === null ? [] : [...(rule.typed ? [kindName] : []), ...Object.values(values), ...fixedValues];
  return {
    occurredAtMs,
    sourceEventId: JSON.stringify([needId, activity, evidenceAt, ...categories]),
    balanceEvent: {
      type: kind.type, occurredAt, status: 'completed',
      ...(kind.type === 'sleep_state'
        ? { sleepState: SLEEP_TRANSITIONS[values.transition] }
        : {
          ...(kind.fixedFields ?? {}),
          ...Object.fromEntries(kind.balanceFields.map((field) => [field, values[field]])),
        }),
    },
  };
}

function toItemList(reported) {
  return Array.isArray(reported) ? reported : (reported === undefined ? [] : [reported]);
}

// The valid items listed for one Need, oldest first, at most `maxEvents`: the
// latest valid ones are kept, as the closest to the companion's state now. A single object counts as a one-item list.
// Invalid, repeated or excess items are discarded, and so is evidence already
// consumed by an earlier cycle: the items of the latest minute it counted,
// which the next period can tell again as its start ("13:00").
function readNeedEvents(needId, reported, period, maxEvents, countedIds, timeZone, closedItems) {
  const items = toItemList(reported);
  let invalid = items.length === 0 || items.length > maxEvents;
  const valid = [];
  for (const item of items) {
    const read = readClosedItem(needId, item, period, timeZone, closedItems);
    if (!read || valid.some((other) => other.sourceEventId === read.sourceEventId)) invalid = true;
    else valid.push(read);
  }
  valid.sort((first, second) => first.occurredAtMs - second.occurredAtMs);
  const counted = new Set([countedIds ?? []].flat());
  const accepted = valid.slice(-maxEvents).filter(({ sourceEventId }) => !counted.has(sourceEventId));
  return { invalid, accepted };
}

// The ids of the accepted items told at the latest minute: one id is kept as a string.
function latestMinuteIds(accepted) {
  const latestMinute = Math.ceil(accepted.at(-1).occurredAtMs / MINUTE_MS);
  const ids = accepted.filter(({ occurredAtMs }) => Math.ceil(occurredAtMs / MINUTE_MS) === latestMinute)
    .map(({ sourceEventId }) => sourceEventId);
  return ids.length === 1 ? ids[0] : ids;
}

// Sleep over Energy's period from the answer that followed a "yes": an empty
// list is sleep through the whole period; otherwise the transitions, which set
// the state from the time each happened. If the first one is waking up, the
// companion slept from the period start. Anything invalid gives null, and the
// last confirmed Sleep State holds.
function readSleepAnswer(reported, period, maxEvents, timeZone) {
  if (Array.isArray(reported) && reported.length === 0) return { initialState: 'sleeping', transitions: [] };
  const items = toItemList(reported);
  if (items.length === 0) return null;
  const read = items.map((item) => readClosedItem('energy', item, period, timeZone));
  if (read.includes(null)) return null;
  read.sort((first, second) => first.occurredAtMs - second.occurredAtMs);
  // Over the limit, the latest transitions are kept: they end in the state
  // the companion is in now, and the first one kept sets the state before it.
  const transitions = read.slice(-maxEvents);
  if (transitions.some((transition, index) => index > 0 && transition.occurredAtMs === transitions[index - 1].occurredAtMs)) {
    return null;
  }
  return {
    initialState: transitions[0].balanceEvent.sleepState === 'awake' ? 'sleeping' : 'awake',
    transitions: transitions.map(({ balanceEvent }) => balanceEvent),
  };
}

// Asks the Polar Assessment and, for the Needs answered "yes", the Closed
// Assessment, each Need about its own period (`periods[needId]`, with
// `startMs` and `endMs`). `context` holds the cycle end the periods are told
// from (`referenceMs`), the Clock's time zone, the prompt situation and where a
// new unconfirmed period starts (`pendingFromAt`). Returns whether the
// assessment is confirmed, the Needs whose periods it confirms, the events in
// balance form, the Sleep State answer (null keeps the last state) and whether
// Health may recover.
export async function assessNeeds(record, options, needIds, periods, context) {
  const outcome = { confirmed: !isAssessmentPending(record), confirmedIds: [], events: [], sleep: null, healthNo: false };
  if (needIds.length === 0) return outcome;
  const { referenceMs, timeZone, situation, pendingFromAt } = context;
  const timestamp = options.now.toISOString();
  // A companion who drinks reports alcohol under `alcohol`; Hydration asks about the rest (P49).
  const alcoholAsked = isAlcoholAsked(record);
  const energyAsleep = record.sleepState === 'sleeping';
  const polarPrompt = buildPolarPrompt(needIds, periods, { referenceMs, timeZone, situation, alcoholAsked, energyAsleep });
  const polarResult = await askNeeds(record, options, polarPrompt, 'polar');
  const polarCompleted = polarResult?.status === 'completed';
  const polarResponses = parsePolarResponses(needIds, polarCompleted ? polarResult.askResponse : null);
  const positiveIds = needIds.filter((id) => polarResponses[id] === 'yes');
  const knownIds = needIds.filter((id) => polarResponses[id] !== 'unknown');
  // Only a Polar Assessment answered with at least one "yes" or "no" confirms the
  // period and counts as an assessment. An answer without one (all "unknown",
  // empty or unreadable) carries no information, like a platform failure.
  const confirmed = polarCompleted && knownIds.length > 0;
  outcome.confirmed = confirmed;
  if (!confirmed) markAssessmentPending(record, pendingFromAt);
  if (polarResult?.status === 'skipped') return outcome;
  if (confirmed) {
    record.assessedCycleCount += 1;
    record.lastAssessmentAt = timestamp;
  }

  const assessment = {
    cycleId: options.cycleId,
    windowStartAt: new Date(Math.min(...needIds.map((id) => periods[id].startMs))).toISOString(),
    windowEndAt: new Date(Math.max(...needIds.map((id) => periods[id].endMs))).toISOString(),
    polarResponses,
    status: knownIds.length === 0 ? 'unconfirmed' : (knownIds.length === needIds.length ? 'completed' : 'partial'),
  };
  record.lastAssessment = assessment;
  if (polarCompleted && !confirmed) {
    recordDiagnostic(record, 'ask', timestamp, 'UNCONFIRMED_POLAR_ASSESSMENT', undefined, { stage: 'polar' });
  }
  // Health recovers only in a period confirmed free of new events that changed it.
  outcome.healthNo = polarResponses.health === 'no';
  // A companion who answered no for Energy stayed in the same sleep state for the whole period.
  if (polarResponses.energy === 'no') outcome.sleep = { initialState: energyAsleep ? 'sleeping' : 'awake', transitions: [] };
  if (positiveIds.length === 0) {
    if (confirmed) {
      clearAssessmentPending(record);
      outcome.confirmedIds = knownIds;
    }
    return outcome;
  }

  const limits = resolveClosedLimits(positiveIds, periods);
  // Alcoholic drinks are listed only under `alcohol` (P48).
  const items = resolveClosedItems({ alcoholAsked });
  const closedPrompt = buildClosedPrompt(positiveIds, periods, limits, { referenceMs, timeZone, items });
  const closedResult = await askNeeds(record, options, closedPrompt, 'closed');
  if (closedResult?.status !== 'completed') {
    assessment.status = 'partial';
    markAssessmentPending(record, pendingFromAt);
    outcome.confirmed = false;
    outcome.sleep = null;
    outcome.healthNo = false;
    return outcome;
  }
  // The platform answered both Asks. An invalid item is the companion's
  // answer, not a platform failure, so it does not keep the assessment pending.
  clearAssessmentPending(record);
  outcome.confirmedIds = knownIds;

  const closedResponse = closedResult.askResponse;
  const markInvalid = () => {
    assessment.status = 'partial';
    recordDiagnostic(record, 'ask', timestamp, 'INVALID_CLOSED_ASSESSMENT', undefined, { stage: 'closed' });
  };
  for (const id of positiveIds) {
    const reported = isRecord(closedResponse) ? readField(closedResponse, id) : undefined;
    if (id === 'energy') {
      outcome.sleep = readSleepAnswer(reported, periods[id], limits[id], timeZone);
      if (outcome.sleep === null) markInvalid();
      continue;
    }
    const { invalid, accepted } = readNeedEvents(id, reported, periods[id], limits[id],
      record.lastActivityEventIds[id], timeZone, items);
    if (invalid) markInvalid();
    if (accepted.length) {
      outcome.events.push(...accepted.map(({ sourceEventId, balanceEvent }) => ({ needId: id, sourceEventId, balanceEvent })));
      record.lastActivityEventIds[id] = latestMinuteIds(accepted);
    }
  }
  return outcome;
}
