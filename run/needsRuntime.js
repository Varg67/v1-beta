import {
  communicateNeeds,
  createNeedsRecord,
  describeInterviewProgress,
  INTERVIEW_MAX_FAILED_ASKS,
  isOutdatedNeedsRecord,
  prepareNeedsCommunication,
  processNeedsTick,
  startInterview,
  startSubstanceModule,
  stopSubstanceModule,
  SUBSTANCE_MODULE_RESULT,
  upgradeNeedsRecord,
  validateNeedsRecord,
} from '../src/core/needs/needsEngine.js';
import { CYCLE_INTERVAL_MS } from '../src/core/clockEngine.js';
import { isBlankInterview } from '../src/core/needs/needsInterview.js';
import { NEEDS_SKIP_REASON } from '../src/core/needs/needsDefinitions.js';
import { clearStaleDiagnostic, isRecord, parseTimestamp } from '../src/core/needs/needsState.js';

export const NEEDS_STATE_PATH = 'needs-state.json';

function isValidDate(value) {
  return value instanceof Date && Number.isFinite(value.getTime());
}

// Companions seen absent from a confirmed roster, keyed by Kin, with the window
// end at which that was first seen. Invalid entries are dropped; the field is
// written only while it holds a companion.
function readDetachedSinceAt(value) {
  const entries = isRecord(value)
    ? Object.entries(value).filter(([kinId, at]) => isValidKinId(kinId) && Number.isFinite(parseTimestamp(at)))
    : [];
  return Object.assign(Object.create(null), Object.fromEntries(entries));
}

async function loadState(readState) {
  const rawState = await readState();
  if (rawState === null) return { version: 1, companions: Object.create(null) };
  let state;
  try {
    state = JSON.parse(rawState);
  } catch (error) {
    throw new NeedsRunError(NEEDS_RUN_ERROR.STATE_DAMAGED, error);
  }
  if (state?.version !== 1 || !isRecord(state.companions)) throw new NeedsRunError(NEEDS_RUN_ERROR.STATE_DAMAGED);
  const detachedSinceAt = readDetachedSinceAt(state.detachedSinceAt);
  return {
    version: 1,
    // A version 2 or 3 record is upgraded to the current version without a new Interview.
    companions: Object.assign(Object.create(null), Object.fromEntries(
      Object.entries(state.companions).map(([kinId, record]) => [kinId, upgradeNeedsRecord(record)]))),
    ...(Object.keys(detachedSinceAt).length ? { detachedSinceAt } : {}),
  };
}

// A companion back from being detached resumes with the current cycle: the
// time it spent detached is never simulated, as with Pause.
function resumeEligibleFromAt(tick) {
  const cycleStartMs = Date.parse(tick.cycleEndsAt) - CYCLE_INTERVAL_MS;
  return Date.parse(tick.eligibleFromAt) >= cycleStartMs ? tick.eligibleFromAt : new Date(cycleStartMs).toISOString();
}

// Codes of the Needs runs (docs: the error code table). Each failure says what
// failed and where, so a run seen in Kindroid's run history can be traced:
// the summary ends with its code in brackets.
export const NEEDS_RUN_ERROR = Object.freeze({
  INVALID_INPUT: 'NEEDS_INVALID_INPUT',
  KIN_NOT_ATTACHED: 'NEEDS_KIN_NOT_ATTACHED',
  ROSTER_UNAVAILABLE: 'NEEDS_ROSTER_UNAVAILABLE',
  STATE_READ_FAILED: 'NEEDS_STATE_READ_FAILED',
  STATE_DAMAGED: 'NEEDS_STATE_DAMAGED',
  STATE_WRITE_FAILED: 'NEEDS_STATE_WRITE_FAILED',
  STATE_BACKUP_FAILED: 'NEEDS_STATE_BACKUP_FAILED',
  STATE_CONFLICT: 'NEEDS_STATE_CONFLICT',
  RECORD_INVALID: 'NEEDS_RECORD_INVALID',
  NOT_READY: 'NEEDS_NOT_READY',
  INTERVIEW_NO_ANSWER: 'NEEDS_INTERVIEW_NO_ANSWER',
  INTERVIEW_WINDOW_ENDED: 'NEEDS_INTERVIEW_WINDOW_ENDED',
  SUBSTANCE_NOT_CHANGED: 'NEEDS_SUBSTANCE_NOT_CHANGED',
  SEND_OUT_OF_TIME: 'NEEDS_SEND_OUT_OF_TIME',
  SEND_UNCONFIRMED: 'NEEDS_SEND_UNCONFIRMED',
  TICK_PARTIAL: 'NEEDS_TICK_PARTIAL',
  UNEXPECTED: 'NEEDS_UNEXPECTED_ERROR',
});

