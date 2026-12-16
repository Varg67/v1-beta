import { COMMUNICATION_ERROR as ERROR, communicationError, isKinId, isRecord } from './communicationContract.js';

function validateChatMessage(message) {
  return isRecord(message) && typeof message.text === 'string' &&
    (message.name === undefined || typeof message.name === 'string') &&
    (message.call === undefined || typeof message.call === 'boolean') &&
    (message.group === undefined || (isRecord(message.group) &&
      typeof message.group.id === 'string' && typeof message.group.name === 'string'));
}

export async function readChat({ kinId, chatReadDays }, { execute, chatGrantDays, currentTime }) {
  if (!isKinId(kinId)) return communicationError('rejected', ERROR.KIN_NOT_FOUND);
  if (!Number.isSafeInteger(chatReadDays) || chatReadDays < 1) {
    return communicationError('rejected', ERROR.INVALID_INPUT);
  }
  if (chatReadDays > chatGrantDays) return communicationError('rejected', ERROR.PERMISSION_DENIED);

  const result = await execute(['chat', '--days', String(chatReadDays), '--kin', kinId]);
  if (result.status !== 'completed') return result;
  if (typeof result.stdout !== 'string') return communicationError('failed', ERROR.INVALID_RESPONSE);
  if (!result.stdout.trim()) return communicationError('failed', ERROR.EMPTY_RESPONSE);

  let chatMessages;
  try {
    chatMessages = JSON.parse(result.stdout);
  } catch {
    return communicationError('failed', ERROR.INVALID_RESPONSE);
  }
  if (!Array.isArray(chatMessages) || !chatMessages.every(validateChatMessage)) {
    return communicationError('failed', ERROR.INVALID_RESPONSE);
  }
  return { status: 'completed', chatMessages, lastChatReadAt: currentTime().toISOString() };
}
