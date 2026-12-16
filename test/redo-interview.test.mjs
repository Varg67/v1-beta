// An Interview finished with every trait `unknown` (versions whose <a|b>
// templates Kindroid stripped) can be done again; a real one cannot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBlankInterview } from '../src/core/needs/needsInterview.js';
import { createNeedsRecord, initializeNeeds, validateNeedsRecord } from '../src/core/needs/needsState.js';
import { DESIRE_TRAIT_IDS, INTERVIEW_TRAIT_IDS } from '../src/core/needs/needsTraits.js';
import { runNeedsInterview } from '../run/needsRuntime.js';

const START = '2026-12-16T12:00:00.000Z';

function completedRecord(answer) {
  const record = createNeedsRecord();
  Object.assign(record, {
    simulationPhase: 'simulating', interviewStatus: 'completed', interviewStartedAt: START, interviewCompletedAt: START,
    traitProfile: Object.fromEntries(INTERVIEW_TRAIT_IDS
      .filter((id) => answer('adult') === 'yes' || !DESIRE_TRAIT_IDS.includes(id)).map((id) => [id, answer(id)])),
    lastCycleId: START, lastProcessedAt: START, lastWindowEndAt: START, sleepStateChangedAt: START,
  });
  record.needs = initializeNeeds(record.traitProfile, START);
  assert.ok(validateNeedsRecord(record));
  return record;
}

// A companion that picks the first option of each trait (and is an adult).
const companion = {
  async sendAsk({ askQuestion }) {
    const skeleton = askQuestion.split('\n').at(-1);
    const answer = Object.fromEntries([...skeleton.matchAll(/"(\w+)":"\[([^\]]*)\]"/gu)]
      .map(([, id, options]) => [id, id === 'adult' ? 'yes' : options.split('|')[0]]));
    return { status: 'completed', askResponse: answer };
  },
};

function store(record) {
  let stored = JSON.stringify({ version: 1, companions: { 'kin-1': record } });
  return {
    get record() { return JSON.parse(stored).companions['kin-1']; },
    listKins: async () => ['kin-1'],
    readState: async () => stored,
    writeState: async (state) => { stored = JSON.stringify(state); },
    backupState: async () => {},
    communication: companion,
  };
}

test('an Interview that recorded no trait is done again', async () => {
  const blank = completedRecord(() => 'unknown');
  assert.equal(isBlankInterview(blank), true);
  const deps = store(blank);
  const now = new Date(Date.parse(START) + 3_600_000);
  let result;
  for (let run = 0; run < 10; run += 1) {
    result = await runNeedsInterview({ kinId: 'kin-1', now, currentTime: () => now, ...deps });
    if (result.status !== 'in_progress') break;
  }
  assert.equal(result.status, 'completed', result.summary);
  assert.equal(deps.record.traitProfile.adult, 'yes');
  assert.equal(isBlankInterview(deps.record), false);
});

test('a real Interview is not done again', async () => {
  const done = completedRecord((id) => (id === 'adult' ? 'yes' : 'unknown'));
  assert.equal(isBlankInterview(done), false);
  const now = new Date(Date.parse(START) + 3_600_000);
  const result = await runNeedsInterview({ kinId: 'kin-1', now, currentTime: () => now, ...store(done) });
  assert.equal(result.status, 'skipped');
});
