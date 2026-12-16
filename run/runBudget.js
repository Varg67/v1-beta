// The time of one run, shared by every Workshop call it makes. The Workshop
// stops a run at its timeout (kin.json: 1m), counted from before this process
// starts. A run must still save what it changed and end with `kin end`, so a
// call starts only if that closing work still fits after it, and an Ask gets
// the time that is left, within its own limits.
//
// The closing work is estimated from the slowest Workshop call seen so far in
// this run: a slow CLI (4s a call) leaves less time for Asks than a fast one.
export const RUN_TIMEOUT_MS = 60_000;
// Process start, `node` loading and the Workshop's own bookkeeping.
export const RUN_SAFETY_MS = 3_000;
// The CLI's own timeout for files, kins and end calls (clockEntry.js).
export const CLI_TIMEOUT_MS = 5_000;
// A first guess for a Workshop call before any has been timed.
export const CLI_FIRST_GUESS_MS = 1_000;
// A write throttled with 429 is tried once more after its Retry-After.
export const THROTTLED_WRITE_WAIT_MS = 1_500;
export const ASK_MIN_MS = 8_000;
export const ASK_MAX_MS = 25_000;
export const TELL_MIN_MS = 2_000;
export const TELL_MAX_MS = 8_000;

export function createRunBudget({ startedAt, clock = () => performance.now(), runTimeoutMs = RUN_TIMEOUT_MS } = {}) {
  const startMs = startedAt ?? clock();
  let slowestCallMs = CLI_FIRST_GUESS_MS;

  const elapsedMs = () => clock() - startMs;
  // One timed Workshop call (not an Ask, whose time is the companion's).
  function observeCall(durationMs) {
    if (Number.isFinite(durationMs) && durationMs > 0) {
      slowestCallMs = Math.min(CLI_TIMEOUT_MS, Math.max(slowestCallMs, durationMs));
    }
  }
  // Saving the Needs State (a read and a write, maybe throttled once) and `kin end`.
  const closingMs = () => 3 * slowestCallMs + THROTTLED_WRITE_WAIT_MS + RUN_SAFETY_MS;
  // The time a call may take now and still leave `extraCalls` more Workshop calls and the closing work.
  const availableMs = (extraCalls = 0) => runTimeoutMs - elapsedMs() - closingMs() - extraCalls * slowestCallMs;
  // The longest a call may run now, or 0 when it should not start.
  function callTimeoutMs(minMs, maxMs, extraCalls = 0) {
    const available = Math.floor(Math.min(maxMs, availableMs(extraCalls)));
    return available >= minMs ? available : 0;
  }
  // Whether a write throttled with 429 can wait `waitMs`, write again and still end.
  const canRetryWrite = (waitMs) => runTimeoutMs - elapsedMs() - RUN_SAFETY_MS - 2 * slowestCallMs >= waitMs;

  return { elapsedMs, observeCall, closingMs, availableMs, callTimeoutMs, canRetryWrite, slowestCallMs: () => slowestCallMs };
}
