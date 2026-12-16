import {
  HOUR_MS, NEED_IDS, NEED_TELL_RENEWAL_HOURS, NEED_TELL_TTL_HOURS, NEEDS_MAX_CATCH_UP_HOURS, NEEDS_SLEEP_HOLD_MAX_HOURS,
  SUBSTANCE_IDS,
} from './needsDefinitions.js';
import { resolveLocalHour } from './needsLocalTime.js';
import {
  cloneNeedsRecord, createEventTellState, isBudgetExhausted, isSubstanceModuleOn, parseTimestamp, recordDiagnostic,
} from './needsState.js';
import {
  describeTell, isToldAsleep, isWarningTellId, isWorseTell, resolveEventChoice, resolveTellChoice, resolveTellSeverity,
} from './needsTells.js';
import { isNeedEnabled, resolveNeedsTraits } from './needsTraits.js';
import { resolveWarningShifts, WARNING_IDS } from './needsWarnings.js';

export const MAX_CONCURRENT_L1_TELLS = 3;
const WARNING_POLICY_FIRST = Object.freeze(Object.fromEntries(NEED_IDS.map((id) => [id, WARNING_IDS[id][0]])));

// The Run can submit before it ends, so allow the whole Run in addition to
// the fact's TTL when a receipt cannot confirm the actual timing.
const TELL_UNCERTAINTY_MARGIN_MS = 60_000;

function trackPossibleTell(need, currentTimeMs, ttlHours = NEED_TELL_TTL_HOURS) {
  const upperEstimateMs = currentTimeMs + ttlHours * HOUR_MS + TELL_UNCERTAINTY_MARGIN_MS;
  const priorExpiryMs = parseTimestamp(need.tellExpiresAt);
  if (!(priorExpiryMs >= upperEstimateMs)) need.tellExpiresAt = new Date(upperEstimateMs).toISOString();
}

// While assessments are unconfirmed, a worsening Need comes only from Temporal
// Deltas: the companion may have eaten or slept in that time. Hold the Tell
// already communicated until an assessment confirms it, or the limit passes.
function isWorseningHeld(record, currentTimeMs) {
  const pendingSinceMs = parseTimestamp(record.assessmentPendingSinceAt);
  return currentTimeMs - pendingSinceMs < NEEDS_MAX_CATCH_UP_HOURS * HOUR_MS;
}

// While the companion is confirmed asleep, a warning that would not wake a
// person does not start or worsen (isToldAsleep); it goes out once awake.
// Renewals of what was told and improvements go on.
function isAsleepHeld(record, currentTimeMs) {
  const sleepingSinceMs = parseTimestamp(record.sleepStateChangedAt);
  return record.sleepState === 'sleeping' && currentTimeMs - sleepingSinceMs < NEEDS_SLEEP_HOLD_MAX_HOURS * HOUR_MS;
}

// The Tell Candidate of a subject's key: its band Tell, or its Event Tell on
// the event key. `need` is the Need's record state; `state` is the key's.
function resolveSubjectChoice(subject, record, context) {
  const need = bandState(record, subject.id);
  const needContext = { ...context, need };
  if (!isTold(subject.id, context)) return null;
  return subject.channel === EVENT_CHANNEL
    ? resolveEventChoice(subject.id, needContext)
    : resolveTellChoice(subject.id, need.currentValue, needContext);
}

// The Tell Candidate to communicate now: the one the key is told with (null
// when nothing is told), or the one already told while a worsening is held.
function resolveTargetTell(subject, record, context) {
  const { id } = subject;
  const need = tellState(record, subject);
  const needContext = { ...context, need: bandState(record, id) };
  const told = resolveSubjectChoice(subject, record, context);
  const tellId = told?.tellId ?? null;
  if (context.asleep && isSubstanceId(id) && tellId !== null && tellId !== need.lastCommunicatedTellId) {
    return { choice: null, held: true };
  }
  const holding = context.holdWorsening || (context.asleep && !isToldAsleep(id, tellId));
  const held = holding && isWorseTell(id, tellId, need.lastCommunicatedTellId);
  if (!held) return { choice: told, held };
  const last = need.lastCommunicatedTellId;
  return { choice: last === null ? null : describeTell(id, last, needContext), held };
}

