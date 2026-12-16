export const EXECUTION_STATE = Object.freeze({
  RUNNING: 'running',
  PAUSED: 'paused',
  STOPPED: 'stopped',
});

const MINUTE_MS = 60_000;
export const CYCLE_INTERVAL_MINUTES = 60;
export const CYCLE_INTERVAL_MS = CYCLE_INTERVAL_MINUTES * MINUTE_MS;
export const FALLBACK_TIMEZONE = 'UTC';
// The hourly Schedule trigger this engine accepts. It must match the cron of
// the schedule trigger in kin.json (checked by test/config.test.mjs): the
// engine counts cycles of CYCLE_INTERVAL_MINUTES, so the cron stays hourly.
export const CLOCK_SCHEDULE_CRON = '0 * * * *';

const VALID_EXECUTION_STATES = new Set(Object.values(EXECUTION_STATE));
const CONTROL_TRANSITIONS = {
  start: [EXECUTION_STATE.STOPPED, EXECUTION_STATE.RUNNING],
  resume: [EXECUTION_STATE.PAUSED, EXECUTION_STATE.RUNNING],
  pause: [EXECUTION_STATE.RUNNING, EXECUTION_STATE.PAUSED],
  stop: [null, EXECUTION_STATE.STOPPED],
};

export class ClockError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function tryCreateMinuteFormatter(timezone) {
  if (typeof timezone !== 'string' || !timezone) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: timezone, minute: 'numeric' });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

function isValidTimezone(timezone) {
  return tryCreateMinuteFormatter(timezone) !== null;
}

function createMinuteFormatter(timezone) {
  if (typeof timezone !== 'string' || !timezone) {
    throw new ClockError('time_zone', 'The run timezone is unavailable.');
  }
  const formatter = tryCreateMinuteFormatter(timezone);
  if (!formatter) {
    throw new ClockError('time_zone', 'The run timezone is invalid.');
  }
  return formatter;
}

function isCycleBoundary(timestampMs, formatter) {
  return Number(formatter.format(timestampMs)) === 0;
}

function findCycleBoundary(timestampMs, formatter, direction) {
  let candidateMs = Math.floor(timestampMs / MINUTE_MS) * MINUTE_MS;
  if (direction > 0) candidateMs += MINUTE_MS;
  while (!isCycleBoundary(candidateMs, formatter)) candidateMs += direction * MINUTE_MS;
  return candidateMs;
}

function getCurrentCycle(currentTimeMs, formatter) {
  return findCycleBoundary(currentTimeMs, formatter, -1);
}

function getNextTickAt(currentTimeMs, formatter) {
  return toIsoTimestamp(findCycleBoundary(currentTimeMs, formatter, 1));
}

function detectMissedCycles(firstCycleStartedAtMs, cutoffMs, formatter) {
  let missedTickCount = 0;
  for (let candidateMs = firstCycleStartedAtMs; candidateMs < cutoffMs; missedTickCount += 1) {
    const nextCandidateMs = candidateMs + CYCLE_INTERVAL_MS;
    // Whole-hour offset changes keep the UTC minute aligned. A fractional
    // change needs the next actual top of a local hour.
    candidateMs = isCycleBoundary(nextCandidateMs, formatter)
      ? nextCandidateMs
      : findCycleBoundary(candidateMs, formatter, 1);
  }
  return missedTickCount;
}

function parseIsoTimestamp(value) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && toIsoTimestamp(parsed) === value ? parsed : NaN;
}

function isOptionalTimestamp(value) {
  return value === null || Number.isFinite(parseIsoTimestamp(value));
}

function toIsoTimestamp(timestampMs) {
  return new Date(timestampMs).toISOString();
}

function migrateLegacyState(state) {
  return {
    version: 2,
    executionState: state.status,
    timezone: state.timeZone,
    lastRunAt: state.lastSuccessfulRunAt,
    lastCompletedCycleStartedAt: state.lastCycleAt,
    runningSinceAt: state.runningSinceAt,
    nextTickAt: state.nextCycleAt,
    missedTickCount: state.missedCycles,
    lastTickDelayMs: state.lastDelayMs,
  };
}

