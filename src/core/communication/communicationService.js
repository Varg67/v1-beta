import { sendAsk } from './askChannel.js';
import {
  COMMUNICATION_CHANNEL as CHANNEL,
  COMMUNICATION_ERROR as ERROR,
  communicationError,
  isRecord,
} from './communicationContract.js';
import { createTellChannel } from './tellChannel.js';

export { COMMUNICATION_CHANNEL, COMMUNICATION_ERROR } from './communicationContract.js';

const TRANSPORT_FAILURES = new Set(['failed', 'rejected', 'unknown']);
const ERROR_CODES = new Set(Object.values(ERROR));

// The channels the app uses: Tells and Asks to a companion. Reading the chat
// is planned for version 5; it needs a `chat:read:<days>` grant in kin.json.
export function createCommunicationService({
  workshopClient,
  grants = [],
  currentTime = () => new Date(),
} = {}) {
  const granted = new Set(grants ?? []);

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

  async function invoke(channel, request, operation) {
    const result = isRecord(request)
      ? await operation(request)
      : communicationError('rejected', ERROR.INVALID_INPUT);
    return { channel, ...result };
  }

  return {
    sendTell: (request) => invoke(CHANNEL.TELL, request, tell.sendTell),
    retractTell: (request) => invoke(CHANNEL.TELL, request, tell.retractTell),
    sendAsk: (request) => invoke(CHANNEL.ASK, request, (input) => sendAsk(input, { execute, grants: granted, currentTime })),
  };
}