function stopTellOperation(need, currentTimeMs) {
  const expiresAtMs = parseTimestamp(need.tellExpiresAt);
  const mayStillBeActive = expiresAtMs > currentTimeMs || !Number.isFinite(expiresAtMs);
  if ((need.tellOutcomeUnknown || need.lastCommunicatedTellId !== null) && mayStillBeActive) {
    return { operation: 'retract', choice: null };
  }
  if (need.lastCommunicatedTellId !== null || need.communicationPending || need.tellOutcomeUnknown) {
    return { operation: 'clear', choice: null };
  }
  return null;
}

function chooseTellOperation(subject, record, context) {
  const need = tellState(record, subject);
  const { choice, held } = resolveTargetTell(subject, record, context);
  // Nothing was communicated yet, or the Event Tell held in place has ended:
  // wait for a confirmed assessment, or for waking.
  if (held && choice === null) return null;
  const expiresAtMs = parseTimestamp(need.tellExpiresAt);
  if (choice !== null) {
    const changed = need.lastCommunicatedTellId !== choice.tellId;
    // A warning told once per change (Desire's elevated) is never renewed.
    const renew = choice.renewed && !(expiresAtMs > context.currentTimeMs + NEED_TELL_RENEWAL_HOURS * HOUR_MS);
    // An Event Tell is sent again only when a new event extends its end past the
    // Tell in place: replaying the journal never repeats it.
    const extended = choice.untilAt !== undefined && !(expiresAtMs >= parseTimestamp(choice.untilAt));
    // Sending now (the person's "Send now") tells again a Tell still in place:
    // never one that has ended, nor a warning told once per change that expired.
    const running = choice.untilAt === undefined || parseTimestamp(choice.untilAt) > context.currentTimeMs;
    const resend = context.resend && !changed && running && expiresAtMs > context.currentTimeMs;
    return changed || renew || extended || need.communicationPending || resend ? { operation: 'send', choice } : null;
  }
  return stopTellOperation(need, context.currentTimeMs);
}

const OPERATION_ORDER = Object.freeze({ clear: 0, send: 1, retract: 2 });
// Each Tell key: two per Need (its band warning, and its Event Tell on
// `needs.<needId>.event`), and one per substance of the Substance Module (P15).
const BAND_CHANNEL = 'band';
const EVENT_CHANNEL = 'event';
const TELL_SUBJECTS = Object.freeze([
  ...NEED_IDS.map((id) => Object.freeze({ id, channel: BAND_CHANNEL })),
  ...SUBSTANCE_IDS.map((id) => Object.freeze({ id, channel: BAND_CHANNEL })),
  ...NEED_IDS.map((id) => Object.freeze({ id, channel: EVENT_CHANNEL })),
]);

export function resolveTellKey({ id, channel }) {
  return channel === EVENT_CHANNEL ? `needs.${id}.event` : `needs.${id}`;
}

const EMPTY_EVENT_STATE = Object.freeze(createEventTellState());

function isSubstanceId(id) {
  return SUBSTANCE_IDS.includes(id);
}

function isActiveL1CoreTell(id, tellId) {
  return !isSubstanceId(id) && tellId !== null &&
    (WARNING_POLICY_FIRST[id] === tellId || (id === 'health' && tellId === `improving_${WARNING_POLICY_FIRST.health}`));
}

// Whether anything is told for `id`: a Need in use, or a substance with the
// module on. A substance's Tell is retracted once the module is off (P30).
function isTold(id, context) {
  return isSubstanceId(id) ? context.substancesOn : isNeedEnabled(id, context.traitProfile);
}

function bandState(record, id) {
  return isSubstanceId(id) ? record.substances[id] : record.needs[id];
}

// A record saved before the event keys has no event state: read it as nothing told.
function tellState(record, { id, channel }) {
  if (channel !== EVENT_CHANNEL) return bandState(record, id);
  return record.needs[id].event ?? EMPTY_EVENT_STATE;
}

// The event state of each Need in a record about to change.
function ensureEventStates(record) {
  for (const id of NEED_IDS) record.needs[id].event ??= createEventTellState();
}