const RUN_ERROR_MESSAGES = Object.freeze({
  [NEEDS_RUN_ERROR.ROSTER_UNAVAILABLE]: 'the Workshop did not return the list of attached companions',
  [NEEDS_RUN_ERROR.STATE_READ_FAILED]: 'the Workshop did not return needs-state.json',
  [NEEDS_RUN_ERROR.STATE_DAMAGED]: 'needs-state.json is damaged and cannot be read',
  [NEEDS_RUN_ERROR.STATE_WRITE_FAILED]: 'the Workshop did not confirm saving needs-state.json',
  [NEEDS_RUN_ERROR.STATE_BACKUP_FAILED]: 'the Workshop did not confirm saving the copy of the damaged data',
  [NEEDS_RUN_ERROR.UNEXPECTED]: 'an unexpected error stopped the run',
});

// An error of a Workshop call or of the stored state, with the code that names it.
export class NeedsRunError extends Error {
  constructor(code, cause) {
    super(code, { cause });
    this.code = code;
  }
}

function tagErrors(code, call) {
  return call && (async (...args) => {
    try {
      return await call(...args);
    } catch (error) {
      throw error instanceof NeedsRunError || error instanceof NeedsStateConflict ? error : new NeedsRunError(code, error);
    }
  });
}

// The Workshop calls of a run, each failing with the code of what it does.
function withErrorCodes({ listKins, readState, writeState, backupState }) {
  return {
    listKins: tagErrors(NEEDS_RUN_ERROR.ROSTER_UNAVAILABLE, listKins),
    readState: tagErrors(NEEDS_RUN_ERROR.STATE_READ_FAILED, readState),
    writeState: tagErrors(NEEDS_RUN_ERROR.STATE_WRITE_FAILED, writeState),
    backupState: tagErrors(NEEDS_RUN_ERROR.STATE_BACKUP_FAILED, backupState),
  };
}

function needsFailure(summary, code) {
  return { ok: false, status: 'failed', code, summary: `${summary} [${code}]` };
}

// The failure of `action` ("Send now", …) from what was thrown.
function failureFrom(error, action, conflictSummary) {
  if (error instanceof NeedsStateConflict) return needsFailure(conflictSummary, NEEDS_RUN_ERROR.STATE_CONFLICT);
  const code = error instanceof NeedsRunError ? error.code : NEEDS_RUN_ERROR.UNEXPECTED;
  const message = RUN_ERROR_MESSAGES[code] ?? RUN_ERROR_MESSAGES[NEEDS_RUN_ERROR.UNEXPECTED];
  return needsFailure(`${action}: ${message}.`, code);
}

async function isKinAttached(listKins, kinId) {
  const attached = await listKins();
  if (!Array.isArray(attached)) throw new TypeError('Invalid companion roster.');
  return attached.includes(kinId);
}

const rosterUnavailable = async () => ({ status: 'skipped', error: { code: NEEDS_SKIP_REASON.KIN_ROSTER_UNAVAILABLE } });
const NO_COMMUNICATION = Object.freeze({
  sendAsk: rosterUnavailable,
  sendTell: rosterUnavailable,
  retractTell: rosterUnavailable,
});

