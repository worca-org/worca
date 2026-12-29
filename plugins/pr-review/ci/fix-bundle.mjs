// Usage: node fix-bundle.mjs load --worca-app <dir> --from <dir> --dir <repo> --head <sha> --output <file> | outcome --verify <file> --exit <n> --output <file> | push --worca-app <dir> --dir <repo> --branch <name> --head <sha> --base <sha> --base-ref <name> --commit <sha> --pr <number>
import { parseArgs } from 'node:util';
import { appendFileSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { RESOLVE_LIMITS } from './conflict/texts.mjs';
import { load as loadMerge } from './conflict/merge.mjs';
import { load as loadPush } from './conflict/push.mjs';

export const TEST_REASONS = ['moved', 'commits', 'markers', 'unrelated', 'file-kind', 'workflow-files', 'binary', 'setup-failed', 'tests-failed', 'tests-timeout', 'no-tests', 'bad-tests', 'git-failed', 'bundle'];
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_RESULT_BYTES = 256 * 1024;
const SHA_RE = /^[0-9a-f]{40,64}$/i;
const BUNDLE_REF = 'refs/heads/worca-fix';
const SPECS = {
  load: { 'worca-app': { type: 'string' }, from: { type: 'string' }, dir: { type: 'string' }, head: { type: 'string' }, output: { type: 'string' } },
  outcome: { verify: { type: 'string' }, exit: { type: 'string' }, output: { type: 'string' } },
  push: { 'worca-app': { type: 'string' }, dir: { type: 'string' }, branch: { type: 'string' }, head: { type: 'string' }, base: { type: 'string' }, 'base-ref': { type: 'string' }, commit: { type: 'string' }, pr: { type: 'string' } },
};
const PUSH_EXIT = { yes: 0, refused: 3, unknown: 1 };

class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

function readFileOf(dir, name, max) {
  const file = join(dir, name);
  const st = lstatSync(file);
  if (!st.isFile() || st.size > max) refuse(`${name} is not a file of at most ${max} bytes`);
  return readFileSync(file);
}

export function checkResultShape(obj, { head, isSafeBranchName, maxConflicted }) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) refuse('result.json is not an object');
  if (obj.version !== 1) refuse('result.json has the wrong version');
  for (const key of ['commit', 'head', 'base']) if (typeof obj[key] !== 'string' || !SHA_RE.test(obj[key])) refuse(`result.json ${key} is not a full commit id`);
  for (const key of ['headRef', 'baseRef']) if (typeof obj[key] !== 'string' || !isSafeBranchName(obj[key])) refuse(`result.json ${key} is not a safe branch name`);
  if (!Array.isArray(obj.conflicted) || obj.conflicted.length > maxConflicted || obj.conflicted.some((p) => typeof p !== 'string' || !p)) refuse('result.json conflicted is not a list of paths');
  if (!Array.isArray(obj.files)) refuse('result.json files is not a list');
  const allowed = new Set(obj.conflicted);
  for (const f of obj.files) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || typeof f.how !== 'string' || !allowed.has(f.path)) refuse('result.json lists a file that is not in conflict');
  }
  if (obj.head !== head) refuse('result.json is for another head');
  return obj;
}

async function load(values, { log }) {
  const app = resolve(values['worca-app']);
  const imp = (file) => import(pathToFileURL(join(app, file)).href);
  const { conflictGit } = await loadMerge(app);
  const { isSafeBranchName } = await imp('src/shared/branch-name.mjs');
  const dir = resolve(values.from);
  const repo = resolve(values.dir);
  if (!SHA_RE.test(values.head)) refuse('--head is not a full commit id');
  const names = readdirSync(dir).sort();
  if (names.join() !== 'fix.bundle,result.json') refuse('the artifact does not hold exactly fix.bundle and result.json');
  const bundleStat = lstatSync(join(dir, 'fix.bundle'));
  if (!bundleStat.isFile() || bundleStat.size > MAX_BUNDLE_BYTES) refuse('fix.bundle is not a file of at most 64 MiB');
  const result = checkResultShape(JSON.parse(readFileOf(dir, 'result.json', MAX_RESULT_BYTES).toString('utf8')), { head: values.head, isSafeBranchName, maxConflicted: RESOLVE_LIMITS.files * 20 });
  const git = (args) => conflictGit(args, { cwd: repo });
  const bundle = join(dir, 'fix.bundle');
  const verified = await git(['bundle', 'verify', bundle]);
  if (!verified.ok) refuse('git does not accept the bundle');
  const heads = await git(['bundle', 'list-heads', bundle]);
  const lines = String(heads.stdout || '').split(/\r?\n/).filter(Boolean);
  if (!heads.ok || lines.length !== 1 || lines[0].trim().split(/\s+/).join(' ') !== `${result.commit} ${BUNDLE_REF}`) refuse('the bundle does not hold exactly the commit in result.json');
  const fetched = await git(['fetch', '--no-tags', bundle, `${BUNDLE_REF}:refs/worca-fix/commit`]);
  if (!fetched.ok) refuse('git could not read the bundle');
  const tip = await git(['rev-parse', '--verify', 'refs/worca-fix/commit^{commit}']);
  if (!tip.ok || String(tip.stdout).trim() !== result.commit) refuse('the fetched commit is not the one in result.json');
  const count = await git(['rev-list', '--count', result.commit, `^${result.head}`, `^${result.base}`]);
  if (!count.ok || String(count.stdout).trim() !== '1') refuse('the bundle does not hold exactly one new commit');
  log(`commit=${result.commit}\nbase=${result.base}\nhead-ref=${result.headRef}\nbase-ref=${result.baseRef}\n`);
}

