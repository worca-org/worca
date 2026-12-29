// Usage: node fix-answer.mjs --worca-app <dir> --state-env [--result <dir>] --out <answer.md>. Reads the FIX_* variables; writes nothing when there is nothing to say.
import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { TEST_REASONS } from './fix-bundle.mjs';

export const COUNT_EXTRA = 'I could not count the earlier fixes';
const NOT_FIXED = '**Conflict not fixed, nothing was pushed.**';
export const CHECKS_NOTE = 'The tests passed. Please click "Approve and run" to start CI.';
const MAX_FILES = 10;
const PLAIN_REFUSALS = new Set(['no-conflict', 'workflow-files', 'moved']);
const NOT_RUN = new Set(['failure', 'cancelled', 'skipped', '']);

const upperFirst = (t) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;
const failureOf = (lib, reason, extra, state) => ({
  kind: 'failure', reason, text: `${lib.AUTOMATION_MARKER}\n${NOT_FIXED} ${upperFirst(lib.failText(reason, extra))}.${conflictLine(state)}`,
});
const ZERO_WIDTH = '\u200b';
export function plainLine(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replaceAll('`', "'").replaceAll('[', '(').replaceAll(']', ')').replaceAll('<', '\u2039').replaceAll('@', `@${ZERO_WIDTH}`).replaceAll('://', `:/${ZERO_WIDTH}/`);
}

const refusalOf = (lib, reason, ctx) => (reason === 'no-conflict'
  ? `**Nothing to fix.** This branch no longer conflicts with \`${plainLine(ctx.base)}\`.`
  : `${NOT_FIXED} ${lib.refusalText(reason, ctx)}`);

function fileList(paths) {
  const shown = paths.slice(0, MAX_FILES).map((f) => `\`${plainLine(f)}\``).join(', ');
  return paths.length > MAX_FILES ? `${shown}, and ${paths.length - MAX_FILES} more` : shown;
}

function conflictLine(state) {
  const conflicted = Array.isArray(state?.success?.conflicted) ? state.success.conflicted.filter((f) => typeof f === 'string' && f) : [];
  return conflicted.length ? ` The conflict is in ${fileList(conflicted)}.` : '';
}

const stoppedReason = (result) => (result === 'cancelled' ? 'interrupted' : 'run-failed');

export function answerOf(state, lib) {
  const { decide, resolve, test, push } = state;
  const ruleOff = state.ruleOn !== 'true';
  const plain = (text) => ({ kind: 'none', reason: '', text });
  if (decide.answer === 'none' && decide.go !== 'true') return plain('');
  if (decide.result !== 'success') return failureOf(lib, stoppedReason(decide.result), undefined, state);
  if (decide.answer === 'refusal') {
    return { kind: 'refusal', reason: decide.reason, text: `${lib.AUTOMATION_MARKER}\n${refusalOf(lib, decide.reason, { base: decide.baseRef })}` };
  }
  if (decide.answer === 'failure') return failureOf(lib, decide.reason || 'start-refused', decide.reason === 'start-refused' ? COUNT_EXTRA : undefined, state);
  if (decide.go === 'true' && resolve.result === 'skipped' && decide.attempt !== state.runAttempt) {
    return { kind: 'refusal', reason: 'again', text: `${lib.AUTOMATION_MARKER}\n${NOT_FIXED} I didn't start again: a re-run of the failed jobs keeps the earlier decision. Reply \`${lib.COMMAND_TEXT}\` again to start a new fix.` };
  }
  if (resolve.result === 'skipped' && ruleOff) return failureOf(lib, 'rule-off', undefined, state);
  if (NOT_RUN.has(resolve.result) || !resolve.status) return failureOf(lib, stoppedReason(resolve.result), undefined, state);
  if (resolve.status === 'refused' && PLAIN_REFUSALS.has(resolve.reason)) {
    return { kind: 'refusal', reason: resolve.reason, text: `${lib.AUTOMATION_MARKER}\n${refusalOf(lib, resolve.reason, { base: decide.baseRef })}` };
  }
  if (resolve.status === 'refused' && (resolve.reason === 'no-tests' || resolve.reason === 'bad-tests')) {
    const ctx = { path: plainLine(resolve.testsFile), base: decide.baseRef, error: plainLine(resolve.detail) || 'it could not be read' };
    return { kind: 'refusal', reason: resolve.reason, text: `${lib.AUTOMATION_MARKER}\n${refusalOf(lib, resolve.reason, ctx)}` };
  }
  if (resolve.status !== 'yes') return failureOf(lib, resolve.reason || 'run-failed', plainLine(resolve.detail) || undefined, state);
  if (test.result !== 'success' || test.value !== 'passed') {
    if (test.value && test.value !== 'passed') return failureOf(lib, TEST_REASONS.includes(test.value) ? test.value : 'git-failed', undefined, state);
    if (test.result === 'skipped' && ruleOff) return failureOf(lib, 'rule-off', undefined, state);
    return failureOf(lib, stoppedReason(test.result), undefined, state);
  }
  if (push.answered === 'true') return plain('');
  if (push.status === 'yes') return successOf(state, lib);
  if (push.result === 'skipped') return failureOf(lib, ruleOff ? 'rule-off' : 'run-failed', undefined, state);
  if (push.reason === 'push-unknown' || (push.status === 'unknown' && !push.reason) || (!push.status && (push.result === 'failure' || push.result === 'cancelled'))) {
    return { kind: 'failure', reason: 'push-unknown', text: `${lib.AUTOMATION_MARKER}\n${lib.failText('push-unknown')}.` };
  }
  return failureOf(lib, push.reason || 'push-failed', undefined, state);
}