// The Interview, the substance module and the hourly tick run separately and
// each rewrites the whole Needs State. A run that wrote back the state it read
// at its start would erase what another run saved in the meantime, such as
// Interview answers. So each write reads the stored state again and changes
// only the companions this run changed. A companion that another run changed
// since this run last read or wrote it is left as stored, and reported as a
// conflict. Storage offers no conditional write, so only the moment between
// that read and the write stays open.
export class NeedsStateConflict extends Error {}

function createStateWriter({ readState, writeState }, snapshot) {
  const known = new Map(Object.entries(snapshot.companions).map(([kinId, record]) => [kinId, JSON.stringify(record)]));
  return async function commit(records, detached) {
    const fresh = await loadState(readState);
    const conflicts = [];
    let changed = false;
    for (const [kinId, record] of records) {
      const stored = Object.hasOwn(fresh.companions, kinId) ? JSON.stringify(fresh.companions[kinId]) : undefined;
      if (stored !== known.get(kinId)) {
        conflicts.push(kinId);
        continue;
      }
      fresh.companions[kinId] = record;
      known.set(kinId, JSON.stringify(record));
      changed = true;
    }
    if (detached) {
      const merged = Object.assign(Object.create(null), fresh.detachedSinceAt);
      for (const [kinId, at] of Object.entries(detached)) {
        if (at === null) delete merged[kinId];
        else merged[kinId] = at;
      }
      if (JSON.stringify(merged) !== JSON.stringify(Object.assign(Object.create(null), fresh.detachedSinceAt))) {
        if (Object.keys(merged).length) fresh.detachedSinceAt = merged;
        else delete fresh.detachedSinceAt;
        changed = true;
      }
    }
    if (changed) await writeState(fresh);
    return conflicts;
  };
}

async function commitOne(commit, kinId, record) {
  if ((await commit([[kinId, record]])).length) throw new NeedsStateConflict();
}

// The Interview is the person's way out of a damaged Needs State: a file that
// cannot be read is copied aside and replaced by an empty Needs State.
async function loadStateForInterview({ readState, writeState, backupState }) {
  try {
    return await loadState(readState);
  } catch (error) {
    if (error?.code !== NEEDS_RUN_ERROR.STATE_DAMAGED) throw error;
    const rawState = await readState();
    if (!backupState) throw error;
    await backupState(rawState);
    await writeState({ version: 1, companions: {} });
    return loadState(readState);
  }
}

