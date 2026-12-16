// "Preview" and "Send now": the Tells in place are saved with the record at
// every Tick (record.tellPreview), so the Screen shows their exact texts
// without calling the companion, and "Send now" tells them again at once,
// without an assessment and without changing any Need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveNeedBand } from '../src/core/needs/needsDefinitions.js';
import { communicateNeeds, prepareNeedsCommunication, resolveTellPreview } from '../src/core/needs/needsCommunication.js';
import { createNeedsRecord, initializeNeeds, validateNeedsRecord } from '../src/core/needs/needsState.js';
import { INTERVIEW_TRAIT_IDS } from '../src/core/needs/needsTraits.js';
import { runSendNeedsTells } from '../run/needsRuntime.js';

const HOUR_MS = 3_600_000;
const START = '2026-12-16T12:00:00.000Z';
const START_MS = Date.parse(START);
const KIN_ID = 'kin-1';

function createRecord({ phase = 'simulating' } = {}) {
  const record = createNeedsRecord();
  Object.assign(record, {
    simulationPhase: phase, interviewStatus: 'completed', interviewStartedAt: START, interviewCompletedAt: START,
    traitProfile: { ...Object.fromEntries(INTERVIEW_TRAIT_IDS.map((id) => [id, 'unknown'])), adult: 'yes' },
    lastCycleId: phase === 'simulating' ? START : null, lastProcessedAt: START,
    lastWindowEndAt: phase === 'simulating' ? START : null, sleepStateChangedAt: START,
  });
  record.needs = initializeNeeds(record.traitProfile, START);
  assert.ok(validateNeedsRecord(record));
  return record;
}

function setValue(record, needId, value) {
  Object.assign(record.needs[needId], { currentValue: value, previousValue: value, currentBand: resolveNeedBand(needId, value) });
}

function createCommunication({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    sendTell: async ({ tellKey, tellText }) => {
      calls.push({ op: 'send', tellKey, tellText });
      return fail ? { status: 'unknown', error: { code: 'TIMEOUT' } } : { status: 'completed' };
    },
    retractTell: async ({ tellKey }) => {
      calls.push({ op: 'retract', tellKey });
      return { status: 'completed' };
    },
    sendAsk: async () => assert.fail('Send now never asks the companion'),
  };
}

async function tickOnce(record, atMs) {
  const now = new Date(atMs);
  const prepared = prepareNeedsCommunication(record, now, 'UTC');
  return communicateNeeds(prepared, { kinId: KIN_ID, communication: createCommunication(), now, timeZone: 'UTC' });
}

function deps(record, communication) {
  let stored = JSON.stringify({ version: 1, companions: { [KIN_ID]: record } });
  return {
    get record() { return JSON.parse(stored).companions[KIN_ID]; },
    listKins: async () => [KIN_ID],
    readState: async () => stored,
    writeState: async (state) => { stored = JSON.stringify(state); },
    communication,
  };
}

test('each hourly update saves the exact texts in place, most severe first', async () => {
  const record = createRecord();
  setValue(record, 'energy', 5);
  setValue(record, 'satiety', 55);
  record.conditions.groggyUntilAt = new Date(START_MS + HOUR_MS).toISOString();
  const next = await tickOnce(record, START_MS);
  assert.ok(validateNeedsRecord(next));
  assert.equal(next.tellPreview.at, START);
  assert.deepEqual(next.tellPreview.tells.map(({ key }) => key).sort(),
    ['needs.energy', 'needs.energy.event', 'needs.satiety'].sort());
  assert.equal(next.tellPreview.tells[0].key, 'needs.energy');
  assert.equal(next.tellPreview.tells.find(({ key }) => key === 'needs.energy.event').text, 'You feel groggy.');
});

test('a companion with nothing to tell has an empty preview', async () => {
  const next = await tickOnce(createRecord(), START_MS);
  assert.deepEqual(next.tellPreview, { at: START, tells: [] });
});

test('Send now tells again what is in place, asks nothing and changes no Need', async () => {
  const record = createRecord();
  setValue(record, 'energy', 5);
  const ticked = await tickOnce(record, START_MS);
  const communication = createCommunication();
  const store = deps(ticked, communication);
  const now = new Date(START_MS + 20 * 60_000);
  const result = await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...store });
  assert.deepEqual(result, { ok: true, status: 'completed', summary: 'Sent 1 message now.' });
  assert.deepEqual(communication.calls.map(({ op, tellKey }) => [op, tellKey]), [['send', 'needs.energy']]);
  assert.equal(communication.calls[0].tellText, ticked.tellPreview.tells[0].text);
  const saved = store.record;
  assert.ok(validateNeedsRecord(saved));
  for (const id of Object.keys(ticked.needs)) assert.equal(saved.needs[id].currentValue, ticked.needs[id].currentValue);
  assert.equal(saved.lastCycleId, ticked.lastCycleId);
  assert.equal(saved.processedCycleCount, ticked.processedCycleCount);
  assert.equal(saved.needs.energy.lastCommunicatedAt, now.toISOString());
  assert.equal(saved.tellPreview.at, now.toISOString());
});

test('Send now with nothing in place sends nothing', async () => {
  const ticked = await tickOnce(createRecord(), START_MS);
  const communication = createCommunication();
  const result = await runSendNeedsTells({ kinId: KIN_ID, now: new Date(START_MS + 60_000), timeZone: 'UTC',
    ...deps(ticked, communication) });
  assert.equal(result.status, 'skipped');
  assert.deepEqual(communication.calls, []);
});

