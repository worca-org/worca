export const TASK_SIZE_LIMITS = Object.freeze({ parts: 20, areas: 12, untraced: 20 });

const UNKNOWNS = ['none', 'some', 'many'];
const RISKS = ['low', 'high'];
const PERSONS = ['plan', 'run'];
const SIZE_KEYS = new Set(['parts', 'areas', 'unknowns', 'untraced', 'risk', 'person']);

const SHAPE_ERROR = `size needs parts (1 to ${TASK_SIZE_LIMITS.parts}), areas (1 to ${TASK_SIZE_LIMITS.areas}), unknowns (none, some, many), untraced (0 to ${TASK_SIZE_LIMITS.untraced}) and risk (low, high).`;
const PERSON_ERROR = 'size.person is "plan" or "run", and only when the person said so.';

const count = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;

export function parseTaskSize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: SHAPE_ERROR };
  if (Object.keys(raw).some((k) => !SIZE_KEYS.has(k))) return { ok: false, error: SHAPE_ERROR };
  const { parts, areas, unknowns, untraced = 0, risk, person } = raw;
  if (!count(parts, TASK_SIZE_LIMITS.parts) || !count(areas, TASK_SIZE_LIMITS.areas)
    || !UNKNOWNS.includes(unknowns) || !RISKS.includes(risk)
    || !Number.isInteger(untraced) || untraced < 0 || untraced > TASK_SIZE_LIMITS.untraced) return { ok: false, error: SHAPE_ERROR };
  if (person !== undefined && person !== null && !PERSONS.includes(person)) return { ok: false, error: PERSON_ERROR };
  return { ok: true, size: { parts, areas, unknowns, untraced, risk, ...(PERSONS.includes(person) ? { person } : {}) } };
}

export function taskSize(size) {
  const { parts, areas, unknowns, untraced, risk } = size;
  if (parts >= 3 || (parts >= 2 && areas >= 3) || unknowns === 'many' || untraced >= 2
    || (untraced === 1 && parts >= 2)
    || (risk === 'high' && (parts >= 2 || unknowns === 'some' || untraced === 1))) return 'large';
  if (parts === 1 && areas <= 2 && unknowns === 'none' && untraced === 0 && risk === 'low') return 'small';
  return 'medium';
}

export function taskSizeWords(size) {
  const n = (v, one, many) => `${v} ${v === 1 ? one : many}`;
  const open = size.unknowns === 'none' ? 'no' : size.unknowns;
  const causes = size.untraced > 0 ? `, ${n(size.untraced, 'cause', 'causes')} not traced` : '';
  return `${n(size.parts, 'part', 'parts')}, ${n(size.areas, 'area', 'areas')}, ${open} open decisions, ${size.risk} risk${causes}`;
}

export function numberedSections(brief) {
  if (typeof brief !== 'string') return 0;
  const outsideFences = brief.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1.*$/gm, '');
  const levels = [...outsideFences.matchAll(/^(#{1,6})[ \t]+\d+[.)][ \t]/gm)].map((m) => m[1].length);
  const top = Math.min(...levels);
  return levels.filter((l) => l === top).length;
}