export async function runNeedsInterview({ kinId, now, currentTime, communication, ...calls }) {
  if (!isValidKinId(kinId)) return needsFailure('Interview: a valid companion must be selected.', NEEDS_RUN_ERROR.INVALID_INPUT);
  if (!isValidDate(now)) return needsFailure('Interview: the run time is invalid.', NEEDS_RUN_ERROR.INVALID_INPUT);
  const { listKins, readState, writeState, backupState } = withErrorCodes(calls);
  try {
    if (!await isKinAttached(listKins, kinId)) {
      return needsFailure('Interview: the companion is not attached to this app.', NEEDS_RUN_ERROR.KIN_NOT_ATTACHED);
    }
    const state = await loadStateForInterview({ readState, writeState, backupState });
    const stored = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    // A record from an earlier schema version is replaced by a new Interview.
    let record = stored === undefined || isOutdatedNeedsRecord(stored) ? createNeedsRecord() : stored;
    if (!validateNeedsRecord(record)) {
      // An invalid record is copied aside, and the Interview starts over.
      if (!backupState) return needsFailure('Interview: the stored companion record is invalid.', NEEDS_RUN_ERROR.RECORD_INVALID);
      await backupState(JSON.stringify({ kinId, savedAt: now.toISOString(), record: stored }));
      record = createNeedsRecord();
    }
    if (record.simulationPhase === 'ready' || record.simulationPhase === 'simulating') {
      if (!isBlankInterview(record)) {
        return { ok: true, status: 'skipped', summary: 'The Needs Interview is already complete.' };
      }
      // An Interview that recorded no trait is done again from the start.
      record = createNeedsRecord();
    }
    const commit = createStateWriter({ readState, writeState }, state);
    // A save that would write what the last one wrote is skipped: the time of
    // a slow Workshop is kept for the Asks.
    let lastSaved;
    const saveProgress = async (progress) => {
      const text = JSON.stringify(progress);
      if (text === lastSaved) return;
      await commitOne(commit, kinId, progress);
      lastSaved = text;
    };
    const updated = await startInterview(record, { kinId, communication, now, currentTime, saveProgress });
    await saveProgress(updated);
    if (updated.simulationPhase === 'ready') {
      return { ok: true, status: 'completed', summary: 'The Needs Interview is complete.' };
    }
    const progress = describeInterviewProgress(updated);
    const confirmed = `${progress.confirmed} of ${progress.total} traits confirmed`;
    // Still within its 5-minute window: the Screen starts the next run. Only
    // `ok` and the summary reach the Screen, which reads the progress from the
    // saved record.
    if (updated.interviewStatus === 'in_progress') {
      return { ok: true, status: 'in_progress', summary: `The Needs Interview is in progress: ${confirmed}.`, progress };
    }
    return updated.interviewProgress?.failedAsks >= INTERVIEW_MAX_FAILED_ASKS
      ? needsFailure(`Interview: the companion did not answer the Needs Interview (${confirmed}). ` +
        'Valid progress was saved. Try again.', NEEDS_RUN_ERROR.INTERVIEW_NO_ANSWER)
      : needsFailure(`Interview: the 5-minute Needs Interview window ended with ${confirmed}. Valid progress was saved. ` +
        'Start the interview again to ask the remaining questions.', NEEDS_RUN_ERROR.INTERVIEW_WINDOW_ENDED);
  } catch (error) {
    return failureFrom(error, 'Interview',
      'Interview: the companion record changed while the Needs Interview ran. Valid progress was saved. Try again.');
  }
}

function isValidKinId(kinId) {
  return typeof kinId === 'string' && kinId.length > 0 && kinId.isWellFormed() &&
    !kinId.startsWith('-') && !/[\s\p{Cc}]/u.test(kinId);
}

const SUBSTANCE_MODULE_SUMMARIES = Object.freeze({
  [SUBSTANCE_MODULE_RESULT.ENABLED]: 'The substance module is on.',
  [SUBSTANCE_MODULE_RESULT.DISABLED]: 'The substance module is off.',
  [SUBSTANCE_MODULE_RESULT.INELIGIBLE]: 'The substance module needs an adult companion with a complete Needs Interview.',
  [SUBSTANCE_MODULE_RESULT.NOT_ANSWERED]: 'The companion did not answer the substance questions. The module stays off. Try again.',
  [SUBSTANCE_MODULE_RESULT.UNREAD]: 'The answer to the substance questions could not be read. The module stays off. Try again.',
});

