// The Needs Interview end to end, before it ever reaches Kindroid: the real
// prompt, the real Communication Service and the real Needs runtime, with only
// the `kin` CLI replaced by a scripted companion. Each test is a way the
// Interview could go wrong in Kindroid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceClock, readClockState } from '../src/core/clockEngine.js';
import { createCommunicationService } from '../src/core/communication/communicationService.js';
import { ASK_MAX_CHARS } from '../src/core/communication/communicationContract.js';
import {
  DESIRE_TRAIT_IDS, INTERVIEW_TRAIT_IDS, NEEDS_TRAITS, SUBSTANCE_TRAIT_IDS, buildInterviewPrompt,
  readInterviewAnswer, resolveNeedsTraits,
} from '../src/core/needs/needsTraits.js';
import { NEUTRAL_TRAIT_PROFILE } from '../src/core/needs/balance/balanceParameters.js';
import { validateNeedsRecord } from '../src/core/needs/needsState.js';
import { runNeedsInterview, runNeedsTick } from '../run/needsRuntime.js';

const KIN_ID = 'kin-1';
const START = '2026-12-16T12:00:10.000Z';
const TIME_ZONE = 'America/Sao_Paulo';

// The skeleton of an Interview Ask: each key with its options.
function readSkeleton(question) {
  const skeleton = JSON.parse(question.split('\n').at(-1));
  return Object.fromEntries(Object.entries(skeleton).map(([key, slot]) => [key, slot.slice(1, -1).split('|')]));
}

const isInterviewAsk = (question) => question.includes('choose exactly one option');

// A companion that answers each Interview Ask with `answer(skeleton, n)`, and
// any other Ask (the hourly assessments) with "no" to every question.
function createKin(answer, { onAsk } = {}) {
  const asks = [];
  const workshopClient = {
    async execute(args) {
      if (args[0] === 'tell') return { ok: true, stdout: '' };
      if (args[0] !== 'ask') return { ok: false, status: 'failed', error: { code: 'COMMUNICATION_FAILED' } };
      const question = args[1];
      asks.push(question);
      onAsk?.(question);
      if (!isInterviewAsk(question)) {
        const keys = Object.keys(JSON.parse(question.split('\n').at(-1)));
        return { ok: true, stdout: JSON.stringify(Object.fromEntries(keys.map((key) => [key, 'no']))) };
      }
      const reply = answer(readSkeleton(question), asks.filter(isInterviewAsk).length);
      return typeof reply === 'string' ? { ok: true, stdout: reply } : reply;
    },
  };
  return { workshopClient, asks };
}

// The first option of each key: a cooperative companion; adult answers `adult`.
const firstOptions = (adult = 'yes') => (skeleton) => JSON.stringify(Object.fromEntries(
  Object.entries(skeleton).map(([key, options]) => [key, key === 'adult' ? adult : options[0]])));

// Runs the Interview as the Screen does: a run, then the next, until it ends.
// `asksPerRun` mirrors the run's communication budget in clockEntry.js: past
// it, an Ask is skipped as RUN_BUDGET_EXHAUSTED and the next run goes on.
async function interview(kin, {
  stored = null, stepMs = 3000, gapMs = 12_000, runs = 12, startAt = START, asksPerRun = Infinity,
} = {}) {
  let nowMs = Date.parse(startAt);
  const clock = () => new Date(nowMs);
  const service = createCommunicationService({ workshopClient: kin.workshopClient, grants: ['kin:read'], currentTime: clock });
  let asksThisRun = 0;
  const communication = {
    ...service,
    sendAsk: (request) => (asksThisRun++ < asksPerRun ? service.sendAsk(request)
      : Promise.resolve({ status: 'skipped', error: { code: 'RUN_BUDGET_EXHAUSTED' } })),
  };
  const state = { stored };
  const deps = {
    listKins: async () => [KIN_ID],
    readState: async () => state.stored,
    writeState: async (value) => { state.stored = JSON.stringify(value); },
    communication,
  };
  const results = [];
  for (let run = 0; run < runs; run += 1) {
    asksThisRun = 0;
    const result = await runNeedsInterview({
      kinId: KIN_ID, now: clock(), currentTime: () => { nowMs += stepMs; return clock(); }, ...deps,
    });
    results.push(result);
    if (result.status !== 'in_progress') break;
    nowMs += gapMs;
  }
  const record = state.stored ? JSON.parse(state.stored).companions[KIN_ID] : undefined;
  return { results, record, deps, state, nowMs, last: results.at(-1) };
}

