import { BALANCE_VERSION } from './balance/balanceParameters.js';
import {
  buildInterviewPrompt, getInterviewTraitIds, getPendingInterviewTraits, INTERVIEW_BATCH_SIZE,
  INTERVIEW_MAX_TRAIT_ASKS, INTERVIEW_WINDOW_MS, readInterviewAnswer, UNKNOWN_TRAIT,
} from './needsTraits.js';
import {
  askNeeds, cloneNeedsRecord, initializeNeeds, isBudgetExhausted, parseTimestamp, recordDiagnostic,
} from './needsState.js';

// Asks in a row the platform did not complete before the window gives up: the
// companion cannot be reached, and five minutes of retries would not help.
export const INTERVIEW_MAX_FAILED_ASKS = 3;
// A run left with less of the window than this ends the Interview: the next
// run could not finish an Ask inside it.
const INTERVIEW_MIN_RUN_MS = 10_000;
// A continuation the Screen sent just before the window ended may start just
// after it: it closes that window instead of silently opening a new one. Past
// this grace, a window left in progress (the Screen was closed) is stale and
// the person's next start opens a new one.
const INTERVIEW_RESUME_GRACE_MS = 60_000;

// An Interview that ended with every trait `unknown`: the companion's answers
// never reached the app (versions before the [a|b] templates, whose <a|b>
// Kindroid stripped). It can be done again; the record starts over.
export function isBlankInterview(record) {
  return record?.interviewStatus === 'completed' && isRecordLike(record.traitProfile) &&
    getInterviewTraitIds(record.traitProfile).every((id) => record.traitProfile[id] === UNKNOWN_TRAIT);
}

function isRecordLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Where the Interview stands: questions settled (`unknown` included) out of
// those the companion is asked, and when the current window ends.
export function describeInterviewProgress(record) {
  const traitIds = getInterviewTraitIds(record.traitProfile);
  const startedMs = parseTimestamp(record.interviewProgress?.windowStartedAt);
  return {
    confirmed: traitIds.filter((id) => Object.hasOwn(record.traitProfile, id)).length,
    total: traitIds.length,
    windowEndsAt: Number.isFinite(startedMs) ? new Date(startedMs + INTERVIEW_WINDOW_MS).toISOString() : null,
  };
}

function openWindow(timestamp) {
  return { windowStartedAt: timestamp, askedTraits: {}, failedAsks: 0 };
}

// A question the companion left out, or answered with nothing readable, is
// asked again; after INTERVIEW_MAX_TRAIT_ASKS it stays `unknown`.
function countUnanswered(next, requestedTraits, answers) {
  const { askedTraits } = next.interviewProgress;
  for (const id of requestedTraits) {
    if (Object.hasOwn(answers, id)) {
      delete askedTraits[id];
      continue;
    }
    const asked = (askedTraits[id] ?? 0) + 1;
    if (asked >= INTERVIEW_MAX_TRAIT_ASKS) {
      next.traitProfile[id] = UNKNOWN_TRAIT;
      delete askedTraits[id];
    } else {
      askedTraits[id] = asked;
    }
  }
}

// One run of the Needs Interview. The Interview has a window of 5 minutes,
// spread over several short runs: each run asks batches of open questions
// (`adult` first; the Desire traits once `adult` is `yes`) while its
// communication budget allows, saves its progress and ends `in_progress`; the
// Screen then starts the next run. When the window ends with questions still
// open, or the platform keeps failing, the Interview ends `incomplete` with its
// progress saved, and the person's next start opens a new window that asks
// only what remains.
export async function startInterview(record, options) {
  const next = cloneNeedsRecord(record);
  if (next.interviewStatus === 'completed') return next;
  const { now, currentTime = () => now, saveProgress } = options;
  const timestamp = now.toISOString();
  const nowMs = now.getTime();
  const windowStartedMs = parseTimestamp(next.interviewProgress?.windowStartedAt);
  const windowEndMs = windowStartedMs + INTERVIEW_WINDOW_MS;
  const continuing = next.interviewStatus === 'in_progress' && Number.isFinite(windowStartedMs);
  if (continuing && nowMs >= windowEndMs && nowMs < windowEndMs + INTERVIEW_RESUME_GRACE_MS) {
    next.interviewStatus = 'incomplete';
    return next;
  }
  if (!continuing || nowMs >= windowEndMs) next.interviewProgress = openWindow(timestamp);
  next.simulationPhase = 'interviewing';
  next.interviewStatus = 'in_progress';
  next.interviewStartedAt ??= timestamp;
  const progress = next.interviewProgress;
  const endsAtMs = parseTimestamp(progress.windowStartedAt) + INTERVIEW_WINDOW_MS;

  while (progress.failedAsks < INTERVIEW_MAX_FAILED_ASKS && currentTime().getTime() < endsAtMs) {
    const requestedTraits = getPendingInterviewTraits(next.traitProfile).slice(0, INTERVIEW_BATCH_SIZE);
    if (requestedTraits.length === 0) break;

    if (saveProgress) await saveProgress(structuredClone(next));
    const lastError = next.diagnostics.lastError;
    const result = await askNeeds(next, options, buildInterviewPrompt(requestedTraits), 'interview');
    // Out of this run's budget: the next run asks, and nothing failed.
    if (isBudgetExhausted(result)) {
      next.diagnostics.lastError = lastError;
      break;
    }
    if (result?.status !== 'completed') {
      progress.failedAsks += 1;
      break;
    }
    progress.failedAsks = 0;
    const answers = readInterviewAnswer(requestedTraits, result.askResponse);
    if (Object.keys(answers).length === 0) {
      recordDiagnostic(next, 'ask', timestamp, 'INVALID_INTERVIEW_RESPONSE', undefined, { stage: 'interview' });
    }
    Object.assign(next.traitProfile, answers);
    countUnanswered(next, requestedTraits, answers);
  }

  if (getPendingInterviewTraits(next.traitProfile).length > 0) {
    if (progress.failedAsks >= INTERVIEW_MAX_FAILED_ASKS || endsAtMs - currentTime().getTime() < INTERVIEW_MIN_RUN_MS) {
      next.interviewStatus = 'incomplete';
    }
    return next;
  }
  const completedAt = new Date(Math.max(now.getTime(), currentTime().getTime())).toISOString();
  delete next.interviewProgress;
  next.balanceVersion = BALANCE_VERSION;
  next.needs = initializeNeeds(next.traitProfile, completedAt);
  next.sleepState = 'awake';
  next.sleepStateChangedAt = completedAt;
  next.interviewStatus = 'completed';
  next.interviewCompletedAt = completedAt;
  next.simulationPhase = 'ready';
  return next;
}