export function outcomeOf(verifyText, exitCode) {
  if (verifyText === null) return 'bundle';
  let obj;
  try { obj = JSON.parse(verifyText); } catch { return 'git-failed'; }
  if (obj?.status === 'yes') return exitCode === 0 ? 'passed' : 'git-failed';
  return TEST_REASONS.includes(obj?.reason) ? obj.reason : 'git-failed';
}

async function push(values) {
  const app = resolve(values['worca-app']);
  const imp = (file) => import(pathToFileURL(join(app, file)).href);
  const lib = await loadPush(app);
  const { isSafeBranchName } = await imp('src/shared/branch-name.mjs');
  const { dir, branch, head, base, 'base-ref': baseRef, commit, pr } = values;
  if (![head, base, commit].every((v) => SHA_RE.test(v)) || !/^\d{1,9}$/.test(pr) || !isSafeBranchName(branch) || !isSafeBranchName(baseRef)) return null;
  const repo = resolve(dir);
  const { conflictGit } = await loadMerge(app);
  const address = await lib.remoteAddress({ dir: repo });
  if (address.ok) {
    const read = await lib.credEnv('read', address.fetchUrl);
    if (!read.error) {
      const there = await lib.remoteHead({ dir: repo, url: address.fetchUrl, env: read.env, ref: `refs/heads/${branch}` });
      if (there.ok && there.sha === commit) return { status: 'yes', reason: '', detail: 'the branch already holds the commit' };
    }
  }
  const onBase = await conflictGit(['merge-base', '--is-ancestor', base, `refs/remotes/origin/${baseRef}`], { cwd: repo });
  if (!onBase.ok) return { status: 'refused', reason: 'not-verified', detail: 'the merged commit is not on the base branch' };
  let res = null;
  try { res = await lib.conflictPushFrom({ dir: repo, branch, headSha: head, baseSha: base, commit }); } catch { res = null; }
  if (res?.status === 'yes' || res?.status === 'refused') return { status: res.status, reason: res.reason ?? '', detail: res.detail };
  let landed = null;
  try {
    const read = await lib.credEnv('read', address.fetchUrl);
    landed = await lib.conflictPushed({ dir: repo, url: address.fetchUrl, env: read.env, branch, number: Number(pr), commit });
  } catch { landed = null; }
  if (landed?.status === 'yes') return { status: 'yes', reason: '' };
  if (landed?.status === 'refused') return { status: 'refused', reason: res?.reason || 'push-failed', detail: res?.detail };
  return { status: 'unknown', reason: 'push-unknown', detail: landed?.detail ?? res?.detail };
}

export async function main(argv, { env = process.env } = {}) {
  const part = argv[0];
  let values;
  try {
    if (!SPECS[part]) throw new Error(`unknown part "${part ?? ''}" (load, outcome or push)`);
    ({ values } = parseArgs({ args: argv.slice(1), options: SPECS[part], strict: true, allowPositionals: false }));
    const needs = { load: ['worca-app', 'from', 'dir', 'head'], outcome: ['verify', 'exit'], push: ['worca-app', 'dir', 'branch', 'head', 'base', 'base-ref', 'commit', 'pr'] }[part];
    for (const n of needs) if (!values[n]) throw new Error(`--${n} is required`);
  } catch (err) { process.stderr.write(`pr-review fix-bundle: ${err.message}\n`); return 2; }
  const out = (text) => { if (values.output) appendFileSync(values.output, text); };
  try {
    if (part === 'push') {
      const res = await push(values);
      if (!res) { process.stderr.write('pr-review fix-bundle: the branch, the commits and the pull request number must be valid\n'); return 2; }
      process.stdout.write(`${JSON.stringify(res)}\n`);
      return PUSH_EXIT[res.status];
    }
    if (part === 'load') {
      try { await load(values, { log: (t) => out(`status=yes\n${t}`) }); } catch (err) {
        if (!(err instanceof Refused) && !(err instanceof SyntaxError) && err?.code !== 'ENOENT') throw err;
        out('status=refused\nreason=bundle\n');
        process.stdout.write(`fix-bundle: refused: ${err.message}\n`);
        return 3;
      }
      return 0;
    }
    let text = null;
    try { text = readFileSync(values.verify, 'utf8'); } catch {}
    const result = outcomeOf(text, Number.parseInt(values.exit, 10));
    out(`result=${result}\n`);
    process.stdout.write(`fix-bundle: ${result}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`pr-review fix-bundle: ${err?.message ?? err}\n`);
    return 1;
  }
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
