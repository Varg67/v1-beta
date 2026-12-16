'use strict';

(() => {
  const elements = Object.fromEntries(
    ['date', 'time', 'seconds', 'zone', 'hour-hand', 'minute-hand', 'second-hand', 'execution-state',
      'last-completed-cycle', 'next-expected-cycle', 'clock-diagnostics', 'primary-command', 'stop', 'refresh', 'operation', 'warning']
      .map(id => [id, document.getElementById(id)]),
  );
  const EXECUTION_STATE_LABELS = { stopped: 'Stopped', paused: 'Paused', running: 'Running' };
  const PRIMARY_COMMANDS = {
    stopped: ['start', 'Start'],
    paused: ['resume', 'Resume'],
    running: ['pause', 'Pause'],
  };
  const { request, readFile } = workshopBridge;
  const STATE_PATH = 'clock-state.json';
  const DIAGNOSTICS_PATH = 'clock-diagnostics.json';
  const LEGACY_STATE_PATH = 'clock.json';
  const LEGACY_DIAGNOSTICS_PATH = 'clock-error.json';
  const CLOCK_CONTROL_ACTION = 'clock_control';
  // Provisional presentation rule: a cycle counts as unconfirmed only after this
  // tolerance, so a Schedule Run still starting is not reported as missed.
  const TICK_CONFIRMATION_TOLERANCE_MS = 10 * 60_000;
  const TICK_CHECKPOINTS_MS = [30_000, TICK_CONFIRMATION_TOLERANCE_MS];
  const LEGACY_DIAGNOSTIC_MESSAGES = {
    time_zone: 'The run timezone was missing or invalid.',
    invalid_state: 'The invalid Clock State was preserved.',
    invalid_event: 'The Workshop event was incompatible with the Clock System.',
    invalid_control: 'The command did not apply to the current execution state.',
    invalid_time: 'The run timestamp was missing, invalid, or older than the saved state.',
    read_failed: 'The Clock State could not be read from the Workshop.',
    write_failed: 'The Workshop did not confirm the Clock State write.',
    run_failed: 'The run failed unexpectedly.',
    end_failed: 'The Workshop did not confirm the end of the run.',
  };
  let clock;
  let connection = 'loading';
  let refreshPromise;
  let actionPending = false;
  let actionError = '';
  let readError = '';
  // A Clock State that cannot be read can only be left by Start, which keeps a
  // copy of it and starts over from a stopped Clock.
  let stateCorrupted = false;
  const CLOCK_STATE_INVALID_MESSAGE = 'The Clock State is invalid. The execution state could not be confirmed.';
  let diagnosticError = '';
  let lastError;
  let overdue = false;
  let checkedPrediction;
  let checkedCheckpointCount = 0;
  let lastObservedCycle;
  let timeFormatters;
  // Shown while another panel's action (the Needs Interview, the substance
  // module) holds the Workshop, so the disabled controls are explained.
  const BUSY_ELSEWHERE_NOTICE = 'Clock controls are paused while a Needs action runs.';
  const THEME_KEY = 'kistates-theme';
  const otherActionBusy = () => !actionPending && Boolean(workshopBridge.isActionBusy?.());

  function isOverdue(nowMs) {
    return clock?.nextTickAt != null && nowMs > Date.parse(clock.nextTickAt) + TICK_CONFIRMATION_TOLERANCE_MS;
  }

  function isAwaitingTick(nowMs) {
    return clock?.nextTickAt != null && nowMs >= Date.parse(clock.nextTickAt) && !isOverdue(nowMs);
  }

  function countDueCheckpoints(prediction, nowMs) {
    return prediction
      ? TICK_CHECKPOINTS_MS.filter(offsetMs => nowMs >= Date.parse(prediction) + offsetMs).length
      : 0;
  }

  function notice(id, message) {
    const item = elements[id];
    if (item.textContent !== message) item.textContent = message;
    item.hidden = message === '';
  }

  function parseIsoTimestamp(value) {
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
  }

  function parseClockState(body, isLegacy = false) {
    if (body === null) return { executionState: 'stopped' };
    const invalidMessage = CLOCK_STATE_INVALID_MESSAGE;
    const record = JSON.parse(body);
    const value = isLegacy && record?.version === 1 ? {
      version: 2,
      executionState: record.status,
      timezone: record.timeZone,
      lastRunAt: record.lastSuccessfulRunAt,
      lastCompletedCycleStartedAt: record.lastCycleAt,
      runningSinceAt: record.runningSinceAt,
      nextTickAt: record.nextCycleAt,
      missedTickCount: record.missedCycles,
      lastTickDelayMs: record.lastDelayMs,
    } : isLegacy ? null : record;
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 2) {
      throw new Error(invalidMessage);
    }
    const lastRunAtMs = parseIsoTimestamp(value.lastRunAt);
    const lastCompletedCycleStartedAtMs = parseIsoTimestamp(value.lastCompletedCycleStartedAt);
    const runningSinceAtMs = parseIsoTimestamp(value.runningSinceAt);
    const nextTickAtMs = parseIsoTimestamp(value.nextTickAt);
    const isRunning = value.executionState === 'running';
    if (
      !Object.hasOwn(EXECUTION_STATE_LABELS, value.executionState) ||
      typeof value.timezone !== 'string' || !value.timezone ||
      !Number.isFinite(lastRunAtMs) ||
      (value.lastCompletedCycleStartedAt !== null && !Number.isFinite(lastCompletedCycleStartedAtMs)) ||
      (value.runningSinceAt !== null && !Number.isFinite(runningSinceAtMs)) ||
      (value.nextTickAt !== null && !Number.isFinite(nextTickAtMs)) ||
      isRunning !== (value.nextTickAt !== null) ||
      isRunning !== (value.runningSinceAt !== null) ||
      (value.runningSinceAt !== null && (runningSinceAtMs >= nextTickAtMs || runningSinceAtMs > lastRunAtMs)) ||
      (value.lastCompletedCycleStartedAt !== null && (lastCompletedCycleStartedAtMs > lastRunAtMs ||
        (value.nextTickAt !== null && lastCompletedCycleStartedAtMs >= nextTickAtMs))) ||
      !Number.isSafeInteger(value.missedTickCount) || value.missedTickCount < 0 ||
      (value.lastCompletedCycleStartedAt === null ? value.lastTickDelayMs !== null :
        !Number.isSafeInteger(value.lastTickDelayMs) || value.lastTickDelayMs < 0)
    ) {
      throw new Error(invalidMessage);
    }
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: value.timezone });
    } catch (error) {
      if (error instanceof RangeError) throw new Error(invalidMessage);
      throw error;
    }
    return value;
  }

  async function readCurrentRecord(path, legacyPath, parse) {
    const body = await readFile(path);
    return body === null ? parse(await readFile(legacyPath), true) : parse(body);
  }

  function parseClockDiagnostics(body, isLegacy = false) {
    if (body === null) return null;
    const value = JSON.parse(body);
    const recordedAt = isLegacy ? value?.at : value?.recordedAt;
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !Number.isFinite(parseIsoTimestamp(recordedAt)) || typeof value.code !== 'string' ||
        typeof value.message !== 'string' || !value.message) {
      throw new Error('The Clock Diagnostics record is invalid.');
    }
    const message = isLegacy
      ? Object.hasOwn(LEGACY_DIAGNOSTIC_MESSAGES, value.code)
        ? LEGACY_DIAGNOSTIC_MESSAGES[value.code] : 'A previous run reported an error.'
      : value.message;
    return { recordedAt, message, code: value.code };
  }

  function formatters(zone) {
    if (timeFormatters && timeFormatters.zone === zone) return timeFormatters;
    timeFormatters = {
      zone,
      date: new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'full' }),
      time: new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }),
      cycle: new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric', hourCycle: 'h23',
        hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
      }),
    };
    return timeFormatters;
  }

  function showCycle(cycle, timestamp) {
    return cycle.formatToParts(new Date(timestamp))
      .map(({ type, value }) => type === 'timeZoneName' ? value.replace('-', '\u2011') : value)
      .join('');
  }

  function updateClockDisplay() {
    if (document.hidden === true) return;
    const now = new Date();
    const { date, time } = formatters(clock?.timezone);
    const parts = Object.fromEntries(time.formatToParts(now).map(({ type, value }) => [type, value]));
    const hours = Number(parts.hour);
    const minutes = Number(parts.minute);
    const seconds = Number(parts.second);
    const shownTime = parts.hour + ':' + parts.minute;
    if (elements.time.textContent !== shownTime) {
      elements.time.textContent = shownTime;
      elements.time.dateTime = shownTime;
    }
    const shownDate = date.format(now);
    if (elements.date.textContent !== shownDate) elements.date.textContent = shownDate;
    elements.seconds.textContent = ':' + parts.second;
    elements['hour-hand'].style.setProperty('--clock-hand-angle', (hours % 12 * 30 + minutes / 2) + 'deg');
    elements['minute-hand'].style.setProperty('--clock-hand-angle', (minutes * 6 + seconds / 10) + 'deg');
    elements['second-hand'].style.setProperty('--clock-hand-angle', (seconds * 6) + 'deg');
    const awaiting = connection === 'connected' && isAwaitingTick(now.getTime());
    if (overdue !== isOverdue(now.getTime()) || awaiting !== (elements['clock-diagnostics'].dataset.awaiting === 'true')) {
      render();
    }
    const prediction = clock?.nextTickAt;
    if (prediction !== checkedPrediction) {
      checkedPrediction = prediction;
      checkedCheckpointCount = 0;
    }
    const dueCheckpointCount = countDueCheckpoints(prediction, now.getTime());
    if (dueCheckpointCount > checkedCheckpointCount && !document.hidden && !actionPending && !refreshPromise) {
      checkedCheckpointCount = dueCheckpointCount;
      refresh();
    }
  }

  function render() {
    const { cycle } = formatters(clock?.timezone);
    elements.zone.textContent = clock?.timezone
      ? 'Workshop timezone · ' + clock.timezone
      : 'Device timezone · ' + Intl.DateTimeFormat().resolvedOptions().timeZone;

    const executionState = clock?.executionState;
    const confirmed = connection === 'connected';
    const nowMs = Date.now();
    overdue = isOverdue(nowMs);
    const awaiting = confirmed && isAwaitingTick(nowMs);
    const unresolvedError = lastError &&
      (!clock?.lastRunAt || Date.parse(lastError.recordedAt) >= Date.parse(clock.lastRunAt));
    const stale = !confirmed || overdue || !!unresolvedError || !!diagnosticError;
    const stateLabel = executionState ? EXECUTION_STATE_LABELS[executionState] : '';
    const shownStatus = connection === 'loading' ? 'Loading' :
      !confirmed ? (stateLabel ? stateLabel + ' · unconfirmed' : 'Unknown execution state') :
      stale ? stateLabel + ' · check diagnostics' : stateLabel;
    const status = elements['execution-state'];
    if (status.textContent !== shownStatus) status.textContent = shownStatus;
    status.dataset.executionState = executionState ?? '';
    status.dataset.attention = String(stale);
    elements['last-completed-cycle'].textContent = clock?.lastCompletedCycleStartedAt
      ? showCycle(cycle, clock.lastCompletedCycleStartedAt) : confirmed ? 'None yet' : '—';
    elements['next-expected-cycle'].textContent = clock?.nextTickAt
      ? showCycle(cycle, clock.nextTickAt) : confirmed ? 'No cycle expected' : '—';
    const busyElsewhere = otherActionBusy();
    const main = elements['primary-command'];
    main.textContent = stateCorrupted ? 'Reset and start' :
      executionState ? PRIMARY_COMMANDS[executionState][1] : 'Start';
    main.disabled = !(confirmed || stateCorrupted) || actionPending || busyElsewhere || !!refreshPromise;
    if (typeof main.setAttribute === 'function' && typeof main.removeAttribute === 'function') {
      if (actionPending) main.setAttribute('aria-busy', 'true');
      else main.removeAttribute('aria-busy');
    }
    elements.stop.disabled = !confirmed || executionState === 'stopped' || actionPending || busyElsewhere || !!refreshPromise;
    elements.refresh.disabled = actionPending || busyElsewhere || !!refreshPromise;
    if (busyElsewhere) notice('operation', BUSY_ELSEWHERE_NOTICE);
    else if (elements.operation.textContent === BUSY_ELSEWHERE_NOTICE) notice('operation', '');

    const details = [];
    if (awaiting) details.push('Awaiting confirmation of the expected cycle.');
    elements['clock-diagnostics'].dataset.awaiting = String(awaiting);
    if (clock?.missedTickCount) details.push('Estimated missed ticks: ' + clock.missedTickCount);
    if (clock?.lastTickDelayMs >= 1000) details.push('Last tick delay: ' + Math.floor(clock.lastTickDelayMs / 1000) + ' s');
    notice('clock-diagnostics', details.join(' · '));
    const warnings = [actionError, readError, diagnosticError,
      overdue && 'The expected cycle has passed without a confirmed tick.',
      unresolvedError && ('Last recorded error: ' + lastError.message +
        (/^[a-z_]{1,40}$/u.test(lastError.code ?? '') ? ' [CLOCK_' + lastError.code.toUpperCase() + ']' : ''))];
    notice('warning', [...new Set(warnings.filter(Boolean))].join(' '));
  }

  function refresh() {
    if (refreshPromise) return refreshPromise;
    const readStartedAtMs = Date.now();
    const state = readCurrentRecord(STATE_PATH, LEGACY_STATE_PATH, parseClockState)
      .then(value => {
        clock = value;
        connection = 'connected';
        readError = '';
        stateCorrupted = false;
        const completedCycle = value?.lastCompletedCycleStartedAt ?? null;
        if (lastObservedCycle !== undefined && completedCycle && completedCycle !== lastObservedCycle) {
          workshopBridge.notifyCycleCompleted?.(completedCycle);
        }
        lastObservedCycle = completedCycle;
        const nextPrediction = value?.nextTickAt;
        const covered = countDueCheckpoints(nextPrediction, readStartedAtMs);
        if (nextPrediction !== checkedPrediction) {
          checkedPrediction = nextPrediction;
          checkedCheckpointCount = covered;
        } else if (covered > checkedCheckpointCount) {
          checkedCheckpointCount = covered;
        }
      })
      .catch(error => {
        connection = 'unavailable';
        stateCorrupted = error instanceof SyntaxError || error?.message === CLOCK_STATE_INVALID_MESSAGE;
        readError = error instanceof SyntaxError ? 'The Clock State contains invalid data.' : error.message;
        if (stateCorrupted) readError += ' Reset and start keeps a copy of it and starts the Clock over.';
      });
    const diagnostic = readCurrentRecord(DIAGNOSTICS_PATH, LEGACY_DIAGNOSTICS_PATH, parseClockDiagnostics)
      .then(value => {
        lastError = value;
        diagnosticError = '';
      })
      .catch(() => {
        lastError = undefined;
        diagnosticError = 'Clock Diagnostics could not be confirmed.';
      });
    refreshPromise = Promise.all([state, diagnostic]).finally(() => {
      refreshPromise = undefined;
      render();
      updateClockDisplay();
    });
    render();
    return refreshPromise;
  }

  async function control(command) {
    if (actionPending || otherActionBusy() || refreshPromise) return;
    if (connection !== 'connected' && !(stateCorrupted && command === 'start')) return;
    actionPending = true;
    actionError = '';
    let summary = '';
    notice('operation', 'Waiting for Workshop confirmation…');
    render();
    try {
      const reply = await request({ kin: 'action', name: CLOCK_CONTROL_ACTION, input: { command } }, 130000);
      if (reply.ok !== true) throw new Error(typeof reply.summary === 'string' && reply.summary
        ? reply.summary : 'The Workshop rejected the command.');
      if (typeof reply.summary === 'string') summary = reply.summary;
    } catch (error) {
      actionError = error.message;
    } finally {
      await refresh();
      actionPending = false;
      notice('operation', !actionError && !readError ? summary || 'Command confirmed.' : '');
      render();
    }
  }

  elements['primary-command'].addEventListener('click', () => {
    if (stateCorrupted) control('start');
    else if (clock) control(PRIMARY_COMMANDS[clock.executionState][0]);
  });
  elements.stop.addEventListener('click', () => control('stop'));
  elements.refresh.addEventListener('click', () => {
    if (actionPending || otherActionBusy() || refreshPromise) return;
    actionError = '';
    notice('operation', '');
    refresh();
  });
  // The chosen theme is kept between visits where the Workshop allows storage.
  function applyTheme(theme) {
    if (theme !== 'warm' && theme !== 'sage') return false;
    document.documentElement.dataset.theme = theme;
    const input = document.querySelector(`.themes input[value="${theme}"]`);
    if (input) input.checked = true;
    return true;
  }
  try { applyTheme(window.localStorage.getItem(THEME_KEY)); } catch { /* Storage unavailable. */ }
  document.querySelector('.themes').addEventListener('change', ({ target }) => {
    if (applyTheme(target?.value)) {
      try { window.localStorage.setItem(THEME_KEY, target.value); } catch { /* Storage unavailable. */ }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateClockDisplay();
      if (!actionPending) refresh();
    }
  });
  workshopBridge.subscribe?.((event) => {
    if (event?.type === 'actionBusy') render();
  });
  setInterval(() => { if (!document.hidden && !actionPending) refresh(); }, 300000);
  setInterval(updateClockDisplay, 1000);
  updateClockDisplay();
  refresh();
})();
