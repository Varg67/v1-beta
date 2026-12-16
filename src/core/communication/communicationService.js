import { createActionChannel } from './actionChannel.js';
import { sendAsk } from './askChannel.js';
import { readChat } from './chatChannel.js';
import {
  COMMUNICATION_CHANNEL as CHANNEL,
  COMMUNICATION_ERROR as ERROR,
  communicationError,
  isRecord,
} from './communicationContract.js';
import { createTellChannel } from './tellChannel.js';

export { COMMUNICATION_CHANNEL, COMMUNICATION_CONTEXT, COMMUNICATION_ERROR } from './communicationContract.js';

const TRANSPORT_FAILURES = new Set(['failed', 'rejected', 'unknown']);
const ERROR_CODES = new Set(Object.values(ERROR));

export function createCommunicationService({
  workshopClient,
  grants = [],
  actionHandlers = {},
  currentTime = () => new Date(),
} = {}) {
  const granted = new Set(grants ?? []);
  let chatGrantDays = 0;
  for (const grant of granted) {
    const match = typeof grant === 'string' && /^chat:read:([1-9]\d*)$/u.exec(grant);
    if (match && Number.isSafeInteger(Number(match[1]))) {
      chatGrantDays = Math.max(chatGrantDays, Number(match[1]));
    }
  }

  const diagnostics = new Map();
  async function execute(args) {
    try {
      const result = await workshopClient.execute(args);
      if (result?.ok === true) return { status: 'completed', stdout: result.stdout };
      if (result?.ok === false && ERROR_CODES.has(result.error?.code)) {
        const status = TRANSPORT_FAILURES.has(result.status) ? result.status : 'unknown';
        return communicationError(status, result.error.code);
      }
    } catch {
      // The platform outcome is unconfirmed after a transport exception.
    }
    return communicationError('unknown', ERROR.UNKNOWN_OUTCOME);
  }

  const tell = createTellChannel({ execute, currentTime });
  const handleAction = createActionChannel({ actionHandlers, currentTime });

  async function invoke(channel, request, operation) {
    const result = isRecord(request)
      ? await operation(request)
      : communicationError('rejected', ERROR.INVALID_INPUT);
    diagnostics.set(channel, {
      channel,
      status: result.status,
      ...(result.error ? { code: result.error.code } : {}),
      recordedAt: currentTime().toISOString(),
    });
    return { channel, ...result };
  }

  return {
    sendTell: (request) => invoke(CHANNEL.TELL, request, tell.sendTell),
    retractTell: (request) => invoke(CHANNEL.TELL, request, tell.retractTell),
    sendAsk: (request) => invoke(CHANNEL.ASK, request, (input) => sendAsk(input, { execute, grants: granted, currentTime })),
    readChat: (request) => invoke(CHANNEL.CHAT, request, (input) => readChat(input, { execute, chatGrantDays, currentTime })),
    handleAction: (event) => invoke(CHANNEL.ACTION, event, handleAction),
    getDiagnostics: () => Array.from(diagnostics.values(), (entry) => ({ ...entry })),
  };
}
