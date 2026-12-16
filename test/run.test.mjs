// Run layer: recovery from damaged state files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runClock } from '../run/clockRuntime.js';
import { advanceClock, CLOCK_SCHEDULE_CRON, readClockState } from '../src/core/clockEngine.js';
import { runNeedsInterview } from '../run/needsRuntime.js';

const TIMEZONE = 'America/Sao_Paulo';
const START = { trigger: 'action', action: 'clock_control', input: { command: 'start' } };
const TICK = { trigger: 'schedule', cron: CLOCK_SCHEDULE_CRON };

function clockDeps(rawState) {
  const calls = { saved: null, backup: null, diagnostics: [] };
  return {
    calls,
    deps: {
      now: new Date('2026-12-16T12:00:00.000Z'),
      timezone: TIMEZONE,
      readState: async () => rawState,
      readLegacyState: async () => null,
      writeState: async (state) => { calls.saved = state; },
      backupState: async (text) => { calls.backup = text; },
      writeDiagnostics: async (diagnostics) => { calls.diagnostics.push(diagnostics); },
    },
  };
}

test('Start over a damaged Clock State keeps a copy and starts the Clock', async () => {
  for (const raw of ['{not json', JSON.stringify({ version: 2, executionState: 'flying' })]) {
    const { calls, deps } = clockDeps(raw);
    const result = await runClock(START, deps);
    assert.equal(result.ok, true, raw);
    assert.equal(calls.backup, raw);
    assert.equal(calls.saved.executionState, 'running');
  }
});

test('a tick over a damaged Clock State still fails without touching it', async () => {
  const { calls, deps } = clockDeps('{not json');
  const result = await runClock(TICK, deps);
  assert.equal(result.ok, false);
  assert.equal(calls.backup, null);
  assert.equal(calls.saved, null);
});

test('Start fails when the damaged Clock State cannot be copied', async () => {
  const { calls, deps } = clockDeps('{not json');
  deps.backupState = async () => { throw new Error('quota'); };
  const result = await runClock(START, deps);
  assert.equal(result.ok, false);
  assert.equal(calls.saved, null);
});

const KIN_ID = 'kin-1';
const failedCall = async () => ({ ok: false, status: 'failed', error: { code: 'COMMUNICATION_FAILED' } });

function needsDeps(stored) {
  const calls = { backups: [] };
  const deps = {
    kinId: KIN_ID,
    now: new Date('2026-12-16T12:00:00.000Z'),
    currentTime: () => new Date('2026-12-16T12:00:01.000Z'),
    listKins: async () => [KIN_ID],
    readState: async () => stored,
    writeState: async (state) => { stored = JSON.stringify(state); },
    backupState: async (text) => { calls.backups.push(text); },
    communication: { sendAsk: failedCall, sendTell: failedCall, retractTell: failedCall },
  };
  return { calls, deps, stored: () => (stored === null ? null : JSON.parse(stored)) };
}

test('the Interview replaces an unreadable Needs State after copying it', async () => {
  const { calls, deps, stored } = needsDeps('{"version":1,"companions":');
  await runNeedsInterview(deps);
  assert.deepEqual(calls.backups, ['{"version":1,"companions":']);
  assert.equal(stored().version, 1);
  assert.equal(stored().companions[KIN_ID].simulationPhase, 'interviewing');
});

test('the Interview replaces an invalid companion record after copying it', async () => {
  const other = { version: 'kept as is' };
  const raw = JSON.stringify({ version: 1, companions: { [KIN_ID]: { simulationPhase: 'ready' }, other } });
  const { calls, deps, stored } = needsDeps(raw);
  await runNeedsInterview(deps);
  assert.equal(calls.backups.length, 1);
  const backup = JSON.parse(calls.backups[0]);
  assert.equal(backup.kinId, KIN_ID);
  assert.deepEqual(backup.record, { simulationPhase: 'ready' });
  assert.equal(stored().companions[KIN_ID].simulationPhase, 'interviewing');
  assert.deepEqual(stored().companions.other, other);
});

test('without a way to copy it, an invalid record is left as it is', async () => {
  const raw = JSON.stringify({ version: 1, companions: { [KIN_ID]: { simulationPhase: 'ready' } } });
  const { deps, stored } = needsDeps(raw);
  delete deps.backupState;
  const result = await runNeedsInterview(deps);
  assert.equal(result.ok, false);
  assert.deepEqual(stored().companions[KIN_ID], { simulationPhase: 'ready' });
});

// A Clock started in São Paulo, and the run at its next tick.
function runningClock() {
  const started = advanceClock(readClockState(null, TIMEZONE), START, new Date('2026-12-16T12:10:00.000Z'), TIMEZONE).state;
  return { raw: JSON.stringify(started), tickAt: new Date(Date.parse(started.nextTickAt) + 5000) };
}

test('a Schedule run without TZ keeps the saved timezone for the Clock and the Needs', async () => {
  const { raw, tickAt } = runningClock();
  const { calls, deps } = clockDeps(raw);
  const result = await runClock(TICK, { ...deps, now: tickAt, timezone: undefined });
  assert.equal(result.ok, true, result.summary);
  assert.ok(result.tick);
  assert.equal(result.timeZone, TIMEZONE);
  assert.equal(calls.saved.timezone, TIMEZONE);
  assert.equal(calls.diagnostics.length, 0);
});

test('a Schedule run with TZ still moves the Clock to the new timezone', async () => {
  const { raw, tickAt } = runningClock();
  const { calls, deps } = clockDeps(raw);
  const result = await runClock(TICK, { ...deps, now: tickAt, timezone: 'Europe/Lisbon' });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls.saved.timezone, 'Europe/Lisbon');
});

test('Start without TZ and without a saved Clock uses UTC', async () => {
  const { calls, deps } = clockDeps(null);
  const result = await runClock(START, { ...deps, timezone: undefined });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls.saved.timezone, 'UTC');
});
