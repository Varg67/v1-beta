import { cloneConditions } from './balance/balanceConditions.js';
import { BALANCE_VERSION, DESIRE_SOCIAL_LINK_WINDOW_HOURS } from './balance/balanceParameters.js';
import { applySubstanceModule, resolveSubstanceLevels } from './balance/balanceSubstances.js';
import {
  assessNeeds, getAssessmentSubjectIds, isAssessmentPending, selectAssessmentNeeds,
} from './needsAssessment.js';
import {
  DELTA_TYPE, HOUR_MS, isSubstanceSubject, NEED_IDS, NEEDS_MAX_CATCH_UP_HOURS, NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS,
  resolveNeedBand, SUBSTANCE_IDS,
} from './needsDefinitions.js';
import {
  addJournalEvents, addRecoverySpan, applySleepAnswer, createJournal, foldJournal, getBalanceEventId,
  getEarliestPeriodStart, getLinkedDesireEvents, replayJournal,
} from './needsJournal.js';
import { resolveLocalHour, resolveTimeZone } from './needsLocalTime.js';
import { isWarningTellId } from './needsTells.js';
import { resolveWarningShifts } from './needsWarnings.js';
import {
  cloneNeedsRecord, getSubjectState, isSubstanceModuleOn, parseTimestamp,
} from './needsState.js';
import { projectUnconfirmedValues } from './needsTimeline.js';
import { isNeedEnabled, resolveNeedsTraits } from './needsTraits.js';

export {
  clampNeedValue, NEED_DEFINITIONS, NEED_IDS, NEED_POLARITY, resolveNeedBand, resolveNeedGrade,
} from './needsDefinitions.js';
export { communicateNeeds, prepareNeedsCommunication } from './needsCommunication.js';
export { describeInterviewProgress, INTERVIEW_MAX_FAILED_ASKS, startInterview } from './needsInterview.js';
export { startSubstanceModule, stopSubstanceModule, SUBSTANCE_MODULE_RESULT } from './needsSubstances.js';
export {
  createNeedsRecord, isOutdatedNeedsRecord, upgradeNeedsRecord, validateNeedsRecord,
} from './needsState.js';
export { NEEDS_TRAITS, resolveNeedsTraits } from './needsTraits.js';

const MAX_CATCH_UP_MS = NEEDS_MAX_CATCH_UP_HOURS * HOUR_MS;
const FREEZE_AFTER_MS = NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS * HOUR_MS;
const LINK_WINDOW_MS = DESIRE_SOCIAL_LINK_WINDOW_HOURS * HOUR_MS;

function iso(timeMs) {
  return new Date(timeMs).toISOString();
}

// Needs tracks its own progress through `lastWindowEndAt`, so hours without a
// confirmed run are simulated later, up to the catch-up limit.
function getEligibleWindow(record, { cycleEndsAt, eligibleFromAt }) {
  const windowEndMs = parseTimestamp(cycleEndsAt);
  const windowStartMs = Math.max(
    windowEndMs - MAX_CATCH_UP_MS,
    parseTimestamp(eligibleFromAt),
    parseTimestamp(record.interviewCompletedAt),
    record.lastWindowEndAt === null ? -Infinity : parseTimestamp(record.lastWindowEndAt),
  );
  if (!(windowStartMs < windowEndMs)) return null;
  return {
    windowStartMs, windowEndMs,
    windowStartAt: iso(windowStartMs), windowEndAt: cycleEndsAt,
  };
}

function currentValues(record) {
  return Object.fromEntries(NEED_IDS.map((id) => [id, record.needs[id].currentValue]));
}

// Starts a journal at `startAt` from `values` and the Body Conditions, with the
// Substance Module as the record has it (P30). A module turned on after
// `startAt` counts from the moment it turned on (P31).
function startJournal(record, startAt, values, conditions) {
  const journal = createJournal(startAt, values, record.sleepState, conditions);
  const startMs = parseTimestamp(startAt);
  const on = isSubstanceModuleOn(record);
  const changedAt = record.substanceModule.changedAt;
  const turnedOnLater = on && parseTimestamp(changedAt) > startMs;
  applySubstanceModule(journal.conditions, on && !turnedOnLater, startMs);
  if (turnedOnLater) addJournalEvents(journal, [{ type: 'substance_module', occurredAt: changedAt, status: 'completed', enabled: true }]);
  return journal;
}

