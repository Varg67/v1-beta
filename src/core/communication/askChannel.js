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
// the first `{` and the last `}`. Structural validation stays with the consumer.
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
    for (const candidate of [fenced, braced]) {
      if (!candidate?.trim()) continue;
      try {
        return JSON.parse(candidate);
      } catch {
        // Try the next embedded form.
      }
    }
    throw error;
  }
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
