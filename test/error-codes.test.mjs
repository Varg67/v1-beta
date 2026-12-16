// Each failure names its code, so a run seen in Kindroid's run history or a
// companion's last error in Needs diagnostics can be traced to where it came from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { communicateNeeds, prepareNeedsCommunication } from '../src/core/needs/needsCommunication.js';
import { resolveNeedBand } from '../src/core/needs/needsDefinitions.js';
import {
  askNeeds, createNeedsRecord, DIAGNOSTIC_STAGES, initializeNeeds, validateNeedsRecord,
} from '../src/core/needs/needsState.js';
import { INTERVIEW_TRAIT_IDS } from '../src/core/needs/needsTraits.js';
import {
  NEEDS_RUN_ERROR, runNeedsInterview, runNeedsTick, runSendNeedsTells, runSubstanceModule,
} from '../run/needsRuntime.js';

const START = '2026-12-16T12:00:00.000Z';
const START_MS = Date.parse(START);
const KIN_ID = 'kin-1';
const CODES = new Set(Object.values(NEEDS_RUN_ERROR));

function createRecord() {
  const record = createNeedsRecord();
  Object.assign(record, {
    simulationPhase: 'simulating', interviewStatus: 'completed', interviewStartedAt: START, interviewCompletedAt: START,
    traitProfile: { ...Object.fromEntries(INTERVIEW_TRAIT_IDS.map((id) => [id, 'unknown'])), adult: 'yes' },
    lastCycleId: START, lastProcessedAt: START, lastWindowEndAt: START, sleepStateChangedAt: START,
  });
  record.needs = initializeNeeds(record.traitProfile, START);
  return record;
}

function store(text, overrides = {}) {
  let stored = text;
  return {
    listKins: async () => [KIN_ID],
    readState: async () => stored,
    writeState: async (state) => { stored = JSON.stringify(state); },
    backupState: async () => {},
    communication: { sendAsk: async () => ({ status: 'unknown', error: { code: 'TIMEOUT' } }) },
    ...overrides,
  };
}

function assertCode(result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
  assert.ok(CODES.has(result.code));
  assert.ok(result.summary.endsWith(` [${code}]`), result.summary);
}

const now = new Date(START_MS + 60_000);
const stateText = (record) => JSON.stringify({ version: 1, companions: { [KIN_ID]: record } });

test('a failed action names what failed with its own code', async () => {
  assertCode(await runSendNeedsTells({ kinId: '', now, timeZone: 'UTC', ...store(null) }), NEEDS_RUN_ERROR.INVALID_INPUT);
  assertCode(await runSendNeedsTells({ kinId: 'kin-2', now, timeZone: 'UTC', ...store(null) }), NEEDS_RUN_ERROR.KIN_NOT_ATTACHED);
  assertCode(await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store(null, {
    listKins: async () => { throw new Error('offline'); },
  }) }), NEEDS_RUN_ERROR.ROSTER_UNAVAILABLE);
  assertCode(await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store(null, {
    readState: async () => { throw new Error('offline'); },
  }) }), NEEDS_RUN_ERROR.STATE_READ_FAILED);
  assertCode(await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store('{broken') }), NEEDS_RUN_ERROR.STATE_DAMAGED);
  assertCode(await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store(null) }), NEEDS_RUN_ERROR.NOT_READY);
  assertCode(await runSubstanceModule({ kinId: KIN_ID, enabled: true, now, timeZone: 'UTC', ...store('{broken') }),
    NEEDS_RUN_ERROR.STATE_DAMAGED);
});

test('an Interview the companion does not answer says so, and its stage is in Needs diagnostics', async () => {
  const deps = store(null);
  // Each run asks once; the third unanswered Ask ends the Interview.
  let result;
  for (let run = 0; run < 3; run += 1) result = await runNeedsInterview({ kinId: KIN_ID, now, currentTime: () => now, ...deps });
  assertCode(result, NEEDS_RUN_ERROR.INTERVIEW_NO_ANSWER);
  const lastError = JSON.parse(await deps.readState()).companions[KIN_ID].diagnostics.lastError;
  assert.deepEqual({ code: lastError.code, stage: lastError.stage }, { code: 'TIMEOUT', stage: 'interview' });
});