// Every subject's period starts at `startAt`; a substance's, not before the
// module turned on (P31).
function restartPeriods(record, startAt) {
  const moduleChangedAt = record.substanceModule.changedAt;
  const later = parseTimestamp(moduleChangedAt) > parseTimestamp(startAt);
  for (const id of getAssessmentSubjectIds(record)) {
    getSubjectState(record, id).assessedThroughAt = isSubstanceSubject(id) && later ? moduleChangedAt : startAt;
  }
}

// Starts the journal at `startAt` from the current values and Body Conditions.
// Every subject's period starts there, and so does a pending period.
function restartJournal(record, startAt) {
  record.needsJournal = startJournal(record, startAt, currentValues(record), record.conditions);
  restartPeriods(record, startAt);
  if (isAssessmentPending(record)) record.assessmentPendingSinceAt = startAt;
}

// Each subject's period: from the end of its last assessed period, not before
// the journal start nor more than 12 hours before the period end.
function getNeedPeriods(record, periodEndMs) {
  const journalStartMs = parseTimestamp(record.needsJournal.startAt);
  const earliestMs = Math.max(journalStartMs, getEarliestPeriodStart(periodEndMs));
  return Object.fromEntries(getAssessmentSubjectIds(record).flatMap((id) => {
    const assessedThroughMs = parseTimestamp(getSubjectState(record, id).assessedThroughAt);
    if (Number.isFinite(assessedThroughMs) && assessedThroughMs >= periodEndMs) return [];
    const startMs = Math.min(Math.max(Number.isFinite(assessedThroughMs) ? assessedThroughMs : journalStartMs, earliestMs),
      periodEndMs - 1);
    return [[id, { startMs, endMs: periodEndMs }]];
  }));
}

function recordDelta(deltaType, deltaValue, sourceEventId, cycleId, needId, appliedAt, elapsedHours) {
  return {
    deltaId: `${cycleId}:${needId}:${deltaType}`,
    deltaType, deltaValue, sourceEventId, appliedAt,
    ...(elapsedHours === undefined ? {} : { elapsedHours }),
  };
}

// Adds what a confirmed assessment reported to the journal: the events, the
// Sleep State answer over Energy's period and Health's recovery period. Every
// Need whose period it confirmed is assessed up to the period end. Returns the
// balance identities of the events added.
function recordConfirmedAssessment(record, outcome, periods, periodEndMs, traits) {
  const journal = record.needsJournal;
  const added = addJournalEvents(journal, outcome.events.map(({ balanceEvent }) => balanceEvent));
  if (outcome.sleep !== null && outcome.confirmedIds.includes('energy')) {
    applySleepAnswer(journal, outcome.sleep, periods.energy.startMs, traits);
  }
  if (outcome.healthNo && outcome.confirmedIds.includes('health')) {
    addRecoverySpan(journal, periods.health.startMs, periodEndMs);
  }
  for (const id of outcome.confirmedIds) getSubjectState(record, id).assessedThroughAt = iso(periodEndMs);
  return new Set(added);
}

// Folds the journal up to the oldest open period (and the pending start), at
// most 12 hours before `periodEndMs`. A Need whose period start falls before
// the new start loses the older hours. A Desire event with a Social Link stays
// until Social is assessed an hour past it, so a Social report that arrives
// later still replaces the link (P24).
function foldNeedsJournal(record, periodEndMs, traits) {
  const subjectIds = getAssessmentSubjectIds(record);
  const journalStartMs = parseTimestamp(record.needsJournal.startAt);
  const subjectAssessedMs = (id) => {
    const ms = parseTimestamp(getSubjectState(record, id).assessedThroughAt);
    return Number.isFinite(ms) ? ms : journalStartMs;
  };
  let foldToMs = Math.min(...subjectIds.map(subjectAssessedMs));
  if (isAssessmentPending(record)) foldToMs = Math.min(foldToMs, parseTimestamp(record.assessmentPendingSinceAt));
  const socialAssessedMs = subjectAssessedMs('social');
  for (const { occurredAt } of getLinkedDesireEvents(record.needsJournal)) {
    const occurredAtMs = Date.parse(occurredAt);
    if (occurredAtMs + LINK_WINDOW_MS >= socialAssessedMs) foldToMs = Math.min(foldToMs, occurredAtMs);
  }
  foldToMs = Math.min(Math.max(foldToMs, getEarliestPeriodStart(periodEndMs)), periodEndMs);
  record.needsJournal = foldJournal(record.needsJournal, foldToMs, traits);
  for (const id of subjectIds) {
    const state = getSubjectState(record, id);
    if (subjectAssessedMs(id) < foldToMs) state.assessedThroughAt = iso(foldToMs);
  }
}

