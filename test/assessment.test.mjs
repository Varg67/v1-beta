// The hourly assessment reads what a companion actually writes. Each test
// below reproduces a case found by the logic audit of the yes/no (Polar) and
// the details (Closed) questions, through the real Needs engine and the real
// Communication Service with a scripted companion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommunicationService } from '../src/core/communication/communicationService.js';
import { NEEDS_MAX_CLOSED_TOTAL_ITEMS } from '../src/core/needs/needsDefinitions.js';
import { resolveClosedLimits } from '../src/core/needs/needsAssessment.js';
import { processNeedsTick } from '../src/core/needs/needsEngine.js';
import { normalizeLocalTime, resolveLocalTime } from '../src/core/needs/needsLocalTime.js';
import { matchOption, matchVolume } from '../src/core/needs/needsOptions.js';
import { createNeedsRecord, initializeNeeds, validateNeedsRecord } from '../src/core/needs/needsState.js';
import { NEEDS_TRAITS, TRAIT_KIND } from '../src/core/needs/needsTraits.js';

const HOUR_MS = 3_600_000;
const START = Date.parse('2026-12-15T10:00:00Z');
const ALL_SUBJECTS = ['energy', 'health', 'satiety', 'hydration', 'bladder', 'desire', 'hygiene', 'social',
  'alcohol', 'cannabis', 'tobacco'];

function makeRecord(completedAt = new Date(START).toISOString()) {
  const record = createNeedsRecord();
  record.traitProfile = Object.fromEntries(Object.entries(NEEDS_TRAITS)
    .filter(([, trait]) => trait.kind !== TRAIT_KIND.SUBSTANCE)
    .map(([id]) => [id, id === 'adult' ? 'yes' : 'unknown']));
  record.needs = initializeNeeds(record.traitProfile, completedAt);
  Object.assign(record, {
    sleepStateChangedAt: completedAt, interviewStatus: 'completed', interviewStartedAt: completedAt,
    interviewCompletedAt: completedAt, simulationPhase: 'ready',
  });
  assert.ok(validateNeedsRecord(record));
  return record;
}

// The next tick is a reconciliation: every subject in use is asked.
function askEverything(record) {
  record.processedCycleCount = record.sleepState === 'sleeping' ? 5 : 2;
  return record;
}

function scriptedKin(respond) {
  const asks = [];
  const workshopClient = {
    async execute(args) {
      if (args[0] !== 'ask') return { ok: true, stdout: '' };
      asks.push(args[1]);
      const out = await respond(args[1]);
      return { ok: true, stdout: typeof out === 'string' ? out : JSON.stringify(out) };
    },
  };
  return { asks, communication: createCommunicationService({ workshopClient, grants: ['kin:read', 'kin:write'] }) };
}

