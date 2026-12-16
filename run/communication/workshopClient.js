import { spawn } from 'node:child_process';
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { COMMUNICATION_ERROR as ERROR } from '../../src/core/communication/communicationContract.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const STATUS_HEADER_BYTES = 512;
const CHANNEL_COMMANDS = new Set(['tell', 'ask']);

function failure(status, code) {
  return { ok: false, status, error: { code } };
}

function classifyExit(code, header) {
  if (code === null) return failure('unknown', ERROR.UNKNOWN_OUTCOME);
  const httpStatus = Number(/^kin: ([1-5]\d{2})(?:\s|$)/mu.exec(header)?.[1]);
  if (httpStatus === 401 || httpStatus === 403) return failure('rejected', ERROR.PERMISSION_DENIED);
  if (httpStatus === 429) return failure('rejected', ERROR.RATE_LIMITED);
  if (httpStatus === 503) return failure('unknown', ERROR.PLATFORM_UNAVAILABLE);
  if (code === 75 || httpStatus >= 500) return failure('unknown', ERROR.UNKNOWN_OUTCOME);
  return failure('failed', ERROR.COMMUNICATION_FAILED);
}

async function classifyClientFailure(code, stderrFile) {
  const header = Buffer.alloc(STATUS_HEADER_BYTES);
  const { bytesRead } = await stderrFile.read(header, 0, header.length, 0);
  return classifyExit(code, header.toString('utf8', 0, bytesRead));
}

export function createWorkshopClient({
  command = 'kin',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
} = {}) {
  if (typeof command !== 'string' || command.length === 0 || command.includes('\0')) {
    throw new TypeError('Workshop Client command must be a non-empty string without null bytes.');
  }
  // A function gives each call the time the run has left when it starts.
  const isTimeout = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 2 ** 31 - 1;
  if (!(typeof timeoutMs === 'function' || isTimeout(timeoutMs)) ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) {
    throw new TypeError('Workshop Client limits must be positive integers within the supported range.');
  }

  async function execute(args) {
    if (!Array.isArray(args) || !CHANNEL_COMMANDS.has(args[0]) ||
        args.some((argument) => typeof argument !== 'string' || argument.includes('\0'))) {
      return failure('rejected', ERROR.INVALID_INPUT);
    }

    const callTimeoutMs = typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs;
    if (!isTimeout(callTimeoutMs)) return failure('rejected', ERROR.INVALID_INPUT);
    let directory;
    let stdoutFile;
    let stderrFile;
    let started = false;
    let timer;
    try {
      directory = await mkdtemp('/tmp/kistates-communication-');
      const stdoutPath = join(directory, 'stdout');
      // Regular files capture the CLI's synchronous diagnostics even when it exits immediately.
      stdoutFile = await open(stdoutPath, 'wx', 0o600);
      stderrFile = await open(join(directory, 'stderr'), 'wx+', 0o600);
      const child = spawn(command, args, { shell: false, stdio: ['ignore', stdoutFile.fd, stderrFile.fd] });
      let timedOut = false;
      const code = await new Promise((resolve, reject) => {
        child.once('spawn', () => { started = true; });
        child.once('error', reject);
        child.once('close', resolve);
        timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, callTimeoutMs);
      });
      clearTimeout(timer);
      if (timedOut) return failure('unknown', ERROR.TIMEOUT);
      if (code !== 0) return await classifyClientFailure(code, stderrFile);
      if ((await stat(stdoutPath)).size > maxOutputBytes) {
        return failure('unknown', ERROR.LIMIT_EXCEEDED);
      }
      return { ok: true, stdout: await readFile(stdoutPath, 'utf8') };
    } catch {
      return started
        ? failure('unknown', ERROR.UNKNOWN_OUTCOME)
        : failure('failed', ERROR.COMMUNICATION_FAILED);
    } finally {
      clearTimeout(timer);
      await Promise.allSettled([stdoutFile?.close(), stderrFile?.close()]);
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { execute };
}
