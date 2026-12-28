export function createSingleFlight({ run }) {
  let active = null;
  let queued = null;

  function begin() {
    const slot = { started: false, promise: null };
    active = slot;
    slot.promise = Promise.resolve().then(() => { slot.started = true; return run(); }).catch(() => {}).then(() => {
      active = null;
      if (queued) { const q = queued; queued = null; begin().promise.then(q.resolve); }
    });
    return slot;
  }

  function call() {
    if (!active) return begin().promise;
    if (!active.started) return active.promise;
    if (!queued) { queued = {}; queued.promise = new Promise((resolve) => { queued.resolve = resolve; }); }
    return queued.promise;
  }

  return { call, pending: () => active !== null };
}
