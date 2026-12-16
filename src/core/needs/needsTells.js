import { isConditionActive } from './balance/balanceConditions.js';
import { parseBalanceTimestamp } from './balance/balanceEvents.js';
import {
  ALCOHOL_LEVELS, CANNABIS_LEVELS, HOUR_MS, resolveBalanceBand, SUBSTANCE_IDS, TOBACCO_LEVELS,
} from './balance/balanceParameters.js';
import { levelIndexOf, resolveLevelEndMs, resolveSubstanceLevels } from './balance/balanceSubstances.js';
import { isNeedBand, NEED_TELL_TTL_HOURS, resolveBandSeverity } from './needsDefinitions.js';
import { resolveWarningLevel, WARNING_IDS } from './needsWarnings.js';

// Need Status Tells (balance 0.8): each Need has two Tell keys. `needs.<needId>`
// carries the warning of its bands (at most one per Need), and
// `needs.<needId>.event` carries its Event Tell, a message of fixed duration
// started by an event (stage 2), so both can be in place at once.
// With the Substance Module on, each substance has its own key too,
// `needs.<substanceId>` (P15, stage 3).
// Texts state a condition without numbers or instructions, and Social never
// points at the person.

const WARNING_TEXTS = Object.freeze({
  energy: { low: 'You feel tired.', critical: 'You feel exhausted.' },
  health: {
    slightly_unwell: 'You feel slightly under the weather.',
    unwell: 'You feel physically unwell.',
    debilitated: 'You feel weak and quite unwell.',
    critical: 'You feel very unwell.',
  },
  satiety: { peckish: 'You are beginning to feel hungry.', hungry: 'You feel hungry.', very_hungry: 'You feel very hungry.' },
  hydration: {
    thirsty: 'You are beginning to feel thirsty.', very_thirsty: 'You feel thirsty.', severely_depleted: 'You feel very thirsty.',
  },
  bladder: {
    pressing: 'You are starting to need the bathroom.',
    urgent: 'Your bladder feels full.',
    bursting: 'Your bladder feels very full.',
  },
  desire: {
    elevated: 'You notice a heightened sense of desire.',
    intense: 'You notice that your desire is particularly strong.',
  },
  hygiene: {
    needs_freshening: 'You feel a little less fresh than usual.',
    unclean: 'You feel like you need a wash.',
    very_unclean: 'You feel in real need of a bath or shower.',
  },
  social: {
    seeking_connection: 'You feel like spending some time with people you enjoy.',
    socially_unsatisfied: 'You miss having good company.',
    very_unsatisfied: 'You have been missing meaningful company for a while.',
  },
});

// The first Social warning follows the companion's `socialPreference`.
const SOCIAL_FIRST_TEXTS = Object.freeze({
  one_to_one: 'You feel like a good one-on-one conversation with someone you enjoy.',
  small_group: 'You feel like spending time with a few people you enjoy.',
  large_group: 'You feel like being around a lively group of people.',
  flexible: WARNING_TEXTS.social.seeking_connection,
});

// Warnings told once per change, without renewal.
const UNRENEWED_WARNINGS = Object.freeze({ desire: ['elevated'] });