test('a damaged needs-state.json that cannot be copied is not reset', async () => {
  const result = await runNeedsInterview({ kinId: KIN_ID, now, currentTime: () => now, ...store('{broken', {
    backupState: async () => { throw new Error('offline'); },
  }) });
  assertCode(result, NEEDS_RUN_ERROR.STATE_BACKUP_FAILED);
});

test('a save the Workshop does not confirm is a write failure', async () => {
  const record = createRecord();
  Object.assign(record.needs.energy, { currentValue: 5, previousValue: 5, currentBand: resolveNeedBand('energy', 5) });
  const result = await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store(stateText(record), {
    writeState: async () => { throw new Error('offline'); },
    communication: { sendTell: async () => ({ status: 'completed' }), retractTell: async () => ({ status: 'completed' }) },
  }) });
  assertCode(result, NEEDS_RUN_ERROR.STATE_WRITE_FAILED);
});

test('a partial hourly update lists the codes of what was not confirmed', async () => {
  const record = createRecord();
  Object.assign(record.needs.energy, { currentValue: 5, previousValue: 5, currentBand: resolveNeedBand('energy', 5) });
  const result = await runNeedsTick({
    tick: { cycleId: '2026-12-16T13:00:00.000Z', cycleEndsAt: '2026-12-16T13:00:00.000Z', eligibleFromAt: START },
    now: new Date('2026-12-16T13:00:05.000Z'), timeZone: 'UTC',
    ...store(stateText(record), {
      communication: {
        sendAsk: async () => ({ status: 'rejected', error: { code: 'RATE_LIMITED' } }),
        sendTell: async () => ({ status: 'rejected', error: { code: 'RATE_LIMITED' } }),
        retractTell: async () => ({ status: 'completed' }),
      },
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'partial');
  assert.equal(result.code, NEEDS_RUN_ERROR.TICK_PARTIAL);
  assert.match(result.summary, /^Hourly update: .*\(RATE_LIMITED\)\. \[NEEDS_TICK_PARTIAL\]$/u);
});

test('a failed Ask records its stage, and a failed Tell its stage and key', async () => {
  const record = createRecord();
  await askNeeds(record, { communication: { sendAsk: async () => ({ status: 'unknown', error: { code: 'TIMEOUT' } }) },
    kinId: KIN_ID, now }, 'question', 'polar');
  assert.equal(record.diagnostics.lastError.stage, 'polar');
  assert.ok(validateNeedsRecord(record));

  Object.assign(record.needs.energy, { currentValue: 5, previousValue: 5, currentBand: resolveNeedBand('energy', 5) });
  const prepared = prepareNeedsCommunication(record, now, 'UTC');
  const next = await communicateNeeds(prepared, { kinId: KIN_ID, now, timeZone: 'UTC', communication: {
    sendTell: async () => ({ status: 'rejected', error: { code: 'RATE_LIMITED' } }),
    retractTell: async () => ({ status: 'completed' }),
  } });
  const { code, stage, key } = next.diagnostics.lastError;
  assert.equal(code, 'RATE_LIMITED');
  assert.equal(stage, 'tell');
  assert.match(key, /^needs\.energy/u);
  assert.ok(validateNeedsRecord(next));
});

test('a record with an unknown stage or key is invalid', () => {
  const record = createRecord();
  record.diagnostics.lastError = { channel: 'ask', recordedAt: START, code: 'TIMEOUT', stage: 'polar' };
  assert.ok(validateNeedsRecord(record));
  record.diagnostics.lastError.stage = 'other';
  assert.equal(validateNeedsRecord(record), false);
  record.diagnostics.lastError = { channel: 'tell', recordedAt: START, code: 'TIMEOUT', stage: 'tell', key: '<b>' };
  assert.equal(validateNeedsRecord(record), false);
  assert.deepEqual([...DIAGNOSTIC_STAGES].sort(), ['closed', 'interview', 'polar', 'retract', 'substance', 'tell']);
});

test('the code table documents every run code', () => {
  const doc = readFileSync(new URL('../docs/error-codes.md', import.meta.url), 'utf8');
  for (const code of CODES) assert.ok(doc.includes(`\`${code}\``), code);
});
