import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBalanceState, isValidBalanceState, processBalanceWindow } from '../src/core/needs/balance/balanceEngine.js';
import { HOUR_MS, NEUTRAL_TRAIT_PROFILE, resolveTemporalRate } from '../src/core/needs/balance/balanceParameters.js';
import { addJournalEvents, createJournal, foldJournal, isNeedsJournal, replayJournal } from '../src/core/needs/needsJournal.js';

const traits = NEUTRAL_TRAIT_PROFILE;
const iso = (ms) => new Date(ms).toISOString();
const START_MS = Date.parse('2026-12-01T07:00:00.000Z');
const FULL = { energy: 100, health: 100, satiety: 85, hydration: 85, bladder: 15, desire: 20, hygiene: 100, social: 100 };

// Folds the journal every hour, as the hourly Tick does once every Need is confirmed.
function runFolded(hours, { values = FULL, sleepState = 'awake', eventsAt = () => [] } = {}) {
  let journal = createJournal(iso(START_MS), values, sleepState);
  for (let hour = 0; hour < hours; hour += 1) {
    addJournalEvents(journal, eventsAt(hour, START_MS + hour * HOUR_MS));
    journal = foldJournal(journal, START_MS + (hour + 1) * HOUR_MS, traits);
    assert.ok(isNeedsJournal(journal), `journal valid after hour ${hour + 1}`);
    journal = JSON.parse(JSON.stringify(journal));
  }
  return journal;
}

test('deprivation wears Health down across hourly folds', () => {
  const journal = runFolded(72);
  assert.equal(journal.values.hydration, 0);
  assert.ok(journal.values.health < 50, `health ${journal.values.health}`);
  assert.ok(journal.criticalExposureHours.hydration > 6);
});

test('a well-fed, well-hydrated day keeps Health whole', () => {
  const journal = runFolded(16, {
    eventsAt: (hour, atMs) => [
      ...(hour % 4 === 0 ? [{ type: 'meal', occurredAt: iso(atMs + 60_000), status: 'completed', mealSize: 'regular_meal' }] : []),
      ...(hour % 2 === 0 ? [{ type: 'drink', occurredAt: iso(atMs + 120_000), status: 'completed', beverageType: 'water', volumeMl: 250 }] : []),
    ],
  });
  assert.equal(journal.values.health, 100);
  assert.equal(journal.fluidIntake.history.length, 8);
});

test('drinks reported over the last day speed Bladder up', () => {
  const drinkHourly = (hour, atMs) => [{ type: 'drink', occurredAt: iso(atMs), status: 'completed', beverageType: 'water', volumeMl: 250 }];
  const journal = runFolded(25, { eventsAt: drinkHourly });
  const empty = { ...journal, values: { ...journal.values, bladder: 0 }, events: [] };
  const endMs = Date.parse(journal.startAt) + HOUR_MS;
  const withIntake = replayJournal(empty, endMs, traits).values.bladder;
  const withoutIntake = replayJournal({ ...empty, fluidIntake: undefined }, endMs, traits).values.bladder;
  assert.ok(withIntake > withoutIntake, `${withIntake} > ${withoutIntake}`);
});

test('a journal written before the carried state still replays', () => {
  const journal = createJournal(iso(START_MS), FULL, 'awake');
  assert.ok(isNeedsJournal(journal));
  assert.equal(replayJournal(journal, START_MS + HOUR_MS, traits).values.hydration < 85, true);
});

test('an unknown Sleep State keeps Satiety and Bladder at their daily average; Energy holds', () => {
  const satiety = resolveTemporalRate('satiety', traits, 'unknown');
  const bladder = resolveTemporalRate('bladder', traits, 'unknown');
  assert.equal(satiety, (-6 * 16 + -2 * 8) / 24);
  assert.equal(bladder, 1500 * 100 / 400 / 24);
  assert.equal(resolveTemporalRate('energy', traits, 'unknown'), 0);
  let state = createBalanceState({ traitProfile: traits, sleepState: 'unknown' });
  for (let hour = 0; hour < 3; hour += 1) {
    state = processBalanceWindow(state, {
      windowStartAt: iso(START_MS + hour * HOUR_MS), windowEndAt: iso(START_MS + (hour + 1) * HOUR_MS), traitProfile: traits,
    }).state;
  }
  assert.ok(isValidBalanceState(state));
  assert.equal(state.values.energy, 100);
  assert.ok(Math.abs(state.values.satiety - (85 + 3 * satiety)) < 1e-9);
  assert.ok(Math.abs(state.values.bladder - (15 + 3 * bladder)) < 1e-9);
});
