export const COMMUNICATION_CHANNEL = Object.freeze({
  TELL: 'tell',
  ASK: 'ask',
  ACTION: 'action',
  CHAT: 'chat',
});

export const COMMUNICATION_CONTEXT = Object.freeze({
  INTERACTIVE: 'interactive',
  AUTONOMOUS: 'autonomous',
});

export const TELL_MAX_CHARS = 1000;
export const TELL_KEY_MAX_CHARS = 40;
export const TELL_DEFAULT_TTL_HOURS = 24;
export const TELL_MAX_TTL_HOURS = 168;
export const ASK_MAX_CHARS = 8000;
export const ASK_EXPECTED_RESPONSE_MAX_CHARS = 1900;
export const ACTION_INPUT_MAX_CHARS = 16000;
export const ACTION_RESULT_MAX_CHARS = 4000;

export const COMMUNICATION_ERROR = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  EMPTY_RESPONSE: 'EMPTY_RESPONSE',
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  KIN_NOT_FOUND: 'KIN_NOT_FOUND',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  UNKNOWN_ACTION: 'UNKNOWN_ACTION',
  TIMEOUT: 'TIMEOUT',
  RATE_LIMITED: 'RATE_LIMITED',
  PLATFORM_UNAVAILABLE: 'PLATFORM_UNAVAILABLE',
  COMMUNICATION_FAILED: 'COMMUNICATION_FAILED',
  UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
});

export function communicationError(status, code) {
  return { status, error: { code } };
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export function exceedsCharacterLimit(text, limit) {
  let count = 0;
  for (const character of text) {
    count += 1;
    if (count > limit) return true;
  }
  return false;
}

export function isKinId(value) {
  return typeof value === 'string' && value.isWellFormed() && value.length > 0 && !value.startsWith('-') &&
    !/[\s\p{Cc}]/u.test(value);
}

export function isCliText(value) {
  return typeof value === 'string' && value.isWellFormed() && value.trim().length > 0 &&
    !value.includes('\0') && !value.startsWith('-');
}
