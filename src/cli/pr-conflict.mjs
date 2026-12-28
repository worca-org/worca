import { parseArgs } from 'node:util';
import { resolve } from 'node:path';

import { ghApi } from '../core/git-info.mjs';
import { githubReviewOps, githubPermissionOps } from '../core/automation-github.mjs';
import { parsePrTarget } from '../core/pr-post.mjs';
import { conflictCheck, conflictPrepare, conflictVerify, conflictPush, exitOf } from '../core/pr-conflict.mjs';

export const CONFLICT_HELP = `worca pr conflict: the parts of fixing the conflicts of a pull request

Usage:
  worca pr conflict check --pr <url> --login <name> [--attempts N] [--today N] [--running N] [--budget-reached] [--json]
  worca pr conflict prepare --pr <url> --base <branch> --head <sha> --into <path> [--dir <path>] [--remote <name>] [--id <id>] [--json]
  worca pr conflict verify --head <sha> --base <sha> --commit <rev> --pr-head <sha> [--dir <path>] [--json]
  worca pr conflict push --branch <name> --head <sha> --base <sha> --commit <sha> [--dir <path>] [--remote <name>] [--json]

Exit: 0 yes, 1 could not be found out, 2 usage, 3 refused (the reason is in the output).
`;

const COMMON = { dir: { type: 'string' }, remote: { type: 'string' }, json: { type: 'boolean' } };
const SPECS = {
  check: { pr: { type: 'string' }, login: { type: 'string' }, attempts: { type: 'string' }, today: { type: 'string' }, running: { type: 'string' }, 'budget-reached': { type: 'boolean' }, json: COMMON.json },
  prepare: { ...COMMON, pr: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' }, into: { type: 'string' }, id: { type: 'string' } },
  verify: { ...COMMON, head: { type: 'string' }, base: { type: 'string' }, commit: { type: 'string' }, 'pr-head': { type: 'string' } },
  push: { ...COMMON, branch: { type: 'string' }, head: { type: 'string' }, base: { type: 'string' }, commit: { type: 'string' } },
};
const NEEDS = {
  check: ['pr', 'login'], prepare: ['pr', 'base', 'head', 'into'], verify: ['head', 'base', 'commit', 'pr-head'], push: ['branch', 'head', 'base', 'commit'],
};
const SHA_RE = /^[0-9a-f]{40,64}$/i;

export async function cmdPrConflict(argv, { out, fail }) {
  const part = argv[0];
  if (part === undefined || part === 'help' || part === '--help' || part === '-h') { process.stdout.write(CONFLICT_HELP); return 0; }
  if (!SPECS[part]) fail(`unknown pr conflict part "${part}" (see: worca pr conflict help)`);
  let values;
  try { ({ values } = parseArgs({ args: argv.slice(1), options: SPECS[part], strict: true, allowPositionals: false })); } catch (err) { fail(err.message); }
  for (const name of NEEDS[part]) if (!values[name]) fail(`--${name} is required`);
  for (const name of ['head', 'base', 'pr-head']) {
    if (values[name] !== undefined && part !== 'prepare' && !SHA_RE.test(values[name])) fail(`--${name} must be a full commit id`);
  }
  if (part === 'prepare' && !SHA_RE.test(values.head)) fail('--head must be a full commit id');
  if (part === 'push' && !SHA_RE.test(values.commit)) fail('--commit must be a full commit id');
  const count = (name) => {
    if (values[name] === undefined) return null;
    if (!/^\d{1,6}$/.test(values[name])) fail(`--${name} must be a number`);
    return Number(values[name]);
  };
  const dir = resolve(values.dir || process.cwd());
  const remote = values.remote || 'origin';

  let res;
  if (part === 'check' || part === 'prepare') {
    const target = parsePrTarget(values.pr);
    if (!target.ok) fail(target.error);
    if (part === 'check') {
      const given = ['attempts', 'today', 'running'].map(count);
      const counts = given.some((n) => n !== null) || values['budget-reached']
        ? { attemptsOnPr: given[0] ?? 0, today: given[1] ?? 0, running: given[2] ?? 0, budgetReached: !!values['budget-reached'] } : null;
      res = await conflictCheck({ host: { ...githubReviewOps(ghApi), ...githubPermissionOps(ghApi) }, repo: target.repo, number: target.number, login: values.login, counts });
    } else {
      const id = values.id ?? `pr${target.number}-${values.head.slice(0, 7)}`;
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) fail('--id must be 1 to 64 letters, digits or . _ -');
      res = await conflictPrepare({ dir, remote, number: target.number, base: values.base, headSha: values.head, id, into: resolve(values.into) });
    }
  } else if (part === 'verify') {
    res = await conflictVerify({ dir, headSha: values.head, baseSha: values.base, commit: values.commit, prHead: values['pr-head'] });
  } else {
    res = await conflictPush({ dir, remote, branch: values.branch, headSha: values.head, baseSha: values.base, commit: values.commit });
  }

  if (values.json) out(JSON.stringify(res, null, 2));
  else out(`${res.status}: ${res.message}`);
  return exitOf(res.status);
}
