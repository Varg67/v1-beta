// A Need's Event Tell goes on its own key, `needs.<needId>.event`, beside the
// band warning on `needs.<needId>`: "You feel tired." and "You feel groggy."
// can be in place at once, and each key is sent, renewed and retracted alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TELL_KEY_MAX_CHARS } from '../src/core/communication/communicationContract.js';
import { NEED_IDS, resolveNeedBand } from '../src/core/needs/needsDefinitions.js';
import {
  communicateNeeds, MAX_CONCURRENT_L1_TELLS, prepareNeedsCommunication, resolveTellKey,
} from '../src/core/needs/needsCommunication.js';
import {
  createNeedsRecord, initializeNeeds, upgradeNeedsRecord, validateNeedsRecord,
} from '../src/core/needs/needsState.js';
import { INTERVIEW_TRAIT_IDS } from '../src/core/needs/needsTraits.js';

const HOUR_MS = 3_600_000;
const START = '2026-12-16T12:00:00.000Z';
const START_MS = Date.parse(START);
const TIME_ZONE = 'UTC';

function createRecord() {
  const record = createNeedsRecord();
  Object.assign(record, {
    simulationPhase: 'simulating',
    interviewStatus: 'completed',
    interviewStartedAt: START,
    interviewCompletedAt: START,
    traitProfile: { ...Object.fromEntries(INTERVIEW_TRAIT_IDS.map((id) => [id, 'unknown'])), adult: 'yes' },
    lastCycleId: START,
    lastProcessedAt: START,
    lastWindowEndAt: START,
    sleepStateChangedAt: START,
  });
  record.needs = initializeNeeds(record.traitProfile, START);
  assert.ok(validateNeedsRecord(record));
  return record;
}

function setValue(record, needId, value) {
  Object.assign(record.needs[needId], {
    currentValue: value, previousValue: value, currentBand: resolveNeedBand(needId, value),
  });
}

function createCommunication() {
  const calls = [];
  return {
    calls,
    async sendTell({ tellKey, tellText, ttlHours }) {
      calls.push({ op: 'send', tellKey, tellText, ttlHours });
      return { status: 'completed' };
    },
    async retractTell({ tellKey }) {
      calls.push({ op: 'retract', tellKey });
      return { status: 'completed' };
    },
  };
}

async function run(record, atMs) {
  const communication = createCommunication();
  const now = new Date(atMs);
  const prepared = prepareNeedsCommunication(record, now, TIME_ZONE);
  assert.ok(validateNeedsRecord(prepared));
  const next = await communicateNeeds(prepared, { kinId: 'kin-1', communication, now, timeZone: TIME_ZONE });
  assert.ok(validateNeedsRecord(next), 'record stays valid');
  return { next, calls: communication.calls };
}

const at = (hours) => new Date(START_MS + hours * HOUR_MS).toISOString();

test('a band warning and an Event Tell of the same Need go out together on two keys', async () => {
  const record = createRecord();
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(1);
  const { next, calls } = await run(record, START_MS);
  const energy = calls.filter((call) => call.tellKey.startsWith('needs.energy'));
  assert.deepEqual(energy.map(({ op, tellKey }) => `${op} ${tellKey}`).sort(),
    ['send needs.energy', 'send needs.energy.event']);
  assert.match(energy.find((c) => c.tellKey === 'needs.energy').tellText, /tired|exhausted/u);
  assert.equal(energy.find((c) => c.tellKey === 'needs.energy.event').tellText, 'You feel groggy.');
  assert.ok(['low', 'critical'].includes(next.needs.energy.lastCommunicatedTellId));
  assert.equal(next.needs.energy.event.lastCommunicatedTellId, 'groggy');
  assert.equal(next.needs.energy.event.tellExpiresAt, at(1));
});

