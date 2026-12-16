// End-to-end simulation of the Needs app with a fake companion: the Interview
// through its action runs, then days of hourly Ticks driven by the real Clock,
// the real Communication Service and the real Needs runtime. Only the `kin` CLI
// is replaced: the fake companion reads each Ask's JSON skeleton and fills it
// in, and in chaos mode it also fails, times out or answers in the wrong form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceClock, readClockState } from '../src/core/clockEngine.js';
import { createCommunicationService } from '../src/core/communication/communicationService.js';
import { formatLocalTime, resolveLocalHour } from '../src/core/needs/needsLocalTime.js';
import { validateNeedsRecord } from '../src/core/needs/needsState.js';
import { runNeedsInterview, runNeedsTick, runSubstanceModule } from '../run/needsRuntime.js';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const KIN_ID = 'kin-1';

function createRandom(seed) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length)] };
}

// The fake companion sleeps from 22:30 to 06:30 local time, so every sleep
// transition falls inside one hourly period.
function isAsleep(timeMs, timeZone) {
  const minutes = resolveLocalHour(timeMs, timeZone) * 60 + Number(formatLocalTime(timeMs, timeZone).slice(3));
  return minutes >= 22 * 60 + 30 || minutes < 6 * 60 + 30;
}

function createFakeKin({ timeZone, mode, random, cycle }) {
  const stats = { asks: 0, tells: 0, maxAskChars: 0, maxTellChars: 0 };
  const options = (text) => text.split('|');

  function answerPolar(skeleton) {
    const endMs = cycle.endMs;
    const answer = {};
    for (const [, id] of skeleton.matchAll(/"(\w+)":"\[yes\|no\|unknown\]"/gu)) {
      if (id === 'energy') {
        answer[id] = isAsleep(endMs - HOUR_MS + MINUTE_MS, timeZone) !== isAsleep(endMs - MINUTE_MS, timeZone) ? 'yes' : 'no';
      } else {
        answer[id] = random.next() < 0.25 ? 'yes' : (random.next() < 0.9 ? 'no' : 'unknown');
      }
    }
    return answer;
  }

  function answerClosed(lines, skeleton) {
    const endMs = cycle.endMs;
    const kinds = {};
    const limits = {};
    let current = null;
    for (const line of lines) {
      const head = /^(\w+) \(.*up to (\d+) item/u.exec(line);
      if (head) {
        current = head[1];
        limits[current] = Number(head[2]);
      }
      const kind = /^- (\w+): (\{.*\})$/u.exec(line);
      if (kind && current) (kinds[current] ??= []).push(kind[2]);
    }
    const used = new Set();
    const time = () => {
      let text;
      do text = formatLocalTime(endMs - (2 + Math.floor(random.next() * 50)) * MINUTE_MS, timeZone);
      while (used.has(text) && used.size < 40);
      used.add(text);
      return text;
    };
    const fill = (template) => template
      .replace(/"\[HH:MM\]"/gu, () => `"${time()}"`)
      .replace(/"\[([^\]]*)\]"/gu, (_, choices) => JSON.stringify(random.pick(options(choices))));
    const answer = {};
    for (const [, id, slot] of skeleton.matchAll(/"(\w+)":\[(.*?)\](?=,"\w+":\[|\}$)/gu)) {
      if (id === 'energy') {
        const asleepAtEnd = isAsleep(endMs - MINUTE_MS, timeZone);
        answer.energy = isAsleep(endMs - HOUR_MS + MINUTE_MS, timeZone) === asleepAtEnd ? []
          : [{ transition: asleepAtEnd ? 'fell_asleep' : 'woke_up', at: formatLocalTime(endMs - 30 * MINUTE_MS, timeZone) }];
        continue;
      }
      const count = Math.min(limits[id] ?? 1, 1 + Math.floor(random.next() * 2));
      answer[id] = Array.from({ length: count }, () =>
        JSON.parse(fill(/^\w+ items$/u.test(slot) ? random.pick(kinds[id]) : slot)));
    }
    return answer;
  }

  function answerInterview(skeleton) {
    const answer = {};
    for (const [, id, choices] of skeleton.matchAll(/"(\w+)":"\[([^\]]*)\]"/gu)) {
      answer[id] = id === 'adult' ? 'yes' : random.pick(options(choices).filter((value) => value !== 'unknown' || random.next() < 0.1));
    }
    return answer;
  }

  function answer(question) {
    const lines = question.split('\n');
    const skeleton = lines.at(-1);
    if (question.includes('- yes: it happened')) return answerPolar(skeleton);
    if (skeleton.includes('"at":"[HH:MM]"') || /\[\w+ items\]/u.test(skeleton)) return answerClosed(lines, skeleton);
    return answerInterview(skeleton);
  }

  function disturb(text) {
    if (mode !== 'chaos') return { ok: true, stdout: text };
    const roll = random.next();
    if (roll < 0.1) return { ok: false, status: 'unknown', error: { code: 'TIMEOUT' } };
    if (roll < 0.15) return { ok: false, status: 'rejected', error: { code: 'RATE_LIMITED' } };
    if (roll < 0.25) return { ok: true, stdout: `Sure! \`\`\`json\n${text}\n\`\`\`` };
    if (roll < 0.32) return { ok: true, stdout: 'I am not sure what you mean.' };
    if (roll < 0.38) return { ok: true, stdout: text.toUpperCase() };
    if (roll < 0.42) return { ok: true, stdout: text.replace(/"at":"\d\d:\d\d"/gu, '"at":"later"') };
    if (roll < 0.45) return { ok: true, stdout: '' };
    return { ok: true, stdout: text };
  }

  const workshopClient = {
    async execute(args) {
      if (args[0] === 'ask') {
        stats.asks += 1;
        stats.maxAskChars = Math.max(stats.maxAskChars, args[1].length);
        return disturb(JSON.stringify(answer(args[1])));
      }
      if (args[0] === 'tell') {
        stats.tells += 1;
        if (args[1] !== '--key') stats.maxTellChars = Math.max(stats.maxTellChars, args[1].length);
        return mode === 'chaos' && random.next() < 0.1
          ? { ok: false, status: 'unknown', error: { code: 'TIMEOUT' } }
          : { ok: true, stdout: '' };
      }
      return { ok: false, status: 'failed', error: { code: 'COMMUNICATION_FAILED' } };
    },
  };
  return { workshopClient, stats };
}

async function simulate({ timeZone, mode = 'good', seed = 1, startAt, days = 2, substances = false }) {
  const random = createRandom(seed);
  let nowMs = Date.parse(startAt);
  const clock = () => new Date(nowMs);
  const cycle = { endMs: nowMs };
  const { workshopClient, stats } = createFakeKin({ timeZone, mode, random, cycle });
  const communication = createCommunicationService({ workshopClient, grants: ['kin:read'], currentTime: clock });
  let stored = null;
  const deps = {
    listKins: async () => [KIN_ID],
    readState: async () => stored,
    writeState: async (state) => { stored = JSON.stringify(state); },
    communication,
  };
  const record = () => JSON.parse(stored).companions[KIN_ID];
  const report = { ticks: 0, partial: 0, results: [], stats };

  // The Screen starts the Interview again while it is in progress.
  for (let run = 0; run < 12; run += 1) {
    await runNeedsInterview({ kinId: KIN_ID, now: clock(), currentTime: () => { nowMs += 3000; return clock(); }, ...deps });
    if (stored && record().interviewStatus === 'completed') break;
    nowMs += 12_000;
  }
  report.interviewStatus = stored ? record().interviewStatus : null;
  if (report.interviewStatus !== 'completed') return report;
  if (substances) {
    nowMs += 5000;
    report.substanceResult = await runSubstanceModule({
      kinId: KIN_ID, enabled: true, now: clock(), currentTime: () => { nowMs += 2000; return clock(); }, timeZone, ...deps,
    });
  }

  let clockState = advanceClock(readClockState(null, timeZone),
    { trigger: 'action', action: 'clock_control', input: { command: 'start' } }, clock(), timeZone).state;
  const firstTickMs = Date.parse(clockState.nextTickAt);
  for (let hour = 0; hour < days * 24; hour += 1) {
    nowMs = firstTickMs + hour * HOUR_MS + MINUTE_MS + Math.floor(random.next() * 20_000);
    if (mode === 'chaos' && random.next() < 0.05) continue; // A missed run.
    const previous = clockState.lastCompletedCycleStartedAt;
    clockState = advanceClock(clockState, { trigger: 'schedule', cron: '0 * * * *' }, clock(), timeZone).state;
    if (clockState.lastCompletedCycleStartedAt === previous) continue;
    cycle.endMs = Date.parse(clockState.lastCompletedCycleStartedAt);
    const tick = {
      cycleId: clockState.lastCompletedCycleStartedAt,
      cycleEndsAt: clockState.lastCompletedCycleStartedAt,
      eligibleFromAt: clockState.runningSinceAt,
    };
    const result = await runNeedsTick({ tick, now: clock(), timeZone, ...deps });
    report.ticks += 1;
    if (result.status === 'partial') report.partial += 1;
    report.results.push(result);
    assert.ok(validateNeedsRecord(record()), `record valid after tick ${report.ticks}`);
  }
  report.record = record();
  report.bytes = stored.length;
  return report;
}

function assertHealthy(report, { allowPartial }) {
  assert.equal(report.interviewStatus, 'completed');
  assert.ok(report.ticks > 0);
  assert.ok(report.results.every((result) => result.ok), JSON.stringify(report.results.find((result) => !result.ok)));
  if (!allowPartial) assert.equal(report.partial, 0, report.record.diagnostics.lastError?.code);
  assert.equal(report.record.processedCycleCount, report.ticks);
  for (const need of Object.values(report.record.needs)) {
    assert.ok(need.currentValue >= 0 && need.currentValue <= 100, `${need.needId} ${need.currentValue}`);
  }
  assert.ok(report.stats.maxAskChars <= 8000);
  assert.ok(report.stats.maxTellChars <= 1000);
  assert.ok(report.bytes < 64 * 1024, `state ${report.bytes} bytes`);
}

test('a cooperative companion across the end of daylight saving time (New York)', async () => {
  const report = await simulate({ timeZone: 'America/New_York', startAt: '2026-10-31T10:01:00.000Z', days: 2, seed: 3 });
  assertHealthy(report, { allowPartial: false });
  assert.ok(report.record.assessedCycleCount >= report.ticks - 1);
});

test('a cooperative companion in a half-hour time zone (Kolkata)', async () => {
  const report = await simulate({ timeZone: 'Asia/Kolkata', startAt: '2026-10-30T10:01:00.000Z', days: 2, seed: 7 });
  assertHealthy(report, { allowPartial: false });
});

test('a cooperative companion across a half-hour daylight saving change (Lord Howe)', async () => {
  const report = await simulate({ timeZone: 'Australia/Lord_Howe', startAt: '2026-04-03T10:01:00.000Z', days: 3, seed: 9 });
  assertHealthy(report, { allowPartial: false });
});

test('a cooperative adult companion with the substance module on (Lisbon)', async () => {
  const report = await simulate({
    timeZone: 'Europe/Lisbon', startAt: '2026-10-30T10:01:00.000Z', days: 2, seed: 2, substances: true,
  });
  assert.equal(report.substanceResult?.ok, true);
  assertHealthy(report, { allowPartial: false });
});

for (const seed of [1, 2, 3]) {
  test(`an unreliable companion and platform never corrupt the state (seed ${seed})`, async () => {
    const report = await simulate({
      timeZone: 'America/Sao_Paulo', mode: 'chaos', startAt: '2026-10-30T10:01:00.000Z', days: 3, seed, substances: seed === 2,
    });
    assertHealthy(report, { allowPartial: true });
  });
}
