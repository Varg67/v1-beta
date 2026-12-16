import { BALANCE_VERSION } from './balance/balanceParameters.js';
import {
  buildInterviewPrompt, getPendingInterviewTraits, readInterviewAnswer, UNKNOWN_TRAIT,
} from './needsTraits.js';
import { askNeeds, cloneNeedsRecord, initializeNeeds, recordDiagnostic } from './needsState.js';

const MAX_INTERVIEW_ASKS = 2;

// Up to two Asks per trigger. The first asks every open question except
// `libido`; the second asks `libido`, once `adult` is `yes`, and what the
// companion left out. A question left out again, or answered `unknown`, stays
// `unknown` and takes the neutral value. A platform failure, or an answer with
// nothing readable, leaves the Interview incomplete with its progress saved,
// and the next trigger asks only what remains.
export async function startInterview(record, options) {
  const next = cloneNeedsRecord(record);
  if (next.interviewStatus === 'completed') return next;
  const { now, currentTime = () => now, saveProgress } = options;
  const timestamp = now.toISOString();
  next.simulationPhase = 'interviewing';
  next.interviewStatus = 'in_progress';
  next.interviewStartedAt ??= timestamp;

  for (let attempt = 0; attempt < MAX_INTERVIEW_ASKS; attempt += 1) {
    const requestedTraits = getPendingInterviewTraits(next.traitProfile);
    if (requestedTraits.length === 0) break;

    if (saveProgress) await saveProgress(structuredClone(next));
    const result = await askNeeds(next, options, buildInterviewPrompt(requestedTraits));
    if (result?.status !== 'completed') break;
    const answers = readInterviewAnswer(requestedTraits, result.askResponse);
    if (Object.keys(answers).length === 0) {
      recordDiagnostic(next, 'ask', timestamp, 'INVALID_INTERVIEW_RESPONSE');
      continue;
    }
    Object.assign(next.traitProfile, answers);
    if (attempt === MAX_INTERVIEW_ASKS - 1) {
      for (const id of requestedTraits) next.traitProfile[id] ??= UNKNOWN_TRAIT;
    }
  }

  if (getPendingInterviewTraits(next.traitProfile).length > 0) {
    next.interviewStatus = 'incomplete';
    return next;
  }
  const completedAt = new Date(Math.max(now.getTime(), currentTime().getTime())).toISOString();
  next.balanceVersion = BALANCE_VERSION;
  next.needs = initializeNeeds(next.traitProfile, completedAt);
  next.sleepState = 'awake';
  next.sleepStateChangedAt = completedAt;
  next.interviewStatus = 'completed';
  next.interviewCompletedAt = completedAt;
  next.simulationPhase = 'ready';
  return next;
}
