import { createCommunicationService } from '../../src/core/communication/communicationService.js';
import { createWorkshopClient } from './workshopClient.js';

// The caller supplies the grants and Action declarations already authorized by
// the app. The owning Run entry remains responsible for translating the result
// into its Workshop termination.
export function createCommunicationRuntime({ workshopClient = createWorkshopClient(), ...configuration } = {}) {
  return createCommunicationService({ ...configuration, workshopClient });
}