test('the Event Tell ends alone: its key is cleared and the warning stays', async () => {
  const record = createRecord();
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(1);
  const first = await run(record, START_MS);
  const { next, calls } = await run(first.next, START_MS + 2 * HOUR_MS);
  assert.deepEqual(calls.filter((c) => c.tellKey.startsWith('needs.energy')).map(({ op, tellKey }) => [op, tellKey]), []);
  // The Tell already expired on its own: the key is cleared without a call.
  assert.equal(next.needs.energy.event.lastCommunicatedTellId, null);
  assert.ok(['low', 'critical'].includes(next.needs.energy.lastCommunicatedTellId));
});

test('a Need that recovers retracts its warning and keeps a running Event Tell', async () => {
  const record = createRecord();
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(3);
  const first = await run(record, START_MS);
  setValue(first.next, 'energy', 90);
  const { next, calls } = await run(first.next, START_MS + HOUR_MS);
  assert.deepEqual(calls.filter((c) => c.tellKey.startsWith('needs.energy')).map(({ op, tellKey }) => [op, tellKey]),
    [['retract', 'needs.energy']]);
  assert.equal(next.needs.energy.lastCommunicatedTellId, null);
  assert.equal(next.needs.energy.event.lastCommunicatedTellId, 'groggy');
});

test('the bladder that wakes the companion no longer hides the bladder warning', async () => {
  const record = createRecord();
  setValue(record, 'bladder', 95);
  record.conditions.bladderWakeUntilAt = at(1);
  const { next, calls } = await run(record, START_MS);
  const keys = calls.filter((c) => c.op === 'send').map((c) => c.tellKey);
  assert.ok(keys.includes('needs.bladder'));
  assert.ok(keys.includes('needs.bladder.event'));
  assert.equal(next.needs.bladder.event.lastCommunicatedTellId, 'bladder_wake');
  assert.ok(next.needs.bladder.lastCommunicatedTellId !== 'bladder_wake');
});

test('a warning is renewed near its end; the Event Tell is not sent again', async () => {
  const record = createRecord();
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(30);
  const first = await run(record, START_MS);
  const { calls } = await run(first.next, START_MS + 23.5 * HOUR_MS);
  assert.deepEqual(calls.filter((c) => c.tellKey.startsWith('needs.energy')).map(({ op, tellKey }) => [op, tellKey]),
    [['send', 'needs.energy']]);
});

test('a record saved before the event keys is valid and gets them', async () => {
  const record = createRecord();
  for (const id of NEED_IDS) delete record.needs[id].event;
  assert.ok(validateNeedsRecord(record));
  assert.ok(validateNeedsRecord(upgradeNeedsRecord(record)));
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(1);
  const { next } = await run(record, START_MS);
  for (const id of NEED_IDS) assert.ok(next.needs[id].event);
  assert.equal(next.needs.energy.event.lastCommunicatedTellId, 'groggy');
});

test('an Event Tell saved on the band key by an older version moves to the event key', async () => {
  const record = createRecord();
  for (const id of NEED_IDS) delete record.needs[id].event;
  setValue(record, 'energy', 10);
  record.conditions.groggyUntilAt = at(1);
  Object.assign(record.needs.energy, {
    lastCommunicatedTellId: 'groggy', lastCommunicatedAt: START, tellExpiresAt: at(1),
  });
  assert.ok(validateNeedsRecord(record));
  const { next, calls } = await run(record, START_MS + 60_000);
  const sends = calls.filter((c) => c.tellKey.startsWith('needs.energy')).map((c) => c.tellKey).sort();
  assert.deepEqual(sends, ['needs.energy', 'needs.energy.event']);
  assert.ok(['low', 'critical'].includes(next.needs.energy.lastCommunicatedTellId));
  assert.equal(next.needs.energy.event.lastCommunicatedTellId, 'groggy');
});