// Turns the Substance Module on (with Ask 3) or off for a companion, at the
// person's request on the Screen. Turning it off also retracts what was told
// about the substances right away.
export async function runSubstanceModule({ kinId, enabled, now, currentTime, timeZone, communication, ...calls }) {
  const invalid = (summary) => needsFailure(`Substance module: ${summary}`, NEEDS_RUN_ERROR.INVALID_INPUT);
  if (!isValidKinId(kinId)) return invalid('a valid companion must be selected.');
  if (typeof enabled !== 'boolean') return invalid('the module must be turned on or off.');
  if (!isValidDate(now)) return invalid('the run time is invalid.');
  const { listKins, readState, writeState } = withErrorCodes(calls);
  try {
    if (!await isKinAttached(listKins, kinId)) {
      return needsFailure('Substance module: the companion is not attached to this app.', NEEDS_RUN_ERROR.KIN_NOT_ATTACHED);
    }
    const state = await loadState(readState);
    const record = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    if (record === undefined || isOutdatedNeedsRecord(record)) {
      return needsFailure(`Substance module: ${SUBSTANCE_MODULE_SUMMARIES.ineligible}`, NEEDS_RUN_ERROR.NOT_READY);
    }
    if (!validateNeedsRecord(record)) {
      return needsFailure('Substance module: the stored companion record is invalid.', NEEDS_RUN_ERROR.RECORD_INVALID);
    }
    const { record: updated, result } = enabled
      ? await startSubstanceModule(record, { kinId, communication, now, currentTime })
      : stopSubstanceModule(record, { now, currentTime });
    if (result === SUBSTANCE_MODULE_RESULT.UNCHANGED) {
      return { ok: true, status: 'skipped', summary: enabled ? 'The substance module is already on.' : 'The substance module is already off.' };
    }
    if (result === SUBSTANCE_MODULE_RESULT.INELIGIBLE) return needsFailure(`Substance module: ${SUBSTANCE_MODULE_SUMMARIES[result]}`, NEEDS_RUN_ERROR.NOT_READY);
    // The Ask was counted even when unanswered: keep its diagnostics.
    const commit = createStateWriter({ readState, writeState }, state);
    state.companions[kinId] = result === SUBSTANCE_MODULE_RESULT.DISABLED
      ? prepareNeedsCommunication(updated, now, timeZone) : updated;
    await commitOne(commit, kinId, state.companions[kinId]);
    if (result === SUBSTANCE_MODULE_RESULT.DISABLED) {
      try {
        const communicated = await communicateNeeds(updated, { kinId, now, timeZone, communication });
        if (JSON.stringify(communicated) !== JSON.stringify(state.companions[kinId])) {
          state.companions[kinId] = communicated;
          await commitOne(commit, kinId, communicated);
        }
      } catch {
        // The next Tick retracts what is left.
      }
    }
    return result === SUBSTANCE_MODULE_RESULT.ENABLED || result === SUBSTANCE_MODULE_RESULT.DISABLED
      ? { ok: true, status: 'completed', summary: SUBSTANCE_MODULE_SUMMARIES[result] }
      : needsFailure(`Substance module: ${SUBSTANCE_MODULE_SUMMARIES[result]}`, NEEDS_RUN_ERROR.SUBSTANCE_NOT_CHANGED);
  } catch (error) {
    return failureFrom(error, 'Substance module',
      'Substance module: the companion record changed while the module was updated. Try again.');
  }
}

