import { createConditions, isValidConditions } from './balance/balanceConditions.js';
import { ALCOHOL_LEVELS, BALANCE_VERSION, CANNABIS_LEVELS, TOBACCO_LEVELS } from './balance/balanceParameters.js';
import {
  ASSESSMENT_SUBJECT_IDS, DELTA_TYPE, isNeedBand, isSubstanceSubject, NEED_IDS, NEEDS_SKIP_REASON, resolveInitialValue,
  resolveNeedBand, CONFIRMED_SLEEP_STATES, SUBSTANCE_IDS,
} from './needsDefinitions.js';
import { createJournal, isNeedsJournal } from './needsJournal.js';
import { isEventTellId, isTellId } from './needsTells.js';
import {
  DESIRE_TRAIT_IDS, getPendingInterviewTraits, INTERVIEW_MAX_TRAIT_ASKS, INTERVIEW_TRAIT_IDS, isDesireEnabled,
  isTraitProfile, resolveNeedsTraits, UNKNOWN_TRAIT,
} from './needsTraits.js';

// Version 2: Trait Profile of the balance model 0.7, without Trait Modifiers,
// and the companion's Sleep State. Version 3 (T2): the Needs Journal and the
// end of each Need's last assessed period, in place of `pendingBaseline`.
// Version 4 (balance 0.8): three traits per Need (Interview version 3) and the
// Tell Candidate communicated for each Need (`lastCommunicatedTellId`), and the
// Body Conditions at the end of the last cycle (`conditions`, stage 2), and the
// Substance Module (`substanceModule` and `substances`, stage 3, P42).
export const NEEDS_SCHEMA_VERSION = 4;
// The oldest version still read: a version 2 or 3 record is upgraded on reading.
const UPGRADABLE_SCHEMA_VERSION = 2;
const T2_SCHEMA_VERSION = 3;
export const INTERVIEW_VERSION = 3;
const LEGACY_INTERVIEW_VERSION = 2;
const BALANCE_VERSION_PATTERN = /^\d+\.\d+$/u;

export function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function parseTimestamp(value) {
  const milliseconds = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value ? milliseconds : NaN;
}

