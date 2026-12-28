// Usage: node fix-answer.mjs --worca-app <dir> --state-env [--result <dir>] --out <answer.md>. Reads the FIX_* variables; writes nothing when there is nothing to say.
import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { TEST_REASONS } from './fix-bundle.mjs';

export const CHECKS_NOTE = 'The checks on the new commit wait until someone with write access clicks "Approve and run" on the pull request.';
export const COUNT_EXTRA = 'I could not count the earlier fixes';
const PUSHED_NOTE = 'I pushed the merge, but could not read the details of it.';
const PLAIN_REFUSALS = new Set(['no-conflict', 'workflow-files', 'moved']);
const NOT_RUN = new Set(['failure', 'cancelled', 'skipped', '']);

const failureOf = (lib, reason, extra) => ({ kind: 'failure', reason, text: `${lib.AUTOMATION_MARKER}\nI didn't push anything: ${lib.failText(reason, extra)}.` });
const ZERO_WIDTH = '\u200b';
export function plainLine(text) {
  if (typeof text !== 'string') return '';
  return text.replaceAll('`', "'").replaceAll('[', '(').replaceAll(']', ')').replaceAll('<', '\u2039').replaceAll('@', `@${ZERO_WIDTH}`).replaceAll('://', `:/${ZERO_WIDTH}/`);
}

const stoppedReason = (result) => (result === 'cancelled' ? 'interrupted' : 'run-failed');

export function answerOf(state, lib) {
  const { decide, resolve, test, push } = state;
  const ruleOff = state.ruleOn !== 'true';
  const plain = (text) => ({ kind: 'none', reason: '', text });
  if (decide.answer === 'none' && decide.go !== 'true') return plain('');
  if (decide.result !== 'success') return failureOf(lib, stoppedReason(decide.result));
  if (decide.answer === 'refusal') {
    return { kind: 'refusal', reason: decide.reason, text: `${lib.AUTOMATION_MARKER}\n${lib.refusalText(decide.reason, { base: decide.baseRef })}` };
  }
  if (decide.answer === 'failure') return failureOf(lib, decide.reason || 'start-refused', decide.reason === 'start-refused' ? COUNT_EXTRA : undefined);
  if (decide.go === 'true' && resolve.result === 'skipped' && decide.attempt !== state.runAttempt) {
    return { kind: 'refusal', reason: 'again', text: `${lib.AUTOMATION_MARKER}\nI didn't start again: a re-run of the failed jobs keeps the earlier decision. Reply \`${lib.COMMAND_TEXT}\` again to start a new fix.` };
  }
  if (resolve.result === 'skipped' && ruleOff) return failureOf(lib, 'rule-off');
  if (NOT_RUN.has(resolve.result) || !resolve.status) return failureOf(lib, stoppedReason(resolve.result));
  if (resolve.status === 'refused' && PLAIN_REFUSALS.has(resolve.reason)) {
    return { kind: 'refusal', reason: resolve.reason, text: `${lib.AUTOMATION_MARKER}\n${lib.refusalText(resolve.reason, { base: decide.baseRef })}` };
  }
  if (resolve.status === 'refused' && (resolve.reason === 'no-tests' || resolve.reason === 'bad-tests')) {
    const ctx = { path: plainLine(resolve.testsFile), base: decide.baseRef, error: plainLine(resolve.detail) || 'it could not be read' };
    return { kind: 'refusal', reason: resolve.reason, text: `${lib.AUTOMATION_MARKER}\n${lib.refusalText(resolve.reason, ctx)}` };
  }
  if (resolve.status !== 'yes') return failureOf(lib, resolve.reason || 'run-failed', plainLine(resolve.detail) || undefined);
  if (test.result !== 'success' || test.value !== 'passed') {
    if (test.value && test.value !== 'passed') return failureOf(lib, TEST_REASONS.includes(test.value) ? test.value : 'git-failed');
    if (test.result === 'skipped' && ruleOff) return failureOf(lib, 'rule-off');
    return failureOf(lib, stoppedReason(test.result));
  }
  if (push.answered === 'true') return plain('');
  if (push.status === 'yes') return successOf(state, lib);
  if (push.result === 'skipped') return failureOf(lib, ruleOff ? 'rule-off' : 'run-failed');
  if (push.reason === 'push-unknown' || (push.status === 'unknown' && !push.reason) || (!push.status && (push.result === 'failure' || push.result === 'cancelled'))) {
    return { kind: 'failure', reason: 'push-unknown', text: `${lib.AUTOMATION_MARKER}\n${lib.failText('push-unknown')}.` };
  }
  return failureOf(lib, push.reason || 'push-failed');
}

function successOf(state, lib) {
  const r = state.success;
  if (!r) return { kind: 'success', reason: '', text: `${lib.AUTOMATION_MARKER}\n${PUSHED_NOTE}\n\n${CHECKS_NOTE}` };
  const summary = (Array.isArray(r.files) ? r.files : []).map((f) => `- Resolved \`${plainLine(f.path)}\`: ${plainLine(f.how)}`).join('\n');
  const outcome = lib.resolveOutcome([{ cycle: 0, summary }]);
  const body = lib.successText({
    base: r.baseRef, headRef: r.headRef, baseSha: r.base, headSha: r.head, finalSha: r.commit, outcome: { files: outcome.files }, conflicted: (Array.isArray(r.conflicted) ? r.conflicted : []).map(plainLine),
  });
  return { kind: 'success', reason: '', text: `${lib.AUTOMATION_MARKER}\n${body}\n\n${CHECKS_NOTE}` };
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