// Tell operations of this run. Sends go from the most severe Tell to the least
// severe, and retractions come after them, so a run budget that runs out
// leaves the least severe for the next run. Equal ranks keep the Need order.
// `timeZone` is the run's: it places the chronotype windows.
function buildTellContext(record, currentTimeMs, timeZone, resend = false) {
  const values = Object.fromEntries(NEED_IDS.map((id) => [id, record.needs[id].currentValue]));
  const windowEndMs = parseTimestamp(record.lastWindowEndAt);
  const eventReferenceMs = Number.isFinite(windowEndMs) && windowEndMs <= currentTimeMs &&
    currentTimeMs - windowEndMs < HOUR_MS
    ? windowEndMs
    : currentTimeMs;
  const context = {
    resend,
    currentTimeMs,
    eventReferenceMs,
    holdWorsening: isWorseningHeld(record, currentTimeMs),
    asleep: isAsleepHeld(record, currentTimeMs),
    traitProfile: record.traitProfile,
    traits: resolveNeedsTraits(record.traitProfile),
    localHour: resolveLocalHour(currentTimeMs, timeZone),
    conditions: record.conditions,
    substancesOn: isSubstanceModuleOn(record) && record.conditions.substancesOn,
  };
  context.shifts = resolveWarningShifts({
    values, conditions: record.conditions, currentTimeMs, traits: context.traits,
    healthWarned: isWarningTellId('health', record.needs.health.lastCommunicatedTellId),
    asleep: record.sleepState === 'sleeping',
  });
  return context;
}

function planTellOperations(record, currentTimeMs, timeZone, { resend = false } = {}) {
  const context = buildTellContext(record, currentTimeMs, timeZone, resend);
  const operations = TELL_SUBJECTS.flatMap((subject) => {
    const planned = chooseTellOperation(subject, record, context);
    return planned === null ? [] : [{ id: subject.id, channel: subject.channel, ...planned }];
  });
  const sortOps = (list) => list.sort((first, second) => OPERATION_ORDER[first.operation] - OPERATION_ORDER[second.operation] ||
    (first.operation === 'send'
      ? resolveTellSeverity(second.id, second.choice.tellId) - resolveTellSeverity(first.id, first.choice.tellId) : 0));
  sortOps(operations);

  // Anti-Tamagotchi cap: keep active L1 Core Tells and admit new L1 Core Tells
  // up to MAX_CONCURRENT_L1_TELLS. If a capped L1 step-down leaves an earlier
  // L2+ Tell in place, retract/clear it so stale Tells do not linger. Only band
  // keys count: Event Tells are not warnings.
  const opById = new Map(operations.filter((op) => op.channel === BAND_CHANNEL).map((op) => [op.id, op]));
  let activeL1Count = 0;
  for (const id of NEED_IDS) {
    const need = record.needs[id];
    const last = need.lastCommunicatedTellId;
    if (!isActiveL1CoreTell(id, last)) continue;
    if (id === 'desire' && last === 'elevated' &&
        Number.isFinite(parseTimestamp(need.tellExpiresAt)) &&
        parseTimestamp(need.tellExpiresAt) <= currentTimeMs) {
      continue;
    }
    const op = opById.get(id);
    if (!op || (op.operation === 'send' && isActiveL1CoreTell(id, op.choice.tellId))) {
      activeL1Count += 1;
    }
  }
  const capped = operations.flatMap((op) => {
    if (op.channel !== BAND_CHANNEL || op.operation !== 'send' || !isActiveL1CoreTell(op.id, op.choice.tellId)) return [op];
    const need = tellState(record, op);
    if (isActiveL1CoreTell(op.id, need.lastCommunicatedTellId)) return [op];
    if (activeL1Count < MAX_CONCURRENT_L1_TELLS) {
      activeL1Count += 1;
      return [op];
    }
    const stop = stopTellOperation(need, currentTimeMs);
    return stop === null ? [] : [{ id: op.id, channel: op.channel, ...stop }];
  });
  return sortOps(capped);
}

function clearTell(need) {
  need.lastCommunicatedTellId = null;
  need.lastCommunicatedAt = null;
  need.tellExpiresAt = null;
  need.communicationPending = false;
  need.tellOutcomeUnknown = false;
}