// Event Tells: each lasts while its Body Condition clock runs (`until`), is
// never renewed, and has a severity on the scale of the Need Grades. Only the
// bladder that wakes the companion weighs like a warning (`urgent`). Energy's
// sleepiness from a substance lasts while the substance stays at its level
// (`resolve`, P35).
const EVENT_TELLS = Object.freeze({
  energy: {
    substance_sleepy: { text: 'You feel sleepy.', resolve: resolveSubstanceSleepyUntilAt },
    groggy: { text: 'You feel groggy.', until: 'groggyUntilAt' },
    meal_sleepy: { text: 'You feel a little sleepy after that big meal.', until: 'mealSleepyUntilAt' },
  },
  health: {},
  satiety: { overfull: { text: 'You feel uncomfortably full.', until: 'overfullUntilAt' } },
  hydration: { bloated: { text: 'You feel bloated from drinking so much.', until: 'bloatedUntilAt' } },
  bladder: {
    bladder_wake: { text: 'A full bladder pulls you out of sleep, needing the bathroom.', until: 'bladderWakeUntilAt', severity: 3 },
  },
  desire: {
    relief_full: { text: 'You feel relaxed and satisfied.', until: 'reliefUntilAt', outcome: 'full' },
    relief_partial: { text: 'You feel only partly satisfied.', until: 'reliefUntilAt', outcome: 'partial' },
    relief_none: { text: 'You still feel unsatisfied.', until: 'reliefUntilAt', outcome: 'none' },
  },
  hygiene: {},
  social: { social_battery: { text: 'You feel like having some time to yourself.', until: 'socialBatteryUntilAt' } },
  alcohol: { hangover: { text: 'You have a hangover.', until: 'hangoverUntilAt' } },
  cannabis: { after: { text: 'You feel a little drowsy as the effect wears off.', until: 'cannabisAfterUntilAt' } },
  tobacco: { dizzy: { text: 'You feel a bit dizzy from smoking too much.', until: 'dizzyUntilAt' } },
});

// Substance Module (stage 3): the level of each substance. Alcohol and cannabis
// levels last while the level holds (P36); tobacco's craving levels are
// warnings, renewed like those of the Needs (P41).
const SUBSTANCE_LEVEL_TEXTS = Object.freeze({
  alcohol: {
    buzzed: 'You feel a little buzzed.', tipsy: 'You feel tipsy.', drunk: 'You feel drunk.',
    wasted: 'You feel very drunk and unsteady.',
  },
  cannabis: {
    mellow: 'You feel mellow and relaxed.', high: 'You feel high.', stoned: 'You feel very stoned.',
    too_high: 'You feel uncomfortably high.',
  },
  tobacco: {
    urge: 'You feel like having a cigarette.', craving: 'You really want a cigarette.',
    strong_craving: 'You are craving a cigarette.', intense_craving: 'You badly need a cigarette.',
  },
});
const SUBSTANCE_LEVELS = Object.freeze({ alcohol: ALCOHOL_LEVELS, cannabis: CANNABIS_LEVELS, tobacco: TOBACCO_LEVELS });
// Severity of the four levels of a substance (P36).
const SUBSTANCE_LEVEL_SEVERITY = Object.freeze([1, 1, 2, 3]);
// Levels that make the companion sleepy (P35).
const SLEEPY_LEVELS = Object.freeze({ alcohol: 'drunk', cannabis: 'stoned' });

function isSubstance(subjectId) {
  return SUBSTANCE_IDS.includes(subjectId);
}

// The end of a substance level of `levelName` or above, as a whole minute, or null if 0s remaining.
function levelEndAt(conditions, substanceId, levelName, currentTimeMs, traits) {
  const endMs = resolveLevelEndMs(conditions, substanceId, levelName, currentTimeMs, traits);
  return endMs > currentTimeMs ? new Date(Math.ceil(endMs / 60_000) * 60_000).toISOString() : null;
}

// While alcohol is at `drunk` or above, or cannabis at `stoned` or above: until
// the later of the two ends, unless caffeine masks sleepiness. Null otherwise.
function resolveSubstanceSleepyUntilAt({ conditions, currentTimeMs, traits, asleep = false }) {
  if (!conditions.substancesOn || isConditionActive(conditions.caffeineUntilAt, currentTimeMs)) return null;
  const levels = resolveSubstanceLevels(conditions, currentTimeMs, traits, { asleep });
  const ends = Object.entries(SLEEPY_LEVELS)
    .filter(([substanceId, level]) => levels[substanceId] !== null &&
      levelIndexOf(substanceId, levels[substanceId]) >= levelIndexOf(substanceId, level))
    .map(([substanceId, level]) => levelEndAt(conditions, substanceId, level, currentTimeMs, traits))
    .filter((untilAt) => untilAt !== null);
  return ends.length ? new Date(Math.max(...ends.map(Date.parse))).toISOString() : null;
}
const EVENT_TELL_SEVERITY = 1;

