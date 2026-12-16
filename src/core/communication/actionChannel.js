import {
  ACTION_INPUT_MAX_CHARS,
  ACTION_RESULT_MAX_CHARS,
  COMMUNICATION_ERROR as ERROR,
  communicationError,
  exceedsCharacterLimit,
  isCliText,
  isKinId,
  isRecord,
} from './communicationContract.js';

function validateActionInput(actionInput) {
  if (!isRecord(actionInput)) return ERROR.INVALID_INPUT;
  try {
    if (exceedsCharacterLimit(JSON.stringify(actionInput), ACTION_INPUT_MAX_CHARS)) return ERROR.LIMIT_EXCEEDED;
  } catch {
    return ERROR.INVALID_INPUT;
  }
  return undefined;
}

export function formatActionResult(result) {
  if (!isRecord(result) || typeof result.ok !== 'boolean' || !isCliText(result.summary)) {
    return communicationError('failed', ERROR.INVALID_RESPONSE);
  }
  if (exceedsCharacterLimit(result.summary, ACTION_RESULT_MAX_CHARS)) {
    return communicationError('failed', ERROR.LIMIT_EXCEEDED);
  }
  return result.ok
    ? { status: 'completed', actionResult: result.summary }
    : { ...communicationError('failed', ERROR.COMMUNICATION_FAILED), actionResult: result.summary };
}

export function createActionChannel({ actionHandlers, currentTime }) {
  // Snapshot declarations from the trusted application configuration.
  const entries = isRecord(actionHandlers) ? Object.entries(actionHandlers) : [];
  const handlers = new Map(entries.map(([name, declaration]) => [name, {
    caller: Array.isArray(declaration?.by) && declaration.by.length === 1 ? declaration.by[0] : undefined,
    validateInput: declaration?.validateInput,
    handle: declaration?.handle,
  }]));

  return async function handleAction(event) {
    const receivedAt = currentTime().toISOString();
    const { trigger, action: actionName, input: actionInput, kin: platformKinId } = event;
    if (trigger !== 'action' || typeof actionName !== 'string' || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(actionName)) {
      return communicationError('rejected', ERROR.INVALID_INPUT);
    }

    const declaration = handlers.get(actionName);
    if (!declaration) return communicationError('rejected', ERROR.UNKNOWN_ACTION);
    const { caller, validateInput, handle } = declaration;
    if (!['kin', 'user'].includes(caller)) return communicationError('rejected', ERROR.PERMISSION_DENIED);
    // The manifest's `by` is enforced by the Workshop, so a user Action may still carry the Kin
    // whose chat opened the Screen. That Kin is context for the Handler, never the caller.
    if ((caller === 'kin' || platformKinId !== undefined) && !isKinId(platformKinId)) {
      return communicationError('rejected', ERROR.KIN_NOT_FOUND);
    }

    const issue = validateActionInput(actionInput);
    if (issue) return communicationError('rejected', issue);
    if (typeof validateInput !== 'function' || typeof handle !== 'function') {
      return communicationError('rejected', ERROR.INVALID_INPUT);
    }
    try {
      if (await validateInput(actionInput) !== true) return communicationError('rejected', ERROR.INVALID_INPUT);
    } catch {
      return communicationError('rejected', ERROR.INVALID_INPUT);
    }

    try {
      const result = formatActionResult(await handle({ actionName, actionInput, kinId: platformKinId, caller }));
      return { ...result, receivedAt, completedAt: currentTime().toISOString() };
    } catch {
      return {
        ...communicationError('failed', ERROR.COMMUNICATION_FAILED),
        receivedAt,
        completedAt: currentTime().toISOString(),
      };
    }
  };
}
