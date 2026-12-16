import { spawn } from 'node:child_process';
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import manifest from '../kin.json' with { type: 'json' };
import { runClock } from './clockRuntime.js';
import { createCommunicationRuntime } from './communication/communicationRuntime.js';
import { createWorkshopClient } from './communication/workshopClient.js';
import { NEEDS_STATE_PATH, runNeedsInterview, runNeedsTick, runSendNeedsTells, runSubstanceModule } from './needsRuntime.js';
import { NEEDS_SKIP_REASON } from '../src/core/needs/needsDefinitions.js';
import {
  ASK_MAX_MS, ASK_MIN_MS, CLI_TIMEOUT_MS, createRunBudget, TELL_MAX_MS, TELL_MIN_MS,
} from './runBudget.js';

const CLOCK_STATE_PATH = 'clock-state.json';
const LEGACY_CLOCK_STATE_PATH = 'clock.json';
const CLOCK_DIAGNOSTICS_PATH = 'clock-diagnostics.json';
// Where a damaged state is kept when the person starts over from the Screen.
const CLOCK_STATE_BACKUP_PATH = 'clock-state.corrupt.json';
const NEEDS_STATE_BACKUP_PATH = 'needs-state.corrupt.json';
const MAX_CLI_OUTPUT = 64 * 1024;
const MAX_NEEDS_STATE_BYTES = 1024 * 1024;
// Each Workshop call starts only if the run can still save and end after it
// (runBudget.js). An Ask gets the time that is left, from 8s up to 25s. In the
// hourly tick, Asks also leave room for a few Tells and a second save, so the
// warnings of a slow companion still go out in the same run.
const TICK_ASK_RESERVED_CALLS = 3;
// An Interview Ask leaves room for the progress save that follows it before the run stops.
const INTERVIEW_ASK_RESERVED_CALLS = 2;
const MAX_END_SUMMARY_CHARS = 4000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function createCliError(message, { code = null, signal = null, stderr = '' } = {}) {
  const error = new Error(message);
  error.code = code;
  error.signal = signal;
  error.stderr = stderr;
  return error;
}

function parseRetryAfterMs(stderr) {
  const match = typeof stderr === 'string' ? /\bRetry-After:\s*(\d+(?:\.\d+)?)\b/i.exec(stderr) : null;
  if (!match) return 1100;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds)) return 1100;
  return Math.min(5000, Math.max(1100, Math.ceil(seconds * 1000) + 100));
}

function readBoundedStdin(stream, limit = MAX_CLI_OUTPUT) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    function finish(value) {
      if (settled) return;
      settled = true;
      stream.off?.('data', onData);
      stream.off?.('end', onEnd);
      stream.off?.('error', onError);
      stream.off?.('close', onClose);
      resolve(value);
    }
    function onData(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buffer.length;
      if (totalBytes > limit) {
        chunks.length = 0;
        finish(null);
        stream.once?.('error', () => {});
        if (typeof stream.destroy === 'function') stream.destroy();
        else stream.resume?.();
        return;
      }
      chunks.push(buffer);
    }
    function onEnd() {
      finish(Buffer.concat(chunks, totalBytes).toString('utf8'));
    }
    function onError() {
      finish(null);
    }
    function onClose() {
      finish(null);
    }
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.once('close', onClose);
  });
}

function sanitizeEndSummary(summary, ok) {
  let text = typeof summary === 'string' ? summary : String(summary ?? '');
  text = text.replaceAll('\0', '').trim();
  if (!text) return ok ? 'Run completed.' : 'The run failed.';
  if (text.startsWith('-')) text = `Summary: ${text}`;
  if (text.length > MAX_END_SUMMARY_CHARS) {
    text = text.slice(0, MAX_END_SUMMARY_CHARS);
    if (typeof text.isWellFormed === 'function' && !text.isWellFormed()) text = text.slice(0, -1);
    text = text.trimEnd();
  }
  return text || (ok ? 'Run completed.' : 'The run failed.');
}

async function readOutput(path, limit = MAX_CLI_OUTPUT) {
  if ((await stat(path)).size > limit) {
    throw new Error('The CLI output exceeds the Clock Runtime limit.');
  }
  return readFile(path, 'utf8');
}

