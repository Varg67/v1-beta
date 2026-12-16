import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import manifest from '../kin.json' with { type: 'json' };
import { CLOCK_SCHEDULE_CRON, readClockState } from '../src/core/clockEngine.js';
import { isOutdatedNeedsRecord, validateNeedsRecord } from '../src/core/needs/needsState.js';

const readSample = (name) => readFileSync(new URL(`../sample/${name}`, import.meta.url), 'utf8');

test('the schedule trigger in kin.json is the cron the Clock accepts', () => {
  const schedules = manifest.triggers.filter((trigger) => trigger.on === 'schedule');
  assert.equal(schedules.length, 1);
  assert.equal(schedules[0].cron, CLOCK_SCHEDULE_CRON);
});

test('kin.json asks only for the grants the app uses', () => {
  // Asks need kin:read. No code path reads the chat, so no chat:read grant.
  assert.deepEqual(manifest.grants, ['kin:read']);
});

test('every action the Screen calls is declared in kin.json', () => {
  const declared = new Set(manifest.actions.map((action) => action.name));
  for (const file of ['../screen/clockPanel.js', '../screen/needsPanel.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const [, name] of source.matchAll(/_ACTION = '([a-z_]+)'/g)) {
      assert.ok(declared.has(name), `${name} (${file}) is not declared in kin.json`);
    }
  }
});

test('sample/clock-state.json is a valid Clock State', () => {
  assert.doesNotThrow(() => readClockState(readSample('clock-state.json'), 'UTC', 2));
});

test('sample/needs-state.json holds valid current Needs records', () => {
  const state = JSON.parse(readSample('needs-state.json'));
  assert.equal(state.version, 1);
  for (const [kinId, record] of Object.entries(state.companions)) {
    assert.equal(isOutdatedNeedsRecord(record), false, kinId);
    assert.equal(validateNeedsRecord(record), true, kinId);
  }
});