// Health's course (stage 2): "starting to feel better" takes the place of the
// band's text from the end of the recovery wait, while Health stays in that
// band, preserving its severity; its id carries the band, so it weighs like it.
// "Much better now" takes the place of the retraction when Health leaves the warnings (P12, P25).
const IMPROVING_PREFIX = 'improving_';
const IMPROVING_TEXTS = Object.freeze({
  slightly_unwell: 'You are starting to feel a little better.',
  unwell: 'You still feel unwell, though you are starting to feel a little better.',
  debilitated: 'You still feel quite unwell, though you are starting to feel a little better.',
  critical: 'You still feel very unwell, though you are starting to feel a little better.',
});
const RECOVERED_ID = 'recovered';
const RECOVERED_TEXT = 'You feel much better now.';
const RECOVERED_HOURS = 6;
const IMPROVING_IDS = Object.freeze(WARNING_IDS.health.map((band) => `${IMPROVING_PREFIX}${band}`));

// Warnings that may start or worsen while the companion sleeps: only what would
// wake a person. Any other warning waits for waking, so the companion is never
// prompted to get up for a bath, company or a mild hunger. The bladder wakes
// the companion at 85 with its own message; `bursting` still goes out.
const TOLD_ASLEEP = Object.freeze({
  energy: WARNING_IDS.energy,
  health: ['debilitated', 'critical', `${IMPROVING_PREFIX}debilitated`, `${IMPROVING_PREFIX}critical`],
  satiety: ['very_hungry'],
  hydration: ['severely_depleted'],
  bladder: ['bursting', 'bladder_wake'],
  desire: [],
  hygiene: [],
  social: [],
  // No substance message goes out to a sleeping companion.
  alcohol: [],
  cannabis: [],
  tobacco: [],
});

// Whether `tellId` may start or worsen while the companion sleeps (null: nothing told).
export function isToldAsleep(needId, tellId) {
  return tellId === null || TOLD_ASLEEP[needId].includes(tellId);
}

// Whether `tellId` is a warning of the Need (a band, or Health's improvement of
// one): a warning in place makes the Need be asked every cycle (P19).
export function isWarningTellId(needId, tellId) {
  if (isSubstance(needId)) return needId === 'tobacco' && TOBACCO_LEVELS.includes(tellId);
  return WARNING_IDS[needId].includes(tellId) || (needId === 'health' && IMPROVING_IDS.includes(tellId));
}

// Whether `tellId` is an Event Tell of the Need, as its event key carries it.
export function isEventTellId(needId, tellId) {
  return !isSubstance(needId) && Object.hasOwn(EVENT_TELLS, needId) && typeof tellId === 'string' &&
    Object.hasOwn(EVENT_TELLS[needId], tellId);
}

// Whether `tellId` names a Tell Candidate of the Need or substance, as a record stores it.
export function isTellId(needId, tellId) {
  if (isSubstance(needId)) {
    return typeof tellId === 'string' && (SUBSTANCE_LEVELS[needId].includes(tellId) || Object.hasOwn(EVENT_TELLS[needId], tellId));
  }
  if (!Object.hasOwn(WARNING_IDS, needId) || typeof tellId !== 'string') return false;
  return (WARNING_IDS[needId].includes(tellId) && isNeedBand(needId, tellId)) || isWarningTellId(needId, tellId) ||
    Object.hasOwn(EVENT_TELLS[needId], tellId) || (needId === 'health' && tellId === RECOVERED_ID);
}

// Severity of a Tell Candidate on the global scale of the Need Grades (0
// optimal to 4 critical): it orders the sends of a run across Needs and decides
// what a held worsening is.
export function resolveTellSeverity(needId, tellId) {
  if (isSubstance(needId) && SUBSTANCE_LEVELS[needId].includes(tellId)) {
    return SUBSTANCE_LEVEL_SEVERITY[SUBSTANCE_LEVELS[needId].indexOf(tellId)];
  }
  if (isSubstance(needId)) return EVENT_TELLS[needId][tellId]?.severity ?? EVENT_TELL_SEVERITY;
  if (WARNING_IDS[needId].includes(tellId)) return resolveBandSeverity(needId, tellId);
  if (needId === 'health' && IMPROVING_IDS.includes(tellId)) {
    return resolveBandSeverity('health', tellId.slice(IMPROVING_PREFIX.length));
  }
  return EVENT_TELLS[needId][tellId]?.severity ?? EVENT_TELL_SEVERITY;
}