export async function processNeedsTick(record, options) {
  const next = cloneNeedsRecord(record);
  if (next.simulationPhase !== 'ready' && next.simulationPhase !== 'simulating') return next;

  const { now, cycleId, cycleEndsAt, eligibleFromAt } = options;
  const cycleTimeMs = parseTimestamp(cycleId);
  const cycleEndsAtMs = parseTimestamp(cycleEndsAt);
  if (!Number.isFinite(cycleTimeMs) || !Number.isFinite(cycleEndsAtMs) ||
      !Number.isFinite(parseTimestamp(eligibleFromAt)) || !(cycleEndsAtMs <= now.getTime()) ||
      !(cycleTimeMs <= now.getTime())) throw new TypeError('Invalid Needs Cycle window.');
  if (next.lastCycleId !== null && cycleTimeMs <= parseTimestamp(next.lastCycleId)) return next;

  const window = getEligibleWindow(next, options);
  if (!window) return next;
  const elapsedHours = (window.windowEndMs - window.windowStartMs) / HOUR_MS;
  const traits = resolveNeedsTraits(next.traitProfile);
  const timeZone = resolveTimeZone(options.timeZone);

  // Time not simulated since the last window (Pause, Stop, or hours beyond the
  // catch-up limit) never counts: the journal restarts at this window.
  const unsimulatedGap = next.lastWindowEndAt !== null && window.windowStartMs > parseTimestamp(next.lastWindowEndAt);
  if (next.needsJournal === null || unsimulatedGap) restartJournal(next, window.windowStartAt);

  // The new hours are simulated up to 12 hours after the start of the
  // unconfirmed period (a pending one, or else this window); later hours are
  // frozen and neither decay nor count activity.
  const pendingBefore = isAssessmentPending(next);
  // A period pending for longer than that would keep asking about hours the
  // companion no longer recalls, and its later hours are frozen anyway: it
  // moves to the last 12 hours. The journal restarts there from the values and
  // Body Conditions confirmed at the old pending start, so the projection over
  // the new 12 hours gives the same frozen values and never decays them twice.
  if (pendingBefore && window.windowEndMs - parseTimestamp(next.assessmentPendingSinceAt) > FREEZE_AFTER_MS) {
    const confirmed = replayJournal(next.needsJournal, parseTimestamp(next.assessmentPendingSinceAt), traits);
    const movedAt = iso(window.windowEndMs - FREEZE_AFTER_MS);
    next.needsJournal = startJournal(next, movedAt, confirmed.values, confirmed.conditions);
    restartPeriods(next, movedAt);
    next.assessmentPendingSinceAt = movedAt;
  }
  const anchorMs = pendingBefore ? parseTimestamp(next.assessmentPendingSinceAt) : window.windowStartMs;
  const periodEndMs = Math.min(window.windowEndMs, anchorMs + FREEZE_AFTER_MS);
  const periods = getNeedPeriods(next, periodEndMs);

  // Unconfirmed projection (safeguard) from the journal at the anchor. The Body
  // Conditions stay those of the anchor until a period is confirmed.
  const atAnchor = replayJournal(next.needsJournal, anchorMs, traits);
  let { conditions } = atAnchor;
  const provisionalValues = projectUnconfirmedValues(atAnchor.values, {
    sleepState: atAnchor.sleepState, traits, spanHours: (window.windowEndMs - anchorMs) / HOUR_MS,
  });
  // Warnings are decided with the Body Conditions of the last cycle.
  const shifts = resolveWarningShifts({
    values: provisionalValues, conditions: next.conditions, currentTimeMs: window.windowEndMs, traits,
    healthWarned: isWarningTellId('health', next.needs.health.lastCommunicatedTellId),
    asleep: next.sleepState === 'sleeping',
  });
  const selectedNeeds = selectAssessmentNeeds(next, provisionalValues, traits, window, {
    localHour: resolveLocalHour(window.windowEndMs, timeZone), shifts, conditions: next.conditions,
  }).filter((id) => Object.hasOwn(periods, id));
  const sleeping = next.sleepState === 'sleeping' || [...new Set(selectedNeeds.map((id) => periods[id].startMs))]
    .some((startMs) => replayJournal(next.needsJournal, startMs, traits).sleepState === 'sleeping');
  const outcome = await assessNeeds(next, options, selectedNeeds, periods, {
    referenceMs: window.windowEndMs, timeZone, pendingFromAt: window.windowStartAt,
    situation: { sleeping, pending: pendingBefore },
  });

  // Activity and Sleep State transitions count only once the period is
  // confirmed; until then the values are the provisional projection.
  let values = provisionalValues;
  let added = new Set();
  let deltas = [];
  if (outcome.confirmed) {
    added = recordConfirmedAssessment(next, outcome, periods, periodEndMs, traits);
    // Needs out of use have nothing to ask: their periods always close.
    for (const id of NEED_IDS) if (!isNeedEnabled(id, next.traitProfile)) next.needs[id].assessedThroughAt = iso(periodEndMs);
    const replayed = replayJournal(next.needsJournal, periodEndMs, traits);
    ({ values, deltas, conditions } = replayed);
    if (replayed.sleepStateChangedAt !== null) next.sleepStateChangedAt = replayed.sleepStateChangedAt;
    next.sleepState = replayed.sleepState;
  }
  const replayedToMs = outcome.confirmed ? periodEndMs : anchorMs;
  const changedAtMs = parseTimestamp(next.substanceModule.changedAt);
  if (!isSubstanceModuleOn(next)) {
    applySubstanceModule(conditions, false, window.windowEndMs);
  } else if (Number.isFinite(changedAtMs) && changedAtMs >= replayedToMs && changedAtMs <= window.windowEndMs) {
    // Reset earlier substance state if the module toggled on (or off->on) at or after the replay cutoff.
    applySubstanceModule(conditions, false, changedAtMs);
    applySubstanceModule(conditions, true, changedAtMs);
  }
  if (outcome.confirmed && periodEndMs < window.windowEndMs) {
    // Frozen hours stay neutral: the journal restarts after them.
    next.needsJournal = startJournal(next, window.windowEndAt, values, conditions);
    conditions = cloneConditions(next.needsJournal.conditions);
    restartPeriods(next, window.windowEndAt);
  }
  next.conditions = conditions;
  // Each substance's level at the cycle end, as the Screen shows it.
  const levels = resolveSubstanceLevels(conditions, window.windowEndMs, traits, { asleep: next.sleepState === 'sleeping' });
  for (const substanceId of SUBSTANCE_IDS) {
    next.substances[substanceId].currentLevel = isSubstanceModuleOn(next) ? levels[substanceId] : null;
  }
  if (next.needsJournal.startAt !== window.windowEndAt) foldNeedsJournal(next, periodEndMs, traits);
  const updatedAt = now.toISOString();
  const newEvents = outcome.events.filter(({ balanceEvent }) => added.has(getBalanceEventId(balanceEvent)));
  const newIds = new Set(newEvents.map(({ balanceEvent }) => getBalanceEventId(balanceEvent)));

  for (const id of NEED_IDS) {
    const need = next.needs[id];
    const currentValue = values[id];
    const currentBand = resolveNeedBand(id, currentValue);
    // A Need's activity: its new events, and for Social the Desire events whose
    // Social Link applied.
    const activityDeltas = deltas.filter((delta) => delta.needId === id && newIds.has(delta.sourceEventId));
    const activityIds = new Set(activityDeltas.map((delta) => delta.sourceEventId));
    const activityEventId = newEvents.filter(({ balanceEvent }) => activityIds.has(getBalanceEventId(balanceEvent)))
      .at(-1)?.sourceEventId;
    const activityDelta = activityDeltas.reduce((sum, delta) => sum + delta.effectiveDelta, 0);
    // The Temporal Delta absorbs the bounds and corrections applied along the
    // way, so the two add up to the change.
    const temporalDelta = currentValue - need.currentValue - activityDelta;
    const lastDeltas = [recordDelta(DELTA_TYPE.TEMPORAL, temporalDelta, cycleId, cycleId, id, updatedAt, elapsedHours)];
    if (activityEventId !== undefined) {
      lastDeltas.push(recordDelta(DELTA_TYPE.ACTIVITY, activityDelta, activityEventId, cycleId, id, updatedAt));
    }
    next.needs[id] = {
      ...need, previousValue: need.currentValue, previousBand: need.currentBand, currentValue, currentBand,
      bandChangedAt: currentBand === need.currentBand ? need.bandChangedAt : updatedAt,
      lastDeltas, updatedAt,
    };
  }

  next.balanceVersion = BALANCE_VERSION;
  next.simulationPhase = 'simulating';
  next.lastCycleId = cycleId;
  next.lastWindowEndAt = window.windowEndAt;
  next.lastProcessedAt = updatedAt;
  next.processedCycleCount += 1;
  return next;
}