export function readClockState(rawState, timezone, expectedVersion = 2) {
  if (rawState === null) {
    return {
      version: 2,
      executionState: EXECUTION_STATE.STOPPED,
      timezone,
      lastRunAt: null,
      lastCompletedCycleStartedAt: null,
      runningSinceAt: null,
      nextTickAt: null,
      missedTickCount: 0,
      lastTickDelayMs: null,
    };
  }

  let state;
  try {
    state = JSON.parse(rawState);
  } catch {
    throw new ClockError('invalid_state', 'Clock State is corrupted and was preserved.');
  }
  const invalidState = 'Clock State is invalid and was preserved.';
  if (!state || typeof state !== 'object' || Array.isArray(state) || state.version !== expectedVersion) {
    throw new ClockError('invalid_state', invalidState);
  }
  if (expectedVersion === 1) state = migrateLegacyState(state);

  const lastRunAtMs = parseIsoTimestamp(state.lastRunAt);
  const lastCompletedCycleStartedAtMs = parseIsoTimestamp(state.lastCompletedCycleStartedAt);
  const runningSinceAtMs = parseIsoTimestamp(state.runningSinceAt);
  const nextTickAtMs = parseIsoTimestamp(state.nextTickAt);
  const isRunning = state.executionState === EXECUTION_STATE.RUNNING;
  if (
    !VALID_EXECUTION_STATES.has(state.executionState) ||
    !isValidTimezone(state.timezone) ||
    !Number.isFinite(lastRunAtMs) ||
    !isOptionalTimestamp(state.lastCompletedCycleStartedAt) ||
    !isOptionalTimestamp(state.runningSinceAt) ||
    !isOptionalTimestamp(state.nextTickAt) ||
    isRunning !== (state.runningSinceAt !== null) ||
    isRunning !== (state.nextTickAt !== null) ||
    (state.runningSinceAt !== null && !(runningSinceAtMs <= lastRunAtMs && runningSinceAtMs < nextTickAtMs)) ||
    (state.lastCompletedCycleStartedAt !== null && !(lastCompletedCycleStartedAtMs <= lastRunAtMs)) ||
    (state.lastCompletedCycleStartedAt !== null && state.nextTickAt !== null &&
      !(lastCompletedCycleStartedAtMs < nextTickAtMs)) ||
    !Number.isSafeInteger(state.missedTickCount) || state.missedTickCount < 0 ||
    (state.lastCompletedCycleStartedAt === null ? state.lastTickDelayMs !== null :
      (!Number.isSafeInteger(state.lastTickDelayMs) || state.lastTickDelayMs < 0))
  ) {
    throw new ClockError('invalid_state', invalidState);
  }
  return state;
}

function applyClockControl(state, command, currentTimeMs, formatter, sameTimezone) {
  if (typeof command !== 'string' || !Object.hasOwn(CONTROL_TRANSITIONS, command)) {
    throw new ClockError('invalid_event', 'Unknown Clock Control command.');
  }
  const [source, target] = CONTROL_TRANSITIONS[command];
  if (state.executionState === target) return 'Clock Control command already applied.';
  if (source !== null && state.executionState !== source) {
    throw new ClockError('invalid_control', 'The command does not apply to the current execution state.');
  }
  if (state.executionState === EXECUTION_STATE.RUNNING && sameTimezone) {
    state.missedTickCount += detectMissedCycles(parseIsoTimestamp(state.nextTickAt), currentTimeMs, formatter);
  }
  state.executionState = target;
  state.runningSinceAt = target === EXECUTION_STATE.RUNNING ? toIsoTimestamp(currentTimeMs) : null;
  state.nextTickAt = target === EXECUTION_STATE.RUNNING ? getNextTickAt(currentTimeMs, formatter) : null;
  return 'Clock Control command applied.';
}

