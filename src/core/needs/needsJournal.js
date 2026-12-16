import { cloneConditions, createConditions, isValidConditions } from './balance/balanceConditions.js';
import { createBalanceState, isCriticalExposure, isIntakeHistory, processBalanceWindow } from './balance/balanceEngine.js';
import { collectBalanceEvents, getSocialLinkEffect, parseBalanceTimestamp } from './balance/balanceEvents.js';
import { DEPRIVATION_NEED_IDS, DESIRE_SOCIAL_LINK_WINDOW_HOURS } from './balance/balanceParameters.js';
import { HOUR_MS, NEED_IDS, NEEDS_PERIOD_MAX_HOURS, CONFIRMED_SLEEP_STATES } from './needsDefinitions.js';

// Needs Journal: the recent hours of a companion, at most NEEDS_PERIOD_MAX_HOURS
// back from the last cycle end. It keeps the Need values and the Sleep State at
// its start with the Body Conditions, the accepted events and Sleep State transitions, and the periods
// in which Health may recover. Each Tick replays it, so an event reported later
// counts at the time it happened, and a sleep reported later corrects the rates
// of the hours it covered. Hours already confirmed for every Need are folded
// into its start.

export const NEEDS_JOURNAL_MAX_EVENTS = 128;
export const NEEDS_JOURNAL_MAX_RECOVERY_SPANS = 32;
const PERIOD_MAX_MS = NEEDS_PERIOD_MAX_HOURS * HOUR_MS;
const LINK_WINDOW_MS = DESIRE_SOCIAL_LINK_WINDOW_HOURS * HOUR_MS;
// The cross-Need effects of the balance (P4, P8): hours past the critical limit
// of Hydration, Energy or Satiety wear Health down after their grace, and the
// fluid drunk over the last day speeds or slows Bladder. Every hour the journal
// replays is one the companion was asked about, so the critical hours count as
// evidenced and the drinks reported are the fluid intake.
const BALANCE_WINDOW_OPTIONS = Object.freeze({
  crossNeedEffects: Object.freeze({ deprivationToHealth: true, hydrationToBladder: true }),
  fluidIntakeCoverage: 'known',
  criticalExposureEvidence: DEPRIVATION_NEED_IDS,
});

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function iso(timeMs) {
  return new Date(timeMs).toISOString();
}