// --- The prompt that reaches Kindroid -------------------------------------

test('every Interview Ask survives Kindroid: no angle brackets, within the Ask limit, valid skeleton', async () => {
  const kin = createKin(firstOptions());
  await interview(kin);
  const asks = kin.asks.filter(isInterviewAsk);
  assert.ok(asks.length >= 4);
  for (const question of [...asks, buildInterviewPrompt(SUBSTANCE_TRAIT_IDS)]) {
    // Kindroid removes anything that looks like an HTML tag.
    assert.equal(question.replace(/<[^>]*>/gu, ''), question);
    assert.doesNotMatch(question, /[<>]/u);
    assert.ok(question.length <= ASK_MAX_CHARS && question.length < 3000, `${question.length} chars`);
    const skeleton = readSkeleton(question);
    for (const [key, options] of Object.entries(skeleton)) {
      assert.ok(question.includes(`\n${key}: ${NEEDS_TRAITS[key].question}`), key);
      assert.deepEqual(options, [...NEEDS_TRAITS[key].options.map(({ label }) => label), 'unknown'], key);
      for (const { label, note } of NEEDS_TRAITS[key].options) {
        if (note) assert.ok(question.includes(`- ${label}: ${note}`), `${key}: ${label}`);
      }
    }
  }
});

test('the Interview asks every trait once, adult first, Desire only after adult = yes', async () => {
  const kin = createKin(firstOptions('yes'));
  const { record } = await interview(kin);
  const asked = kin.asks.filter(isInterviewAsk).flatMap((question) => Object.keys(readSkeleton(question)));
  assert.equal(asked[0], 'adult');
  assert.deepEqual([...asked].sort(), [...INTERVIEW_TRAIT_IDS].sort());
  const firstBatch = Object.keys(readSkeleton(kin.asks.find(isInterviewAsk)));
  assert.ok(DESIRE_TRAIT_IDS.every((id) => !firstBatch.includes(id)));
  assert.equal(record.interviewStatus, 'completed');
  assert.equal(Object.keys(record.traitProfile).length, 25);
});

// --- Reading answers ------------------------------------------------------

test('every option of every trait, written as the companion may write it, is read', () => {
  for (const [id, trait] of Object.entries(NEEDS_TRAITS)) {
    for (const { label, value } of trait.options) {
      for (const written of [label, label.toUpperCase(), label.replaceAll('_', ' '), label.replaceAll('_', '-'),
        `[${label}]`, ` ${label} `]) {
        assert.deepEqual(readInterviewAnswer([id], { [id]: written }), { [id]: value }, `${id}: ${JSON.stringify(written)}`);
      }
      // The catalog value itself, as the Interview stored it before.
      assert.deepEqual(readInterviewAnswer([id], { [id]: String(value) }), { [id]: value }, `${id}: ${value}`);
    }
    assert.deepEqual(readInterviewAnswer([id], { [id]: 'Unknown' }), { [id]: 'unknown' }, id);
    assert.deepEqual(readInterviewAnswer([id], { [id]: 'it depends on the day' }), {}, id);
    assert.deepEqual(readInterviewAnswer([id], { [id]: null }), {}, id);
  }
});

