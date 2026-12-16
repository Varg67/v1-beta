import { FUNCTIONAL_TRAITS } from './balance/balanceParameters.js';

const TRAIT_QUESTIONS = Object.freeze({
  sleepRequirementHours: 'usual hours of sleep needed to feel rested',
  bathingHabit: 'usual preference for a full bath or shower',
  thirstSensitivity: 'how readily you notice thirst',
  bladderSensitivity: 'how readily you notice bladder pressure',
  hungerSensitivity: 'how readily you notice hunger',
  libido: 'usual intensity of desire, expressed only as an abstract category',
  socialNeedIntensity: 'usual frequency of desired meaningful social contact',
  recoveryCapacity: 'usual capacity for recovery from ordinary physical setbacks in the fictional setting',
});

export function getMissingBalanceTraits(traitProfile, adultContextConfirmed) {
  return Object.keys(TRAIT_QUESTIONS).filter((name) =>
    (name !== 'libido' || adultContextConfirmed === true) &&
    !FUNCTIONAL_TRAITS[name].includes(traitProfile[name]));
}

export function buildBalanceInterviewPrompt(names) {
  return [
    'Report only established traits of your fictional companion. Omit any answer you cannot confirm.',
    'Return one JSON object with exactly the requested keys and listed values. Sleep requirement is a number of hours from the list; other answers are categorical strings.',
    'Do not provide a diagnosis, personal narrative, explicit details, multipliers, rates, or deltas.',
    ...names.map((name) =>
      `${name}: ${FUNCTIONAL_TRAITS[name].join(' | ')} (${TRAIT_QUESTIONS[name]})`),
  ].join('\n');
}

export function acceptBalanceInterviewResponse(traitProfile, names, response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return { ...traitProfile };
  return Object.fromEntries([
    ...Object.entries(traitProfile),
    ...names.filter((name) => Object.hasOwn(response, name) && FUNCTIONAL_TRAITS[name].includes(response[name]))
      .map((name) => [name, response[name]]),
  ]);
}
