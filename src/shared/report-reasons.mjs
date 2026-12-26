export const REPORT_REASONS = Object.freeze([
  Object.freeze({ id: 'poor-quality',    label: 'Poor quality',           evidence: 'quality' }),
  Object.freeze({ id: 'too-expensive',   label: 'Too expensive',          evidence: 'cost' }),
  Object.freeze({ id: 'too-slow',        label: 'Too slow',               evidence: 'speed' }),
  Object.freeze({ id: 'wrong-or-unsafe', label: 'Wrong or unsafe change', evidence: 'safety' }),
  Object.freeze({ id: 'failed-or-stuck', label: 'It failed or got stuck', evidence: 'failure' }),
  Object.freeze({ id: 'something-else',  label: 'Something else',         evidence: null }),
]);

export const REPORT_REASON_IDS = Object.freeze(REPORT_REASONS.map((r) => r.id));

export function reasonById(id) {
  return REPORT_REASONS.find((r) => r.id === id) || null;
}

export const OPT_IN_CLASSES = Object.freeze([
  Object.freeze({
    key: 'paths',
    label: 'File paths, review issue titles and the run narrative',
    hint: 'Adds changed-file paths, each review issue’s title and location, and the cached overview narrative.',
  }),
  Object.freeze({
    key: 'prompt',
    label: 'The task prompt',
    hint: 'Adds the prompt text you gave this run, verbatim.',
  }),
]);

export const OPT_IN_KEYS = Object.freeze(OPT_IN_CLASSES.map((c) => c.key));

export function normalizeInclude(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of OPT_IN_KEYS) out[key] = src[key] === true;
  return out;
}