// "Send now": tells the companion again, at once, every Tell in place, with
// the texts of the hourly cycle. It asks nothing and changes no Need: the next
// Tick runs as it would have.
export async function runSendNeedsTells({ kinId, now, timeZone, communication, ...calls }) {
  if (!isValidKinId(kinId)) return needsFailure('Send now: a valid companion must be selected.', NEEDS_RUN_ERROR.INVALID_INPUT);
  if (!isValidDate(now)) return needsFailure('Send now: the run time is invalid.', NEEDS_RUN_ERROR.INVALID_INPUT);
  const { listKins, readState, writeState } = withErrorCodes(calls);
  try {
    if (!await isKinAttached(listKins, kinId)) {
      return needsFailure('Send now: the companion is not attached to this app.', NEEDS_RUN_ERROR.KIN_NOT_ATTACHED);
    }
    const state = await loadState(readState);
    const record = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    if (record === undefined || isOutdatedNeedsRecord(record) || !validateNeedsRecord(record)) {
      return needsFailure('Send now: the companion has no Needs to send yet.', NEEDS_RUN_ERROR.NOT_READY);
    }
    if (record.simulationPhase !== 'simulating') {
      return needsFailure('Send now: messages can be sent after the first hourly update.', NEEDS_RUN_ERROR.NOT_READY);
    }
    const commit = createStateWriter({ readState, writeState }, state);
    state.companions[kinId] = prepareNeedsCommunication(record, now, timeZone, { resend: true });
    await commitOne(commit, kinId, state.companions[kinId]);
    const communicated = await communicateNeeds(record, { kinId, now, timeZone, communication, resend: true });
    if (JSON.stringify(communicated) !== JSON.stringify(state.companions[kinId])) {
      state.companions[kinId] = communicated;
      await commitOne(commit, kinId, communicated);
    }
    // Completed Tell operations of this run: sends, and retractions left from an earlier run.
    const done = communicated.diagnostics.tellCount - record.diagnostics.tellCount;
    const error = communicated.diagnostics?.lastError;
    if (error?.recordedAt === now.toISOString() && error.channel === 'tell') {
      return error.code === NEEDS_SKIP_REASON.RUN_BUDGET_EXHAUSTED
        ? needsFailure(`Send now: sent ${done} before the run ran out of time. The next hourly update sends the rest.`,
          NEEDS_RUN_ERROR.SEND_OUT_OF_TIME)
        : needsFailure(`Send now: the Workshop did not confirm a message (${error.code}). ` +
          'The next hourly update tries again.', NEEDS_RUN_ERROR.SEND_UNCONFIRMED);
    }
    if (!done) return { ok: true, status: 'skipped', summary: 'Nothing to send: no message is in place now.' };
    return { ok: true, status: 'completed', summary: `Sent ${done} message${done === 1 ? '' : 's'} now.` };
  } catch (error) {
    return failureFrom(error, 'Send now', 'Send now: the companion record changed while sending. Try again.');
  }
}