test('the answers pasted from the Kindroid log are read', () => {
  // "Your Kin said" in the log of 2026-12-16, under the old template.
  assert.deepEqual(readInterviewAnswer(['libido', 'desireAwareness'],
    { libido: 'varies with energy, stress, privacy, and closeness', desireAwareness: 'moderate' }),
  { desireAwareness: 'normal' });
  assert.deepEqual(readInterviewAnswer(['hygieneSensitivity', 'socialPreference', 'libido', 'desireAwareness', 'desireRelief'],
    { hygieneSensitivity: 'medium', socialPreference: 'small groups', libido: 'medium', desireAwareness: 'medium', desireRelief: 'unknown' }),
  { hygieneSensitivity: 'normal', socialPreference: 'small_group', libido: 'moderate', desireAwareness: 'normal', desireRelief: 'unknown' });
});

test('keys are read regardless of case; extra keys are ignored; a non-object answer reads as nothing', () => {
  assert.deepEqual(readInterviewAnswer(['sleepQuality', 'chronotype'],
    { SleepQuality: 'good', chronotype: 'night owl', mood: 'happy' }), { sleepQuality: 'good', chronotype: 'night_owl' });
  assert.deepEqual(readInterviewAnswer(['sleepRequirementHours'], { sleepRequirementHours: 8 }), { sleepRequirementHours: 8 });
  assert.deepEqual(readInterviewAnswer(['sleepRequirementHours'], { sleepRequirementHours: '9' }), { sleepRequirementHours: 9 });
  assert.deepEqual(readInterviewAnswer(['sleepRequirementHours'], { sleepRequirementHours: 11 }), {});
  for (const response of [null, 'good', ['good'], 42]) assert.deepEqual(readInterviewAnswer(['sleepQuality'], response), {});
});

for (const [name, wrap] of [
  ['a Markdown code block', (json) => `\`\`\`json\n${json}\n\`\`\``],
  ['a sentence before and after', (json) => `Sure! Here you go: ${json} Hope that helps.`],
  ['two JSON objects', (json) => `${json}\n{"note":"that is all"}`],
  ['a line break inside', (json) => json.replace(',', ',\n')],
]) {
  test(`an Interview answer wrapped in ${name} completes the Interview`, async () => {
    const answer = firstOptions();
    const { record } = await interview(createKin((skeleton) => wrap(answer(skeleton))));
    assert.equal(record.interviewStatus, 'completed');
    assert.ok(Object.values(record.traitProfile).every((value) => value !== 'unknown'));
  });
}

// --- Gaps, unknown and neutral values --------------------------------------

test('a trait the companion leaves out is asked once more, then stays unknown (neutral)', async () => {
  const answer = firstOptions();
  const kin = createKin((skeleton) => {
    const reply = JSON.parse(answer(skeleton));
    delete reply.appetite;
    reply.chronotype = 'whenever I feel like it';
    return JSON.stringify(reply);
  });
  const { record } = await interview(kin);
  assert.equal(record.interviewStatus, 'completed');
  assert.equal(record.traitProfile.appetite, 'unknown');
  assert.equal(record.traitProfile.chronotype, 'unknown');
  const askedFor = (id) => kin.asks.filter((question) => isInterviewAsk(question) && Object.hasOwn(readSkeleton(question), id)).length;
  assert.equal(askedFor('appetite'), 2);
  assert.equal(askedFor('chronotype'), 2);
  assert.equal(askedFor('sleepQuality'), 1);
  assert.equal(resolveNeedsTraits(record.traitProfile).appetite, NEUTRAL_TRAIT_PROFILE.appetite);
});

