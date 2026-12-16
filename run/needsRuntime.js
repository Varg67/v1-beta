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
  const state = JSON.parse(rawState);
  if (state?.version !== 1 || !isRecord(state.companions)) throw new Error('Invalid Needs State.');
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

function needsFailure(summary) {
  return { ok: false, status: 'failed', summary };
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
    if (!(error instanceof SyntaxError) && error?.message !== 'Invalid Needs State.') throw error;
    const rawState = await readState();
    if (!backupState) throw error;
    await backupState(rawState);
    await writeState({ version: 1, companions: {} });
    return loadState(readState);
  }
}

export async function runNeedsInterview({ kinId, now, currentTime, listKins, readState, writeState, backupState, communication }) {
  if (!isValidKinId(kinId)) return needsFailure('A valid companion must be selected.');
  if (!isValidDate(now)) return needsFailure('Needs Interview time is invalid.');
  try {
    if (!await isKinAttached(listKins, kinId)) return needsFailure('The companion is not attached to this app.');
    const state = await loadStateForInterview({ readState, writeState, backupState });
    const stored = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    // A record from an earlier schema version is replaced by a new Interview.
    let record = stored === undefined || isOutdatedNeedsRecord(stored) ? createNeedsRecord() : stored;
    if (!validateNeedsRecord(record)) {
      // An invalid record is copied aside, and the Interview starts over.
      if (!backupState) return needsFailure('The stored companion record is invalid.');
      await backupState(JSON.stringify({ kinId, savedAt: now.toISOString(), record: stored }));
      record = createNeedsRecord();
    }
    if (record.simulationPhase === 'ready' || record.simulationPhase === 'simulating') {
      return { ok: true, status: 'skipped', summary: 'The Needs Interview is already complete.' };
    }
    const commit = createStateWriter({ readState, writeState }, state);
    const saveProgress = (progress) => commitOne(commit, kinId, progress);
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
    return needsFailure(updated.interviewProgress?.failedAsks >= INTERVIEW_MAX_FAILED_ASKS
      ? `The companion did not answer the Needs Interview (${confirmed}). Valid progress was saved. Try again.`
      : `The 5-minute Needs Interview window ended with ${confirmed}. Valid progress was saved. ` +
        'Start the interview again to ask the remaining questions.');
  } catch (error) {
    if (error instanceof NeedsStateConflict) {
      return needsFailure('The companion record changed while the Needs Interview ran. Valid progress was saved. Try again.');
    }
    return needsFailure('The Needs Interview could not be saved or resumed.');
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
export async function runSubstanceModule({ kinId, enabled, now, currentTime, timeZone, listKins, readState, writeState, communication }) {
  if (!isValidKinId(kinId)) return needsFailure('A valid companion must be selected.');
  if (typeof enabled !== 'boolean') return needsFailure('The module must be turned on or off.');
  if (!isValidDate(now)) return needsFailure('Substance module time is invalid.');
  try {
    if (!await isKinAttached(listKins, kinId)) return needsFailure('The companion is not attached to this app.');
    const state = await loadState(readState);
    const record = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    if (record === undefined || isOutdatedNeedsRecord(record)) return needsFailure(SUBSTANCE_MODULE_SUMMARIES.ineligible);
    if (!validateNeedsRecord(record)) return needsFailure('The stored companion record is invalid.');
    const { record: updated, result } = enabled
      ? await startSubstanceModule(record, { kinId, communication, now, currentTime })
      : stopSubstanceModule(record, { now, currentTime });
    if (result === SUBSTANCE_MODULE_RESULT.UNCHANGED) {
      return { ok: true, status: 'skipped', summary: enabled ? 'The substance module is already on.' : 'The substance module is already off.' };
    }
    if (result === SUBSTANCE_MODULE_RESULT.INELIGIBLE) return needsFailure(SUBSTANCE_MODULE_SUMMARIES[result]);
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
      : needsFailure(SUBSTANCE_MODULE_SUMMARIES[result]);
  } catch (error) {
    if (error instanceof NeedsStateConflict) {
      return needsFailure('The companion record changed while the substance module was updated. Try again.');
    }
    return needsFailure('The substance module could not be saved.');
  }
}

// "Send now": tells the companion again, at once, every Tell in place, with
// the texts of the hourly cycle. It asks nothing and changes no Need: the next
// Tick runs as it would have.
export async function runSendNeedsTells({ kinId, now, timeZone, listKins, readState, writeState, communication }) {
  if (!isValidKinId(kinId)) return needsFailure('A valid companion must be selected.');
  if (!isValidDate(now)) return needsFailure('Send time is invalid.');
  try {
    if (!await isKinAttached(listKins, kinId)) return needsFailure('The companion is not attached to this app.');
    const state = await loadState(readState);
    const record = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    if (record === undefined || isOutdatedNeedsRecord(record) || !validateNeedsRecord(record)) {
      return needsFailure('The companion has no Needs to send yet.');
    }
    if (record.simulationPhase !== 'simulating') {
      return needsFailure('Messages can be sent after the first hourly update.');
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
      return needsFailure(error.code === NEEDS_SKIP_REASON.RUN_BUDGET_EXHAUSTED
        ? `Sent ${done} before the run ran out of time. The next hourly update sends the rest.`
        : 'Some messages could not be confirmed. The next hourly update tries again.');
    }
    if (!done) return { ok: true, status: 'skipped', summary: 'Nothing to send: no message is in place now.' };
    return { ok: true, status: 'completed', summary: `Sent ${done} message${done === 1 ? '' : 's'} now.` };
  } catch (error) {
    if (error instanceof NeedsStateConflict) {
      return needsFailure('The companion record changed while sending. Try again.');
    }
    return needsFailure('The messages could not be sent.');
  }
}

export async function runNeedsTick({ tick, now, timeZone, listKins, readState, writeState, communication }) {
  if (tick === undefined || tick === null) return { ok: true, status: 'skipped', summary: '' };
  if (!isRecord(tick) || !isValidDate(now) || !Number.isFinite(parseTimestamp(tick.cycleId)) ||
      !Number.isFinite(parseTimestamp(tick.cycleEndsAt)) || !Number.isFinite(parseTimestamp(tick.eligibleFromAt))) {
    return needsFailure('Needs Cycle input is invalid.');
  }
  let state;
  try {
    state = await loadState(readState);
  } catch {
    return needsFailure('Needs State could not be read.');
  }
  let partial = false;
  const ready = Object.entries(state.companions).filter(([, record]) => {
    // A record from an earlier schema version waits, without an error, for a new Interview.
    if (isOutdatedNeedsRecord(record)) return false;
    if (!validateNeedsRecord(record)) {
      partial = true;
      return false;
    }
    return record.simulationPhase === 'ready' || record.simulationPhase === 'simulating';
  });
  if (!ready.length) {
    return partial ? needsFailure('Stored Needs State contains invalid companion records.')
      : { ok: true, status: 'skipped', summary: '' };
  }

  let attached;
  try {
    const kins = await listKins();
    if (Array.isArray(kins)) attached = new Set(kins);
    else partial = true;
  } catch {
    partial = true;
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
        if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) partial = true;
      }
    } catch {
      partial = true;
    }
  }
  if (processed.length || detachmentChanged) {
    try {
      // A companion changed by another run meanwhile keeps what it stored; the
      // next tick simulates it from its own `lastWindowEndAt`.
      const conflicts = await commit(processed.map(([kinId]) => [kinId, state.companions[kinId]]), detachmentChanges);
      if (conflicts.length) {
        partial = true;
        for (let index = processed.length - 1; index >= 0; index -= 1) {
          if (conflicts.includes(processed[index][0])) processed.splice(index, 1);
        }
      }
    } catch {
      return needsFailure('Needs changes were not confirmed by storage.');
    }
  }
  if (!processed.length) {
    return partial ? needsFailure('Needs processing could not be confirmed.')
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
          if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) partial = true;
        }
      } catch {
        partial = true;
      }
    }
  }
  if (communicated.length) {
    try {
      if ((await commit(communicated)).length) partial = true;
    } catch {
      partial = true;
    }
  }
  return partial
    ? { ok: true, status: 'partial', summary: 'Needs processing was partially confirmed.' }
    : { ok: true, status: 'completed', summary: 'Needs processing completed.' };
}
