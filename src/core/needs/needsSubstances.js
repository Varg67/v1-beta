import { applySubstanceModule } from './balance/balanceSubstances.js';
import { ASSESSED_SUBSTANCE_IDS } from './needsDefinitions.js';
import { addJournalEvents } from './needsJournal.js';
import {
  askNeeds, cloneNeedsRecord, isSubstanceModuleOn, parseTimestamp, recordDiagnostic,
} from './needsState.js';
import {
  buildInterviewPrompt, isDesireEnabled, readInterviewAnswer, resolveNeedsTraits, SUBSTANCE_TRAIT_IDS, UNKNOWN_TRAIT,
} from './needsTraits.js';

// Substance Module (balance 0.8, stage 3): optional, turned on by the person on
// the Screen for an adult companion whose Interview is complete. Turning it on
// asks Ask 3 right away and succeeds only if its answer is read (P10, P29).

export const SUBSTANCE_MODULE_RESULT = Object.freeze({
  ENABLED: 'enabled',
  DISABLED: 'disabled',
  UNCHANGED: 'unchanged',
  INELIGIBLE: 'ineligible',
  NOT_ANSWERED: 'not_answered',
  UNREAD: 'unread',
});

// Whether the module may be on: an adult whose Interview is complete.
export function isSubstanceModuleEligible(record) {
  return isDesireEnabled(record.traitProfile) && record.interviewStatus === 'completed' &&
    (record.simulationPhase === 'ready' || record.simulationPhase === 'simulating');
}

// Whether a substance is in use: the module is on and its frequency is not `none` (P29).
export function isSubstanceInUse(record, substanceId) {
  return isSubstanceModuleOn(record) && resolveNeedsTraits(record.traitProfile)[`${substanceId}Frequency`] !== 'none';
}

// A companion who drinks is asked about alcohol every cycle (P46), and Hydration
// asks about the other beverages (P49).
export function isAlcoholAsked(record) {
  return isSubstanceInUse(record, 'alcohol');
}

// The module turns on or off at `at`. The journal records the change, so a replay
// counts the substances only while it was on (P30). The assessed substances are
// asked about from the moment it turned on (P31). The Tells already given stay
// until the communication retracts them.
function setSubstanceModule(record, enabled, at) {
  const atMs = parseTimestamp(at);
  record.substanceModule = { status: enabled ? 'on' : 'off', changedAt: at };
  applySubstanceModule(record.conditions, enabled, atMs);
  const journal = record.needsJournal;
  const withinJournal = journal !== null && parseTimestamp(journal.startAt) <= atMs;
  if (withinJournal && !enabled) {
    // Drop same-instant toggles before disabling so `enabled: true` cannot outrank `false` on tie-break replay.
    journal.events = journal.events.filter((event) => !(event.type === 'substance_module' && event.occurredAt === at));
  }
  const added = withinJournal &&
    addJournalEvents(journal, [{ type: 'substance_module', occurredAt: at, status: 'completed', enabled }]).length > 0;
  // A full journal (128 events) cannot take the change: it holds from its start instead.
  if (journal !== null && !added) applySubstanceModule(journal.conditions, enabled, parseTimestamp(journal.startAt));
  for (const substanceId of ASSESSED_SUBSTANCE_IDS) {
    record.substances[substanceId].assessedThroughAt = enabled ? at : null;
    delete record.lastActivityEventIds[substanceId];
  }
  if (!enabled) for (const state of Object.values(record.substances)) state.currentLevel = null;
}

function resolveModuleChangeAt(record, now, currentTime = () => now) {
  const timestamps = [
    now.getTime(),
    currentTime().getTime(),
    parseTimestamp(record.lastWindowEndAt),
    parseTimestamp(record.substanceModule.changedAt),
    parseTimestamp(record.needsJournal?.startAt),
  ].filter(Number.isFinite);
  return new Date(Math.max(...timestamps)).toISOString();
}

// Turns the module on with Ask 3: one Ask with the six questions. The traits not
// answered stay `unknown`. Returns the record and what happened.
export async function startSubstanceModule(record, options) {
  const next = cloneNeedsRecord(record);
  if (!isSubstanceModuleEligible(next)) return { record: next, result: SUBSTANCE_MODULE_RESULT.INELIGIBLE };
  if (isSubstanceModuleOn(next)) return { record: next, result: SUBSTANCE_MODULE_RESULT.UNCHANGED };
  const { now, currentTime = () => now } = options;
  const response = await askNeeds(next, options, buildInterviewPrompt(SUBSTANCE_TRAIT_IDS), 'substance');
  if (response?.status !== 'completed') return { record: next, result: SUBSTANCE_MODULE_RESULT.NOT_ANSWERED };
  const answers = readInterviewAnswer(SUBSTANCE_TRAIT_IDS, response.askResponse);
  if (Object.keys(answers).length === 0) {
    recordDiagnostic(next, 'ask', now.toISOString(), 'INVALID_SUBSTANCE_RESPONSE', undefined, { stage: 'substance' });
    return { record: next, result: SUBSTANCE_MODULE_RESULT.UNREAD };
  }
  for (const id of SUBSTANCE_TRAIT_IDS) next.traitProfile[id] = answers[id] ?? UNKNOWN_TRAIT;
  // The module starts when the answer arrives, not before: nothing earlier counts.
  const at = resolveModuleChangeAt(next, now, currentTime);
  setSubstanceModule(next, true, at);
  return { record: next, result: SUBSTANCE_MODULE_RESULT.ENABLED };
}

// Turns the module off, without an Ask. The traits stay stored; turning it on
// again asks Ask 3 again.
export function stopSubstanceModule(record, { now, currentTime = () => now }) {
  const next = cloneNeedsRecord(record);
  if (!isSubstanceModuleOn(next)) return { record: next, result: SUBSTANCE_MODULE_RESULT.UNCHANGED };
  const at = resolveModuleChangeAt(next, now, currentTime);
  setSubstanceModule(next, false, at);
  return { record: next, result: SUBSTANCE_MODULE_RESULT.DISABLED };
}
