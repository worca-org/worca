import { abortError } from '../async-util.mjs';

const size = (n) => (Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1);

const stopError = () => abortError('aborted while waiting for a build slot');

export function createSemaphore(n) {
  let limit = size(n);
  let held = 0;
  const queue = [];

  function pump() {
    while (queue.length && held < limit) {
      const w = queue.shift();
      if (w.signal) w.signal.removeEventListener('abort', w.onAbort);
      held += 1;
      w.grant();
    }
  }

  return {
    acquire({ signal } = {}) {
      if (signal?.aborted) return Promise.reject(stopError());
      if (!queue.length && held < limit) { held += 1; return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        const w = { grant: resolve, signal, onAbort: null };
        if (signal) {
          w.onAbort = () => {
            const i = queue.indexOf(w);
            if (i !== -1) queue.splice(i, 1);
            reject(stopError());
          };
          signal.addEventListener('abort', w.onAbort, { once: true });
        }
        queue.push(w);
      });
    },
    release() {
      if (held > 0) held -= 1;
      pump();
    },
    resize(next) {
      limit = size(next);
      pump();
    },
  };
}
