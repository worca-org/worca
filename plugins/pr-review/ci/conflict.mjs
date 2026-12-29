// Usage: node conflict.mjs <check|prepare|verify|push> --worca-app <dir> [--json] [the flags of the part]
import { parseArgs } from 'node:util';
import { resolve, join } from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { load as loadMerge } from './conflict/merge.mjs';
import { load as loadPush } from './conflict/push.mjs';

const COMMON = { 'worca-app': { type: 'string' }, dir: { type: 'string' }, remote: { type: 'string' }, json: { type: 'boolean' } };
const SPECS = {
  check: { 'worca-app': COMMON['worca-app'], json: COMMON.json, pr: { type: 'string' }, login: { type: 'string' }, attempts: { type: 'string' }, today: { type: 'string' }, running: { type: 'string' }, 'budget-reached': { type: 'boolean' } },
  prepare: { ...COMMON, pr: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' }, into: { type: 'string' }, id: { type: 'string' } },
  verify: { ...COMMON, head: { type: 'string' }, base: { type: 'string' }, commit: { type: 'string' }, 'pr-head': { type: 'string' }, 'tests-file': { type: 'string' } },
  push: { ...COMMON, branch: { type: 'string' }, head: { type: 'string' }, base: { type: 'string' }, commit: { type: 'string' } },
};
const NEEDS = {
  check: ['pr', 'login'], prepare: ['pr', 'base', 'head', 'into'], verify: ['head', 'base', 'commit', 'pr-head'], push: ['branch', 'head', 'base', 'commit'],
};
const SHA_RE = /^[0-9a-f]{40,64}$/i;
const EXIT = { yes: 0, unknown: 1, refused: 3 };

class Usage extends Error {}
const usage = (m) => { throw new Usage(m); };
const load = (app, file) => import(pathToFileURL(join(app, file)).href);

export async function main(argv) {
  try {
    const part = argv[0];
    if (!SPECS[part]) usage(`unknown part "${part ?? ''}" (check, prepare, verify or push)`);
    let values;
    try { ({ values } = parseArgs({ args: argv.slice(1), options: SPECS[part], strict: true, allowPositionals: false })); } catch (err) { usage(err.message); }
    if (!values['worca-app']) usage('--worca-app is required');
    for (const name of NEEDS[part]) if (!values[name]) usage(`--${name} is required`);
    for (const name of ['head', 'base', 'pr-head']) if (values[name] !== undefined && !(part === 'prepare' && name === 'base') && !SHA_RE.test(values[name])) usage(`--${name} must be a full commit id`);
    if (part === 'push' && !SHA_RE.test(values.commit)) usage('--commit must be a full commit id');
    const count = (name) => {
      if (values[name] === undefined) return null;
      if (!/^\d{1,6}$/.test(values[name])) usage(`--${name} must be a number`);
      return Number(values[name]);
    };
    const app = resolve(values['worca-app']);
    const conflict = { ...await loadMerge(app), ...await loadPush(app) };
    const dir = resolve(values.dir || process.cwd());
    const remote = values.remote || 'origin';
    let res;
    if (part === 'check' || part === 'prepare') {
      const { parsePrTarget } = await load(app, 'src/core/pr-post.mjs');
      const target = parsePrTarget(values.pr);
      if (!target.ok) usage(target.error);
      if (part === 'check') {
        const { ghApi } = await load(app, 'src/core/git-info.mjs');
        const { githubReviewOps, githubPermissionOps } = await load(app, 'src/core/automation-github.mjs');
        const given = ['attempts', 'today', 'running'].map(count);
        const counts = given.some((n) => n !== null) || values['budget-reached']
          ? { attemptsOnPr: given[0] ?? 0, today: given[1] ?? 0, running: given[2] ?? 0, budgetReached: !!values['budget-reached'] } : null;
        res = await conflict.conflictCheck({ host: { ...githubReviewOps(ghApi), ...githubPermissionOps(ghApi) }, repo: target.repo, number: target.number, login: values.login, counts });
      } else {
        const id = values.id ?? `pr${target.number}-${values.head.slice(0, 7)}`;
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) usage('--id must be 1 to 64 letters, digits or . _ -');
        res = await conflict.conflictPrepare({ dir, remote, number: target.number, base: values.base, headSha: values.head, id, into: resolve(values.into) });
      }
    } else if (part === 'verify') {
      const read = await conflict.readFixConfig({ dir, baseSha: values.base, path: values['tests-file'] || '' });
      res = read.status === 'yes'
        ? await conflict.conflictVerify({ dir, headSha: values.head, baseSha: values.base, commit: values.commit, prHead: values['pr-head'],
          tests: read.config })
        : read;
    } else {
      res = await conflict.conflictPushFrom({ dir, remote, branch: values.branch, headSha: values.head, baseSha: values.base, commit: values.commit });
    }
    process.stdout.write(`${values.json ? JSON.stringify(res, null, 2) : `${res.status}: ${res.message}`}\n`);
    return EXIT[res.status] ?? 1;
  } catch (err) {
    if (err instanceof Usage) { process.stderr.write(`pr-review conflict: ${err.message}\n`); return 2; }
    process.stderr.write(`pr-review conflict: ${err?.message ?? err}\n`);
    return 1;
  }
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
