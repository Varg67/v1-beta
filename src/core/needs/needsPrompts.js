import { getPolarQuestion, resolveClosedItems } from './needsDefinitions.js';
import { crossesLocalMidnight, describePeriod, describeTimeZone } from './needsLocalTime.js';

// Cloze templates of the Needs Asks (T2). The app writes the fixed parts and
// the companion only replaces each [...]. Angle brackets are not used: Kindroid
// removes text between < and > from an Ask, as if it were an HTML tag. Every meta-instruction has a check in
// the app that reads the answer (needsAssessment.js, needsTraits.js).

export const CHECK_HEADER = 'Needs check (private, not part of your conversation).';
export const CLOZE_RULE = 'Replace every [...] with exactly one of the options inside it. Never copy the brackets.';
export const ONE_LINE_RULE = 'Answer only with the JSON on one line, keys unchanged, no other text.';

function timeLine(timeZone) {
  return `Answer about yourself. Times are ${describeTimeZone(timeZone)} time, 24-hour.`;
}

export function placeholder(options) {
  return `"[${options.join('|')}]"`;
}

// Your life goes on between chats: what the companion did off-screen counts.
// Without this, a companion asked about an hour the chat never mentioned
// answers no or unknown, nothing is ever eaten or drunk and the Needs only fall.
const POLAR_RULES = Object.freeze([
  '- Your day goes on when you are not chatting. Count what you did off-screen too.',
  '- If the conversation did not mention it, answer by how your day went, as your routine and that time of day make likely.',
  '- yes: it happened at least once in that period.',
  '- no: it did not happen in that period.',
  '- unknown: only if you truly cannot say anything about that period.',
  '- Count only that period, nothing before or after it.',
]);

// Extra rules, each only in the situation that needs it.
export const SITUATION_RULES = Object.freeze({
  sleeping: '- If you slept through a whole period, answer no for anything you could not have done while asleep.',
  midnight: '- Answer yes if it happened at least once anywhere in that period.',
  pending: '- Some periods are long because earlier checks could not be completed.',
  desire: '- Answer with the word only. No descriptions.',
});

function describeNeedPeriod(period, referenceMs, timeZone) {
  return describePeriod(period.startMs, period.endMs, referenceMs, timeZone);
}

function situationRules(needIds, periods, timeZone, { sleeping = false, pending = false }) {
  const rules = [];
  if (sleeping) rules.push(SITUATION_RULES.sleeping);
  if (needIds.some((id) => crossesLocalMidnight(periods[id].startMs, periods[id].endMs, timeZone))) {
    rules.push(SITUATION_RULES.midnight);
  }
  if (pending) rules.push(SITUATION_RULES.pending);
  return rules;
}

// Polar Assessment: one question per Need, each about its own period.
// `situation.sleeping`: the companion slept at the start of a period or sleeps
// now; `situation.pending`: an earlier assessment was not confirmed.
// `alcoholAsked`: the companion drinks, so Hydration asks about the other beverages (P49).
// `energyAsleep`: the companion is currently sleeping, so Energy asks about waking.
export function buildPolarPrompt(needIds, periods, {
  referenceMs, timeZone, situation = {}, alcoholAsked = false, energyAsleep = false,
}) {
  const rules = situationRules(needIds, periods, timeZone, situation);
  if (needIds.includes('desire')) rules.push(SITUATION_RULES.desire);
  return [
    CHECK_HEADER,
    timeLine(timeZone),
    ...POLAR_RULES,
    ...rules,
    CLOZE_RULE,
    ONE_LINE_RULE,
    ...needIds.map((id) =>
      `${id} (${describeNeedPeriod(periods[id], referenceMs, timeZone)}): ${getPolarQuestion(id, { alcoholAsked, energyAsleep })}`),
    `{${needIds.map((id) => `"${id}":${placeholder(['yes', 'no', 'unknown'])}`).join(',')}}`,
  ].join('\n');
}

function describeFields(fields, typeName = null) {
  const entries = Object.entries(fields).map(([field, options]) => `"${field}":${placeholder(options)}`);
  return `{${[...(typeName === null ? [] : [`"type":"${typeName}"`]), ...entries, '"at":"[HH:MM]"'].join(',')}}`;
}

function describeLimit(count) {
  return `up to ${count} ${count === 1 ? 'item' : 'items'}`;
}

// A Need with several kinds of item shows one line per kind, and its slot in the
// skeleton names the item to place there (TYPED_ITEM_RULE).
export function typedItemSlot(needId) {
  return `${needId} items`;
}
export const TYPED_ITEM_RULE = '- Replace each "... items" with items of the kinds listed for that Need, or leave the list empty.';

function describeNeedRequest(items, id, periods, limits, referenceMs, timeZone) {
  const item = items[id];
  const line = `${id} (${describeNeedPeriod(periods[id], referenceMs, timeZone)}, ${describeLimit(limits[id])}): ${item.request}`;
  if (!item.typed) return [`${line}.`];
  return [`${line}:`, ...Object.entries(item.kinds).map(([name, kind]) => `- ${name}: ${describeFields(kind.fields, name)}`)];
}

function describeSlot(items, id) {
  const item = items[id];
  return item.typed ? typedItemSlot(id) : describeFields(Object.values(item.kinds)[0].fields);
}

// Closed Assessment: for each Need answered yes, a list of items inside its
// period, at most `limits[needId]` each. `items` are the companion's Closed
// items (resolveClosedItems): alcoholic drinks only under `alcohol`.
export function buildClosedPrompt(needIds, periods, limits, { referenceMs, timeZone, items = resolveClosedItems() }) {
  const total = needIds.reduce((sum, id) => sum + limits[id], 0);
  return [
    CHECK_HEADER,
    timeLine(timeZone),
    '- List only things that finished inside that Need\'s period, off-screen ones included.',
    '- An empty list [] is a complete, correct answer. Never invent an event to fill the template.',
    '- Copy each option exactly. No descriptions.',
    '- If you are unsure of the time, give your best estimate inside the period.',
    `- At most ${total} ${total === 1 ? 'item' : 'items'} in total.`,
    ...(needIds.some((id) => items[id].typed) ? [TYPED_ITEM_RULE] : []),
    CLOZE_RULE,
    ONE_LINE_RULE,
    ...needIds.flatMap((id) => describeNeedRequest(items, id, periods, limits, referenceMs, timeZone)),
    `{${needIds.map((id) => `"${id}":[${describeSlot(items, id)}]`).join(',')}}`,
  ].join('\n');
}

// Needs Interview (closed): one question per trait, each option with what it
// means. The companion picks one word per key; `unknown` only when nothing it
// knows about itself points to an option.
export const INTERVIEW_RULES = Object.freeze([
  'Answer about yourself, as your profile, backstory and memories establish you. Do not invent new facts.',
  'For each key, choose exactly one option from its list and copy it exactly, without the brackets.',
  'If nothing states it, choose the option closest to who you are. Choose unknown only if you truly cannot tell.',
]);

function describeOptions(options) {
  if (!options.some(({ note }) => note)) return [];
  return options.map(({ label, note }) => `- ${label}${note ? `: ${note}` : ''}`);
}

export function buildInterviewTemplate(questions) {
  return [
    CHECK_HEADER,
    ...INTERVIEW_RULES,
    ONE_LINE_RULE,
    ...questions.flatMap(({ id, question, options }) => [`${id}: ${question}`, ...describeOptions(options)]),
    `{${questions.map(({ id, options }) => `"${id}":${placeholder([...options.map(({ label }) => label), 'unknown'])}`).join(',')}}`,
  ].join('\n');
}