export async function runNeedsTick({ tick, now, timeZone, communication, ...calls }) {
  if (tick === undefined || tick === null) return { ok: true, status: 'skipped', summary: '' };
  if (!isRecord(tick) || !isValidDate(now) || !Number.isFinite(parseTimestamp(tick.cycleId)) ||
      !Number.isFinite(parseTimestamp(tick.cycleEndsAt)) || !Number.isFinite(parseTimestamp(tick.eligibleFromAt))) {
    return needsFailure('Hourly update: the Needs Cycle input is invalid.', NEEDS_RUN_ERROR.INVALID_INPUT);
  }
  const { listKins, readState, writeState } = withErrorCodes(calls);
  let state;
  try {
    state = await loadState(readState);
  } catch (error) {
    return failureFrom(error, 'Hourly update', '');
  }
  // What kept this tick from being confirmed: run codes, and each companion's
  // own error code (shown in Needs diagnostics).
  const issues = new Set();
  let partial = false;
  const flag = (code) => {
    partial = true;
    issues.add(code);
  };
  const ready = Object.entries(state.companions).filter(([, record]) => {
    // A record from an earlier schema version waits, without an error, for a new Interview.
    if (isOutdatedNeedsRecord(record)) return false;
    if (!validateNeedsRecord(record)) {
      flag(NEEDS_RUN_ERROR.RECORD_INVALID);
      return false;
    }
    return record.simulationPhase === 'ready' || record.simulationPhase === 'simulating';
  });
  if (!ready.length) {
    return partial ? needsFailure('Hourly update: needs-state.json holds invalid companion records.', NEEDS_RUN_ERROR.RECORD_INVALID)
      : { ok: true, status: 'skipped', summary: '' };
  }

  let attached;
  try {
    const kins = await listKins();
    if (Array.isArray(kins)) attached = new Set(kins);
    else flag(NEEDS_RUN_ERROR.ROSTER_UNAVAILABLE);
  } catch {
    flag(NEEDS_RUN_ERROR.ROSTER_UNAVAILABLE);
  }
  const rotation = ((Math.floor(Date.parse(tick.cycleEndsAt) / CYCLE_INTERVAL_MS) % ready.length) + ready.length) % ready.length;
  const ordered = ready.slice(rotation).concat(ready.slice(0, rotation));
  const commit = createStateWriter({ readState, writeState }, state);
  const detachedSinceAt = state.detachedSinceAt ?? Object.create(null);
  // Only the companions this tick attached or detached, merged into the stored list.
  const detachmentChanges = Object.create(null);
  let detachmentChanged = false;
  const processed = [];
  for (const [kinId, record] of ordered) {
    const detached = Object.hasOwn(detachedSinceAt, kinId);
    if (attached && !attached.has(kinId)) {
      // A companion explicitly absent from the roster is suspended until it returns.
      if (!detached) {
        detachedSinceAt[kinId] = tick.cycleEndsAt;
        detachmentChanges[kinId] = tick.cycleEndsAt;
        detachmentChanged = true;
      }
      continue;
    }
    // Without a confirmed roster, a detached companion has not returned yet.
    if (detached && !attached) continue;
    try {
      const updated = await processNeedsTick(record, {
        ...tick, kinId, now, timeZone, communication: attached ? communication : NO_COMMUNICATION,
        ...(detached ? { eligibleFromAt: resumeEligibleFromAt(tick) } : {}),
      });
      if (updated.lastCycleId !== record.lastCycleId) {
        state.companions[kinId] = attached ? prepareNeedsCommunication(updated, now, timeZone) : updated;
        processed.push([kinId, updated]);
        if (detached) {
          delete detachedSinceAt[kinId];
          detachmentChanges[kinId] = null;
          detachmentChanged = true;
        }
        if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) flag(updated.diagnostics.lastError.code);
      }
    } catch {
      flag(NEEDS_RUN_ERROR.UNEXPECTED);
    }
  }
  if (processed.length || detachmentChanged) {
    try {
      // A companion changed by another run meanwhile keeps what it stored; the
      // next tick simulates it from its own `lastWindowEndAt`.
      const conflicts = await commit(processed.map(([kinId]) => [kinId, state.companions[kinId]]), detachmentChanges);
      if (conflicts.length) {
        flag(NEEDS_RUN_ERROR.STATE_CONFLICT);
        for (let index = processed.length - 1; index >= 0; index -= 1) {
          if (conflicts.includes(processed[index][0])) processed.splice(index, 1);
        }
      }
    } catch {
      return needsFailure('Hourly update: the Workshop did not confirm saving needs-state.json.',
        NEEDS_RUN_ERROR.STATE_WRITE_FAILED);
    }
  }
  if (!processed.length) {
    return partial ? needsFailure(`Hourly update: Needs processing could not be confirmed (${[...issues].join(', ')}).`,
      NEEDS_RUN_ERROR.TICK_PARTIAL)
      : { ok: true, status: 'skipped', summary: '' };
  }

  const communicated = [];
  if (attached) {
    for (const [kinId, record] of processed) {
      try {
        const updated = await communicateNeeds(record, { kinId, now, timeZone, communication });
        // A Kin whose whole tick ran without a new error no longer shows an old one.
        clearStaleDiagnostic(updated, now.toISOString());
        if (JSON.stringify(updated) !== JSON.stringify(state.companions[kinId])) {
          communicated.push([kinId, updated]);
          state.companions[kinId] = updated;
          if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) flag(updated.diagnostics.lastError.code);
        }
      } catch {
        flag(NEEDS_RUN_ERROR.UNEXPECTED);
      }
    }
  }
  if (communicated.length) {
    try {
      if ((await commit(communicated)).length) flag(NEEDS_RUN_ERROR.STATE_CONFLICT);
    } catch {
      flag(NEEDS_RUN_ERROR.STATE_WRITE_FAILED);
    }
  }
  return partial
    ? {
      ok: true, status: 'partial', code: NEEDS_RUN_ERROR.TICK_PARTIAL,
      summary: `Hourly update: Needs processing was partially confirmed (${[...issues].join(', ')}). [${NEEDS_RUN_ERROR.TICK_PARTIAL}]`,
    }
    : { ok: true, status: 'completed', summary: 'Needs processing completed.' };
}
