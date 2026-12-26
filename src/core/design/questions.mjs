import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DesignError } from './ids.mjs';
import { asksDir, designRoot, designWorkDir, inWorkFolder, readFolder, removeWorkEntry, sectionDir } from './paths.mjs';

export const ASK_ROUNDS = Object.freeze({ lead: 2, builder: 1 });
const MAX_QUESTIONS = 8;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;

export function newAskId() { return `as_${randomBytes(4).toString('hex')}`; }

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

function checkOption(o, where) {
  if (!isObject(o)) return { error: `${where}: an option must be an object {label, value}` };
  if (!filled(o.label)) return { error: `${where}: an option needs a label` };
  if (!filled(o.value)) return { error: `${where}: an option needs a value` };
  const option = { label: o.label.trim(), value: o.value };
  if (o.recommended === true) option.recommended = true;
  return { option };
}

function checkQuestion(q, i) {
  if (!isObject(q)) return { error: `questions[${i}] must be an object` };
  if (!filled(q.id)) return { error: `questions[${i}] needs an id` };
  const where = `question ${q.id}`;
  if (!filled(q.text)) return { error: `${where} needs a text` };
  if (q.why !== undefined && typeof q.why !== 'string') return { error: `${where}: why must be text` };
  if (!Array.isArray(q.options) || q.options.length < MIN_OPTIONS || q.options.length > MAX_OPTIONS) {
    return { error: `${where}: ${MIN_OPTIONS} to ${MAX_OPTIONS} options` };
  }
  const options = [];
  const values = new Set();
  for (const raw of q.options) {
    const { error, option } = checkOption(raw, where);
    if (error) return { error };
    if (values.has(option.value)) return { error: `${where}: the value ${JSON.stringify(option.value)} is given twice` };
    values.add(option.value);
    options.push(option);
  }
  if (options.filter((o) => o.recommended).length > 1) return { error: `${where}: one recommended option at most` };
  return { question: { id: q.id, text: q.text.trim(), why: typeof q.why === 'string' ? q.why.trim() : '', options } };
}

export function validateAsk(json) {
  let data = json;
  if (typeof json === 'string') {
    try { data = JSON.parse(json); } catch { return { ok: false, error: 'the question file is not JSON' }; }
  }
  if (!isObject(data) || !Array.isArray(data.questions)) return { ok: false, error: 'expected {"questions":[…]}' };
  const n = data.questions.length;
  if (n < 1 || n > MAX_QUESTIONS) return { ok: false, error: `1 to ${MAX_QUESTIONS} questions` };
  const questions = [];
  const ids = new Set();
  for (let i = 0; i < n; i++) {
    const { error, question } = checkQuestion(data.questions[i], i);
    if (error) return { ok: false, error };
    if (ids.has(question.id)) return { ok: false, error: `question id ${question.id} is used twice` };
    ids.add(question.id);
    questions.push(question);
  }
  return { ok: true, questions };
}

export function asksFileFor({ row, designId, sectionId = null, agentId }) {
  const inSection = sectionId != null && Boolean(row) && row.confine !== 'hook';
  return join(inSection ? join(sectionDir(designId, sectionId), '.asks') : asksDir(designId), `${agentId}.json`);
}

function askPlace(path) {
  const [designId, work, ...parts] = relative(designRoot(), String(path)).split(sep);
  const file = parts.pop();
  const shape = parts.length === 1 || (parts.length === 3 && parts[0] === 'sections');
  if (work !== 'work' || !shape || parts.at(-1) !== '.asks' || !/^[^.].*\.json$/.test(file ?? '')) {
    throw new DesignError('BAD_REQUEST', `${JSON.stringify(String(path))} is not a question file`);
  }
  return { designId, parts, file };
}

function askFolder(dir) {
  try {
    return lstatSync(dir).isDirectory() ? 'folder' : 'other';
  } catch (err) {
    if (err?.code === 'ENOENT') return 'none';
    throw err;
  }
}

// Why: An agent can plant a link or a FIFO here, also after the lstat, and Windows has no
// O_NOFOLLOW: a link leaks another file, a FIFO blocks the server for ever.
function readRegular(path) {
  if (!lstatSync(path).isFile()) throw new Error('not a regular file');
  const fd = openSync(path, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function readAskFile(path) {
  let text;
  try {
    const { designId, parts, file } = askPlace(path);
    const work = designWorkDir(designId);
    const folder = readFolder(work, parts.slice(0, -1), (base) => askFolder(join(base, '.asks')));
    if (folder === null || folder === 'none') return null;
    if (folder === 'other') return { invalid: 'the question folder is not a folder' };
    // Why: An agent can swap .asks for a link after the check above, so read through folders held open.
    // Why: An agent can swap a folder for a link after the check above: by
    // path, this would read another design's questions.
    text = readFolder(work, parts, (asks) => readRegular(join(asks, file)));
    if (text === null) return null;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    return { invalid: `the question file cannot be read: ${err?.message ?? err}` };
  }
  const check = validateAsk(text);
  return check.ok ? { questions: check.questions } : { invalid: check.error };
}

export function removeAskFile(path) {
  const { designId, parts, file } = askPlace(path);
  inWorkFolder(designId, parts, {}, (asks) => removeWorkEntry(designId, asks, file));
}

export function validateAnswers(questions, answers) {
  if (!Array.isArray(answers)) return { ok: false, error: 'answers must be a list of {id, value}' };
  const byId = new Map((questions || []).map((q) => [q.id, q]));
  const seen = new Set();
  for (const a of answers) {
    if (!isObject(a) || typeof a.id !== 'string') return { ok: false, error: 'each answer must be {id, value}' };
    const q = byId.get(a.id);
    if (!q) return { ok: false, error: `no question ${a.id}` };
    if (seen.has(a.id)) return { ok: false, error: `question ${a.id} is answered twice` };
    if (!q.options.some((o) => o.value === a.value)) return { ok: false, error: `question ${a.id}: not one of its options` };
    seen.add(a.id);
  }
  if (seen.size !== byId.size) return { ok: false, error: 'every question needs an answer' };
  return { ok: true };
}