test('Send now waits for the first hourly update, and refuses an unknown companion', async () => {
  const ready = createRecord({ phase: 'ready' });
  const communication = createCommunication();
  const waiting = await runSendNeedsTells({ kinId: KIN_ID, now: new Date(START_MS), timeZone: 'UTC', ...deps(ready, communication) });
  assert.equal(waiting.ok, false);
  assert.match(waiting.summary, /first hourly update/u);
  const unknown = await runSendNeedsTells({ kinId: 'kin-2', now: new Date(START_MS), timeZone: 'UTC', ...deps(ready, communication) });
  assert.equal(unknown.ok, false);
  assert.deepEqual(communication.calls, []);
});

test('a send that is not confirmed is reported and left for the next hourly update', async () => {
  const record = createRecord();
  setValue(record, 'energy', 5);
  const ticked = await tickOnce(record, START_MS);
  const store = deps(ticked, createCommunication({ fail: true }));
  const result = await runSendNeedsTells({ kinId: KIN_ID, now: new Date(START_MS + 60_000), timeZone: 'UTC', ...store });
  assert.equal(result.ok, false);
  assert.match(result.summary, /did not confirm a message \(TIMEOUT\).*\[NEEDS_SEND_UNCONFIRMED\]$/u);
  assert.equal(result.code, 'NEEDS_SEND_UNCONFIRMED');
  assert.equal(store.record.needs.energy.communicationPending, true);
  assert.ok(validateNeedsRecord(store.record));
});

test('a stored preview must hold Tell keys and texts', () => {
  const record = createRecord();
  for (const preview of [
    { at: 'now', tells: [] }, { at: START, tells: [{ key: 'other', text: 'x' }] },
    { at: START, tells: [{ key: 'needs.energy', text: '' }] }, { at: START }, [],
  ]) assert.equal(validateNeedsRecord({ ...record, tellPreview: preview }), false, JSON.stringify(preview));
  assert.ok(validateNeedsRecord({ ...record, tellPreview: resolveTellPreview(record, new Date(START_MS), 'UTC') }));
});

test('the Screen and kin.json know the Send now action', () => {
  const manifest = JSON.parse(readFileSync(new URL('../kin.json', import.meta.url), 'utf8'));
  const action = manifest.actions.find(({ name }) => name === 'send_needs_tells');
  assert.deepEqual(action.input.required, ['kinId']);
  const entry = readFileSync(new URL('../run/clockEntry.js', import.meta.url), 'utf8');
  assert.match(entry, /event\.action === 'send_needs_tells'/u);
});

test('Send now never brings back a Tell that ended: an expired once-per-change warning or a finished event', async () => {
  const record = createRecord();
  setValue(record, 'desire', 70);
  Object.assign(record.needs.desire, {
    lastCommunicatedTellId: 'elevated', lastCommunicatedAt: START, tellExpiresAt: new Date(START_MS + HOUR_MS).toISOString(),
  });
  // Groggy ran until +10 minutes; its Tell, rounded to a whole hour, is in place until +1 hour.
  record.conditions.groggyUntilAt = new Date(START_MS + 10 * 60_000).toISOString();
  record.needs.energy.event = {
    lastCommunicatedTellId: 'groggy', lastCommunicatedAt: START, tellExpiresAt: new Date(START_MS + HOUR_MS).toISOString(),
    communicationPending: false, tellOutcomeUnknown: false,
  };
  assert.ok(validateNeedsRecord(record));
  const now = new Date(START_MS + 2 * HOUR_MS - 10 * 60_000);
  const communication = createCommunication();
  const late = structuredClone(record);
  late.needs.energy.event.tellExpiresAt = new Date(now.getTime() + 60_000).toISOString();
  late.lastWindowEndAt = new Date(START_MS + HOUR_MS).toISOString();
  late.lastCycleId = late.lastWindowEndAt;
  const result = await runSendNeedsTells({ kinId: KIN_ID, now, timeZone: 'UTC', ...deps(late, communication) });
  // The ended event is only retracted, never told again.
  assert.deepEqual(communication.calls.filter(({ op }) => op === 'send'), []);
  assert.equal(result.ok, true);
  assert.deepEqual(resolveTellPreview(late, now, 'UTC').tells.map(({ key }) => key), []);
});

test('a retraction not confirmed keeps its message in the preview', async () => {
  const record = createRecord();
  setValue(record, 'energy', 5);
  const ticked = await tickOnce(record, START_MS);
  setValue(ticked, 'energy', 95);
  const now = new Date(START_MS + HOUR_MS);
  const failing = {
    sendTell: async () => ({ status: 'completed' }),
    retractTell: async () => ({ status: 'unknown', error: { code: 'TIMEOUT' } }),
  };
  const next = await communicateNeeds(prepareNeedsCommunication(ticked, now, 'UTC'),
    { kinId: KIN_ID, communication: failing, now, timeZone: 'UTC' });
  assert.equal(next.needs.energy.tellOutcomeUnknown, true);
  assert.deepEqual(next.tellPreview.tells.map(({ key }) => key), ['needs.energy']);
});

test('Send now tells how many went out before the run ran out of time', async () => {
  const record = createRecord();
  setValue(record, 'energy', 5);
  setValue(record, 'satiety', 30);
  const ticked = await tickOnce(record, START_MS);
  let sends = 0;
  const communication = {
    sendTell: async () => (sends++ === 0 ? { status: 'completed' }
      : { status: 'skipped', error: { code: 'RUN_BUDGET_EXHAUSTED' } }),
    retractTell: async () => ({ status: 'completed' }),
  };
  const result = await runSendNeedsTells({ kinId: KIN_ID, now: new Date(START_MS + 60_000), timeZone: 'UTC',
    ...deps(ticked, communication) });
  assert.equal(result.ok, false);
  assert.equal(result.summary,
    'Send now: sent 1 before the run ran out of time. The next hourly update sends the rest. [NEEDS_SEND_OUT_OF_TIME]');
});
