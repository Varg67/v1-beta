import {
  ASK_MAX_CHARS,
  COMMUNICATION_ERROR as ERROR,
  communicationError,
  exceedsCharacterLimit,
  isCliText,
  isKinId,
} from './communicationContract.js';

// The GUIDE warns that an answer can come back in the wrong form. A companion
// may wrap the requested JSON in a Markdown code block or a sentence, so the
// whole text is tried first, then the first code block, then the text between
// the first `{` and the last `}`, then each balanced `{...}` in order: the first
// that parses and is not the template repeated wins, so a second object or
// stray braces after it are ignored.
// Structural validation stays with the consumer. The scan is bounded: an
// answer is expected within ~1,900 characters.
const SCAN_MAX_CHARS = 16_000;
const SCAN_MAX_STARTS = 32;

function* balancedObjects(fullText) {
  const text = fullText.slice(0, SCAN_MAX_CHARS);
  let starts = 0;
  for (let start = text.indexOf('{'); start >= 0 && starts < SCAN_MAX_STARTS; start = text.indexOf('{', start + 1)) {
    starts += 1;
    let depth = 0;
    let inString = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (character === '\\') index += 1;
        else if (character === '"') inString = false;
      } else if (character === '"') {
        inString = true;
      } else if (character === '{') {
        depth += 1;
      } else if (character === '}') {
        depth -= 1;
        if (depth === 0) {
          yield text.slice(start, index + 1);
          break;
        }
      }
    }
  }
}

function parseJsonAnswer(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const fenced = /```(?:json)?[^\S\n]*\n?([\s\S]*?)```/iu.exec(text)?.[1];
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    const braced = firstBrace >= 0 && lastBrace > firstBrace
      ? text.slice(firstBrace, lastBrace + 1)
      : undefined;
    let echo;
    for (const candidate of [fenced, braced, ...balancedObjects(text)]) {
      if (!candidate?.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(candidate);
      } catch {
        // Try the next embedded form.
        continue;
      }
      if (!isTemplateEcho(parsed)) return parsed;
      echo ??= { parsed };
    }
    if (echo) return echo.parsed;
    throw error;
  }
}

// A companion may repeat the template before its answer: an object still
// holding a placeholder ("[yes|no|unknown]", "[HH:MM]") is passed over for a
// later one, and kept only when no other object parses.
const PLACEHOLDER = /\[[^\]]*(?:\||HH:MM)[^\]]*\]/u;

function isTemplateEcho(value) {
  if (typeof value === 'string') return PLACEHOLDER.test(value);
  if (Array.isArray(value)) return value.some(isTemplateEcho);
  if (value !== null && typeof value === 'object') return Object.values(value).some(isTemplateEcho);
  return false;
}

export async function sendAsk({ kinId, askQuestion, responseFormat = 'text', validateResponse }, { execute, grants, currentTime }) {
  if (!isKinId(kinId)) return communicationError('rejected', ERROR.KIN_NOT_FOUND);
  if (!isCliText(askQuestion) || !['text', 'json'].includes(responseFormat) ||
      (validateResponse !== undefined && typeof validateResponse !== 'function')) {
    return communicationError('rejected', ERROR.INVALID_INPUT);
  }
  if (exceedsCharacterLimit(askQuestion, ASK_MAX_CHARS)) {
    return communicationError('rejected', ERROR.LIMIT_EXCEEDED);
  }
  if (!grants.has('kin:read')) return communicationError('rejected', ERROR.PERMISSION_DENIED);

  const requestedAt = currentTime().toISOString();
  const result = await execute(['ask', askQuestion, '--kin', kinId]);
  if (result.status !== 'completed') return result;

  if (typeof result.stdout !== 'string') return communicationError('failed', ERROR.INVALID_RESPONSE);
  const text = result.stdout.trim();
  if (!text) return communicationError('failed', ERROR.EMPTY_RESPONSE);

  let askResponse;
  try {
    askResponse = responseFormat === 'json' ? parseJsonAnswer(text) : text;
    if (validateResponse && await validateResponse(askResponse) !== true) {
      return communicationError('failed', ERROR.INVALID_RESPONSE);
    }
  } catch {
    return communicationError('failed', ERROR.INVALID_RESPONSE);
  }

  return { status: 'completed', askResponse, requestedAt, respondedAt: currentTime().toISOString() };
}