function processTick(state, currentTimeMs, formatter, sameTimezone) {
  if (state.executionState !== EXECUTION_STATE.RUNNING) return 'No tick due while the Clock is paused or stopped.';

  const cycleStartedAtMs = getCurrentCycle(currentTimeMs, formatter);
  const expectedTickAtMs = parseIsoTimestamp(state.nextTickAt);
  if (
    cycleStartedAtMs <= parseIsoTimestamp(state.lastCompletedCycleStartedAt) ||
    cycleStartedAtMs <= parseIsoTimestamp(state.runningSinceAt) ||
    (sameTimezone && cycleStartedAtMs < expectedTickAtMs)
  ) {
    return 'The cycle has already been processed or is not eligible for a tick.';
  }

  if (sameTimezone) state.missedTickCount += detectMissedCycles(expectedTickAtMs, cycleStartedAtMs, formatter);
  state.lastCompletedCycleStartedAt = toIsoTimestamp(cycleStartedAtMs);
  state.nextTickAt = getNextTickAt(cycleStartedAtMs, formatter);
  state.lastTickDelayMs = currentTimeMs - cycleStartedAtMs;
  return 'Tick completed.';
}

// The GUIDE ties the user's TZ to scheduled runs. Actions keep the saved
// timezone, so only a Schedule run can change it. The Workshop does not always
// set TZ: a run without it keeps the saved timezone rather than move the Clock.
// A first run without TZ falls back to UTC; the first run with TZ realigns it.
export function resolveRunTimezone(state, event, timezone) {
  if (event?.trigger === 'action' && state.lastRunAt !== null) return state.timezone;
  if (timezone) return timezone;
  return state.lastRunAt !== null ? state.timezone : FALLBACK_TIMEZONE;
}

export function advanceClock(state, event, currentTime, timezone) {
  const currentTimeMs = currentTime instanceof Date ? currentTime.getTime() : NaN;
  if (!Number.isFinite(currentTimeMs) || currentTimeMs < parseIsoTimestamp(state.lastRunAt)) {
    throw new ClockError('invalid_time', 'The run time is invalid or precedes the last recorded run.');
  }

  const formatter = createMinuteFormatter(resolveRunTimezone(state, event, timezone));
  const canonicalTimezone = formatter.resolvedOptions().timeZone;
  const previousTimezone = state.lastRunAt !== null
    ? createMinuteFormatter(state.timezone).resolvedOptions().timeZone
    : state.timezone;
  const sameTimezone = previousTimezone === canonicalTimezone;
  const nextState = {
    version: 2,
    executionState: state.executionState,
    timezone: canonicalTimezone,
    lastRunAt: state.lastRunAt,
    lastCompletedCycleStartedAt: state.lastCompletedCycleStartedAt,
    runningSinceAt: state.runningSinceAt,
    nextTickAt: state.nextTickAt,
    missedTickCount: state.missedTickCount,
    lastTickDelayMs: state.lastTickDelayMs,
  };
  let summary;
  if (event?.trigger === 'schedule' && event.cron === CLOCK_SCHEDULE_CRON) {
    summary = processTick(nextState, currentTimeMs, formatter, sameTimezone);
  } else if (event?.trigger === 'action' && event.action === 'clock_control') {
    summary = applyClockControl(nextState, event.input?.command, currentTimeMs, formatter, sameTimezone);
  } else {
    throw new ClockError('invalid_event', 'The Workshop event is incompatible with the Clock System.');
  }

  // A Schedule run that leaves Running unchanged without completing a Tick can still carry a new user timezone.
  if (!sameTimezone && nextState.executionState === EXECUTION_STATE.RUNNING &&
      nextState.lastCompletedCycleStartedAt === state.lastCompletedCycleStartedAt) {
    nextState.nextTickAt = getNextTickAt(currentTimeMs, formatter);
  }

  nextState.lastRunAt = toIsoTimestamp(currentTimeMs);
  return { state: nextState, summary };
}
