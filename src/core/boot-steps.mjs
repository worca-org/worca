import { errText, firstLine } from '../shared/error-text.mjs';

export function runBootStep(summary, { key, label, run, report, fallback }) {
  const keep = (result) => {
    const told = typeof report === 'function' ? report(result) : undefined;
    if (key) summary[key] = told === undefined ? result : told;
  };
  const fail = (err) => {
    console.error(`[worca-ui] ${label} failed: ${errText(err)}`);
    if (key && fallback !== undefined) summary[key] = fallback;
  };
  try {
    const out = run();
    if (out && typeof out.then === 'function') return Promise.resolve(out).then(keep).catch(fail);
    keep(out);
  } catch (err) {
    fail(err);
  }
  return undefined;
}

export function startQuietly(label, fn, { log = console.warn } = {}) {
  const say = (err) => { if (typeof log === 'function') log(`[worca-ui] ${label}: ${firstLine(err, 500)}`); };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return Promise.resolve(out).catch((err) => { say(err); return undefined; });
    return out;
  } catch (err) {
    say(err);
    return undefined;
  }
}