test('a companion who answers unknown to everything still completes, with every trait neutral', async () => {
  const kin = createKin((skeleton) => JSON.stringify(Object.fromEntries(Object.keys(skeleton).map((key) => [key, 'unknown']))));
  const { record } = await interview(kin);
  assert.equal(record.interviewStatus, 'completed');
  // Unknown adult: Desire is not asked and stays off.
  assert.equal(record.traitProfile.adult, 'unknown');
  assert.ok(DESIRE_TRAIT_IDS.every((id) => !Object.hasOwn(record.traitProfile, id)));
  const resolved = resolveNeedsTraits(record.traitProfile);
  for (const [id, value] of Object.entries(resolved)) {
    if (id === 'libido') assert.equal(value, 'absent');
    else assert.equal(value, NEUTRAL_TRAIT_PROFILE[id], id);
  }
});

test('adult = no: 22 traits, Desire never asked and off', async () => {
  const kin = createKin(firstOptions('no'));
  const { record } = await interview(kin);
  assert.equal(record.interviewStatus, 'completed');
  assert.equal(Object.keys(record.traitProfile).length, 22);
  assert.ok(kin.asks.every((question) => DESIRE_TRAIT_IDS.every((id) => !question.includes(`"${id}"`))));
  assert.equal(resolveNeedsTraits(record.traitProfile).libido, 'absent');
});

// --- The platform failing --------------------------------------------------

for (const [name, failure] of [
  ['a timeout', { ok: false, status: 'unknown', error: { code: 'TIMEOUT' } }],
  ['rate limiting (429)', { ok: false, status: 'rejected', error: { code: 'RATE_LIMITED' } }],
  ['an empty answer', ''],
  ['an answer with no JSON', 'I would rather not say.'],
]) {
  test(`${name} once is retried and the Interview completes`, async () => {
    const answer = firstOptions();
    const { record, results } = await interview(createKin((skeleton, n) => (n === 2 ? failure : answer(skeleton))));
    assert.equal(record.interviewStatus, 'completed', JSON.stringify(results));
  });

  test(`${name} every time ends the Interview as failed, saved and resumable`, async () => {
    const answer = firstOptions();
    const { record, last, state } = await interview(createKin((skeleton, n) => (n === 1 ? answer(skeleton) : failure)));
    assert.equal(last.ok, false);
    assert.equal(record.interviewStatus, 'incomplete');
    assert.equal(record.simulationPhase, 'interviewing');
    assert.ok(validateNeedsRecord(record));
    const answered = Object.keys(record.traitProfile);
    assert.ok(answered.length >= 1 && answered.includes('adult'));
    // The person starts again later: only the remaining traits are asked.
    const kin = createKin(answer);
    const resumed = await interview(kin, { stored: state.stored, startAt: '2026-12-16T13:00:00.000Z' });
    assert.equal(resumed.record.interviewStatus, 'completed');
    const askedAgain = kin.asks.filter(isInterviewAsk).flatMap((question) => Object.keys(readSkeleton(question)));
    assert.ok(answered.every((id) => !askedAgain.includes(id)));
  });
}

test('a slow companion (one answer per run, about 90 s each) runs out of the 5-minute window, then finishes in the next one', async () => {
  const kin = createKin(firstOptions());
  const first = await interview(kin, { stepMs: 45_000, gapMs: 5000, runs: 30, asksPerRun: 1 });
  assert.equal(first.last.ok, false);
  assert.match(first.last.summary, /5-minute Needs Interview window ended/u);
  assert.equal(first.record.interviewStatus, 'incomplete');
  const second = await interview(createKin(firstOptions()), { stored: first.state.stored, startAt: '2026-12-16T13:00:00.000Z', asksPerRun: 1, runs: 30 });
  assert.equal(second.record.interviewStatus, 'completed');
});

test('a run the Screen never sent (the panel was closed) leaves a window that a later start replaces', async () => {
  const answer = firstOptions();
  const kin = createKin(answer);
  const first = await interview(kin, { runs: 1, asksPerRun: 1 });
  assert.equal(first.record.interviewStatus, 'in_progress');
  const kept = Object.keys(first.record.traitProfile);
  assert.ok(kept.length > 0);
  const later = await interview(createKin(answer), { stored: first.state.stored, startAt: '2026-12-16T12:30:00.000Z', asksPerRun: 1 });
  assert.equal(later.record.interviewStatus, 'completed');
  assert.ok(kept.every((id) => later.record.traitProfile[id] === first.record.traitProfile[id]));
});

