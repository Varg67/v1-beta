'use strict';

(() => {
  const { request, readFile } = workshopBridge;
  const STATE_PATH = 'needs-state.json';
  const INTERVIEW_ACTION = 'start_needs_interview';
  const SUBSTANCE_ACTION = 'set_substance_module';
  const SEND_TELLS_ACTION = 'send_needs_tells';
  // Substance Module (stage 3): each substance by the name of its level, never
  // by an amount, mirroring the balance catalog.
  const SUBSTANCES = [
    ['alcohol', 'Alcohol', 'Sober', { buzzed: 'Buzzed', tipsy: 'Tipsy', drunk: 'Drunk', wasted: 'Very drunk' }],
    ['cannabis', 'Cannabis', 'Clear', { mellow: 'Mellow', high: 'High', stoned: 'Stoned', too_high: 'Too high' }],
    ['tobacco', 'Tobacco', 'No craving', {
      urge: 'Urge to smoke', craving: 'Craving', strong_craving: 'Strong craving', intense_craving: 'Intense craving',
    }],
  ];
  const SUBSTANCE_EXTRAS = { alcohol: ['hangoverUntilAt', 'Hangover'], tobacco: ['dizzyUntilAt', 'Dizzy'] };
  const UNCONFIRMED_FREEZE_AFTER_MS = 12 * 60 * 60_000;
  // The Needs Interview's questions, in order, and its 5-minute window,
  // mirroring needsTraits.js. The Desire traits count only for a confirmed adult.
  const INTERVIEW_TRAITS = [
    'adult', 'sleepRequirementHours', 'sleepQuality', 'chronotype', 'recoveryCapacity', 'generalHealth',
    'discomfortTolerance', 'appetite', 'hungerSensitivity', 'mealPattern', 'fluidNeed', 'thirstSensitivity',
    'drinkingHabit', 'bladderCapacity', 'bladderSensitivity', 'bathroomHabit', 'perspiration', 'bathingHabit',
    'hygieneSensitivity', 'socialNeedIntensity', 'solitudeComfort', 'socialPreference',
    'libido', 'desireAwareness', 'desireRelief',
  ];
  const DESIRE_TRAITS = ['libido', 'desireAwareness', 'desireRelief'];
  const INTERVIEW_WINDOW_MS = 5 * 60_000;
  // Each run of the Interview ends within the 1m run timeout; the window ends
  // the loop long before this many runs, which only guards against a record
  // that never leaves `in_progress`.
  const MAX_INTERVIEW_RUNS = 30;
  // Needs where a higher value is a pressure, not a better condition (NEED_POLARITY).
  const PRESSURE_NEEDS = Object.freeze(['bladder', 'desire']);
  const NEEDS = [
    ['energy', 'Energy', 'M13 2 4 14h7l-1 8 9-12h-7z'],
    ['health', 'Health', 'M12 20S3 15 3 8a4 4 0 0 1 9-1 4 4 0 0 1 9 1c0 7-9 12-9 12z'],
    ['satiety', 'Satiety', 'M4 3v5a2 2 0 0 0 4 0V3M6 10v11M16 3c-3 2-4 6-4 10h4m0-10v18'],
    ['hydration', 'Hydration', 'M12 3c-3 4-7 8-7 12a7 7 0 0 0 14 0c0-4-4-8-7-12zM8 15a4 4 0 0 0 4 4'],
    ['bladder', 'Bladder', 'M4 7c3-2 5 2 8 2s5-4 8-2v5a8 8 0 0 1-8 8 8 8 0 0 1-8-8zM12 20v2'],
    ['desire', 'Desire', 'M12 3c5 5 7 8 7 12a7 7 0 0 1-14 0c0-3 1-5 4-8 0 3 1 4 2 4 2-2 2-5 1-8z'],
    ['hygiene', 'Hygiene', 'M3 14h18M6 14v3a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-3M7 14V6a3 3 0 0 1 6 0M14 7l1 2m2-2 1 2'],
    ['social', 'Social', 'M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2m2-17a4 4 0 0 1 0 8m2 2a5 5 0 0 1 4 5v2'],
  ];
  // Mirrors NEEDS_SCHEMA_VERSION (4). A version 2 or 3 record is shown as it is:
  // the next Tick upgrades it. An earlier record waits for a new Interview.
  const RECORD_VERSIONS = [2, 3, 4];
  // What each companion error code in Needs diagnostics means (docs: the error
  // code table). Mirrors COMMUNICATION_ERROR, NEEDS_SKIP_REASON and the codes
  // the engine records for an answer it cannot use.
  const ERROR_MESSAGES = {
    INVALID_INPUT: 'The app sent an invalid request to the Workshop.',
    INVALID_RESPONSE: 'The Workshop returned an answer the app could not read.',
    EMPTY_RESPONSE: 'The companion returned an empty answer.',
    LIMIT_EXCEEDED: 'The question, message or answer was over the size limit.',
    KIN_NOT_FOUND: 'The Workshop did not find the companion.',
    PERMISSION_DENIED: 'The Workshop refused the call (permission).',
    TIMEOUT: 'The companion did not answer in time.',
    RATE_LIMITED: 'Too many calls: Kindroid asked to wait (429).',
    PLATFORM_UNAVAILABLE: 'Kindroid was unavailable (503).',
    COMMUNICATION_FAILED: 'The call to the Workshop failed.',
    UNKNOWN_OUTCOME: 'The Workshop did not confirm whether the call worked.',
    RUN_BUDGET_EXHAUSTED: 'The run ran out of time. The next run continues.',
    KIN_ROSTER_UNAVAILABLE: 'The list of attached companions was unavailable.',
    INVALID_INTERVIEW_RESPONSE: 'The interview answer had no valid option.',
    INVALID_SUBSTANCE_RESPONSE: 'The substance answer had no valid option.',
    UNCONFIRMED_POLAR_ASSESSMENT: 'The yes/no answer had no valid yes or no.',
    INVALID_CLOSED_ASSESSMENT: 'Some details of the answer were invalid and ignored.',
  };
  // Where the error happened. Mirrors DIAGNOSTIC_STAGES.
  const STAGE_LABELS = {
    interview: 'Interview',
    substance: 'Substance questions',
    polar: 'Hourly check (yes/no)',
    closed: 'Hourly check (details)',
    tell: 'Sending a message',
    retract: 'Removing a message',
  };
  // Each Need Band with its label and Need Grade (the global level that sets
  // the colour), mirroring the balance catalog. Energy keeps the global names.
  const BAND_LABELS = {
    energy: {
      optimal: ['Rested', 'optimal'], good: ['Alert', 'good'], moderate: ['Slightly tired', 'moderate'],
      low: ['Tired', 'low'], critical: ['Exhausted', 'critical'],
    },
    health: {
      healthy: ['Healthy', 'optimal'], slightly_unwell: ['Slightly unwell', 'good'], unwell: ['Unwell', 'moderate'],
      debilitated: ['Debilitated', 'low'], critical: ['Critical', 'critical'],
    },
    satiety: {
      sated: ['Sated', 'optimal'], satisfied: ['Satisfied', 'good'], peckish: ['Peckish', 'moderate'],
      hungry: ['Hungry', 'low'], very_hungry: ['Very hungry', 'critical'],
    },
    hydration: {
      well_hydrated: ['Well hydrated', 'optimal'], comfortable: ['Comfortable', 'good'], thirsty: ['Thirsty', 'moderate'],
      very_thirsty: ['Very thirsty', 'low'], severely_depleted: ['Severely depleted', 'critical'],
    },
    bladder: {
      empty: ['Empty', 'optimal'], comfortable: ['Comfortable', 'good'], pressing: ['Pressing', 'moderate'],
      urgent: ['Urgent', 'low'], bursting: ['Bursting', 'critical'],
    },
    desire: {
      minimal: ['Minimal', 'optimal'], low: ['Low', 'good'], moderate: ['Moderate', 'moderate'],
      elevated: ['Elevated', 'low'], intense: ['Intense', 'critical'],
    },
    hygiene: {
      fresh: ['Fresh', 'optimal'], comfortable: ['Comfortable', 'good'], needs_freshening: ['Needs freshening', 'moderate'],
      unclean: ['Unclean', 'low'], very_unclean: ['Very unclean', 'critical'],
    },
    social: {
      fulfilled: ['Fulfilled', 'optimal'], content: ['Content', 'good'], seeking_connection: ['Seeking connection', 'moderate'],
      socially_unsatisfied: ['Socially unsatisfied', 'low'], very_unsatisfied: ['Very unsatisfied', 'critical'],
    },
  };
  const dateFormatter = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });
  const fields = Object.fromEntries(
    ['companion', 'refresh', 'progress', 'interview', 'interview-meter', 'interview-bar', 'interview-fill',
      'interview-time', 'warning', 'list', 'updated', 'processed', 'assessed', 'answers', 'interview-state', 'asks',
      'tells', 'error'].map((id) => [id, document.getElementById('needs-' + id)]),
  );
  const rowFields = new Map();
  const substanceFields = Object.fromEntries(['panel', 'status', 'notice', 'list', 'toggle', 'warning']
    .map((id) => [id, document.getElementById('substance-' + id)]));
  const tellsFields = Object.fromEntries(['panel', 'status', 'list', 'preview', 'send', 'warning']
    .map((id) => [id, document.getElementById('tells-' + id)]));
  let roster = [];
  let companions = {};
  let readFailure = '';
  // A Needs State that cannot be read, or an invalid companion record, can only
  // be left by the Interview, which keeps a copy and starts over.
  let stateCorrupt = false;
  let rosterFailure = '';
  let interviewFailure = '';
  let interviewClickedMs = NaN;
  let substanceFailure = '';
  let busy = false;
  let substanceBusy = false;
  // "Send now" and the preview of the messages in place.
  let tellsBusy = false;
  let tellsFailure = '';
  let tellsResult = '';
  let tellsOpen = false;
  let stateKnown = false;
  let rosterKnown = false;
  let rosterRequest;
  let stateRequest;
  // A failed roster read is retried on its own, sooner at first, so a Workshop
  // that was not ready when the Screen opened does not leave the panel locked.
  const ROSTER_RETRY_MS = [2000, 4000, 8000, 15000, 30000, 60000];
  let rosterRetries = 0;
  let rosterRetryTimer;
  // A state read during the Interview is retried before the Interview counts
  // its progress as unverified.
  const STATE_READ_ATTEMPTS = 3;
  const STATE_RETRY_MS = 1500;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const otherActionBusy = () => typeof workshopBridge.isActionBusy === 'function' && workshopBridge.isActionBusy();

  function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function parseIsoTimestamp(value) {
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
  }

  function setBusyAttribute(element, isBusy) {
    if (typeof element?.setAttribute !== 'function' || typeof element?.removeAttribute !== 'function') return;
    if (isBusy) element.setAttribute('aria-busy', 'true');
    else element.removeAttribute('aria-busy');
  }

  // Bladder and Desire are pressures: for them a rise is worse.
  function showDelta(nodes, needId, change) {
    const amount = Math.round(Math.abs(change));
    if (!amount) {
      nodes.deltaShown.textContent = '';
      nodes.deltaSpoken.textContent = '';
      nodes.delta.removeAttribute('data-trend');
      nodes.delta.removeAttribute('title');
      return;
    }
    const rising = change > 0;
    const better = rising !== PRESSURE_NEEDS.includes(needId);
    const trend = better ? 'better' : 'worse';
    nodes.deltaShown.textContent = `${rising ? '↑' : '↓'} ${amount}`;
    nodes.deltaSpoken.textContent = `${rising ? 'up' : 'down'} ${amount} since the last hour, ${trend}`;
    nodes.delta.dataset.trend = trend;
    nodes.delta.title = `${rising ? 'Up' : 'Down'} ${amount} since the last hour (${trend})`;
  }

  function renderRows() {
    for (const [needId, label, path] of NEEDS) {
      const row = document.createElement('li');
      row.className = 'need-row';
      row.dataset.polarity = PRESSURE_NEEDS.includes(needId) ? 'pressure' : 'condition';
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.classList.add('need-icon');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('stroke', 'currentColor');
      icon.setAttribute('stroke-width', '1.6');
      icon.setAttribute('stroke-linecap', 'round');
      icon.setAttribute('stroke-linejoin', 'round');
      const line = document.createElementNS(icon.namespaceURI, 'path');
      line.setAttribute('d', path);
      icon.append(line);

      const content = document.createElement('div');
      const main = document.createElement('div');
      main.className = 'need-main';
      const name = document.createElement('span');
      name.textContent = label;
      const value = document.createElement('span');
      value.className = 'need-value';
      main.append(name, value);

      const meter = document.createElement('div');
      meter.className = 'need-bar';
      meter.setAttribute('role', 'meter');
      meter.setAttribute('aria-valuemin', '0');
      meter.setAttribute('aria-valuemax', '100');
      meter.setAttribute('aria-label', label);
      const fill = document.createElement('span');
      fill.className = 'need-bar-fill';
      meter.append(fill);

      const meta = document.createElement('div');
      meta.className = 'need-meta';
      const band = document.createElement('span');
      band.className = 'need-indicator';
      // The change since the last hour: an arrow and a whole number shown,
      // and the same in words for screen readers, with whether it is better
      // or worse for the companion (the colour says it too).
      const delta = document.createElement('span');
      delta.className = 'need-delta';
      const deltaShown = document.createElement('span');
      deltaShown.setAttribute('aria-hidden', 'true');
      const deltaSpoken = document.createElement('span');
      deltaSpoken.className = 'visually-hidden';
      delta.append(deltaShown, deltaSpoken);
      meta.append(band, delta);

      content.append(main, meter, meta);
      row.append(icon, content);
      fields.list.append(row);
      rowFields.set(needId, { row, meter, fill, value, band, delta, deltaShown, deltaSpoken });
    }
  }

  function showDate(value) {
    const ms = parseIsoTimestamp(value);
    return Number.isFinite(ms) ? dateFormatter.format(new Date(ms)) : '—';
  }

  function isVisibleNeed(needId, need) {
    return Number.isFinite(need?.currentValue) && need.currentValue >= 0 && need.currentValue <= 100 &&
      typeof need.currentBand === 'string' && Object.hasOwn(BAND_LABELS[needId], need.currentBand);
  }

  function isOutdatedRecord(record) {
    return Number.isSafeInteger(record?.version) && record.version >= 1 && record.version < RECORD_VERSIONS[0];
  }

  // Answered Interview traits, and how many of them the companion did not know: those take the
  // neutral value. The substance module's own questions are not part of the Interview.
  function describeTraits(traitProfile) {
    const values = isPlainObject(traitProfile)
      ? INTERVIEW_TRAITS.filter((id) => Object.hasOwn(traitProfile, id)).map((id) => traitProfile[id]) : [];
    const neutral = values.filter((value) => value === 'unknown').length;
    const verified = values.length - neutral;
    return `${verified} ${verified === 1 ? 'trait verified' : 'traits verified'}` +
      (neutral ? ` · ${neutral} neutral` : '');
  }

  // Questions settled (`unknown` included) out of those the companion is asked,
  // and when the current 5-minute window ends.
  // Until `adult` is answered the Desire questions count, so the total only
  // shrinks (and the bar only grows) once the companion is not a confirmed adult.
  function describeInterview(record) {
    const traitProfile = isPlainObject(record?.traitProfile) ? record.traitProfile : {};
    const desireAsked = !Object.hasOwn(traitProfile, 'adult') || traitProfile.adult === 'yes';
    const traitIds = INTERVIEW_TRAITS.filter((id) => !DESIRE_TRAITS.includes(id) || desireAsked);
    const startedMs = parseIsoTimestamp(record?.interviewProgress?.windowStartedAt);
    return {
      confirmed: traitIds.filter((id) => Object.hasOwn(traitProfile, id)).length,
      total: traitIds.length,
      windowEndsMs: startedMs + INTERVIEW_WINDOW_MS,
    };
  }

  function formatRemaining(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function renderInterviewMeter(record, shown) {
    fields['interview-meter'].hidden = !shown;
    if (!shown) return;
    const { confirmed, total, windowEndsMs } = describeInterview(record);
    const label = `${confirmed} of ${total} traits confirmed`;
    fields['interview-bar'].setAttribute('aria-valuemax', String(total));
    fields['interview-bar'].setAttribute('aria-valuenow', String(confirmed));
    fields['interview-bar'].setAttribute('aria-valuetext', label);
    fields['interview-fill'].style.width = (total ? (confirmed / total) * 100 : 0) + '%';
    // While the Screen runs the Interview the bar stays animated, so the wait
    // for the companion's answer shows as activity between confirmed traits.
    fields['interview-bar'].toggleAttribute('data-busy', busy);
    fields['interview-bar'].setAttribute('aria-busy', String(busy));
    // Until the first run saves its window, the window is counted from the click.
    const endsMs = Number.isFinite(windowEndsMs) && record?.interviewStatus === 'in_progress'
      ? windowEndsMs : interviewClickedMs + INTERVIEW_WINDOW_MS;
    const timed = busy && Number.isFinite(endsMs);
    // The last run may still be asking after the window ends: say so, not 0:00.
    const remainingMs = endsMs - Date.now();
    const time = !timed ? '' : remainingMs > 0
      ? `Waiting for the companion's answers · ${formatRemaining(remainingMs)} left of 5:00`
      : 'Finishing the last questions…';
    if (fields['interview-time'].textContent !== time) fields['interview-time'].textContent = time;
    fields['interview-time'].hidden = !timed;
  }

  function render() {
    const kinId = fields.companion.value;
    const stored = Object.hasOwn(companions, kinId) ? companions[kinId] : undefined;
    // A record from an earlier version needs a new Interview, like a companion without one.
    const record = isOutdatedRecord(stored) ? undefined : stored;
    const phase = record?.simulationPhase;
    const initialized = phase === 'ready' || phase === 'simulating';
    const traitProfile = record?.traitProfile;
    const complete = initialized && record.interviewStatus === 'completed' &&
      isPlainObject(traitProfile) &&
      NEEDS.every(([id]) => isVisibleNeed(id, record.needs?.[id]));
    const invalidRecord = record !== undefined && (!RECORD_VERSIONS.includes(record.version) ||
      !['uninitialized', 'interviewing', 'ready', 'simulating'].includes(phase) || (initialized && !complete));
    const knownCompanion = roster.some(({ id }) => id === kinId);
    // A roster that was confirmed earlier still names the companion: a later
    // failed read only warns, and the Workshop rejects a companion that left.
    const rosterBlocked = !!rosterFailure && !knownCompanion;
    // During the Interview a missed state read keeps the last confirmed progress.
    const stateBlocked = !!readFailure && !(busy && stateKnown);
    const verifiedTraits = describeTraits(traitProfile);
    const interview = describeInterview(record);
    const confirmedTraits = `${interview.confirmed} of ${interview.total} traits confirmed`;
    // A record still `in_progress` within its window, seen while this Screen runs no Interview: the
    // Screen was closed or reopened mid-Interview, and "Resume" continues the same window.
    const windowOpen = record?.interviewStatus === 'in_progress' && interview.windowEndsMs > Date.now();
    const progress = busy ? `Interviewing · ${confirmedTraits}` :
      rosterBlocked ? 'Companion availability could not be verified.' :
      stateBlocked || invalidRecord ? 'Interview state could not be verified.' :
      !stateKnown || !rosterKnown ? 'Loading companion state…' :
      !knownCompanion ? 'Attach a companion in Kindroid Workshop to begin.' :
      complete ? `Interview complete · ${verifiedTraits}` : phase === 'interviewing'
        ? `${windowOpen ? 'Paused' : 'Incomplete'} · ${confirmedTraits}` : 'Interview required';
    if (fields.progress.textContent !== progress) fields.progress.textContent = progress;
    renderInterviewMeter(record, !complete && knownCompanion && !stateBlocked && !rosterBlocked && !invalidRecord &&
      (busy || phase === 'interviewing'));
    const actionBusy = otherActionBusy();
    fields.companion.disabled = busy || substanceBusy || tellsBusy || actionBusy || !roster.length;
    // While this Screen interviews, the button stays focusable (aria-disabled)
    // so keyboard focus is not dropped; the click handler ignores it.
    const resetMode = !busy && (stateCorrupt || invalidRecord);
    // Mirrors isBlankInterview: an Interview that ended with every trait unknown can be done again.
    const blankInterview = complete && !resetMode && record.interviewStatus === 'completed' &&
      INTERVIEW_TRAITS.filter((id) => traitProfile.adult === 'yes' || !DESIRE_TRAITS.includes(id))
        .every((id) => traitProfile[id] === 'unknown');
    fields.interview.disabled = !busy && (substanceBusy || tellsBusy || actionBusy || !knownCompanion || rosterBlocked ||
      (!resetMode && (!stateKnown || stateBlocked || (complete && !blankInterview))));
    if (busy) fields.interview.setAttribute('aria-disabled', 'true');
    else fields.interview.removeAttribute('aria-disabled');
    setBusyAttribute(fields.interview, busy);
    fields.interview.hidden = complete && !resetMode && !blankInterview;
    fields.refresh.disabled = busy || substanceBusy || tellsBusy || actionBusy || !!rosterRequest || !!stateRequest;
    const buttonLabel = busy ? 'Interviewing…' : resetMode ? 'Reset and restart interview'
      : blankInterview ? 'Redo interview' : phase === 'interviewing' ? 'Resume interview' : 'Start interview';
    if (fields.interview.textContent !== buttonLabel) fields.interview.textContent = buttonLabel;
    const pendingSinceMs = complete ? parseIsoTimestamp(record?.assessmentPendingSinceAt) : NaN;
    // Mirrors NEEDS_UNCONFIRMED_FREEZE_AFTER_HOURS: past it, the Needs stop changing.
    const frozen = Date.now() - pendingSinceMs > UNCONFIRMED_FREEZE_AFTER_MS;
    const assessmentWarning = Number.isFinite(pendingSinceMs) && (frozen
      ? 'Assessments have been unconfirmed for over 12 hours. Needs are paused until the companion can be assessed.'
      : 'Recent assessments could not be confirmed. Needs may be outdated.');
    const warning = [rosterFailure, stateBlocked && readFailure, interviewFailure,
      invalidRecord && 'The stored companion record is invalid.',
      resetMode && 'Reset and restart interview keeps a copy of the damaged data and asks the companion again.',
      blankInterview && !busy && 'The interview answers were not recorded: every trait is unknown. ' +
        'Redo the interview so the companion\'s own traits are used.',
      assessmentWarning].filter(Boolean).join(' ');
    if (fields.warning.textContent !== warning) fields.warning.textContent = warning;
    fields.warning.hidden = !warning;

    for (const [needId, nodes] of rowFields) {
      const need = complete ? record?.needs?.[needId] : undefined;
      const value = need?.currentValue;
      const band = need?.currentBand;
      // Desire is simulated only for a companion who confirmed being an adult.
      const off = complete && needId === 'desire' && traitProfile.adult !== 'yes';
      const visible = !off && isVisibleNeed(needId, need);
      nodes.row.toggleAttribute('data-off', off);
      if (visible) {
        const [label, grade] = BAND_LABELS[needId][band];
        const bandLabel = needId === 'energy' && record.sleepState === 'sleeping' ? `Asleep · ${label}` : label;
        nodes.row.dataset.band = band;
        nodes.row.dataset.grade = grade;
        nodes.meter.setAttribute('aria-valuenow', String(value));
        nodes.meter.setAttribute('aria-valuetext', `${Math.round(value)} of 100 · ${bandLabel}`);
        nodes.meter.removeAttribute('aria-hidden');
        nodes.fill.style.width = value + '%';
        nodes.value.textContent = Math.round(value) + ' / 100';
        nodes.band.textContent = bandLabel;
        showDelta(nodes, needId, Number.isFinite(need.previousValue) ? value - need.previousValue : 0);
      } else {
        nodes.row.removeAttribute('data-band');
        nodes.row.removeAttribute('data-grade');
        nodes.meter.removeAttribute('aria-valuenow');
        nodes.meter.removeAttribute('aria-valuetext');
        nodes.meter.setAttribute('aria-hidden', 'true');
        nodes.fill.style.width = '0';
        nodes.value.textContent = '—';
        nodes.band.textContent = off ? 'Off' : '';
        showDelta(nodes, needId, 0);
      }
    }

    renderSubstances(complete ? record : undefined, knownCompanion && !stateBlocked && !rosterBlocked && !invalidRecord);
    renderTells(complete ? record : undefined, knownCompanion && !stateBlocked && !rosterBlocked && !invalidRecord);

    const updatedAt = record?.lastProcessedAt ?? record?.interviewCompletedAt;
    const validUpdatedAt = Number.isFinite(parseIsoTimestamp(updatedAt));
    fields.updated.textContent = showDate(updatedAt);
    if (validUpdatedAt) {
      fields.updated.dateTime = updatedAt;
      if (typeof fields.updated.setAttribute === 'function') fields.updated.setAttribute('datetime', updatedAt);
    } else {
      fields.updated.dateTime = '';
      if (typeof fields.updated.removeAttribute === 'function') fields.updated.removeAttribute('datetime');
    }
    fields.processed.textContent = showDate(record?.lastProcessedAt);
    fields.assessed.textContent = showDate(record?.lastAssessmentAt);
    fields.answers.textContent = describeAnswers(complete ? record?.lastAssessment : undefined);
    fields['interview-state'].textContent = typeof record?.interviewStatus === 'string'
      ? record.interviewStatus.replaceAll('_', ' ') : '—';
    const askCount = record?.diagnostics?.askCount;
    const tellCount = record?.diagnostics?.tellCount;
    fields.asks.textContent = Number.isSafeInteger(askCount) && askCount >= 0 ? String(askCount) : '—';
    fields.tells.textContent = Number.isSafeInteger(tellCount) && tellCount >= 0 ? String(tellCount) : '—';
    fields.error.textContent = describeError(record?.diagnostics?.lastError);
  }

  // What the companion answered in the last yes/no check, Need by Need, and
  // when: a companion who keeps answering no or unknown is why the bars only fall.
  function describeAnswers(assessment) {
    const responses = assessment?.polarResponses;
    if (!responses || typeof responses !== 'object') return '—';
    const labels = new Map([...NEEDS, ...SUBSTANCES].map(([id, label]) => [id, label]));
    const answers = Object.entries(responses)
      .filter(([id, answer]) => labels.has(id) && ['yes', 'no', 'unknown'].includes(answer))
      .map(([id, answer]) => `${labels.get(id)} ${answer}`);
    if (!answers.length) return '—';
    const endedAt = showDate(assessment.windowEndAt);
    return answers.join(' · ') + (endedAt === '—' ? '' : ` (until ${endedAt})`);
  }

  // The last companion error: its code, what it means, where and when it happened.
  function describeError(error) {
    const code = typeof error === 'string' ? error : error?.code;
    if (typeof code !== 'string' || !code) return '—';
    const parts = [Object.hasOwn(ERROR_MESSAGES, code) ? `${code}: ${ERROR_MESSAGES[code]}` : code];
    if (Object.hasOwn(STAGE_LABELS, error?.stage ?? '')) parts.push(STAGE_LABELS[error.stage]);
    if (typeof error?.key === 'string' && /^needs\.[a-z]+(?:\.event)?$/u.test(error.key)) parts.push(describeTellKey(error.key));
    if (Number.isFinite(parseIsoTimestamp(error?.recordedAt))) parts.push(showDate(error.recordedAt));
    return parts.join(' · ');
  }

  function isActiveClock(value) {
    const untilMs = parseIsoTimestamp(value);
    return Number.isFinite(untilMs) && untilMs > Date.now();
  }

  // The optional section: shown only for an adult companion whose Interview is
  // complete. Off, it shows the notice and "Turn on"; on, each substance's level.
  // The Need, or substance, a Tell key speaks for: `needs.<id>` or `needs.<id>.event`.
  function describeTellKey(key) {
    const [, id, channel] = /^needs\.([a-z]+)(?:\.(event))?$/u.exec(key) ?? [];
    const label = NEEDS.find(([needId]) => needId === id)?.[1] ?? SUBSTANCES.find(([substanceId]) => substanceId === id)?.[1] ?? id;
    return channel ? `${label} · event` : label;
  }

  // The messages in place as the last hourly update or "Send now" left them
  // (record.tellPreview): read from the stored record, without calling the companion.
  function renderTells(record, usable) {
    const simulating = record?.simulationPhase === 'simulating';
    tellsFields.panel.hidden = record === undefined;
    const preview = record?.tellPreview;
    const tells = Array.isArray(preview?.tells) ? preview.tells.filter((tell) =>
      isPlainObject(tell) && typeof tell.key === 'string' && typeof tell.text === 'string') : [];
    const at = parseIsoTimestamp(preview?.at);
    const status = tellsBusy ? 'Sending…' : !simulating ? 'Messages start after the first hourly update.'
      : !preview ? 'No messages yet. They appear after the next hourly update.'
      : `${tells.length ? `${tells.length} message${tells.length === 1 ? '' : 's'} in place` : 'No message in place'}` +
        (Number.isFinite(at) ? ` · as of ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '');
    if (tellsFields.status.textContent !== status) tellsFields.status.textContent = status;
    tellsFields.preview.disabled = !simulating || !preview;
    const open = tellsOpen && !tellsFields.preview.disabled;
    tellsFields.preview.setAttribute('aria-expanded', String(open));
    tellsFields.preview.textContent = open ? 'Hide preview' : 'Preview';
    // While sending, the button stays focusable (aria-disabled) so keyboard
    // focus is not dropped; the click handler ignores it.
    tellsFields.send.disabled = !tellsBusy && (!simulating || !usable || busy || substanceBusy || otherActionBusy());
    if (tellsBusy) tellsFields.send.setAttribute('aria-disabled', 'true');
    else tellsFields.send.removeAttribute('aria-disabled');
    setBusyAttribute(tellsFields.send, tellsBusy);
    tellsFields.list.hidden = !open;
    const rows = tells.length ? tells.map(({ key, text }) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'tells-need';
      name.textContent = describeTellKey(key);
      const message = document.createElement('q');
      message.textContent = text;
      row.append(name, message);
      return row;
    }) : [Object.assign(document.createElement('li'), { textContent: 'Nothing would be sent now: no Need has a message.' })];
    tellsFields.list.replaceChildren(...rows);
    const warning = record === undefined ? '' : tellsFailure || tellsResult;
    if (tellsFields.warning.textContent !== warning) tellsFields.warning.textContent = warning;
    tellsFields.warning.hidden = !warning;
    tellsFields.warning.classList.toggle('notice-ok', !tellsFailure && !!tellsResult);
  }

  function renderSubstances(record, usable) {
    const module = record?.substanceModule;
    const eligible = record !== undefined && record.traitProfile.adult === 'yes' &&
      (module?.status === 'on' || module?.status === 'off');
    substanceFields.panel.hidden = !eligible;
    const on = eligible && module.status === 'on';
    const status = substanceBusy ? (on ? 'Turning off…' : 'Asking the companion…') : on ? 'On' : 'Off';
    if (substanceFields.status.textContent !== status) substanceFields.status.textContent = status;
    substanceFields.notice.hidden = on;
    substanceFields.toggle.textContent = on ? 'Turn off' : 'Turn on';
    substanceFields.toggle.classList.toggle('primary', !on);
    substanceFields.toggle.disabled = !eligible || !usable || busy || substanceBusy || tellsBusy || otherActionBusy();
    setBusyAttribute(substanceFields.toggle, substanceBusy);
    substanceFields.list.hidden = !on;
    const rows = on ? SUBSTANCES.map(([id, label, none, levels]) => {
      const frequency = record.traitProfile[id + 'Frequency'];
      const used = frequency !== undefined && frequency !== 'none' && frequency !== 'unknown';
      const level = record.substances?.[id]?.currentLevel;
      const extra = SUBSTANCE_EXTRAS[id];
      const parts = [!used ? 'Not used' : (Object.hasOwn(levels, level ?? '') ? levels[level] : none)];
      if (used && extra && isActiveClock(record.conditions?.[extra[0]])) parts.push(extra[1]);
      const row = document.createElement('li');
      row.toggleAttribute('data-active', used && (Object.hasOwn(levels, level ?? '') || parts.length > 1));
      const name = document.createElement('span');
      name.textContent = label;
      const value = document.createElement('span');
      value.textContent = parts.join(' · ');
      row.append(name, value);
      return row;
    }) : [];
    substanceFields.list.replaceChildren(...rows);
    const warning = eligible ? substanceFailure : '';
    if (substanceFields.warning.textContent !== warning) substanceFields.warning.textContent = warning;
    substanceFields.warning.hidden = !warning;
  }

  function setRoster(available, current) {
    if (!Array.isArray(available) || available.some((kin) =>
      kin === null || typeof kin !== 'object' || Array.isArray(kin) ||
      typeof kin.id !== 'string' || !kin.id || typeof kin.name !== 'string')) {
      throw new Error('Invalid roster.');
    }
    const currentId = typeof current === 'string' && current ? current : '';
    const keep = rosterKnown && fields.companion.value ? fields.companion.value : currentId;
    roster = available;
    rosterKnown = true;
    fields.companion.replaceChildren(...roster.map(({ id, name }) => new Option(name || id, id)));
    if (roster.some(({ id }) => id === keep)) fields.companion.value = keep;
    else if (roster.some(({ id }) => id === currentId)) fields.companion.value = currentId;
    if (!roster.length) {
      fields.companion.add(new Option('No attached companions', ''));
      fields.companion.value = '';
    }
    rosterFailure = '';
    rosterRetries = 0;
    clearTimeout(rosterRetryTimer);
    rosterRetryTimer = undefined;
    render();
  }

  // Resolves true once the Needs State is read and valid, false otherwise.
  function refreshState() {
    if (stateRequest) return stateRequest;
    stateRequest = readFile(STATE_PATH).then((body) => {
      const state = body === null ? { version: 1, companions: {} } : JSON.parse(body);
      if (!isPlainObject(state) || state.version !== 1 || !isPlainObject(state.companions)) {
        throw new Error('Invalid state.');
      }
      companions = state.companions;
      stateKnown = true;
      stateCorrupt = false;
      readFailure = '';
      return true;
    }).catch((error) => {
      stateCorrupt = error instanceof SyntaxError || error?.message === 'Invalid state.';
      readFailure = stateCorrupt ? 'Saved Needs State is damaged.' : 'Saved Needs State could not be verified.';
      return false;
    }).finally(() => {
      stateRequest = undefined;
      render();
    });
    return stateRequest;
  }

  function scheduleRosterRetry() {
    clearTimeout(rosterRetryTimer);
    const delay = ROSTER_RETRY_MS[Math.min(rosterRetries, ROSTER_RETRY_MS.length - 1)];
    rosterRetries += 1;
    rosterRetryTimer = setTimeout(() => {
      rosterRetryTimer = undefined;
      if (!document.hidden) refreshRoster();
    }, delay);
  }

  function refreshRoster() {
    if (rosterRequest) return rosterRequest;
    clearTimeout(rosterRetryTimer);
    rosterRetryTimer = undefined;
    rosterRequest = request({ kin: 'kins' }, 8000).then((answer) => {
      if (answer.ok !== true) throw new Error('Unavailable roster.');
      setRoster(answer.kins, answer.current);
    }).catch(() => {
      rosterFailure = 'The companion list could not be confirmed. Retrying…';
      if (!rosterKnown && !roster.length) {
        fields.companion.replaceChildren(new Option('Roster unavailable', ''));
        fields.companion.value = '';
      }
      scheduleRosterRetry();
    }).finally(() => {
      rosterRequest = undefined;
      render();
    });
    return rosterRequest;
  }

  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || !data || typeof data !== 'object' || Array.isArray(data) ||
        data.kin !== 'kins' || data.ok !== true || data.id != null) return;
    try { setRoster(data.kins, data.current); } catch { /* Wait for the next roster refresh. */ }
  });

  // Reads the Needs State again, a few times, before the Interview counts
  // its progress as unverified.
  async function readStateConfirmed() {
    for (let attempt = 0; attempt < STATE_READ_ATTEMPTS; attempt += 1) {
      if (attempt) await wait(STATE_RETRY_MS);
      await stateRequest;
      if (await refreshState()) return true;
    }
    return false;
  }

  const recordOf = (kinId) => Object.hasOwn(companions, kinId) ? companions[kinId] : undefined;

  fields.interview.addEventListener('click', async () => {
    if (busy || substanceBusy || tellsBusy || otherActionBusy() || fields.interview.disabled) return;
    const kinId = fields.companion.value;
    // Resuming a window that already ended: the first run only closes it as
    // `incomplete`, so the Screen starts once more and a new window opens.
    const before = recordOf(kinId);
    let reopenWindow = before?.interviewStatus === 'in_progress' &&
      !(describeInterview(before).windowEndsMs > Date.now());
    busy = true;
    interviewFailure = '';
    interviewClickedMs = Date.now();
    render();
    const poll = setInterval(refreshState, 3500);
    // Counts down the time left of the window between state reads.
    const countdown = setInterval(render, 1000);
    try {
      // Each run asks what it can within the 1m run timeout and ends
      // `in_progress` while the 5-minute window lasts: the Screen starts the
      // next one until the Interview is complete or the run reports a failure.
      for (let run = 0; run < MAX_INTERVIEW_RUNS; run += 1) {
        const reply = await request({ kin: 'action', name: INTERVIEW_ACTION, input: { kinId } }, 130000);
        const confirmed = await readStateConfirmed();
        const record = recordOf(kinId);
        if (reply.ok !== true) {
          if (reopenWindow && confirmed && record?.interviewStatus === 'incomplete') {
            reopenWindow = false;
            interviewClickedMs = Date.now();
            continue;
          }
          interviewFailure = typeof reply.summary === 'string'
            ? reply.summary : 'The interview was not completed. Please try again.';
          break;
        }
        reopenWindow = false;
        if (!confirmed) {
          interviewFailure = 'The interview progress could not be verified. Please try again.';
          break;
        }
        if (record?.simulationPhase !== 'interviewing' || record.interviewStatus !== 'in_progress') break;
        if (run === MAX_INTERVIEW_RUNS - 1) interviewFailure = 'The interview was not completed. Please try again.';
      }
    } catch {
      interviewFailure = 'The Workshop did not confirm the interview.';
    } finally {
      clearInterval(poll);
      clearInterval(countdown);
      const confirmed = await readStateConfirmed();
      // The loop can end with no failure reported but the Interview not done
      // (a run that saved nothing, a record another run changed): say so.
      const record = recordOf(kinId);
      const done = record?.simulationPhase === 'ready' || record?.simulationPhase === 'simulating';
      if (!interviewFailure && confirmed && !done) {
        const { confirmed: settled, total } = describeInterview(record);
        interviewFailure = `The interview stopped at ${settled} of ${total} traits. ` +
          'Valid progress was saved. Resume the interview to continue.';
      }
      busy = false;
      render();
    }
  });
  substanceFields.toggle.addEventListener('click', async () => {
    if (busy || substanceBusy || tellsBusy || otherActionBusy() || substanceFields.toggle.disabled) return;
    const kinId = fields.companion.value;
    const record = Object.hasOwn(companions, kinId) ? companions[kinId] : undefined;
    const enabled = record?.substanceModule?.status !== 'on';
    substanceBusy = true;
    substanceFailure = '';
    render();
    try {
      const reply = await request({ kin: 'action', name: SUBSTANCE_ACTION, input: { kinId, enabled } }, 130000);
      if (reply.ok !== true) substanceFailure = typeof reply.summary === 'string'
        ? reply.summary : 'The substance module was not changed. Please try again.';
    } catch {
      substanceFailure = 'The Workshop did not confirm the substance module.';
    } finally {
      await stateRequest;
      await refreshState();
      substanceBusy = false;
      render();
    }
  });
  tellsFields.preview.addEventListener('click', () => {
    if (tellsFields.preview.disabled) return;
    tellsOpen = !tellsOpen;
    render();
  });
  tellsFields.send.addEventListener('click', async () => {
    if (busy || substanceBusy || tellsBusy || otherActionBusy() || tellsFields.send.disabled) return;
    const kinId = fields.companion.value;
    tellsBusy = true;
    tellsFailure = '';
    tellsResult = '';
    render();
    try {
      const reply = await request({ kin: 'action', name: SEND_TELLS_ACTION, input: { kinId } }, 130000);
      if (reply.ok !== true) {
        tellsFailure = typeof reply.summary === 'string' ? reply.summary : 'The messages were not sent. Please try again.';
      } else {
        tellsResult = typeof reply.summary === 'string' && reply.summary ? reply.summary : 'Messages sent.';
      }
    } catch {
      tellsFailure = 'The Workshop did not confirm sending the messages.';
    } finally {
      await stateRequest;
      await refreshState();
      tellsBusy = false;
      render();
    }
  });
  fields.companion.addEventListener('change', () => {
    interviewFailure = '';
    substanceFailure = '';
    tellsFailure = '';
    tellsResult = '';
    tellsOpen = false;
    render();
  });
  fields.refresh.addEventListener('click', () => {
    if (busy || substanceBusy || tellsBusy || otherActionBusy() || fields.refresh.disabled) return;
    interviewFailure = '';
    substanceFailure = '';
    tellsFailure = '';
    tellsResult = '';
    refreshRoster();
    refreshState();
    render();
  });

  workshopBridge.subscribe?.((event) => {
    if (event?.type === 'cycleCompleted') {
      if (!busy && !substanceBusy && !tellsBusy) refreshState();
    } else if (event?.type === 'actionBusy') {
      render();
    }
  });

  renderRows();
  refreshRoster();
  refreshState();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !busy && !substanceBusy && !tellsBusy) {
      refreshRoster();
      refreshState();
    }
  });
  setInterval(() => {
    if (!document.hidden && !busy && !substanceBusy && !tellsBusy) refreshState();
  }, 300000);
})();