// Whether told `tellId` is worse than `referenceTellId`. Nothing told (null) is
// never worse; anything told is worse than nothing.
export function isWorseTell(needId, tellId, referenceTellId) {
  if (tellId === null) return false;
  return referenceTellId === null || resolveTellSeverity(needId, tellId) > resolveTellSeverity(needId, referenceTellId);
}

function warningText(needId, tellId, traits) {
  if (needId === 'social' && tellId === 'seeking_connection') return SOCIAL_FIRST_TEXTS[traits.socialPreference];
  return WARNING_TEXTS[needId][tellId];
}

// TTL of a message that lasts until `untilMs`: whole hours, rounded up, at least one (P14).
function remainingHours(untilMs, currentTimeMs) {
  return Math.max(1, Math.ceil((untilMs - currentTimeMs) / HOUR_MS));
}

function describeEventTell(tellId, text, untilAt, currentTimeMs) {
  return { tellId, text, ttlHours: remainingHours(Date.parse(untilAt), currentTimeMs), renewed: false, untilAt };
}

// The end of an Event Tell running at `context.currentTimeMs` (or `eventReferenceMs`), or null.
function eventTellUntilAt(tell, context) {
  const { conditions, currentTimeMs, eventReferenceMs } = context;
  if (tell.resolve) return tell.resolve(context);
  if (tell.outcome !== undefined && conditions.reliefOutcome !== tell.outcome) return null;
  const untilAt = conditions[tell.until];
  const untilMs = parseBalanceTimestamp(untilAt);
  const active = eventReferenceMs !== undefined ? untilMs >= eventReferenceMs : untilMs > currentTimeMs;
  return active ? untilAt : null;
}

// The Event Tells of a Need running at `context.currentTimeMs`, in priority order.
function activeEventTells(needId, context) {
  return Object.entries(EVENT_TELLS[needId]).flatMap(([tellId, tell]) => {
    if (context.asleep && !isToldAsleep(needId, tellId)) return [];
    const untilAt = eventTellUntilAt(tell, context);
    return untilAt === null ? [] : [describeEventTell(tellId, tell.text, untilAt, context.currentTimeMs)];
  });
}

// The level message of alcohol or cannabis, lasting while the level holds (P36),
// or the craving warning of tobacco (P41).
function describeSubstanceLevel(substanceId, level, context) {
  const text = SUBSTANCE_LEVEL_TEXTS[substanceId][level];
  if (substanceId === 'tobacco') return { tellId: level, text, ttlHours: NEED_TELL_TTL_HOURS, renewed: true };
  const untilAt = levelEndAt(context.conditions, substanceId, level, context.currentTimeMs, context.traits);
  return untilAt === null ? null : describeEventTell(level, text, untilAt, context.currentTimeMs);
}

// The Tell Candidate of a substance: nothing with the module off; else its level,
// before the hangover or the drowsy hour after cannabis, and tobacco's
// dizziness before its craving.
function resolveSubstanceChoice(substanceId, context) {
  if (!context.conditions.substancesOn) return null;
  const level = resolveSubstanceLevels(context.conditions, context.currentTimeMs, context.traits,
    { asleep: Boolean(context.asleep) })[substanceId];
  const events = activeEventTells(substanceId, context);
  if (substanceId === 'tobacco' && events.length) return events[0];
  if (level !== null) return describeSubstanceLevel(substanceId, level, context) ?? events[0] ?? null;
  return events[0] ?? null;
}

