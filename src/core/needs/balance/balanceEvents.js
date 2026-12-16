import {
  BEVERAGE_FACTORS, CANNABIS_DOSE_UNITS, CANNABIS_METHODS, DESIRE_AROUSAL_CAUSES, DESIRE_AROUSAL_EFFECTS, DESIRE_COOLED_EFFECTS, DESIRE_RELIEF_CAUSES,
  DESIRE_RELIEF_EFFECTS, DESIRE_SOCIAL_LINK_EFFECTS, HEALTH_EFFECTS, HYDRATION_POINTS_PER_ML, HYGIENE_CARE_EFFECTS,
  HYGIENE_PARTIAL_CAP, HYGIENE_SOILED_CAUSES, HYGIENE_SOILED_EFFECTS, isPlainObject, MEAL_EFFECTS, NEUTRAL_TRAIT_PROFILE,
  resolveDesireReliefWeight, resolveDeteriorationWeight, SLEEP_STATES, SOCIAL_EFFECTS,
} from './balanceParameters.js';

const UTC_ISO = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

export function parseBalanceTimestamp(value) {
  if (typeof value !== 'string' || !UTC_ISO.test(value)) return NaN;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return NaN;
  const canonical = new Date(timestamp).toISOString();
  return value === canonical || value === canonical.replace('.000Z', 'Z') ? timestamp : NaN;
}

// Event types in the order they apply when they share an instant: a sleep
// transition first, then the Substance Module turning on or off, sweat before
// the bath that washes it, a rise in desire before its relief, and a cigarette
// after the meal, coffee or drink that triggered it (P38).
const EVENT_RULES = {
  // `origin: 'estimated'` marks the transition the app places at the start of a
  // period from a Sleep State answer: its time is not the companion's (P21).
  sleep_state: {
    needId: null, keys: ['sleepState', 'origin'],
    valid: ({ sleepState, origin }) => SLEEP_STATES.includes(sleepState) && (origin === undefined || origin === 'estimated'),
  },
  // Written by the app when the person turns the Substance Module on or off (P30).
  substance_module: { needId: null, keys: ['enabled'], valid: ({ enabled }) => typeof enabled === 'boolean' },
  hygiene_soiled: {
    needId: 'hygiene', keys: ['cause', 'magnitude'],
    valid: ({ cause, magnitude }) => HYGIENE_SOILED_CAUSES.includes(cause) && Object.hasOwn(HYGIENE_SOILED_EFFECTS, magnitude),
  },
  hygiene: {
    needId: 'hygiene', keys: ['category'],
    valid: ({ category }) => category === 'full_bath' || Object.hasOwn(HYGIENE_CARE_EFFECTS, category),
  },
  drink: {
    needId: 'hydration', keys: ['beverageType', 'volumeMl'],
    valid: ({ beverageType, volumeMl }) => Object.hasOwn(BEVERAGE_FACTORS, beverageType) &&
      Number.isFinite(volumeMl) && volumeMl > 0 && volumeMl <= Number.MAX_SAFE_INTEGER,
  },
  urination: { needId: 'bladder', keys: [], valid: () => true },
  meal: { needId: 'satiety', keys: ['mealSize'], valid: ({ mealSize }) => Object.hasOwn(MEAL_EFFECTS, mealSize) },
  desire_arousal: {
    needId: 'desire', keys: ['cause', 'magnitude'],
    valid: ({ cause, magnitude }) => DESIRE_AROUSAL_CAUSES.includes(cause) && Object.hasOwn(DESIRE_AROUSAL_EFFECTS, magnitude),
  },
  desire_relief: {
    needId: 'desire', keys: ['cause', 'satisfaction'],
    valid: ({ cause, satisfaction }) => DESIRE_RELIEF_CAUSES.includes(cause) &&
      Object.hasOwn(DESIRE_RELIEF_EFFECTS, satisfaction),
  },
  desire_cooled: {
    needId: 'desire', keys: ['magnitude'], valid: ({ magnitude }) => Object.hasOwn(DESIRE_COOLED_EFFECTS, magnitude),
  },
  social: {
    needId: 'social', keys: ['socialEffect'], valid: ({ socialEffect }) => Object.hasOwn(SOCIAL_EFFECTS, socialEffect),
  },
  health_change: {
    needId: 'health', keys: ['category'], valid: ({ category }) => Object.hasOwn(HEALTH_EFFECTS, category),
  },
  // Substances (stage 3): no Need of their own; the Body Conditions keep them.
  cannabis_use: {
    needId: null, keys: ['method', 'dose'],
    valid: ({ method, dose }) => CANNABIS_METHODS.includes(method) && Object.hasOwn(CANNABIS_DOSE_UNITS, dose),
  },
  tobacco_use: { needId: null, keys: [], valid: () => true },
};

