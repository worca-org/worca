import { abortError } from '../async-util.mjs';

const stopError = () => abortError('aborted while waiting for an upstream slot');

export class KeyedSemaphore {
  constructor() { this.slots = new Map(); }

  _slot(key) {
    let s = this.slots.get(key);
    if (!s) { s = { active: 0, queue: [] }; this.slots.set(key, s); }
    return s;
  }

  queued(key) { return this._slot(key).queue.length; }
  active(key) { return this._slot(key).active; }

  acquire(key, limit, { signal } = {}) {
    const s = this._slot(key);
    const max = Number.isInteger(limit) && limit > 0 ? limit : 1;
    return new Promise((resolve, reject) => {
      const grant = () => {
        s.active += 1;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          s.active -= 1;
          this._drain(key);
        });
      };
      if (s.active < max) { grant(); return; }
      if (signal && signal.aborted) { reject(stopError()); return; }
      const entry = { limit: max, grant: null };
      const onAbort = () => {
        const i = s.queue.indexOf(entry);
        if (i !== -1) s.queue.splice(i, 1);
        reject(stopError());
      };
      entry.grant = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        grant();
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      s.queue.push(entry);
    });
  }

  _drain(key) {
    const s = this._slot(key);
    while (s.queue.length && s.active < s.queue[0].limit) {
      const next = s.queue.shift();
      next.grant();
    }
  }
}
