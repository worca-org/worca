// Usage: task --worca-app DIR --threads FILE --index I --out FILE | collect --worca-app DIR --threads FILE --log FILE... --out DIR
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseThreadsFile } from './reply-decide.mjs';
import { prEventOf } from './review-task.mjs';
import { pipelineDirOf } from './outcome.mjs';

const MAX_ANSWERS_BYTES = 256 * 1024;
const MAX_REPLY = 20000;
const DISPOSITIONS = ['kept', 'withdrawn', 'fixed'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join(',') === [...keys].sort().join(',');
const posInt = (v) => Number.isSafeInteger(v) && v > 0;

export function parseAnswersFile(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_ANSWERS_BYTES) throw new Error('answers file: larger than 256 KiB');
  let obj;
  try { obj = JSON.parse(raw); } catch { throw new Error('answers file: not valid JSON'); }
  if (!sameKeys(obj, ['version', 'answers']) || obj.version !== 1) throw new Error('answers file: wrong keys or version');
  if (!Array.isArray(obj.answers) || obj.answers.length < 1 || obj.answers.length > 3) throw new Error('answers file: 1 to 3 answers are expected');
  const seen = new Set();
  for (const a of obj.answers) {
    if (!sameKeys(a, ['threadId', 'answeredId', 'reply', 'disposition']) || !posInt(a.threadId) || !posInt(a.answeredId)) throw new Error('answers file: an answer has the wrong shape');
    if (typeof a.reply !== 'string' || !a.reply.trim() || a.reply.length > MAX_REPLY) throw new Error('answers file: a reply is empty or longer than 20000 characters');
    if (!DISPOSITIONS.includes(a.disposition)) throw new Error('answers file: a disposition is not kept, withdrawn or fixed');
    if (seen.has(a.threadId)) throw new Error('answers file: a thread is answered twice');
    seen.add(a.threadId);
  }
  return obj;
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function argAll(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === name && argv[i + 1] !== undefined) out.push(argv[i + 1]);
  return out;
}

const importApp = (app, file) => import(pathToFileURL(join(resolve(app), file)).href);

async function task(argv, fail) {
  const app = arg(argv, '--worca-app');
  const out = arg(argv, '--out');
  const index = Number(arg(argv, '--index'));
  let file;
  try { file = parseThreadsFile(readFileSync(arg(argv, '--threads'), 'utf8')); } catch (e) { return fail(e.message); }
  const thread = file.threads[index];
  if (!app || !out || !Number.isInteger(index) || !thread) return fail('the thread index is not in the file');
  const res = prEventOf({ pull_request: file.pr });
  if (!res.ok) return fail(res.error);
  const { buildTask } = await importApp(app, 'src/core/automations.mjs');
  const { threadText } = await importApp(app, 'src/core/automation-reviews.mjs');
  writeFileSync(out, buildTask(res.ev, { action: 'review' }, { thread: threadText(thread, { ownLogins: [file.ownLogin] }) }), 'utf8');
  return 0;
}

async function collect(argv, fail) {
  const app = arg(argv, '--worca-app');
  const out = arg(argv, '--out');
  const logs = argAll(argv, '--log');
  let file;
  try { file = parseThreadsFile(readFileSync(arg(argv, '--threads'), 'utf8')); } catch (e) { return fail(e.message); }
  const { resolvePipelineId } = await importApp(app, 'src/core/artifacts.mjs');
  const { readReviewVerdict } = await importApp(app, 'src/core/runs/run-record.mjs');
  const { replyFromVerdict } = await importApp(app, 'src/core/automation-reviews.mjs');
  const answers = [];
  for (const [i, thread] of file.threads.entries()) {
    try {
      const pipelineDir = pipelineDirOf(readFileSync(logs[i], 'utf8'));
      if (!pipelineDir) throw new Error('the log names no pipeline directory');
      const id = resolvePipelineId(pipelineDir);
      if (!id) throw new Error('the pipeline directory has no run id');
      const verdict = readReviewVerdict(id, ['impl', 'impl-review']);
      const reply = verdict ? replyFromVerdict(verdict) : null;
      if (!reply) throw new Error('the run left no reply');
      answers.push({ threadId: thread.id, answeredId: thread.answeredId, reply: reply.body, disposition: reply.disposition });
    } catch (e) {
      process.stderr.write(`pr-review: thread ${thread.id} has no answer: ${e?.message ?? e}\n`);
    }
  }
  if (answers.length) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'answers.json'), JSON.stringify({ version: 1, answers }));
  }
  return 0;
}

export async function main(argv) {
  const fail = (m) => { process.stderr.write(`pr-review: ${m}\n`); return 2; };
  const mode = argv[0];
  const rest = argv.slice(1);
  if (mode === 'task') return task(rest, fail);
  if (mode === 'collect') {
    try { return await collect(rest, fail); } catch (e) { process.stderr.write(`pr-review: could not collect the answers: ${e?.message ?? e}\n`); return 0; }
  }
  return fail('usage: task|collect');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
