import {
  COMMUNICATION_ERROR as ERROR,
  TELL_DEFAULT_TTL_HOURS,
  TELL_KEY_MAX_CHARS,
  TELL_MAX_CHARS,
  TELL_MAX_TTL_HOURS,
  communicationError,
  exceedsCharacterLimit,
  isCliText,
  isKinId,
} from './communicationContract.js';

const HOUR_MS = 60 * 60 * 1000;

function hasValidTellKeyFormat(tellKey) {
  return typeof tellKey === 'string' && tellKey.length > 0 && !tellKey.startsWith('-') &&
    /^[A-Za-z0-9._-]+$/u.test(tellKey);
}

function formatTtlHours(ttlHours) {
  const raw = String(ttlHours);
  const match = /^(-?)(\d+)(?:\.(\d+))?e-(\d+)$/iu.exec(raw);
  if (!match) return raw;
  const [, sign, whole, fraction = '', exponentText] = match;
  const exponent = Number(exponentText);
  if (exponent > 20 || whole.length > exponent) return raw;
  return `${sign}0.${'0'.repeat(exponent - whole.length)}${whole}${fraction}`;
}

function validateTell({ kinId, tellKey, tellText, ttlHours }, retract) {
  if (!isKinId(kinId)) return ERROR.KIN_NOT_FOUND;
  if (retract || tellKey !== undefined) {
    if (!hasValidTellKeyFormat(tellKey)) return ERROR.INVALID_INPUT;
    if (tellKey.length > TELL_KEY_MAX_CHARS) return ERROR.LIMIT_EXCEEDED;
  }
  if (retract) return undefined;
  if (!isCliText(tellText) || !Number.isFinite(ttlHours) || ttlHours < 0 ||
      (ttlHours === 0 && tellKey === undefined)) return ERROR.INVALID_INPUT;
  if (exceedsCharacterLimit(tellText, TELL_MAX_CHARS) || ttlHours > TELL_MAX_TTL_HOURS) {
    return ERROR.LIMIT_EXCEEDED;
  }
  return undefined;
}

export function createTellChannel({ execute, currentTime }) {
  const activeTells = new Map();
  const pendingTells = new Map();

  async function deliver({ kinId, tellKey, tellText, ttlHours }, retract, cacheKey) {
    const currentTimeMs = currentTime().getTime();
    for (const [key, tell] of activeTells) {
      if (tell.expiresAtMs <= currentTimeMs) activeTells.delete(key);
    }
    const prior = activeTells.get(cacheKey);
    if (!retract && prior?.tellText === tellText && prior.ttlHours === ttlHours) {
      return { status: 'skipped', sentAt: prior.sentAt, expiresAt: prior.expiresAt };
    }

    const args = retract
      ? ['tell', '--key', tellKey, '--ttl', '0', '--kin', kinId]
      : ['tell', tellText, '--kin', kinId, ...(tellKey === undefined ? [] : ['--key', tellKey]),
        '--ttl', formatTtlHours(ttlHours)];
    const result = await execute(args);
    if (result.status !== 'completed') {
      if (result.status === 'unknown') activeTells.delete(cacheKey);
      return result;
    }

    const sentTime = currentTime();
    const sentAt = sentTime.toISOString();
    // The platform may accept before the CLI returns its confirmation.
    const expiresAtMs = currentTimeMs + ttlHours * HOUR_MS;
    const expiresAt = retract ? null : new Date(expiresAtMs).toISOString();
    activeTells.delete(cacheKey);
    if (!retract && cacheKey !== undefined && expiresAtMs > sentTime.getTime()) {
      activeTells.set(cacheKey, { tellText, ttlHours, sentAt, expiresAt, expiresAtMs });
    }
    return { status: 'completed', sentAt, expiresAt };
  }

  async function submitTell(request, retract) {
    const ttlHours = retract ? 0 : (request.ttlHours === undefined ? TELL_DEFAULT_TTL_HOURS : request.ttlHours);
    const normalized = { ...request, ttlHours };
    const issue = validateTell(normalized, retract);
    if (issue) return communicationError('rejected', issue);

    const { kinId, tellKey } = normalized;
    if (tellKey === undefined) return deliver(normalized, false);
    const cacheKey = JSON.stringify([kinId, tellKey]);
    const earlier = pendingTells.get(cacheKey);
    const operation = (async () => {
      if (earlier) await earlier.catch(() => {});
      return deliver(normalized, retract || ttlHours === 0, cacheKey);
    })();
    pendingTells.set(cacheKey, operation);
    try {
      return await operation;
    } finally {
      if (pendingTells.get(cacheKey) === operation) pendingTells.delete(cacheKey);
    }
  }

  return {
    sendTell: (request) => submitTell(request, false),
    retractTell: (request) => submitTell(request, true),
  };
}