const isPolar = (question) => question.includes('- yes: it happened');
const skeletonOf = (question) => question.split('\n').at(-1);
const polarIds = (question) => [...skeletonOf(question).matchAll(/"(\w+)":"\[yes\|no\|unknown\]"/gu)].map((m) => m[1]);
const fillPolar = (question, answer) => Object.fromEntries(polarIds(question).map((id) => [id, answer(id)]));
const closedFrom = (question, items) => Object.fromEntries([...skeletonOf(question).matchAll(/"(\w+)":\[/gu)]
  .map(([, id]) => [id, items[id] ?? []]));

async function tick(record, endMs, communication, timeZone = 'UTC') {
  const cycleId = new Date(endMs).toISOString();
  const next = await processNeedsTick(record, {
    now: new Date(endMs + 1000), cycleId, cycleEndsAt: cycleId, eligibleFromAt: record.interviewCompletedAt,
    kinId: 'kin-1', timeZone, communication,
  });
  assert.ok(validateNeedsRecord(next));
  return next;
}

// --- Polar -------------------------------------------------------------------

for (const [written, expected] of [
  [true, 'yes'], [false, 'no'], ['true', 'yes'], ['False', 'no'], ['y', 'yes'], ['n', 'no'], ['Sure', 'yes'],
  ['yeah', 'yes'], ['Yep!', 'yes'], ['nope', 'no'], ['Nah.', 'no'], ['Yes!', 'yes'], ['No!', 'no'], ['maybe', 'unknown'],
]) {
  test(`a Polar answer written ${JSON.stringify(written)} reads as ${expected}`, async () => {
    const kin = scriptedKin((question) => (isPolar(question) ? fillPolar(question, () => written) : {}));
    const record = await tick(askEverything(makeRecord()), START + HOUR_MS, kin.communication);
    assert.ok(Object.values(record.lastAssessment.polarResponses).every((answer) => answer === expected));
  });
}

test('a companion that answers only with JSON booleans confirms its hours', async () => {
  const kin = scriptedKin((question) => (isPolar(question) ? fillPolar(question, () => false) : {}));
  let record = askEverything(makeRecord());
  for (let hour = 1; hour <= 6; hour += 1) record = await tick(record, START + hour * HOUR_MS, kin.communication);
  assert.equal(record.assessmentPendingSinceAt, null);
  assert.ok(Object.values(record.lastAssessment.polarResponses).every((answer) => answer === 'no'));
});

test('two spellings of one key that disagree count as unknown', async () => {
  for (const order of [['Satiety', 'SATIETY'], ['SATIETY', 'Satiety']]) {
    const kin = scriptedKin((question) => (isPolar(question)
      ? { ...fillPolar(question, (id) => (id === 'satiety' ? undefined : 'no')), [order[0]]: 'yes', [order[1]]: 'no' }
      : {}));
    const record = await tick(askEverything(makeRecord()), START + HOUR_MS, kin.communication);
    assert.equal(record.lastAssessment.polarResponses.satiety, 'unknown');
  }
});

test('the template repeated before the answer is passed over for the answer', async () => {
  const kin = scriptedKin((question) => (isPolar(question)
    ? `The template is ${skeletonOf(question)} and my answer: ${JSON.stringify(fillPolar(question, () => 'no'))}`
    : {}));
  const record = await tick(askEverything(makeRecord()), START + HOUR_MS, kin.communication);
  assert.ok(Object.values(record.lastAssessment.polarResponses).every((answer) => answer === 'no'));
  assert.equal(record.assessmentPendingSinceAt, null);
});

test('a period pending for over 12 hours asks about the last 12 hours', async () => {
  const polars = [];
  const kin = scriptedKin((question) => {
    polars.push(question);
    return fillPolar(question, () => 'unknown');
  });
  let record = askEverything(makeRecord());
  for (let hour = 1; hour <= 30; hour += 1) record = await tick(record, START + hour * HOUR_MS, kin.communication);
  const energyLine = polars.at(-1).split('\n').find((line) => line.startsWith('energy ('));
  assert.match(energyLine, /since 04:00, 12 hours ago/u);
  assert.equal(record.assessmentPendingSinceAt, new Date(START + 18 * HOUR_MS).toISOString());

  // Past 12 hours the values stay frozen: moving the period never decays them twice.
  const frozen = await (async () => {
    let probe = askEverything(makeRecord());
    const values = [];
    for (let hour = 1; hour <= 30; hour += 1) {
      probe = await tick(probe, START + hour * HOUR_MS, kin.communication);
      if (hour >= 12) values.push(JSON.stringify(Object.fromEntries(Object.entries(probe.needs).map(([id, need]) => [id, need.currentValue]))));
    }
    return new Set(values);
  })();
  assert.equal(frozen.size, 1, [...frozen].join('\n'));

  // Once the companion answers, those 12 hours are confirmed.
  const answering = scriptedKin((question) => (isPolar(question) ? fillPolar(question, () => 'no') : {}));
  record = await tick(record, START + 31 * HOUR_MS, answering.communication);
  assert.equal(record.assessmentPendingSinceAt, null);
  // One confirmed 12-hour period of decay from the last confirmed values, not a collapse.
  assert.equal(record.needs.health.currentValue, 100);
  assert.ok(record.needs.energy.currentValue > 20, `energy ${record.needs.energy.currentValue}`);
});

test('a meal at the minute between two periods counts once', async () => {
  const kin = scriptedKin((question) => (isPolar(question)
    ? fillPolar(question, (id) => (id === 'satiety' ? 'yes' : 'no'))
    : closedFrom(question, { satiety: [{ mealSize: 'large_meal', at: '13:00' }] })));
  let record = makeRecord();
  let applied = 0;
  for (let hour = 1; hour <= 4; hour += 1) {
    // Every hour is a reconciliation, so Satiety is asked each time.
    record.processedCycleCount = 3 * (hour + 5) + 2;
    record = await tick(record, START + hour * HOUR_MS, kin.communication);
    if (hour >= 3) applied += record.needs.satiety.lastDeltas.filter((delta) => delta.deltaType === 'activity').length;
  }
  assert.equal(applied, 1);
});

test('two drinks at the minute between two periods count once each', async () => {
  const kin = scriptedKin((question) => (isPolar(question)
    ? fillPolar(question, (id) => (id === 'hydration' ? 'yes' : 'no'))
    : closedFrom(question, { hydration: [
      { beverageType: 'water', volumeMl: 250, at: '13:00' }, { beverageType: 'juice', volumeMl: 250, at: '13:00' },
    ] })));
  let record = makeRecord();
  const activity = [];
  for (let hour = 1; hour <= 4; hour += 1) {
    record.processedCycleCount = 3 * (hour + 5) + 2;
    record = await tick(record, START + hour * HOUR_MS, kin.communication);
    activity.push(record.needs.hydration.lastDeltas.filter((delta) => delta.deltaType === 'activity').length);
    if (hour === 3) assert.equal(record.lastActivityEventIds.hydration.length, 2);
  }
  // Both drinks count in the 13:00 update; the 14:00 update, told them again, adds nothing.
  assert.ok(activity[2] > 0);
  assert.equal(activity[3], 0);
});

test('a Desire item without type that could be another kind is not guessed', async () => {
  for (const [item, expected] of [
    [{ magnitude: 'moderate', at: '10:30' }, undefined],
    [{ cause: 'flirting', magnitude: 'moderate', at: '10:30' }, 1],
    [{ type: 'cooled', magnitude: 'moderate', at: '10:30' }, -1],
  ]) {
    const kin = scriptedKin((question) => (isPolar(question)
      ? fillPolar(question, (id) => (id === 'desire' ? 'yes' : 'no'))
      : closedFrom(question, { desire: [item] })));
    const record = await tick(askEverything(makeRecord()), START + HOUR_MS, kin.communication);
    const change = record.needs.desire.lastDeltas.find((delta) => delta.deltaType === 'activity')?.deltaValue;
    assert.equal(change === undefined ? undefined : Math.sign(change), expected, JSON.stringify(item));
    if (expected === undefined) assert.equal(record.lastAssessment.status, 'partial');
  }
});

// --- Closed ------------------------------------------------------------------

test('a long recovered period keeps room for meals, drinks and sleep', () => {
  const periods = Object.fromEntries(ALL_SUBJECTS.map((id) => [id, { startMs: 0, endMs: 12 * HOUR_MS }]));
  for (const ids of [ALL_SUBJECTS, ALL_SUBJECTS.slice(0, 8)]) {
    const limits = resolveClosedLimits(ids, periods);
    assert.ok(Object.values(limits).reduce((sum, limit) => sum + limit, 0) <= NEEDS_MAX_CLOSED_TOTAL_ITEMS);
    assert.ok(Object.values(limits).every((limit) => limit >= 1));
    assert.deepEqual([limits.satiety, limits.hydration, limits.energy], [3, 3, 3]);
  }
  // One hour keeps each Need's minimum.
  const hour = Object.fromEntries(ALL_SUBJECTS.map((id) => [id, { startMs: 0, endMs: HOUR_MS }]));
  assert.deepEqual(resolveClosedLimits(ALL_SUBJECTS.slice(0, 8), hour),
    { energy: 2, health: 1, satiety: 1, hydration: 3, bladder: 2, desire: 2, hygiene: 2, social: 1 });
});

test('volumes are read with their unit and taken as the closest volume offered', () => {
  const volumes = [50, 100, 150, 250, 330, 500, 1000];
  for (const [written, expected] of [
    ['500ml', 500], ['500 ml', 500], ['330 mL', 330], ['0.5L', 500], ['0,5 l', 500], ['1 liter', 1000], ['33 cl', 330],
    [400, 330], ['400', 330], [250, 250], ['[250]', 250], ['5 ml', null], ['a glass', null], [null, null],
  ]) assert.equal(matchVolume(written, volumes), expected, String(written));
  // Other numeric options are never rounded.
  assert.equal(matchOption(11, [7, 8, 9, 10]), null);
});

test('usual names stand for an option only where it is offered', () => {
  const beverages = ['water', 'coffee_tea', 'soft_drink', 'juice', 'milk'];
  assert.equal(matchOption('Coffee', beverages), 'coffee_tea');
  assert.equal(matchOption('tea', beverages), 'coffee_tea');
  assert.equal(matchOption('sodas', beverages), 'soft_drink');
  const meals = ['small_bite', 'snack', 'light_meal', 'regular_meal', 'large_meal'];
  assert.equal(matchOption('medium', meals), 'regular_meal');
  assert.equal(matchOption('lunch', meals), 'regular_meal');
  assert.equal(matchOption('big meal', meals), 'large_meal');
  assert.equal(matchOption('shower', ['basic_care', 'partial_wash', 'full_bath']), 'full_bath');
  assert.equal(matchOption('medium', ['slight', 'moderate', 'substantial']), 'moderate');
  assert.equal(matchOption('coffee', ['low', 'normal', 'high']), null);
});

test('times written another way are read', () => {
  for (const [written, expected] of [
    ['[12:30]', '12:30'], ['"13:30"', '13:30'], ['13:30.', '13:30'], ['13.30', '13:30'], ['13:30:00', '13:30'],
    ['1:30 PM', '13:30'], ['1pm', '13:00'], ['12 am', '00:00'], ['12:15 pm', '12:15'], ['13h', '13:00'], ['13h30', '13:30'],
    ['1330', '13:30'], ['24:00', '00:00'], ['9:05', '9:05'],
  ]) assert.equal(normalizeLocalTime(written), expected, written);
  const start = Date.parse('2026-12-15T23:00:00Z');
  assert.equal(resolveLocalTime('24:00', start, start + HOUR_MS, 'UTC'), start + HOUR_MS - 1);
  assert.equal(resolveLocalTime('11:30 pm', start, start + HOUR_MS, 'UTC'), start + 30 * 60_000);
  assert.equal(resolveLocalTime('25:00', start, start + HOUR_MS, 'UTC'), null);
});

test('a drink written "500ml" at "[12:30]" counts', async () => {
  const kin = scriptedKin((question) => (isPolar(question)
    ? fillPolar(question, (id) => (id === 'hydration' ? 'yes' : 'no'))
    : closedFrom(question, { hydration: [{ beverageType: 'Water', volumeMl: '500ml', at: '[12:30]' }] })));
  const record = makeRecord(new Date(START + 2 * HOUR_MS).toISOString());
  const next = await tick(askEverything(record), START + 3 * HOUR_MS, kin.communication);
  assert.equal(next.needs.hydration.lastDeltas.filter((delta) => delta.deltaType === 'activity').length, 1);
});

test('a night with a wake-up in the middle over the Energy limit keeps the sleep', async () => {
  const start = Date.parse('2026-12-15T20:00:00Z');
  const kin = scriptedKin((question) => (isPolar(question)
    ? fillPolar(question, (id) => (id === 'energy' ? 'yes' : 'unknown'))
    : closedFrom(question, {
      energy: [
        { transition: 'fell_asleep', at: '23:00' }, { transition: 'woke_up', at: '03:00' },
        { transition: 'fell_asleep', at: '03:20' }, { transition: 'woke_up', at: '07:00' },
      ],
    })));
  let record = makeRecord(new Date(start).toISOString());
  // The first hour stays unconfirmed, so the next answers cover the whole night.
  const silent = scriptedKin((question) => fillPolar(question, () => 'unknown'));
  record = await tick(askEverything(record), start + HOUR_MS, silent.communication);
  for (let hour = 2; hour <= 11; hour += 1) record = await tick(record, start + hour * HOUR_MS, silent.communication);
  record = await tick(record, start + 12 * HOUR_MS, kin.communication);
  assert.equal(record.lastAssessment.polarResponses.energy, 'yes');
  assert.equal(record.sleepState, 'awake');
  assert.equal(record.sleepStateChangedAt, '2026-12-16T07:00:00.000Z');
  assert.ok(record.needs.energy.currentValue > 60, `energy ${record.needs.energy.currentValue}`);
});