async function kin(args, body, maxOutputBytes) {
  const directory = await mkdtemp('/tmp/kistates-clock-');
  const stdoutPath = join(directory, 'stdout');
  const stderrPath = join(directory, 'stderr');
  let stdin;
  let stdout;
  let stderr;
  try {
    // The CLI may exit immediately after writing. Files keep the bytes
    // available even in environments where a pipe drops that output.
    stdout = await open(stdoutPath, 'wx', 0o600);
    stderr = await open(stderrPath, 'wx', 0o600);
    if (body !== undefined) {
      const stdinPath = join(directory, 'stdin');
      await writeFile(stdinPath, body, { flag: 'wx', mode: 0o600 });
      stdin = await open(stdinPath, 'r');
    }
    const startedAt = performance.now();
    const command = spawn('kin', args, { timeout: CLI_TIMEOUT_MS, stdio: [stdin?.fd ?? 'ignore', stdout.fd, stderr.fd] });
    const { code, signal } = await new Promise((resolve, reject) => {
      command.once('error', reject);
      command.once('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
    });
    budget.observeCall(performance.now() - startedAt);
    if (code !== 0) {
      const stderrText = await readOutput(stderrPath).catch(() => '');
      const detail = signal ? `terminated by signal ${signal}` : `exited with code ${code}`;
      throw createCliError(`The Workshop CLI command ${detail}.`, { code, signal, stderr: stderrText });
    }
    return await readOutput(stdoutPath, maxOutputBytes);
  } finally {
    try {
      await Promise.all([stdin?.close(), stdout?.close(), stderr?.close()]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

async function readOptionalFile(path, maxOutputBytes) {
  try {
    return await kin(['files', 'get', path], undefined, maxOutputBytes);
  } catch (error) {
    if (error.code === 1 && /^kin: 404(?:\s|$)/.test(error.stderr ?? '')) return null;
    throw error;
  }
}

async function persist(path, value, maxBytes = Infinity) {
  await persistText(path, JSON.stringify(value), maxBytes);
}

async function persistText(path, body, maxBytes = Infinity) {
  const args = ['files', 'put', path];
  if (Buffer.byteLength(body) > maxBytes) throw new Error('The state exceeds the local storage limit.');
  try {
    await kin(args, body);
  } catch (error) {
    if (error.code !== 75 || !/^kin: 429(?:\s|$)/.test(error.stderr ?? '')) throw error;
    // The documented throttling protects writes roughly a second apart, optionally carrying Retry-After.
    // The write is tried again only if the run can still end after it.
    const waitMs = parseRetryAfterMs(error.stderr);
    if (!budget.canRetryWrite(waitMs)) throw error;
    await delay(waitMs);
    await kin(args, body);
  }
}

async function listKins() {
  const response = JSON.parse(await kin(['kins', '--json']));
  const kins = Array.isArray(response) ? response : (isPlainObject(response) ? response.kins : null);
  if (!Array.isArray(kins) || kins.some((item) =>
    !isPlainObject(item) || typeof item.id !== 'string' || item.id.length === 0 ||
    !item.id.isWellFormed() || item.id.startsWith('-') || /[\s\p{Cc}]/u.test(item.id))) {
    throw new Error('The Workshop returned an invalid companion list.');
  }
  return kins.map(({ id }) => id);
}

const budget = createRunBudget();
const now = new Date();
const timezone = process.env.TZ;
let event;
try {
  const rawEvent = await readBoundedStdin(process.stdin);
  event = rawEvent === null ? null : JSON.parse(rawEvent);
} catch {
  event = null;
}
function createNeedsDependencies({ askReservedCalls = 0 } = {}) {
  const askTimeoutMs = () => budget.callTimeoutMs(ASK_MIN_MS, ASK_MAX_MS, askReservedCalls);
  // A Tell starts only if it has time to finish at the pace of this run's slowest call.
  const tellTimeoutMs = () => budget.callTimeoutMs(Math.max(TELL_MIN_MS, Math.ceil(budget.slowestCallMs() * 1.5)), TELL_MAX_MS);
  const askCommunication = createCommunicationRuntime({
    workshopClient: createWorkshopClient({ timeoutMs: () => Math.max(1, askTimeoutMs()) }), grants: manifest.grants,
  });
  // Tells and retracts keep a short cap, so a stuck Tell cannot eat the time
  // the run needs to save and end. Their time counts as a Workshop call.
  const tellClient = createWorkshopClient({ timeoutMs: () => Math.max(1, tellTimeoutMs()) });
  const tellCommunication = createCommunicationRuntime({
    workshopClient: {
      async execute(args) {
        const startedAt = performance.now();
        const result = await tellClient.execute(args);
        budget.observeCall(performance.now() - startedAt);
        return result;
      },
    },
    grants: manifest.grants,
  });
  // A call starts only when the run has time for it and still for saving and ending.
  function limit(method, timeoutMs) {
    return (...args) => timeoutMs() > 0
      ? method(...args)
      : Promise.resolve({ status: 'skipped', error: { code: NEEDS_SKIP_REASON.RUN_BUDGET_EXHAUSTED } });
  }
  return {
    now,
    listKins,
    readState: () => readOptionalFile(NEEDS_STATE_PATH, MAX_NEEDS_STATE_BYTES),
    writeState: (state) => persist(NEEDS_STATE_PATH, state, MAX_NEEDS_STATE_BYTES),
    backupState: (text) => persistText(NEEDS_STATE_BACKUP_PATH, text, MAX_NEEDS_STATE_BYTES),
    communication: {
      sendAsk: limit(askCommunication.sendAsk, askTimeoutMs),
      sendTell: limit(tellCommunication.sendTell, tellTimeoutMs),
      retractTell: limit(tellCommunication.retractTell, tellTimeoutMs),
    },
  };
}

// Actions of the Needs System: none of them is the Clock's.
const NEEDS_ACTIONS = Object.freeze(['start_needs_interview', 'set_substance_module', 'send_needs_tells']);


// The Workshop does not always set TZ: the Clock's saved timezone stands in.
async function readSavedClockTimezone() {
  try {
    const saved = JSON.parse(await readOptionalFile(CLOCK_STATE_PATH));
    return typeof saved?.timezone === 'string' ? saved.timezone : undefined;
  } catch {
    return undefined;
  }
}

async function runApp() {
  if (!isPlainObject(event)) {
    return { ok: false, status: 'failed', code: 'APP_INVALID_EVENT', summary: 'The Workshop event is missing or invalid. [APP_INVALID_EVENT]' };
  }
  if (event.trigger === 'action' && event.action === 'start_needs_interview') {
    const input = event.input;
    // The GUIDE's wording leaves open whether the platform's `kin` arrives inside `input`.
    // Accept it there as context only; the companion selected on the Screen stays authoritative.
    const isInterviewInput = isPlainObject(input) && Object.hasOwn(input, 'kinId') &&
      Object.keys(input).every((key) => key === 'kinId' || key === 'kin');
    const kinId = isInterviewInput ? input.kinId : null;
    return runNeedsInterview({
      kinId, currentTime: () => new Date(),
      ...createNeedsDependencies({ askReservedCalls: INTERVIEW_ASK_RESERVED_CALLS }),
    });
  }
  if (event.trigger === 'action' && event.action === 'set_substance_module') {
    const input = event.input;
    // As with the Interview, a `kin` inside `input` is context only.
    if (!isPlainObject(input) || !Object.keys(input).every((key) => key === 'kinId' || key === 'enabled' || key === 'kin')) {
      return { ok: false, status: 'failed', code: 'NEEDS_INVALID_INPUT', summary: 'Substance module: the action input is invalid. [NEEDS_INVALID_INPUT]' };
    }
    return runSubstanceModule({
      kinId: input.kinId, enabled: input.enabled,
      currentTime: () => new Date(), timeZone: timezone || await readSavedClockTimezone(),
      ...createNeedsDependencies(),
    });
  }

  if (event.trigger === 'action' && event.action === 'send_needs_tells') {
    const input = event.input;
    // As with the Interview, a `kin` inside `input` is context only.
    if (!isPlainObject(input) || !Object.keys(input).every((key) => key === 'kinId' || key === 'kin')) {
      return { ok: false, status: 'failed', code: 'NEEDS_INVALID_INPUT', summary: 'Send now: the action input is invalid. [NEEDS_INVALID_INPUT]' };
    }
    return runSendNeedsTells({
      kinId: input.kinId, timeZone: timezone || await readSavedClockTimezone(), ...createNeedsDependencies(),
    });
  }

  // Only the Clock's own action reaches the Clock: another one is not its error.
  if (event.trigger === 'action' && event.action !== 'clock_control') {
    return { ok: false, status: 'failed', code: 'APP_UNKNOWN_ACTION', summary: 'Unknown action. [APP_UNKNOWN_ACTION]' };
  }
  const result = await runClock(event, {
    now,
    timezone,
    readState: () => readOptionalFile(CLOCK_STATE_PATH),
    readLegacyState: () => readOptionalFile(LEGACY_CLOCK_STATE_PATH),
    writeState: (state) => persist(CLOCK_STATE_PATH, state),
    backupState: (text) => persistText(CLOCK_STATE_BACKUP_PATH, text),
    writeDiagnostics: (diagnostic) => persist(CLOCK_DIAGNOSTICS_PATH, diagnostic),
  });
  if (!result.tick) return result;

  let needsResult;
  try {
    // The Needs Asks state times in the run's time zone, the one the Clock uses.
    needsResult = await runNeedsTick({
      tick: result.tick, timeZone: result.timeZone,
      ...createNeedsDependencies({ askReservedCalls: TICK_ASK_RESERVED_CALLS }),
    });
  } catch {
    needsResult = { ok: false, summary: 'Hourly update: an unexpected error stopped the run. [NEEDS_UNEXPECTED_ERROR]' };
  }
  // The Clock tick is already saved; a failed Needs tick still marks the run as failed.
  return {
    ...result,
    ok: result.ok && needsResult.ok !== false,
    summary: [result.summary, needsResult.summary].filter(Boolean).join(' '),
  };
}

let result;
try {
  result = await runApp();
} catch {
  result = { ok: false, summary: 'The app encountered an unexpected error. [APP_UNEXPECTED_ERROR]' };
}
const endSummary = sanitizeEndSummary(result?.summary, Boolean(result?.ok));
try {
  const args = result?.ok ? ['end', endSummary] : ['end', '--failed', endSummary];
  await kin(args);
} catch {
  const message = 'The Workshop did not confirm finalizing the run.';
  // The Needs actions are not the Clock's: their failure to finalize is not a Clock diagnostic.
  if (result?.ok && !NEEDS_ACTIONS.includes(event?.action)) {
    try {
      await persist(CLOCK_DIAGNOSTICS_PATH, { recordedAt: now.toISOString(), code: 'end_failed', message });
    } catch {
      // A diagnostic write may also be unavailable after a failed finalization.
    }
  }
  console.error(message);
  process.exitCode = 1;
}