function isNeedValue(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function createJournal(startAt, values, sleepState, conditions = createConditions()) {
  return {
    startAt,
    values: Object.fromEntries(NEED_IDS.map((id) => [id, values[id]])),
    sleepState,
    conditions: cloneConditions(conditions),
    events: [],
    recoverySpans: [],
  };
}

// Identity of a balance event, as the balance engine deduplicates it.
export function getBalanceEventId(event) {
  const { normalized } = collectBalanceEvents([event], -Infinity, Infinity, () => true);
  return normalized[0]?.sourceEventId ?? null;
}

function isRecoverySpan(span, journalStartMs) {
  if (!isRecord(span) || Object.keys(span).length !== 2) return false;
  const spanStartMs = parseBalanceTimestamp(span.startAt);
  const spanEndMs = parseBalanceTimestamp(span.endAt);
  return Number.isFinite(spanStartMs) && Number.isFinite(spanEndMs) &&
    iso(spanStartMs) === span.startAt && iso(spanEndMs) === span.endAt &&
    spanStartMs >= journalStartMs && spanStartMs < spanEndMs;
}

export function isNeedsJournal(journal) {
  if (!isRecord(journal)) return false;
  const startMs = parseBalanceTimestamp(journal.startAt);
  if (!Number.isFinite(startMs) || iso(startMs) !== journal.startAt || !isRecord(journal.values) ||
      Object.keys(journal.values).length !== NEED_IDS.length || !NEED_IDS.every((id) => isNeedValue(journal.values[id])) ||
      !CONFIRMED_SLEEP_STATES.includes(journal.sleepState) || !isValidConditions(journal.conditions) || !Array.isArray(journal.events) ||
      journal.events.length > NEEDS_JOURNAL_MAX_EVENTS || !Array.isArray(journal.recoverySpans) ||
      journal.recoverySpans.length > NEEDS_JOURNAL_MAX_RECOVERY_SPANS) return false;
  const collected = collectBalanceEvents(journal.events, startMs, Infinity, () => true);
  if (collected.rejectedEventCount > 0 || collected.duplicateEventCount > 0) return false;
  // Optional: journals written before the carried balance state existed start without it.
  if (journal.criticalExposureHours !== undefined && !isCriticalExposure(journal.criticalExposureHours)) return false;
  if (journal.fluidIntake !== undefined && !isFluidIntake(journal.fluidIntake)) return false;
  return journal.recoverySpans.every((span) => isRecoverySpan(span, startMs));
}

function isFluidIntake(fluidIntake) {
  return isRecord(fluidIntake) && Object.keys(fluidIntake).length === 2 && isIntakeHistory(fluidIntake.history) &&
    (fluidIntake.coverageStartedAt === null || Number.isFinite(parseBalanceTimestamp(fluidIntake.coverageStartedAt)));
}

// Desire events of the journal with a Social Link (getSocialLinkEffect).
export function getLinkedDesireEvents(journal) {
  return journal.events.filter((event) => getSocialLinkEffect(event) !== 0);
}

// The balance identities of the Desire events whose Social Link applies: no
// Social event reported within an hour of them, in the journal or in the hour
// before its start (`conditions.socialEventAtList`). The Kin knows best how the
// interaction went, so its own report wins.
function resolveSocialLinkIds(journal) {
  const socialTimes = [...journal.conditions.socialEventAtList,
    ...journal.events.filter(({ type }) => type === 'social').map(({ occurredAt }) => occurredAt)].map(Date.parse);
  return getLinkedDesireEvents(journal)
    .filter(({ occurredAt }) => !socialTimes.some((socialMs) => Math.abs(socialMs - Date.parse(occurredAt)) <= LINK_WINDOW_MS))
    .map(getBalanceEventId);
}

// Values, Sleep State and Body Conditions replayed from the journal start up to
// `untilMs`, in stretches of at most one hour split at the recovery periods.
// Returns them, when the last Sleep State change happened (null if none), and
// the deltas with the balance identity of their events.
export function replayJournal(journal, untilMs, traits) {
  const startMs = parseBalanceTimestamp(journal.startAt);
  let state = createBalanceState({
    values: journal.values, sleepState: journal.sleepState, traitProfile: traits, conditions: journal.conditions,
    ...(journal.criticalExposureHours ? { criticalExposureHours: journal.criticalExposureHours } : {}),
    ...(journal.fluidIntake ? {
      intakeHistory: journal.fluidIntake.history, fluidIntakeCoverageStartedAt: journal.fluidIntake.coverageStartedAt,
    } : {}),
  });
  const deltas = [];
  let sleepStateChangedAt = null;
  const result = () => ({
    values: { ...state.values }, sleepState: state.sleepState, conditions: cloneConditions(state.conditions),
    criticalExposureHours: { ...state.criticalExposureHours },
    fluidIntake: {
      history: state.intakeHistory.map((entry) => ({ ...entry })), coverageStartedAt: state.fluidIntakeCoverageStartedAt,
    },
    sleepStateChangedAt, deltas,
  });
  if (!(untilMs > startMs)) return result();
  const socialLinkIds = resolveSocialLinkIds(journal);

  const spans = journal.recoverySpans.map(({ startAt, endAt }) => [Date.parse(startAt), Date.parse(endAt)]);
  const boundaries = new Set([untilMs]);
  for (let timeMs = startMs + HOUR_MS; timeMs < untilMs; timeMs += HOUR_MS) boundaries.add(timeMs);
  for (const span of spans) {
    for (const edge of span) if (edge > startMs && edge < untilMs) boundaries.add(edge);
  }
  let pieceStartMs = startMs;
  for (const pieceEndMs of [...boundaries].sort((first, second) => first - second)) {
    const events = journal.events.filter(({ occurredAt }) => {
      const occurredAtMs = Date.parse(occurredAt);
      return occurredAtMs >= pieceStartMs && occurredAtMs < pieceEndMs;
    });
    const recoveryEligible = spans.some(([spanStartMs, spanEndMs]) => spanStartMs <= pieceStartMs && pieceEndMs <= spanEndMs);
    const { sleepStartedAt, sleepEndedAt } = state;
    const step = processBalanceWindow(state, {
      windowStartAt: iso(pieceStartMs), windowEndAt: iso(pieceEndMs), traitProfile: traits, events, recoveryEligible,
      socialLinkIds, ...BALANCE_WINDOW_OPTIONS,
    });
    // Events reach the journal already validated and deduplicated.
    if (step.rejectedEventCount > 0 || step.duplicateEventCount > 0) throw new TypeError('Invalid Needs Journal event.');
    state = step.state;
    const changes = [state.sleepStartedAt !== sleepStartedAt && state.sleepStartedAt,
      state.sleepEndedAt !== sleepEndedAt && state.sleepEndedAt].filter(Boolean);
    if (changes.length) sleepStateChangedAt = changes.sort().at(-1);
    deltas.push(...step.deltas);
    pieceStartMs = pieceEndMs;
  }
  return result();
}

// Adds events not yet in the journal. Returns the balance identities added.
export function addJournalEvents(journal, events) {
  const known = new Set(journal.events.map(getBalanceEventId));
  const added = [];
  for (const event of events) {
    const eventId = getBalanceEventId(event);
    // A full journal keeps what it has; at most 12 hours of Closed answers fit in it.
    if (eventId === null || known.has(eventId) || journal.events.length >= NEEDS_JOURNAL_MAX_EVENTS) continue;
    known.add(eventId);
    journal.events.push(event);
    added.push(eventId);
  }
  journal.events.sort((first, second) => Date.parse(first.occurredAt) - Date.parse(second.occurredAt));
  return added;
}

// Applies a Sleep State answer over Energy's period [startMs, endMs): the
// state at the start comes from the answer, and the transitions follow. A
// start state different from the replayed one becomes a transition at the
// period start, unless a reported transition already happens there. Its time is
// the app's estimate, not the companion's (P21).
export function applySleepAnswer(journal, sleep, startMs, traits) {
  const before = replayJournal(journal, startMs, traits);
  const transitions = [...sleep.transitions];
  const startAt = iso(startMs);
  if (before.sleepState !== sleep.initialState && !transitions.some(({ occurredAt }) => occurredAt === startAt)) {
    transitions.unshift({
      type: 'sleep_state', occurredAt: startAt, status: 'completed', sleepState: sleep.initialState, origin: 'estimated',
    });
  }
  return addJournalEvents(journal, transitions);
}

export function addRecoverySpan(journal, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(startMs < endMs)) return;
  const journalStartMs = parseBalanceTimestamp(journal.startAt);
  const clampedStartMs = Number.isFinite(journalStartMs) ? Math.max(startMs, journalStartMs) : startMs;
  if (!(clampedStartMs < endMs)) return;

  const intervals = (Array.isArray(journal.recoverySpans) ? journal.recoverySpans : [])
    .map((span) => [parseBalanceTimestamp(span?.startAt), parseBalanceTimestamp(span?.endAt)])
    .filter(([fromMs, toMs]) => Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs < toMs);
  intervals.push([clampedStartMs, endMs]);
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [];
  for (const [fromMs, toMs] of intervals) {
    const previous = merged.at(-1);
    if (previous && fromMs <= previous[1]) previous[1] = Math.max(previous[1], toMs);
    else merged.push([fromMs, toMs]);
  }
  const bounded = merged.length > NEEDS_JOURNAL_MAX_RECOVERY_SPANS
    ? merged.slice(-NEEDS_JOURNAL_MAX_RECOVERY_SPANS)
    : merged;
  journal.recoverySpans = bounded.map(([fromMs, toMs]) => ({ startAt: iso(fromMs), endAt: iso(toMs) }));
}

// Folds the journal up to `toMs`: the values, Sleep State and Body Conditions
// there become its start, and older events and recovery periods leave it.
export function foldJournal(journal, toMs, traits) {
  const startMs = Date.parse(journal.startAt);
  if (!(toMs > startMs)) return journal;
  const replayed = replayJournal(journal, toMs, traits);
  return {
    startAt: iso(toMs),
    values: replayed.values,
    sleepState: replayed.sleepState,
    conditions: replayed.conditions,
    criticalExposureHours: replayed.criticalExposureHours,
    fluidIntake: replayed.fluidIntake,
    events: journal.events.filter(({ occurredAt }) => Date.parse(occurredAt) >= toMs),
    recoverySpans: journal.recoverySpans.filter(({ endAt }) => Date.parse(endAt) > toMs)
      .map(({ startAt, endAt }) => ({ startAt: iso(Math.max(Date.parse(startAt), toMs)), endAt })),
  };
}

// Earliest instant a Need's period may start, `PERIOD_MAX_MS` before its end.
export function getEarliestPeriodStart(endMs) {
  return endMs - PERIOD_MAX_MS;
}
