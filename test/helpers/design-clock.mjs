const RUNAWAY = 100000;
const MAX_DELAY = 2 ** 31 - 1;

export function fakeClock() {
  const timers = new Map();
  const frames = new Map();
  let now = 0;
  let nextId = 1;

  const set = (fn, ms, ...args) => {
    const id = nextId++;
    const wait = Math.max(0, Number(ms) || 0);
    timers.set(id, { at: now + (wait > MAX_DELAY ? 1 : wait), fn, args });
    return id;
  };
  const clear = (id) => { timers.delete(id); };
  const raf = (fn) => {
    const id = nextId++;
    frames.set(id, fn);
    return id;
  };
  const cancelRaf = (id) => { frames.delete(id); };

  const earliest = (end) => {
    let found = null;
    for (const [id, t] of timers) {
      if (t.at <= end && (!found || t.at < found.t.at)) found = { id, t };
    }
    return found;
  };

  return {
    set,
    clear,
    raf,
    cancelRaf,
    get now() { return now; },
    tick(ms = 0) {
      const end = now + Math.max(0, Number(ms) || 0);
      for (let runs = 0; ; runs++) {
        if (runs > RUNAWAY) throw new Error('fake clock: timers keep rescheduling themselves');
        const due = earliest(end);
        if (!due) break;
        timers.delete(due.id);
        now = due.t.at;
        due.t.fn(...due.t.args);
      }
      now = end;
    },
    jump(ms = 0) {
      now += Math.max(0, Number(ms) || 0);
      const due = [...timers].filter(([, t]) => t.at <= now).sort(([a, x], [b, y]) => x.at - y.at || a - b);
      for (const [id, t] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        t.fn(...t.args);
      }
    },
    frame() {
      for (const id of [...frames.keys()]) {
        const fn = frames.get(id);
        if (!fn) continue;
        frames.delete(id);
        fn(now);
      }
    },
    pending() { return timers.size + frames.size; },
  };
}
