'use strict';

const workshopBridge = (() => {
  const requests = new Map();
  const listeners = new Set();
  let requestId = 0;
  let activeActions = 0;

  function emit(event) {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors from the shared Workshop bridge.
      }
    }
  }

  function request(payload, timeout) {
    if (window.parent === window) return Promise.reject(new Error('Open this Screen from Kindroid Workshop.'));
    const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 8000;
    const isAction = payload?.kin === 'action';
    return new Promise((resolve, reject) => {
      const id = 'kistates-' + (++requestId);
      let actionDone = false;
      function finishAction() {
        if (!isAction || actionDone) return;
        actionDone = true;
        activeActions = Math.max(0, activeActions - 1);
        if (activeActions === 0) emit({ type: 'actionBusy', busy: false });
      }
      const timer = setTimeout(() => {
        requests.delete(id);
        finishAction();
        reject(new Error('The Workshop did not respond in time.'));
      }, timeoutMs);
      requests.set(id, { payload, resolve, reject, timer, finishAction });
      if (isAction) {
        activeActions += 1;
        if (activeActions === 1) emit({ type: 'actionBusy', busy: true });
      }
      try {
        window.parent.postMessage({ ...payload, id }, '*');
      } catch (error) {
        clearTimeout(timer);
        requests.delete(id);
        finishAction();
        reject(error instanceof Error ? error : new Error('The Workshop request could not be sent.'));
      }
    });
  }

  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data === null || typeof data !== 'object' ||
        Array.isArray(data) || typeof data.id !== 'string') return;
    const pending = requests.get(data.id);
    if (!pending || data.kin !== pending.payload.kin ||
        data.path !== pending.payload.path || data.name !== pending.payload.name) return;
    clearTimeout(pending.timer);
    requests.delete(data.id);
    pending.finishAction();
    pending.resolve(data);
  });

  async function readFile(path) {
    const answer = await request({ kin: 'files.read', path }, 8000);
    if (answer.ok === false || (answer.body !== null && typeof answer.body !== 'string')) {
      throw new Error('The Workshop did not return ' + path + '.');
    }
    return answer.body;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function isActionBusy() {
    return activeActions > 0;
  }

  function notifyCycleCompleted(cycleAt) {
    emit({ type: 'cycleCompleted', cycleAt });
  }

  return { request, readFile, subscribe, isActionBusy, notifyCycleCompleted };
})();
