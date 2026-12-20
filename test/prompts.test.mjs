// Ask templates and how answers are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INTERVIEW_TRAIT_IDS, SUBSTANCE_TRAIT_IDS, buildInterviewPrompt, readInterviewAnswer } from '../src/core/needs/needsTraits.js';
import { matchOption } from '../src/core/needs/needsOptions.js';

test('no Ask template uses angle brackets, which Kindroid strips as HTML', () => {
  const prompt = buildInterviewPrompt([...INTERVIEW_TRAIT_IDS, ...SUBSTANCE_TRAIT_IDS]);
  assert.doesNotMatch(prompt, /[<>]/u);
  assert.match(prompt, /"socialPreference":"\[one_to_one\|small_group\|large_group\|flexible\|unknown\]"/u);
});

test('an option written another way is still read as that option', () => {
  assert.equal(matchOption('Small Groups', ['one_to_one', 'small_group']), 'small_group');
  assert.equal(matchOption('very-high', ['very_high', 'high']), 'very_high');
  assert.equal(matchOption('[high]', ['low', 'normal', 'high']), 'high');
  assert.equal(matchOption('medium', ['low', 'normal', 'high']), 'normal');
  assert.equal(matchOption('medium', ['low', 'moderate', 'high']), 'moderate');
  assert.equal(matchOption('8', [6, 7, 8]), 8);
  assert.equal(matchOption(' Yes ', ['yes', 'no']), 'yes');
});

test('a description or an unknown word is not an option', () => {
  assert.equal(matchOption('varies with energy, stress, privacy, and closeness', ['low', 'moderate', 'high']), null);
  assert.equal(matchOption('medium', ['short', 'long']), null);
  assert.equal(matchOption('lows', ['low', 'lows']), 'lows');
  assert.equal(matchOption({}, ['yes']), null);
});

test('the answers seen in Kindroid are read', () => {
  const ids = ['hygieneSensitivity', 'socialPreference', 'libido', 'desireAwareness', 'desireRelief'];
  assert.deepEqual(readInterviewAnswer(ids, {
    hygieneSensitivity: 'medium', socialPreference: 'small groups', libido: 'medium', desireAwareness: 'moderate', desireRelief: 'unknown',
  }), { hygieneSensitivity: 'normal', socialPreference: 'small_group', libido: 'moderate', desireAwareness: 'normal', desireRelief: 'unknown' });
  assert.deepEqual(readInterviewAnswer(['libido'], { libido: 'varies with energy, stress, privacy, and closeness' }), {});
});

test('every option of the closed Interview stands for a value of its trait', async () => {
  const { NEEDS_TRAITS } = await import('../src/core/needs/needsTraits.js');
  for (const [id, trait] of Object.entries(NEEDS_TRAITS)) {
    const labels = trait.options.map(({ label }) => label);
    assert.equal(new Set(labels).size, labels.length, id);
    assert.deepEqual(trait.options.map(({ value }) => value).sort(), [...trait.values].sort(), id);
    for (const { label, value } of trait.options) {
      assert.deepEqual(readInterviewAnswer([id], { [id]: label }), { [id]: value }, `${id}: ${label}`);
    }
  }
});

test('the closed Interview reads its words, the catalog values and unknown', () => {
  assert.deepEqual(readInterviewAnswer(['discomfortTolerance', 'libido', 'hungerSensitivity', 'bladderCapacity'], {
    discomfortTolerance: 'bothers me a lot', libido: 'a few times a week', hungerSensitivity: 'high', bladderCapacity: 'unknown',
  }), { discomfortTolerance: 'low', libido: 'moderate', hungerSensitivity: 'high', bladderCapacity: 'unknown' });
});

test('each Interview batch stays short', () => {
  for (let start = 0; start < INTERVIEW_TRAIT_IDS.length; start += 7) {
    assert.ok(buildInterviewPrompt(INTERVIEW_TRAIT_IDS.slice(start, start + 7)).length < 3000);
  }
  assert.ok(buildInterviewPrompt(SUBSTANCE_TRAIT_IDS).length < 3000);
});

test('the hourly check counts what the companion did off-screen', async () => {
  const { buildPolarPrompt, buildClosedPrompt } = await import('../src/core/needs/needsPrompts.js');
  const { resolveClosedLimits } = await import('../src/core/needs/needsAssessment.js');
  const endMs = Date.parse('2026-12-18T18:00:00Z');
  const periods = { satiety: { startMs: endMs - 3_600_000, endMs }, hydration: { startMs: endMs - 3_600_000, endMs } };
  const polar = buildPolarPrompt(['satiety', 'hydration'], periods, { referenceMs: endMs, timeZone: 'America/Sao_Paulo' });
  // A companion told not to guess from habits answers no or unknown for every
  // hour the chat never mentioned, and the Needs only fall.
  assert.doesNotMatch(polar, /Do not guess from habits/u);
  assert.match(polar, /off-screen/u);
  assert.match(polar, /routine/u);
  assert.doesNotMatch(polar, /[<>]/u);
  const closed = buildClosedPrompt(['satiety'], periods, resolveClosedLimits(['satiety'], periods),
    { referenceMs: endMs, timeZone: 'America/Sao_Paulo' });
  assert.match(closed, /off-screen ones included/u);
});