// "Much better now", sent once Health leaves the warnings after a warning was
// told, and kept until it expires.
function recoveredTell(need, currentTimeMs) {
  const last = need?.lastCommunicatedTellId ?? null;
  if (last !== null && isWarningTellId('health', last)) {
    return describeEventTell(RECOVERED_ID, RECOVERED_TEXT, new Date(currentTimeMs + RECOVERED_HOURS * HOUR_MS).toISOString(),
      currentTimeMs);
  }
  if (last === RECOVERED_ID && Date.parse(need.tellExpiresAt) > currentTimeMs) {
    return describeEventTell(RECOVERED_ID, RECOVERED_TEXT, need.tellExpiresAt, currentTimeMs);
  }
  return null;
}

function describeWarning(needId, tellId, traits) {
  return {
    tellId,
    text: warningText(needId, tellId, traits),
    ttlHours: NEED_TELL_TTL_HOURS,
    renewed: !(UNRENEWED_WARNINGS[needId] ?? []).includes(tellId),
  };
}

// A Tell Candidate by its id: `{ tellId, text, ttlHours, renewed, untilAt? }`,
// or null for an Event Tell no longer running. `context` holds the resolved
// traits, the Body Conditions, the current time and the Need's record state.
export function describeTell(needId, tellId, context) {
  if (isSubstance(needId)) {
    if (!SUBSTANCE_LEVELS[needId].includes(tellId)) {
      return activeEventTells(needId, context).find((tell) => tell.tellId === tellId) ?? null;
    }
    const current = resolveSubstanceLevels(context.conditions, context.currentTimeMs, context.traits,
      { asleep: Boolean(context.asleep) })[needId];
    // A level message is held only while that level or a higher one holds.
    if (needId !== 'tobacco' && (current === null || levelIndexOf(needId, current) < levelIndexOf(needId, tellId))) return null;
    return describeSubstanceLevel(needId, tellId, context);
  }
  if (WARNING_IDS[needId].includes(tellId)) return describeWarning(needId, tellId, context.traits);
  if (needId === 'health' && IMPROVING_IDS.includes(tellId)) {
    const band = tellId.slice(IMPROVING_PREFIX.length);
    return { ...describeWarning(needId, band, context.traits), tellId, text: IMPROVING_TEXTS[band] };
  }
  if (needId === 'health' && tellId === RECOVERED_ID) return recoveredTell(context.need, context.currentTimeMs);
  return activeEventTells(needId, context).find((tell) => tell.tellId === tellId) ?? null;
}

// Health's candidate: its warning, told as an improvement while the band is
// the one Health had when the wait ended and a warning is in place; or "much
// better now" when Health leaves the warnings.
function resolveHealthChoice(warning, value, context) {
  if (warning === null) return recoveredTell(context.need, context.currentTimeMs);
  const { conditions, need } = context;
  const last = need?.lastCommunicatedTellId ?? null;
  const improving = conditions.improvingBand !== null && conditions.improvingBand === resolveBalanceBand('health', value) &&
    conditions.improvingBand === warning && last !== null && isWarningTellId('health', last);
  return describeTell('health', improving ? `${IMPROVING_PREFIX}${warning}` : warning, context);
}

// The band Tell of a Need at `value` (its warning, or Health's course), or of
// a substance, or null when nothing is told. `context` holds the resolved
// traits, the local hour and the Warning Shifts (see resolveWarningLevel), the
// Body Conditions, the current time and the Need's record state (`need`).
// A Need's Event Tells go on their own key (resolveEventChoice).
export function resolveTellChoice(needId, value, context) {
  if (isSubstance(needId)) return resolveSubstanceChoice(needId, context);
  const warning = resolveWarningLevel(needId, value, context.traits, {
    ...context,
    activeTellId: context.activeTellId ?? context.need?.lastCommunicatedTellId ?? null,
  });
  if (needId === 'health') return resolveHealthChoice(warning, value, context);
  return warning === null ? null : describeWarning(needId, warning, context.traits);
}

// The Event Tell of a Need running now, first in priority order, or null. It
// is told on `needs.<needId>.event`, beside the band warning.
export function resolveEventChoice(needId, context) {
  if (isSubstance(needId)) return null;
  return activeEventTells(needId, context)[0] ?? null;
}