// The Tells that may be in place with the companion now: each key whose last
// Tell has not expired, a retraction not yet confirmed included, with its
// exact text, most severe first. The Screen shows them without calling the
// companion, and "Send now" tells these again.
export function resolveTellPreview(record, now, timeZone) {
  const currentTimeMs = now.getTime();
  const context = buildTellContext(record, currentTimeMs, timeZone);
  const tells = TELL_SUBJECTS.flatMap((subject) => {
    const state = tellState(record, subject);
    const tellId = state.lastCommunicatedTellId;
    const expiresAtMs = parseTimestamp(state.tellExpiresAt);
    if (tellId === null || expiresAtMs <= currentTimeMs) return [];
    const told = describeTell(subject.id, tellId, { ...context, need: bandState(record, subject.id) });
    // An Event Tell whose event has ended is not shown, nor told again.
    if (told === null || (told.untilAt !== undefined && parseTimestamp(told.untilAt) <= currentTimeMs)) return [];
    return [{ subject, tellId, text: told.text }];
  });
  tells.sort((first, second) => resolveTellSeverity(second.subject.id, second.tellId) -
    resolveTellSeverity(first.subject.id, first.tellId));
  return { at: now.toISOString(), tells: tells.map(({ subject, text }) => ({ key: resolveTellKey(subject), text })) };
}

function withTellPreview(record, now, timeZone) {
  if (record.simulationPhase !== 'simulating') return record;
  const next = cloneNeedsRecord(record);
  next.tellPreview = resolveTellPreview(next, now, timeZone);
  return next;
}

// `resend`: tell again every Tell in place (the person's "Send now").
export function prepareNeedsCommunication(record, now, timeZone, { resend = false } = {}) {
  if (record.simulationPhase !== 'simulating') return record;
  const currentTimeMs = now.getTime();
  const operations = planTellOperations(record, currentTimeMs, timeZone, { resend })
    .filter(({ operation }) => operation === 'send' || operation === 'retract');
  if (!operations.length) return withTellPreview(record, now, timeZone);

  // Persist the possibility of an external effect before the call. A missing
  // receipt must not hide a fact that may have reached the companion.
  const next = cloneNeedsRecord(record);
  ensureEventStates(next);
  for (const { id, channel, operation, choice } of operations) {
    const state = tellState(next, { id, channel });
    state.communicationPending = true;
    state.tellOutcomeUnknown = true;
    if (operation === 'send') trackPossibleTell(state, currentTimeMs, choice?.ttlHours);
  }
  next.tellPreview = resolveTellPreview(next, now, timeZone);
  return next;
}

export async function communicateNeeds(record, { kinId, communication, now, timeZone, resend = false }) {
  const next = cloneNeedsRecord(record);
  if (next.simulationPhase !== 'simulating') return next;
  const currentTimeMs = now.getTime();
  const timestamp = now.toISOString();

  ensureEventStates(next);
  for (const subject of planTellOperations(next, currentTimeMs, timeZone, { resend })) {
    const { operation, choice } = subject;
    const need = tellState(next, subject);
    if (operation === 'clear') {
      clearTell(need);
      continue;
    }

    const tellKey = resolveTellKey(subject);
    let result;
    try {
      result = operation === 'send'
        ? await communication.sendTell({
          kinId, tellKey, tellText: choice.text, ttlHours: choice.ttlHours,
        })
        : await communication.retractTell({ kinId, tellKey });
    } catch {
      result = { status: 'unknown', error: { code: 'COMMUNICATION_FAILED' } };
    }
    if (result?.status === 'completed') next.diagnostics.tellCount += 1;
    if (result?.status === 'completed' || (operation === 'send' && result?.status === 'skipped' && !result.error)) {
      if (operation === 'retract') clearTell(need);
      else {
        need.lastCommunicatedTellId = choice.tellId;
        need.lastCommunicatedAt = Number.isFinite(parseTimestamp(result.sentAt)) ? result.sentAt : timestamp;
        need.tellExpiresAt = Number.isFinite(parseTimestamp(result.expiresAt))
          ? result.expiresAt
          : new Date(currentTimeMs + choice.ttlHours * HOUR_MS).toISOString();
        need.communicationPending = false;
        need.tellOutcomeUnknown = false;
      }
      continue;
    }

    need.communicationPending = true;
    if (result?.status === 'unknown') {
      need.tellOutcomeUnknown = true;
      if (operation === 'send') trackPossibleTell(need, currentTimeMs, choice?.ttlHours);
    }
    recordDiagnostic(next, 'tell', timestamp, result?.error?.code, 'COMMUNICATION_FAILED', { stage: operation === 'send' ? 'tell' : 'retract', key: tellKey });
    if (isBudgetExhausted(result)) break;
  }
  next.tellPreview = resolveTellPreview(next, now, timeZone);
  return next;
}
