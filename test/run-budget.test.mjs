// The run's time budget (run/runBudget.js): every Workshop call starts only if
// the run can still save and end within the Workshop's 1-minute timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ASK_MAX_MS, ASK_MIN_MS, createRunBudget, RUN_SAFETY_MS, RUN_TIMEOUT_MS, THROTTLED_WRITE_WAIT_MS,
} from '../run/runBudget.js';

function budgetAt() {
  let nowMs = 0;
  const budget = createRunBudget({ startedAt: 0, clock: () => nowMs });
  return { budget, advance: (ms) => { nowMs += ms; } };
}

test('the run timeout is the one kin.json declares', () => {
  const manifest = JSON.parse(readFileSync(new URL('../kin.json', import.meta.url), 'utf8'));
  assert.equal(manifest.run.timeout, '1m');
  assert.equal(RUN_TIMEOUT_MS, 60_000);
});

test('an Ask gets the time left, up to its maximum, and none below its minimum', () => {
  const { budget, advance } = budgetAt();
  assert.equal(budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS), ASK_MAX_MS);
  advance(40_000);
  // 60s - 40s - closing (3 calls of 1s, a throttled write, the safety margin).
  const left = RUN_TIMEOUT_MS - 40_000 - 3_000 - THROTTLED_WRITE_WAIT_MS - RUN_SAFETY_MS;
  assert.equal(budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS), left);
  advance(left - ASK_MIN_MS + 1);
  assert.equal(budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS), 0);
});

test('a slow Workshop leaves more time for saving and ending', () => {
  const { budget, advance } = budgetAt();
  advance(20_000);
  assert.equal(budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS, 3), ASK_MAX_MS);
  budget.observeCall(4_000);
  // Closing (3 calls of 4s, a throttled write, the safety margin) and 3 more calls of 4s.
  assert.equal(budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS, 3),
    RUN_TIMEOUT_MS - 20_000 - 12_000 - THROTTLED_WRITE_WAIT_MS - RUN_SAFETY_MS - 12_000);
  // A call never counts as more than the CLI's own 5s timeout.
  budget.observeCall(60_000);
  assert.equal(budget.slowestCallMs(), 5_000);
});

test('a throttled write waits only if the run can still end after it', () => {
  const { budget, advance } = budgetAt();
  budget.observeCall(4_000);
  advance(40_000);
  assert.equal(budget.canRetryWrite(5_000), true);
  advance(10_000);
  assert.equal(budget.canRetryWrite(5_000), false);
});