test('the event state only holds Event Tells of its Need', () => {
  const valid = createRecord();
  const cases = [
    (r) => { r.needs.energy.event.lastCommunicatedTellId = 'low'; },
    (r) => { r.needs.energy.event.lastCommunicatedTellId = 'overfull'; },
    (r) => { r.needs.energy.event.extra = 1; },
    (r) => { delete r.needs.energy.event.tellOutcomeUnknown; },
    (r) => { r.needs.energy.event = null; },
    (r) => { r.needs.energy.event.tellExpiresAt = 'soon'; },
  ];
  for (const change of cases) {
    const record = structuredClone(valid);
    change(record);
    assert.equal(validateNeedsRecord(record), false, change.toString());
  }
  const record = structuredClone(valid);
  record.needs.energy.event.lastCommunicatedTellId = 'groggy';
  assert.ok(validateNeedsRecord(record));
});

test('every Tell key fits the platform limit', () => {
  for (const id of NEED_IDS) {
    for (const channel of ['band', 'event']) {
      const key = resolveTellKey({ id, channel });
      assert.ok(key.length <= TELL_KEY_MAX_CHARS && /^[A-Za-z0-9._-]+$/u.test(key), key);
    }
  }
});

test('the L1 cap counts warnings only: Event Tells still go out', async () => {
  const record = createRecord();
  // Five Needs at their first warning, and two Event Tells.
  setValue(record, 'satiety', 55);
  setValue(record, 'hydration', 55);
  setValue(record, 'hygiene', 40);
  setValue(record, 'social', 40);
  setValue(record, 'energy', 25);
  record.conditions.overfullUntilAt = at(2);
  record.conditions.socialBatteryUntilAt = at(2);
  const { next, calls } = await run(record, START_MS);
  const events = calls.filter((c) => c.op === 'send' && c.tellKey.endsWith('.event')).map((c) => c.tellKey).sort();
  assert.deepEqual(events, ['needs.satiety.event', 'needs.social.event']);
  const firstLevel = { satiety: 'peckish', hydration: 'thirsty', hygiene: 'needs_freshening', social: 'seeking_connection', energy: 'low' };
  const told = Object.keys(firstLevel).filter((id) => next.needs[id].lastCommunicatedTellId === firstLevel[id]);
  assert.equal(told.length, MAX_CONCURRENT_L1_TELLS);
});

test('the L1 cap holds when the call that would free a slot fails', async () => {
  let record = createRecord();
  setValue(record, 'energy', 30);
  setValue(record, 'hydration', 50);
  setValue(record, 'social', 50);
  setValue(record, 'satiety', 5);
  record = (await run(record, START_MS)).next;
  const firstLevel = { energy: 'low', satiety: 'peckish', hydration: 'thirsty', social: 'seeking_connection' };
  const inPlace = (next) => Object.keys(firstLevel).filter((id) => next.needs[id].lastCommunicatedTellId === firstLevel[id]);
  assert.equal(inPlace(record).length, 3);
  // Satiety steps down to its first warning while Social worsens, but Social's send fails.
  setValue(record, 'satiety', 57);
  setValue(record, 'social', 27);
  const now = new Date(START_MS + HOUR_MS);
  const communication = createCommunication();
  const failing = { ...communication, async sendTell(input) {
    if (input.tellKey === 'needs.social') return { status: 'failed', error: { code: 'RATE_LIMITED' } };
    return communication.sendTell(input);
  } };
  let next = await communicateNeeds(prepareNeedsCommunication(record, now, TIME_ZONE),
    { kinId: 'kin-1', communication: failing, now, timeZone: TIME_ZONE });
  assert.ok(validateNeedsRecord(next));
  assert.equal(inPlace(next).length, MAX_CONCURRENT_L1_TELLS);
  // Social's warning goes out the next hour; then Satiety gets the freed slot.
  next = (await run(next, START_MS + 2 * HOUR_MS)).next;
  assert.notEqual(next.needs.social.lastCommunicatedTellId, firstLevel.social);
  assert.equal(inPlace(next).length, 2);
  next = (await run(next, START_MS + 3 * HOUR_MS)).next;
  assert.equal(next.needs.satiety.lastCommunicatedTellId, firstLevel.satiety);
  assert.equal(inPlace(next).length, MAX_CONCURRENT_L1_TELLS);
});
