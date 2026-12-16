// The Screen runs in the browser without imports, so it keeps its own copies
// of some engine constants. These tests fail when the two drift apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DESIRE_TRAIT_IDS, INTERVIEW_TRAIT_IDS, INTERVIEW_WINDOW_MS } from '../src/core/needs/needsTraits.js';
import { NEEDS_SCHEMA_VERSION } from '../src/core/needs/needsState.js';
import { NEED_DEFINITIONS, NEED_POLARITY, NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS } from '../src/core/needs/needsDefinitions.js';
import {
  ALCOHOL_LEVELS, CANNABIS_LEVELS, NEED_IDS, TOBACCO_LEVELS, getBalanceBands,
} from '../src/core/needs/balance/balanceParameters.js';

const panel = readFileSync(new URL('../screen/needsPanel.js', import.meta.url), 'utf8');

// Evaluates one top-level `const NAME = …;` of the panel.
function panelConstant(name) {
  const match = panel.match(new RegExp(`\\n  const ${name} = ([\\s\\S]*?);\\n  (?=const |let |//|function )`));
  assert.ok(match, `${name} not found in needsPanel.js`);
  // Copied out of the sandbox so deepEqual compares plain values of this realm.
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${match[1]})`)));
}

test('the Screen asks about the same Interview traits, in the same order', () => {
  assert.deepEqual(panelConstant('INTERVIEW_TRAITS'), [...INTERVIEW_TRAIT_IDS]);
  assert.deepEqual(panelConstant('DESIRE_TRAITS'), [...DESIRE_TRAIT_IDS]);
});

test('the Screen uses the same Interview window and freeze time', () => {
  assert.equal(panelConstant('INTERVIEW_WINDOW_MS'), INTERVIEW_WINDOW_MS);
  assert.equal(panelConstant('UNCONFIRMED_FREEZE_AFTER_MS'), NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS * 60 * 60_000);
});

test('the Screen accepts the current record version', () => {
  const versions = panelConstant('RECORD_VERSIONS');
  assert.equal(Math.max(...versions), NEEDS_SCHEMA_VERSION);
});

test('the Screen shows every Need with every band of the balance catalog', () => {
  assert.deepEqual(panelConstant('NEEDS').map(([id]) => id), [...NEED_IDS]);
  const labels = panelConstant('BAND_LABELS');
  const grades = ['critical', 'low', 'moderate', 'good', 'optimal'];
  for (const needId of NEED_IDS) {
    const bands = getBalanceBands(needId).map(({ band }) => band);
    assert.deepEqual(Object.keys(labels[needId]).sort(), [...bands].sort(), needId);
    // From the worst band to the best, except Bladder and Desire, where more is worse.
    const ordered = ['bladder', 'desire'].includes(needId) ? [...bands].reverse() : bands;
    assert.deepEqual(ordered.map((band) => labels[needId][band][1]), grades, needId);
  }
});

test('the Screen names every substance level', () => {
  const levels = Object.fromEntries(panelConstant('SUBSTANCES').map(([id, , , names]) => [id, Object.keys(names)]));
  assert.deepEqual(levels, { alcohol: [...ALCOHOL_LEVELS], cannabis: [...CANNABIS_LEVELS], tobacco: [...TOBACCO_LEVELS] });
});

test('the Screen colours a change by the same polarity as the engine', () => {
  const pressure = NEED_IDS.filter((id) => NEED_DEFINITIONS[id].polarity === NEED_POLARITY.HIGHER_IS_PRESSURE);
  assert.deepEqual(panelConstant('PRESSURE_NEEDS'), pressure);
});