const EVENT_ORDER = Object.keys(EVENT_RULES);
const COMMON_KEYS = ['type', 'occurredAt', 'status', 'eventId'];

function normalizeEvent(event, windowStartMs, windowEndMs) {
  if (!isPlainObject(event) || typeof event.type !== 'string' || !Object.hasOwn(EVENT_RULES, event.type) ||
      (event.status !== undefined && event.status !== 'completed')) return null;
  const occurredAtMs = parseBalanceTimestamp(event.occurredAt);
  if (!(occurredAtMs >= windowStartMs && occurredAtMs < windowEndMs)) return null;
  const rule = EVENT_RULES[event.type];
  if (rule.keys.some((key) => event[key] !== undefined && !['string', 'number', 'boolean'].includes(typeof event[key])) ||
      Object.keys(event).some((key) => !COMMON_KEYS.includes(key) && !rule.keys.includes(key)) ||
      !rule.valid(event)) return null;

  const occurredAt = new Date(occurredAtMs).toISOString();
  const idFields = event.type === 'sleep_state' ? [event.sleepState] : rule.keys.map((key) => event[key]);
  const sourceEventId = JSON.stringify([event.type, occurredAt, ...idFields]);
  return { ...event, occurredAt, occurredAtMs, sourceEventId, needId: rule.needId };
}

function compareSameType(a, b) {
  if (a.type === 'health_change' && b.type === 'health_change') {
    const signOrder = Math.sign(HEALTH_EFFECTS[a.category]) - Math.sign(HEALTH_EFFECTS[b.category]);
    if (signOrder !== 0) return signOrder;
  }
  return a.sourceEventId < b.sourceEventId ? -1 : (a.sourceEventId > b.sourceEventId ? 1 : 0);
}

export function collectBalanceEvents(events, windowStartMs, windowEndMs, includeEvent) {
  const normalized = [];
  const seen = new Map();
  let duplicateEventCount = 0;
  let rejectedEventCount = 0;
  for (const event of events) {
    const valid = normalizeEvent(event, windowStartMs, windowEndMs);
    if (!valid) rejectedEventCount += 1;
    else if (includeEvent(valid)) {
      if (seen.has(valid.sourceEventId)) {
        duplicateEventCount += 1;
        const existingIndex = seen.get(valid.sourceEventId);
        if (valid.type === 'sleep_state' && normalized[existingIndex].origin === 'estimated' && valid.origin === undefined) {
          normalized[existingIndex] = valid;
        }
      } else {
        seen.set(valid.sourceEventId, normalized.length);
        normalized.push(valid);
      }
    }
  }

  normalized.sort((a, b) => a.occurredAtMs - b.occurredAtMs ||
    EVENT_ORDER.indexOf(a.type) - EVENT_ORDER.indexOf(b.type) ||
    compareSameType(a, b));

  return { normalized, duplicateEventCount, rejectedEventCount };
}

// Effect of an accepted event on its Need. `traits` weighs reported Health
// deteriorations (`generalHealth`) and Desire decreases (`desireRelief`).
export function getActivityEffect(event, currentValue, traits = NEUTRAL_TRAIT_PROFILE) {
  switch (event.type) {
    case 'hygiene': return event.category === 'full_bath'
      ? { rawDelta: 100 - currentValue }
      : { rawDelta: HYGIENE_CARE_EFFECTS[event.category], upperCap: HYGIENE_PARTIAL_CAP };
    case 'drink': return { rawDelta: event.volumeMl * HYDRATION_POINTS_PER_ML * BEVERAGE_FACTORS[event.beverageType] };
    case 'urination': return { rawDelta: -currentValue };
    case 'meal': return { rawDelta: MEAL_EFFECTS[event.mealSize] };
    case 'hygiene_soiled': return { rawDelta: HYGIENE_SOILED_EFFECTS[event.magnitude] };
    case 'desire_arousal': return { rawDelta: DESIRE_AROUSAL_EFFECTS[event.magnitude] };
    case 'desire_relief': {
      const effect = DESIRE_RELIEF_EFFECTS[event.satisfaction];
      return { rawDelta: effect < 0 ? effect * resolveDesireReliefWeight(traits) : effect };
    }
    case 'desire_cooled': return { rawDelta: DESIRE_COOLED_EFFECTS[event.magnitude] };
    case 'social': return { rawDelta: SOCIAL_EFFECTS[event.socialEffect] };
    case 'health_change': {
      const effect = HEALTH_EFFECTS[event.category];
      return { rawDelta: effect < 0 ? effect * resolveDeteriorationWeight(traits) : effect };
    }
    default: throw new TypeError('Unknown Balance Event.');
  }
}

// What a Desire event adds to Social through the Social Link (0 for none).
export function getSocialLinkEffect(event) {
  return DESIRE_SOCIAL_LINK_EFFECTS[event.type]?.[event.cause] ?? 0;
}
