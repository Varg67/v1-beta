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

export async function runNeedsInterview({ kinId, now, currentTime, listKins, readState, writeState, communication }) {
  if (!isValidKinId(kinId)) return needsFailure('A valid companion must be selected.');
  if (!isValidDate(now)) return needsFailure('Needs Interview time is invalid.');
  try {
    if (!await isKinAttached(listKins, kinId)) return needsFailure('The companion is not attached to this app.');
    const state = await loadState(readState);
    const stored = Object.hasOwn(state.companions, kinId) ? state.companions[kinId] : undefined;
    // A record from an earlier schema version is replaced by a new Interview.
    const record = stored === undefined || isOutdatedNeedsRecord(stored) ? createNeedsRecord() : stored;
    if (!validateNeedsRecord(record)) return needsFailure('The stored companion record is invalid.');
    if (record.simulationPhase === 'ready' || record.simulationPhase === 'simulating') {
      return { ok: true, status: 'skipped', summary: 'The Needs Interview is already complete.' };
    }
    const saveProgress = async (progress) => {
      state.companions[kinId] = progress;
      await writeState(state);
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
    return needsFailure(updated.interviewProgress?.failedAsks >= INTERVIEW_MAX_FAILED_ASKS
      ? `The companion did not answer the Needs Interview (${confirmed}). Valid progress was saved. Try again.`
      : `The 5-minute Needs Interview window ended with ${confirmed}. Valid progress was saved. ` +
        'Start the interview again to ask the remaining questions.');
  } catch {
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
    state.companions[kinId] = result === SUBSTANCE_MODULE_RESULT.DISABLED
      ? prepareNeedsCommunication(updated, now, timeZone) : updated;
    await writeState(state);
    if (result === SUBSTANCE_MODULE_RESULT.DISABLED) {
      try {
        const communicated = await communicateNeeds(updated, { kinId, now, timeZone, communication });
        if (JSON.stringify(communicated) !== JSON.stringify(state.companions[kinId])) {
          state.companions[kinId] = communicated;
          await writeState(state);
        }
      } catch {
        // The next Tick retracts what is left.
      }
    }
    return result === SUBSTANCE_MODULE_RESULT.ENABLED || result === SUBSTANCE_MODULE_RESULT.DISABLED
      ? { ok: true, status: 'completed', summary: SUBSTANCE_MODULE_SUMMARIES[result] }
      : needsFailure(SUBSTANCE_MODULE_SUMMARIES[result]);
  } catch {
    return needsFailure('The substance module could not be saved.');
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
  const detachedSinceAt = state.detachedSinceAt ?? Object.create(null);
  let detachmentChanged = false;
  const processed = [];
  for (const [kinId, record] of ordered) {
    const detached = Object.hasOwn(detachedSinceAt, kinId);
    if (attached && !attached.has(kinId)) {
      // A companion explicitly absent from the roster is suspended until it returns.
      if (!detached) {
        detachedSinceAt[kinId] = tick.cycleEndsAt;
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
          detachmentChanged = true;
        }
        if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) partial = true;
      }
    } catch {
      partial = true;
    }
  }
  if (Object.keys(detachedSinceAt).length) state.detachedSinceAt = detachedSinceAt;
  else delete state.detachedSinceAt;
  if (processed.length || detachmentChanged) {
    try {
      await writeState(state);
    } catch {
      return needsFailure('Needs changes were not confirmed by storage.');
    }
  }
  if (!processed.length) {
    return partial ? needsFailure('Needs processing could not be confirmed.')
      : { ok: true, status: 'skipped', summary: '' };
  }

  let diagnosticsChanged = false;
  if (attached) {
    for (const [kinId, record] of processed) {
      try {
        const updated = await communicateNeeds(record, { kinId, now, timeZone, communication });
        // A Kin whose whole tick ran without a new error no longer shows an old one.
        clearStaleDiagnostic(updated, now.toISOString());
        if (JSON.stringify(updated) !== JSON.stringify(state.companions[kinId])) {
          diagnosticsChanged = true;
          state.companions[kinId] = updated;
          if (updated.diagnostics?.lastError?.recordedAt === now.toISOString()) partial = true;
        }
      } catch {
        partial = true;
      }
    }
  }
  if (diagnosticsChanged) {
    try {
      await writeState(state);
    } catch {
      partial = true;
    }
  }
  return partial
    ? { ok: true, status: 'partial', summary: 'Needs processing was partially confirmed.' }
    : { ok: true, status: 'completed', summary: 'Needs processing completed.' };
}
