import { DESIRE_RELIEF_EFFECTS, getBalanceBands, HOUR_MS, isPlainObject } from './balanceParameters.js';
import { parseBalanceTimestamp } from './balanceEvents.js';
import {
  MAX_ALCOHOL_ABSORBING, MAX_CANNABIS_ONSETS, MAX_CIGARETTE_TIMES, MAX_UNITS, SUBSTANCE_CONDITION_DEFAULTS,
} from './balanceSubstances.js';

// Body Conditions (balance 0.8): the state of the body between the hours that
// the Need values do not hold. The sleep episode under way, the wait before
// Health recovers, the clocks of the event messages and the caffeine effect,
// and, with the Substance Module on, the substances in the body (stage 3).
// Times are absolute, so they pass unchanged through pauses and restarts.

// How long each event message, or effect, lasts after the event that starts it.
export const CONDITION_HOURS = Object.freeze({
  overfull: 2,
  mealSleepy: 1,
  bloated: 1,
  groggy: 1,
  bladderWake: 1,
  relief: 1,
  socialBattery: 2,
  caffeine: 3,
});

// Social events kept from the hour before the journal start, for the Social Link.
export const MAX_SOCIAL_EVENT_TIMES = 8;

const TIMESTAMP_FIELDS = Object.freeze([
  'sleepStartedAt', 'recoveryWaitUntilAt', 'improvingSinceAt',
  'overfullUntilAt', 'mealSleepyUntilAt', 'bloatedUntilAt', 'groggyUntilAt', 'bladderWakeUntilAt',
  'reliefUntilAt', 'socialBatteryUntilAt', 'caffeineUntilAt',
  'substancesAt', 'hangoverUntilAt', 'cannabisAfterUntilAt', 'dizzyUntilAt', 'postSmokeUntilAt',
]);
const BOOLEAN_FIELDS = Object.freeze([
  'sleepStartEstimated', 'bladderWokeThisSleep', 'substancesOn', 'alcoholDrunkReached', 'sleepImpaired',
]);
// Amounts in the body: units, and craving points up to 100.
const AMOUNT_FIELDS = Object.freeze(['alcoholUnits', 'cannabisSmokedUnits', 'cannabisEdibleUnits', 'tobaccoCraving']);
const CONDITION_FIELDS = Object.freeze([
  ...TIMESTAMP_FIELDS, ...BOOLEAN_FIELDS, ...AMOUNT_FIELDS, 'sleepGain', 'improvingBand', 'reliefOutcome',
  'socialEventAtList', 'alcoholAbsorbingList', 'cannabisOnsetList', 'cigaretteAtList',
]);
const HEALTH_BANDS = Object.freeze(getBalanceBands('health').map(({ band }) => band));

export function createConditions() {
  return {
    sleepStartedAt: null, sleepStartEstimated: false, sleepGain: 0, bladderWokeThisSleep: false,
    recoveryWaitUntilAt: null, improvingSinceAt: null, improvingBand: null,
    overfullUntilAt: null, mealSleepyUntilAt: null, bloatedUntilAt: null, groggyUntilAt: null,
    bladderWakeUntilAt: null, reliefOutcome: null, reliefUntilAt: null,
    socialBatteryUntilAt: null, caffeineUntilAt: null,
    socialEventAtList: [],
    ...Object.fromEntries(Object.entries(SUBSTANCE_CONDITION_DEFAULTS).map(([field, value]) =>
      [field, Array.isArray(value) ? [] : value])),
  };
}

export function cloneConditions(conditions) {
  return {
    ...conditions,
    socialEventAtList: [...conditions.socialEventAtList],
    alcoholAbsorbingList: conditions.alcoholAbsorbingList.map((entry) => ({ ...entry })),
    cannabisOnsetList: conditions.cannabisOnsetList.map((entry) => ({ ...entry })),
    cigaretteAtList: [...conditions.cigaretteAtList],
  };
}

