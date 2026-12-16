import { advanceClock, ClockError, readClockState } from '../src/core/clockEngine.js';

function isStartCommand(event) {
  return event?.trigger === 'action' && event.action === 'clock_control' && event.input?.command === 'start';
}

export async function runClock(event, {
  now,
  timezone,
  readState: loadClockState,
  readLegacyState,
  writeState: saveClockState,
  backupState,
  writeDiagnostics,
}) {
  try {
    let rawState;
    let expectedVersion = 2;
    try {
      rawState = await loadClockState();
      if (rawState === null && readLegacyState) {
        rawState = await readLegacyState();
        expectedVersion = 1;
      }
    } catch {
      throw new ClockError('read_failed', 'The Workshop could not read Clock State.');
    }

    let currentState;
    try {
      currentState = readClockState(rawState, timezone, expectedVersion);
    } catch (error) {
      // A damaged Clock State is preserved, and Start is the person's way out:
      // it keeps a copy of it and starts over from a stopped Clock.
      if (!(error instanceof ClockError) || error.code !== 'invalid_state' || !isStartCommand(event) || !backupState) throw error;
      try {
        await backupState(rawState);
      } catch {
        throw new ClockError('write_failed', 'The damaged Clock State could not be copied before starting over.');
      }
      currentState = readClockState(null, timezone);
    }
    const { state, summary } = advanceClock(currentState, event, now, timezone);
    try {
      await saveClockState(state);
    } catch {
      throw new ClockError('write_failed', 'The Workshop did not confirm saving Clock State.');
    }
    const cycleId = state.lastCompletedCycleStartedAt;
    if (event?.trigger !== 'schedule' || !cycleId || cycleId === currentState.lastCompletedCycleStartedAt) {
      return { ok: true, summary };
    }
    // The Clock only reports since when it has been running. Needs keeps its own
    // progress, so hours lost to failed runs can still be recovered there.
    return {
      ok: true,
      summary,
      // The Needs Tick places its times in the Clock's timezone, which a run
      // without TZ keeps from the saved Clock State.
      timeZone: state.timezone,
      tick: { cycleId, cycleEndsAt: cycleId, eligibleFromAt: state.runningSinceAt },
    };
  } catch (error) {
    const diagnostic = {
      recordedAt: now instanceof Date && Number.isFinite(now.getTime()) ? now.toISOString() : new Date().toISOString(),
      code: error instanceof ClockError ? error.code : 'run_failed',
      message: error instanceof ClockError ? error.message : 'The Clock Runtime encountered an unexpected error.',
    };
    try {
      await writeDiagnostics(diagnostic);
    } catch {
      // The run summary remains available when storage is unavailable.
    }
    return { ok: false, code: `CLOCK_${diagnostic.code.toUpperCase()}`, summary: `${diagnostic.message} [CLOCK_${diagnostic.code.toUpperCase()}]` };
  }
}