function successOf(state, lib) {
  const r = state.success;
  const done = (details) => ({ kind: 'success', reason: '', text: `${lib.AUTOMATION_MARKER}\n**Conflict fixed and pushed**${details}${CHECKS_NOTE}` });
  if (!r) return { kind: 'success', reason: '', text: `${lib.AUTOMATION_MARKER}\n**Conflict fixed and pushed.** ${CHECKS_NOTE}` };
  const conflicted = new Set(Array.isArray(r.conflicted) ? r.conflicted : []);
  const files = (Array.isArray(r.files) ? r.files : []).map((f) => f?.path).filter((p) => typeof p === 'string' && p && (!conflicted.size || conflicted.has(p)));
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(String(r.commit))) return { kind: 'success', reason: '', text: `${lib.AUTOMATION_MARKER}\n**Conflict fixed and pushed.** ${CHECKS_NOTE}` };
  return done(` as \`${plainLine(String(r.commit).slice(0, 7))}\`. ${files.length ? `Files: ${fileList(files)}. ` : ''}`);
}

const jobState = (env, name, keys) => Object.fromEntries([['result', env[`FIX_${name}_RESULT`] ?? ''], ...keys.map(([k, v]) => [k, env[`FIX_${name}_${v}`] ?? ''])]);

export async function main(argv, { env = process.env } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { 'worca-app': { type: 'string' }, 'state-env': { type: 'boolean' }, result: { type: 'string' }, out: { type: 'string' } }, strict: true, allowPositionals: false }));
  } catch (err) { process.stderr.write(`pr-review fix-answer: ${err.message}\n`); return 2; }
  if (!values['worca-app'] || !values.out || !values['state-env']) { process.stderr.write('pr-review fix-answer: --worca-app, --state-env and --out are required\n'); return 2; }
  try {
    const app = resolve(values['worca-app']);
    const load = (file) => import(pathToFileURL(join(app, file)).href);
    const lib = { ...(await load('src/core/pr-conflict.mjs')), ...(await load('src/core/pr-resolve.mjs')), AUTOMATION_MARKER: (await load('src/core/automations.mjs')).AUTOMATION_MARKER };
    let success = null;
    if (values.result) { try { success = JSON.parse(readFileSync(join(values.result, 'result.json'), 'utf8')); } catch { success = null; } }
    const state = {
      decide: jobState(env, 'DECIDE', [['go', 'GO'], ['answer', 'ANSWER'], ['reason', 'REASON'], ['baseRef', 'BASE_REF'], ['attempt', 'ATTEMPT']]),
      resolve: jobState(env, 'RESOLVE', [['status', 'STATUS'], ['reason', 'REASON'], ['detail', 'DETAIL'], ['testsFile', 'TESTS_FILE']]),
      test: jobState(env, 'TEST', [['value', 'VALUE']]),
      push: jobState(env, 'PUSH', [['status', 'STATUS'], ['reason', 'REASON'], ['answered', 'ANSWERED']]),
      success,
      runAttempt: env.GITHUB_RUN_ATTEMPT ?? '',
      ruleOn: env.FIX_RULE_ON ?? '',
    };
    const a = answerOf(state, lib);
    process.stdout.write(`fix-answer: ${a.kind}${a.reason ? ` (${a.reason})` : ''}\n`);
    if (a.kind !== 'none') writeFileSync(values.out, `${a.text}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`pr-review fix-answer: ${err?.message ?? err}\n`);
    return 1;
  }
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