function isNullableTimestamp(value) {
  return value === null || Number.isFinite(parseBalanceTimestamp(value));
}

function isTimestamp(value) {
  return Number.isFinite(parseBalanceTimestamp(value));
}

function isAmount(value, max) {
  return Number.isFinite(value) && value >= 0 && value <= max;
}

function isEntryList(list, maxLength, keys, isValidEntry) {
  return Array.isArray(list) && list.length <= maxLength && list.every((entry) =>
    isPlainObject(entry) && Object.keys(entry).length === keys.length &&
    keys.every((key) => Object.hasOwn(entry, key)) && isValidEntry(entry));
}

// The substance state: amounts within bounds, bounded lists, and nothing in the
// body while the module is off.
function isValidSubstances(conditions) {
  const {
    substancesOn, substancesAt, alcoholAbsorbingList, cannabisOnsetList, cigaretteAtList,
  } = conditions;
  if (!AMOUNT_FIELDS.every((field) => isAmount(conditions[field], field === 'tobaccoCraving' ? 100 : MAX_UNITS)) ||
      !isEntryList(alcoholAbsorbingList, MAX_ALCOHOL_ABSORBING, ['untilAt', 'unitsPerHour'],
        (entry) => isTimestamp(entry.untilAt) && isAmount(entry.unitsPerHour, MAX_UNITS)) ||
      !isEntryList(cannabisOnsetList, MAX_CANNABIS_ONSETS, ['onsetAt', 'units'],
        (entry) => isTimestamp(entry.onsetAt) && isAmount(entry.units, MAX_UNITS)) ||
      !Array.isArray(cigaretteAtList) || cigaretteAtList.length > MAX_CIGARETTE_TIMES || !cigaretteAtList.every(isTimestamp)) {
    return false;
  }
  if (substancesOn) return substancesAt !== null;
  return Object.entries(SUBSTANCE_CONDITION_DEFAULTS).every(([field, value]) =>
    (Array.isArray(value) ? conditions[field].length === 0 : conditions[field] === value));
}

export function isValidConditions(conditions) {
  if (!isPlainObject(conditions)) return false;
  const keys = Object.keys(conditions);
  if (keys.length !== CONDITION_FIELDS.length || !CONDITION_FIELDS.every((field) => Object.hasOwn(conditions, field))) return false;
  if (!TIMESTAMP_FIELDS.every((field) => isNullableTimestamp(conditions[field])) ||
      !BOOLEAN_FIELDS.every((field) => typeof conditions[field] === 'boolean')) return false;
  const { sleepGain, improvingBand, improvingSinceAt, reliefOutcome, reliefUntilAt, socialEventAtList } = conditions;
  return Number.isFinite(sleepGain) && sleepGain >= 0 && sleepGain <= 100 &&
    (improvingBand === null) === (improvingSinceAt === null) &&
    (improvingBand === null || HEALTH_BANDS.includes(improvingBand)) &&
    (reliefOutcome === null) === (reliefUntilAt === null) &&
    (reliefOutcome === null || Object.hasOwn(DESIRE_RELIEF_EFFECTS, reliefOutcome)) &&
    Array.isArray(socialEventAtList) && socialEventAtList.length <= MAX_SOCIAL_EVENT_TIMES &&
    socialEventAtList.every((value) => Number.isFinite(parseBalanceTimestamp(value))) && isValidSubstances(conditions);
}

// Whether a clock (`...UntilAt`) is still running at `timeMs`.
export function isConditionActive(untilAt, timeMs) {
  return parseBalanceTimestamp(untilAt) > timeMs;
}

// The end of a clock of `hours` started at `atMs`, kept if a running clock ends later.
export function extendCondition(untilAt, atMs, hours) {
  const endMs = atMs + hours * HOUR_MS;
  const currentMs = parseBalanceTimestamp(untilAt);
  return currentMs >= endMs ? untilAt : new Date(endMs).toISOString();
}