function isNullableTimestamp(value) {
  return value === null || Number.isFinite(parseTimestamp(value));
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

const ERROR_CODE = /^[A-Z][A-Z_0-9]{0,63}$/u;
// Where a companion's error happened: the Ask or the Tell operation that failed.
export const DIAGNOSTIC_STAGES = Object.freeze(['interview', 'substance', 'polar', 'closed', 'tell', 'retract']);
const TELL_KEY = /^needs\.[a-z]+(?:\.event)?$/u;

// `where` names the stage that failed and, for a Tell, its key.
export function recordDiagnostic(record, channel, recordedAt, code, fallbackCode, where = {}) {
  record.diagnostics.lastError = {
    channel,
    recordedAt,
    code: typeof code === 'string' && ERROR_CODE.test(code) ? code : fallbackCode,
    ...(DIAGNOSTIC_STAGES.includes(where.stage) ? { stage: where.stage } : {}),
    ...(typeof where.key === 'string' && TELL_KEY.test(where.key) ? { key: where.key } : {}),
  };
}

// The evidence of a subject's latest minute already counted: one id, or the
// ids of every item told at that minute.
function isActivityEventIds(value) {
  const isId = (eventId) => typeof eventId === 'string' && eventId.length <= 160;
  return isId(value) || (Array.isArray(value) && value.length > 0 && value.length <= 18 && value.every(isId));
}

function isDiagnostic(lastError) {
  return lastError === null || (isRecord(lastError) && ['ask', 'tell'].includes(lastError.channel) &&
    Number.isFinite(parseTimestamp(lastError.recordedAt)) &&
    typeof lastError.code === 'string' && ERROR_CODE.test(lastError.code) &&
    (lastError.stage === undefined || DIAGNOSTIC_STAGES.includes(lastError.stage)) &&
    (lastError.key === undefined || (typeof lastError.key === 'string' && TELL_KEY.test(lastError.key))));
}

// A run that finished a Kin's tick without recording a new error clears the stale one.
export function clearStaleDiagnostic(record, recordedAt) {
  if (record.diagnostics.lastError !== null && record.diagnostics.lastError.recordedAt !== recordedAt) {
    record.diagnostics.lastError = null;
  }
}

// The Substance Module of a companion: off until the person turns it on.
export function createSubstanceModule() {
  return { status: 'off', changedAt: null };
}

// Each substance's Tell state and current level; cannabis and tobacco are also
// asked about, each from the end of its last assessed period.
export function createSubstanceStates() {
  return Object.fromEntries(SUBSTANCE_IDS.map((substanceId) => [substanceId, {
    substanceId,
    currentLevel: null,
    lastCommunicatedTellId: null,
    lastCommunicatedAt: null,
    tellExpiresAt: null,
    communicationPending: false,
    tellOutcomeUnknown: false,
    ...(isSubstanceSubject(substanceId) ? { assessedThroughAt: null } : {}),
  }]));
}

export function isSubstanceModuleOn(record) {
  return record.substanceModule?.status === 'on';
}

// The state of an Assessment Subject: a Need or an assessed substance.
export function getSubjectState(record, subjectId) {
  return isSubstanceSubject(subjectId) ? record.substances[subjectId] : record.needs[subjectId];
}

// The Tell state of a Need's event key, `needs.<needId>.event`: an Event Tell
// told beside the band warning. Records saved before it have none.
export function createEventTellState() {
  return {
    lastCommunicatedTellId: null,
    lastCommunicatedAt: null,
    tellExpiresAt: null,
    communicationPending: false,
    tellOutcomeUnknown: false,
  };
}

export function createNeedsRecord() {
  return {
    version: NEEDS_SCHEMA_VERSION,
    simulationPhase: 'uninitialized',
    interviewStatus: 'not_started',
    interviewStartedAt: null,
    interviewCompletedAt: null,
    interviewVersion: INTERVIEW_VERSION,
    balanceVersion: BALANCE_VERSION,
    traitProfile: {},
    sleepState: 'awake',
    sleepStateChangedAt: null,
    needs: {},
    lastCycleId: null,
    lastProcessedAt: null,
    lastWindowEndAt: null,
    lastAssessmentAt: null,
    lastAssessment: null,
    lastActivityEventIds: {},
    processedCycleCount: 0,
    assessedCycleCount: 0,
    assessmentPendingSinceAt: null,
    needsJournal: null,
    conditions: createConditions(),
    substanceModule: createSubstanceModule(),
    substances: createSubstanceStates(),
    diagnostics: { askCount: 0, tellCount: 0, lastError: null },
  };
}

export function initializeNeeds(traitProfile, updatedAt) {
  const traits = resolveNeedsTraits(traitProfile);
  return Object.fromEntries(NEED_IDS.map((needId) => {
    const currentValue = resolveInitialValue(needId, traits);
    return [needId, {
      needId,
      currentValue,
      previousValue: currentValue,
      currentBand: resolveNeedBand(needId, currentValue),
      previousBand: null,
      bandChangedAt: updatedAt,
      updatedAt,
      lastDeltas: [],
      lastCommunicatedTellId: null,
      lastCommunicatedAt: null,
      tellExpiresAt: null,
      communicationPending: false,
      tellOutcomeUnknown: false,
      assessedThroughAt: null,
      event: createEventTellState(),
    }];
  }));
}

function isNeedValue(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function isDeltaRecord(delta) {
  return isRecord(delta) && typeof delta.deltaId === 'string' && delta.deltaId.length > 0 &&
    [DELTA_TYPE.TEMPORAL, DELTA_TYPE.ACTIVITY].includes(delta.deltaType) &&
    Number.isFinite(delta.deltaValue) && Number.isFinite(parseTimestamp(delta.appliedAt)) &&
    typeof delta.sourceEventId === 'string' &&
    (delta.elapsedHours === undefined || (Number.isFinite(delta.elapsedHours) && delta.elapsedHours >= 0));
}

function isCommunicatedTell(needId, state, version) {
  if (version < NEEDS_SCHEMA_VERSION) {
    return state.lastCommunicatedTellId === undefined &&
      (state.lastCommunicatedBand === null || isNeedBand(needId, state.lastCommunicatedBand));
  }
  return state.lastCommunicatedBand === undefined &&
    (state.lastCommunicatedTellId === null || isTellId(needId, state.lastCommunicatedTellId));
}

const EVENT_STATE_KEYS = Object.freeze(Object.keys(createEventTellState()));

function isEventTellState(needId, state) {
  if (state === undefined) return true;
  return isRecord(state) && Object.keys(state).length === EVENT_STATE_KEYS.length &&
    EVENT_STATE_KEYS.every((key) => Object.hasOwn(state, key)) &&
    (state.lastCommunicatedTellId === null || isEventTellId(needId, state.lastCommunicatedTellId)) &&
    isNullableTimestamp(state.lastCommunicatedAt) && isNullableTimestamp(state.tellExpiresAt) &&
    typeof state.communicationPending === 'boolean' && typeof state.tellOutcomeUnknown === 'boolean';
}

function validateNeedState(needId, state, version) {
  return isRecord(state) && state.needId === needId &&
    (version === UPGRADABLE_SCHEMA_VERSION ? state.assessedThroughAt === undefined : isNullableTimestamp(state.assessedThroughAt)) &&
    isNeedValue(state.currentValue) && isNeedValue(state.previousValue) &&
    state.currentBand === resolveNeedBand(needId, state.currentValue) &&
    (state.previousBand === null || state.previousBand === resolveNeedBand(needId, state.previousValue)) &&
    Number.isFinite(parseTimestamp(state.updatedAt)) && Number.isFinite(parseTimestamp(state.bandChangedAt)) &&
    Array.isArray(state.lastDeltas) && state.lastDeltas.length <= 2 && state.lastDeltas.every(isDeltaRecord) &&
    isCommunicatedTell(needId, state, version) &&
    isNullableTimestamp(state.lastCommunicatedAt) && isNullableTimestamp(state.tellExpiresAt) &&
    typeof state.communicationPending === 'boolean' && typeof state.tellOutcomeUnknown === 'boolean' &&
    isEventTellState(needId, state.event);
}

const SUBSTANCE_LEVELS = Object.freeze({ alcohol: ALCOHOL_LEVELS, cannabis: CANNABIS_LEVELS, tobacco: TOBACCO_LEVELS });
const SUBSTANCE_STATE_KEYS = Object.freeze(['substanceId', 'currentLevel', 'lastCommunicatedTellId', 'lastCommunicatedAt',
  'tellExpiresAt', 'communicationPending', 'tellOutcomeUnknown']);

function validateSubstanceState(substanceId, state) {
  const keys = isSubstanceSubject(substanceId) ? [...SUBSTANCE_STATE_KEYS, 'assessedThroughAt'] : SUBSTANCE_STATE_KEYS;
  return isRecord(state) && Object.keys(state).length === keys.length && keys.every((key) => Object.hasOwn(state, key)) &&
    state.substanceId === substanceId &&
    (state.currentLevel === null || SUBSTANCE_LEVELS[substanceId].includes(state.currentLevel)) &&
    (state.lastCommunicatedTellId === null || isTellId(substanceId, state.lastCommunicatedTellId)) &&
    isNullableTimestamp(state.lastCommunicatedAt) && isNullableTimestamp(state.tellExpiresAt) &&
    typeof state.communicationPending === 'boolean' && typeof state.tellOutcomeUnknown === 'boolean' &&
    (!isSubstanceSubject(substanceId) || isNullableTimestamp(state.assessedThroughAt));
}

// The module is on only for a confirmed adult whose Interview is complete. Its
// substances are asked about only while it is on.
function validateSubstanceModule(record) {
  const { substanceModule, substances } = record;
  if (!isRecord(substanceModule) || Object.keys(substanceModule).length !== 2 ||
      !['off', 'on'].includes(substanceModule.status) || !isNullableTimestamp(substanceModule.changedAt) ||
      !isRecord(substances) || Object.keys(substances).length !== SUBSTANCE_IDS.length ||
      !SUBSTANCE_IDS.every((id) => validateSubstanceState(id, substances[id]))) return false;
  if (substanceModule.status === 'off') return SUBSTANCE_IDS.every((id) => substances[id].currentLevel === null);
  return substanceModule.changedAt !== null && isDesireEnabled(record.traitProfile) &&
    ['ready', 'simulating'].includes(record.simulationPhase);
}

const PHASE_STATUSES = {
  uninitialized: ['not_started'],
  interviewing: ['in_progress', 'incomplete'],
  ready: ['completed'],
  simulating: ['completed'],
};

function validateAssessment(assessment) {
  return assessment === null || (
    isRecord(assessment) && Number.isFinite(parseTimestamp(assessment.cycleId)) &&
    parseTimestamp(assessment.windowStartAt) < parseTimestamp(assessment.windowEndAt) &&
    isRecord(assessment.polarResponses) &&
    Object.entries(assessment.polarResponses).every(([needId, response]) =>
      ASSESSMENT_SUBJECT_IDS.includes(needId) && ['yes', 'no', 'unknown'].includes(response)) &&
    ['completed', 'partial', 'unconfirmed'].includes(assessment.status)
  );
}

// A record from an earlier schema version. Nothing was published with one, so
// it is not migrated: the Tick skips it and the Interview replaces it.
export function isOutdatedNeedsRecord(record) {
  return isRecord(record) && Number.isSafeInteger(record.version) && record.version >= 1 &&
    record.version < UPGRADABLE_SCHEMA_VERSION;
}

function isPendingBaseline(baseline) {
  return baseline === undefined || baseline === null || (isRecord(baseline) &&
    Object.keys(baseline).length === NEED_IDS.length && NEED_IDS.every((id) => isNeedValue(baseline[id])));
}

// A version 3 journal follows the earlier event catalog; the upgrade discards
// it, so only its form is checked.
function isRecordJournal(journal, version) {
  return version === T2_SCHEMA_VERSION ? isRecord(journal) : isNeedsJournal(journal);
}

// The window of the Interview under way (version 4): when it opened, how many
// times each open question was asked without a readable answer, and the Asks
// in a row the platform did not complete. Optional: a record written before the
// field existed, or a finished Interview, has none.
const INTERVIEW_PROGRESS_KEYS = Object.freeze(['windowStartedAt', 'askedTraits', 'failedAsks']);

function validateInterviewProgress(record, version) {
  const progress = record.interviewProgress;
  if (progress === undefined) return true;
  if (version !== NEEDS_SCHEMA_VERSION || record.simulationPhase !== 'interviewing' || !isRecord(progress) ||
      Object.keys(progress).length !== INTERVIEW_PROGRESS_KEYS.length ||
      !INTERVIEW_PROGRESS_KEYS.every((key) => Object.hasOwn(progress, key)) ||
      !Number.isFinite(parseTimestamp(progress.windowStartedAt)) || !isCount(progress.failedAsks) ||
      !isRecord(progress.askedTraits)) return false;
  const pending = getPendingInterviewTraits(record.traitProfile);
  return Object.entries(progress.askedTraits).every(([id, count]) => pending.includes(id) &&
    Number.isSafeInteger(count) && count >= 1 && count < INTERVIEW_MAX_TRAIT_ASKS);
}

// The Tells in place as the last Tick or "Send now" left them (needsCommunication.js):
// optional, since records written before it have none.
const TELL_PREVIEW_MAX_TELLS = 32;
function isTellPreview(preview) {
  return isRecord(preview) && Number.isFinite(parseTimestamp(preview.at)) && Array.isArray(preview.tells) &&
    preview.tells.length <= TELL_PREVIEW_MAX_TELLS && preview.tells.every((tell) => isRecord(tell) &&
      typeof tell.key === 'string' && /^needs\.[a-z]+(?:\.event)?$/u.test(tell.key) &&
      typeof tell.text === 'string' && tell.text.length > 0 && tell.text.length <= 1000);
}

export function validateNeedsRecord(record) {
  return validateRecordVersion(record, NEEDS_SCHEMA_VERSION);
}

function validateRecordVersion(record, version) {
  const interviewVersion = version < NEEDS_SCHEMA_VERSION ? LEGACY_INTERVIEW_VERSION : INTERVIEW_VERSION;
  if (!isRecord(record) || record.version !== version || record.interviewVersion !== interviewVersion ||
      typeof record.balanceVersion !== 'string' || !BALANCE_VERSION_PATTERN.test(record.balanceVersion) ||
      !Object.hasOwn(PHASE_STATUSES, record.simulationPhase) ||
      !PHASE_STATUSES[record.simulationPhase].includes(record.interviewStatus) ||
      !isTraitProfile(record.traitProfile) || !CONFIRMED_SLEEP_STATES.includes(record.sleepState) || !isRecord(record.needs) ||
      !isRecord(record.lastActivityEventIds) || !isRecord(record.diagnostics)) return false;

  if ([
    record.interviewStartedAt, record.interviewCompletedAt, record.lastCycleId,
    record.lastProcessedAt, record.lastWindowEndAt, record.lastAssessmentAt, record.sleepStateChangedAt,
  ].some((value) => !isNullableTimestamp(value))) return false;
  if (version === NEEDS_SCHEMA_VERSION ? !isValidConditions(record.conditions) : record.conditions !== undefined) return false;
  if (!validateInterviewProgress(record, version)) return false;
  if (version === NEEDS_SCHEMA_VERSION ? !validateSubstanceModule(record)
    : record.substanceModule !== undefined || record.substances !== undefined) return false;
  if (record.tellPreview !== undefined && !isTellPreview(record.tellPreview)) return false;
  // Optional: records written before the field existed have no pending assessment.
  if (record.assessmentPendingSinceAt !== undefined && !isNullableTimestamp(record.assessmentPendingSinceAt)) return false;
  if (version === UPGRADABLE_SCHEMA_VERSION
    ? !isPendingBaseline(record.pendingBaseline) || record.needsJournal !== undefined
    : record.pendingBaseline !== undefined || (record.needsJournal !== null && !isRecordJournal(record.needsJournal, version))) {
    return false;
  }

  const { askCount, tellCount, lastError } = record.diagnostics;
  if (![askCount, tellCount, record.processedCycleCount, record.assessedCycleCount].every(isCount) ||
      record.assessedCycleCount > record.processedCycleCount ||
      !isDiagnostic(lastError)) return false;

  if (!validateAssessment(record.lastAssessment) ||
      !Object.entries(record.lastActivityEventIds).every(([id, eventIds]) =>
        ASSESSMENT_SUBJECT_IDS.includes(id) && isActivityEventIds(eventIds))) return false;

  if (record.simulationPhase === 'uninitialized' || record.simulationPhase === 'interviewing') {
    return (record.interviewStartedAt === null) === (record.simulationPhase === 'uninitialized') &&
      record.interviewCompletedAt === null && Object.keys(record.needs).length === 0 &&
      record.lastCycleId === null && record.lastWindowEndAt === null &&
      record.sleepState === 'awake' && record.sleepStateChangedAt === null &&
      (record.assessmentPendingSinceAt === undefined || record.assessmentPendingSinceAt === null) &&
      (version === UPGRADABLE_SCHEMA_VERSION || record.needsJournal === null);
  }

  // The Interview ends only once every question has an answer, `unknown`
  // included. Earlier versions asked fewer questions: the upgrade completes them.
  if (!(parseTimestamp(record.interviewStartedAt) <= parseTimestamp(record.interviewCompletedAt)) ||
      (version === NEEDS_SCHEMA_VERSION && getPendingInterviewTraits(record.traitProfile).length > 0) ||
      record.sleepStateChangedAt === null ||
      Object.keys(record.needs).length !== NEED_IDS.length ||
      (record.lastCycleId === null) !== (record.lastWindowEndAt === null) ||
      (record.lastCycleId === null) !== (record.simulationPhase === 'ready')) return false;
  return NEED_IDS.every((id) => validateNeedState(id, record.needs[id], version));
}

// A version 2 record as version 3, without a new Interview. A pending period
// becomes the start of the journal, with the values kept at its start; any
// other journal starts at the next cycle, and so does a pending period kept
// without its values, as in version 2.
function upgradeVersion2(record) {
  const { pendingBaseline, ...upgraded } = structuredClone(record);
  upgraded.version = T2_SCHEMA_VERSION;
  upgraded.assessmentPendingSinceAt ??= null;
  const pendingSinceAt = upgraded.assessmentPendingSinceAt;
  upgraded.needsJournal = pendingSinceAt !== null && pendingBaseline
    ? createJournal(pendingSinceAt, pendingBaseline, upgraded.sleepState) : null;
  for (const need of Object.values(upgraded.needs)) need.assessedThroughAt = upgraded.needsJournal ? pendingSinceAt : null;
  return upgraded;
}

// A version 3 record as version 4 (balance 0.8), without a new Interview. A
// completed Interview leaves the new questions `unknown`, so they take the
// neutral value; an Interview in progress asks them. The Tell communicated
// keeps its band's name, which names the warning. The journal starts again at
// the next cycle: its events follow the earlier catalog. No Body Condition is
// known: a sleep under way counts from the next cycle (P21).
function upgradeVersion3(record) {
  const upgraded = structuredClone(record);
  upgraded.version = NEEDS_SCHEMA_VERSION;
  upgraded.interviewVersion = INTERVIEW_VERSION;
  if (upgraded.interviewStatus === 'completed') {
    for (const id of INTERVIEW_TRAIT_IDS) {
      if (!Object.hasOwn(upgraded.traitProfile, id) && (!DESIRE_TRAIT_IDS.includes(id) || isDesireEnabled(upgraded.traitProfile))) {
        upgraded.traitProfile[id] = UNKNOWN_TRAIT;
      }
    }
  }
  for (const [needId, need] of Object.entries(upgraded.needs)) {
    const { lastCommunicatedBand } = need;
    delete need.lastCommunicatedBand;
    // Version 3 only stored bands that were told, all of them warnings now; any
    // other band is not kept, so the upgrade never yields an invalid record.
    need.lastCommunicatedTellId = isTellId(needId, lastCommunicatedBand) ? lastCommunicatedBand : null;
    need.assessedThroughAt = null;
  }
  upgraded.needsJournal = null;
  upgraded.conditions = createConditions();
  upgraded.substanceModule = createSubstanceModule();
  upgraded.substances = createSubstanceStates();
  return upgraded;
}

// A version 2 or 3 record as the current version. Any other record is returned as is.
export function upgradeNeedsRecord(record) {
  let upgraded = record;
  if (validateRecordVersion(upgraded, UPGRADABLE_SCHEMA_VERSION)) upgraded = upgradeVersion2(upgraded);
  if (validateRecordVersion(upgraded, T2_SCHEMA_VERSION)) upgraded = upgradeVersion3(upgraded);
  return upgraded;
}

export function cloneNeedsRecord(record) {
  const upgraded = upgradeNeedsRecord(record);
  if (!validateNeedsRecord(upgraded)) throw new TypeError('Invalid Needs State record.');
  return structuredClone(upgraded);
}

export function isBudgetExhausted(result) {
  return result?.status === 'skipped' && result.error?.code === NEEDS_SKIP_REASON.RUN_BUDGET_EXHAUSTED;
}

// The GUIDE describes an Ask answer as one paragraph of about 1,900 characters
// and advises asking for a compact form: every Needs template (needsPrompts.js)
// asks for the JSON on one line.
export async function askNeeds(record, { communication, kinId, now }, askQuestion, stage) {
  let result;
  try {
    result = await communication.sendAsk({ kinId, askQuestion, responseFormat: 'json' });
  } catch {
    result = { status: 'unknown', error: { code: 'COMMUNICATION_FAILED' } };
  }
  if (result?.status !== 'skipped') record.diagnostics.askCount += 1;
  if (result?.status !== 'completed') {
    recordDiagnostic(record, 'ask', now.toISOString(), result?.error?.code, 'COMMUNICATION_FAILED', { stage });
  }
  return result;
}