test('a completed Interview is not asked again', async () => {
  const { state } = await interview(createKin(firstOptions()));
  const kin = createKin(firstOptions());
  const again = await interview(kin, { stored: state.stored, startAt: '2026-12-16T13:00:00.000Z' });
  assert.equal(again.last.status, 'skipped');
  assert.equal(kin.asks.length, 0);
});

// --- After the Interview ---------------------------------------------------

test('the first hourly tick after the Interview processes the companion and leaves no warning', async () => {
  const kin = createKin(firstOptions());
  const done = await interview(kin);
  const at = new Date(done.nowMs + 60_000);
  const clock = advanceClock(readClockState(null, TIME_ZONE),
    { trigger: 'action', action: 'clock_control', input: { command: 'start' } }, at, TIME_ZONE).state;
  const tickAt = new Date(Date.parse(clock.nextTickAt) + 20_000);
  const ticked = advanceClock(clock, { trigger: 'schedule', cron: '0 * * * *' }, tickAt, TIME_ZONE).state;
  const communication = createCommunicationService({ workshopClient: kin.workshopClient, grants: ['kin:read'], currentTime: () => tickAt });
  const result = await runNeedsTick({
    tick: { cycleId: ticked.lastCompletedCycleStartedAt, cycleEndsAt: ticked.lastCompletedCycleStartedAt, eligibleFromAt: ticked.runningSinceAt },
    now: tickAt, timeZone: TIME_ZONE, ...done.deps, communication,
  });
  assert.equal(result.ok, true, result.summary);
  const record = JSON.parse(done.state.stored).companions[KIN_ID];
  assert.equal(record.simulationPhase, 'simulating');
  assert.equal(record.processedCycleCount, 1);
  assert.equal(record.assessmentPendingSinceAt, null);
  assert.equal(record.diagnostics.lastError, null);
  // Any assessment it asked carried no angle brackets either.
  assert.ok(kin.asks.every((question) => !/[<>]/u.test(question)));
});

// --- Companions interviewed before -----------------------------------------

test('a companion interviewed with the old template keeps its traits and is not asked again', async () => {
  const { state } = await interview(createKin(firstOptions()));
  const saved = JSON.parse(state.stored);
  // The old template stored the catalog values ("low", "high"...), which are the same values.
  const record = saved.companions[KIN_ID];
  Object.assign(record.traitProfile, { hungerSensitivity: 'high', discomfortTolerance: 'low', libido: 'moderate', socialNeedIntensity: 'very_low' });
  assert.ok(validateNeedsRecord(record));
  const kin = createKin(firstOptions());
  const again = await interview(kin, { stored: JSON.stringify(saved), startAt: '2026-12-16T13:00:00.000Z' });
  assert.equal(again.last.status, 'skipped');
  assert.equal(again.record.traitProfile.hungerSensitivity, 'high');
});

test('an Interview stopped halfway under the old template resumes with the new one', async () => {
  // Old template: values written as catalog values, the rest still open.
  const first = await interview(createKin((skeleton, n) => (n === 1 ? firstOptions()(skeleton) : { ok: false, status: 'unknown', error: { code: 'TIMEOUT' } })));
  const saved = JSON.parse(first.state.stored);
  saved.companions[KIN_ID].traitProfile.sleepQuality = 'good';
  const resumed = await interview(createKin(firstOptions()), { stored: JSON.stringify(saved), startAt: '2026-12-16T13:00:00.000Z' });
  assert.equal(resumed.record.interviewStatus, 'completed');
  assert.equal(resumed.record.traitProfile.sleepQuality, 'good');
});
