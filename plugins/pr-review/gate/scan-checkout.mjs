import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, sep } from 'node:path';
import { parseUnifiedDiff, parseNameStatus } from './diff.mjs';
import { loadCriteria, DEFAULTS_DIR } from './criteria.mjs';
import { scanDiff } from './scan.mjs';
import { loadEvidenceConfig } from '../ci/evidence/config.mjs';

export const DIFF_ARGS = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--ignore-submodules=none'];

export function scanCheckout({ cwd, base, criteriaDir, exec, readMap = loadEvidenceConfig, only = null }) {
  const loaded = loadCriteria({ cwd, base, dir: criteriaDir, defaultsDir: DEFAULTS_DIR });
  const evidence = readMap({ cwd, base, criteriaDir });
  const map = evidence.config?.checks ?? null;
  const warnings = [...loaded.warnings];
  if (evidence.invalid) warnings.push(`the test map in ${criteriaDir}/browser-checks.json is not used: ${evidence.invalid}`);
  const u0 = exec([...DIFF_ARGS, '-U0', `${base}...HEAD`]);
  const { sections, paths, renames } = parseNameStatus(exec([...DIFF_ARGS, '--name-status', '-z', `${base}...HEAD`]));
  const files = parseUnifiedDiff(u0, sections);
  for (const { from } of renames) if (!files.has(from)) files.set(from, { status: 'D', added: [], removed: [] });
  let scan = scanDiff(files, loaded.criteria, map);
  let wholeReviewers;
  if (only) {
    const whole = scan;
    wholeReviewers = whole.reviewers;
    scan = scanDiff(new Map([...files].filter(([path]) => only.has(path))), loaded.criteria, map);
    scan.liveCheck = whole.liveCheck;
    if (whole.notCovered) scan.notCovered = whole.notCovered;
    else delete scan.notCovered;
  }
  return { criteria: loaded.criteria, map, command: evidence.config?.functional?.command ?? '', prepare: evidence.config?.prepare ?? '', sources: loaded.sources, warnings, scan, paths, sections, renames, ...(only ? { wholeReviewers } : {}) };
}

export function conflictOf({ base, run }) {
  const name = String(base).replace(/^(?:refs\/remotes\/)?origin\//, '');
  const ask = (...args) => { const got = run(['rev-parse', ...args]); return got.status === 0 ? String(got.stdout).trim() : ''; };
  const [head, tip, objects] = [ask('--verify', 'HEAD^{commit}'), ask('--verify', `${base}^{commit}`), ask('--path-format=absolute', '--git-path', 'objects')];
  if (!head || !tip || !objects) return { status: 'unknown', base: name };
  // Why: an empty repository that borrows the objects keeps the pull request's .gitattributes out of the answer.
  const dir = mkdtempSync(join(tmpdir(), 'pr-review-merge-'));
  let r;
  try {
    run(['init', '-q', '--bare', '--template=', dir]);
    mkdirSync(join(dir, 'objects', 'info'), { recursive: true });
    writeFileSync(join(dir, 'objects', 'info', 'alternates'), `${objects}\n`);
    r = run([`--git-dir=${dir}`, 'merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', head, tip]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const [tree, ...rest] = String(r.stdout ?? '').split('\0');
  if (![0, 1].includes(r.status) || !/^[0-9a-f]{40,64}$/.test(tree)) return { status: 'unknown', base: name };
  if (r.status === 0) return { status: 'none', base: name };
  const end = rest.indexOf('');
  const files = [...new Set(end < 0 ? rest : rest.slice(0, end))];
  return { status: 'conflict', base: name, count: files.length, files: files.slice(0, 20) };
}

export const liveCheckOf = (args) => scanCheckout(args).scan.liveCheck;

export function linksOut({ top, exec, changed = [], real = realpathSync.native }) {
  let topReal;
  try { topReal = real(top); } catch { topReal = top; }
  const inTop = (p) => p === topReal || p.startsWith(topReal.endsWith(sep) ? topReal : topReal + sep);
  const changedSet = new Set(changed);
  const out = [];
  for (const row of exec(['ls-tree', '-r', '-z', '--full-tree', 'HEAD']).split('\0')) {
    const m = /^120000 blob ([0-9a-f]+)\t([\s\S]+)$/.exec(row);
    if (!m) continue;
    const [, sha, path] = m;
    const target = exec(['cat-file', 'blob', sha]);
    const t = target.replaceAll('\\', '/');
    const lexical = posix.normalize(posix.join(posix.dirname(path), t));
    let leaves = !t || t.startsWith('/') || /^[a-zA-Z]:/.test(t) || lexical === '..' || lexical.startsWith('../');
    if (!leaves) {
      try { leaves = !inTop(real(join(top, path))); } catch {}
    }
    if (leaves) out.push({ path, target, fromPr: changedSet.has(path) });
  }
  return out;
}

const plainPath = (s) => JSON.stringify(String(s).replace(/[^\x20-\x7e]/g, '?').replace(/[`<>]/g, "'").slice(0, 120));

export function linkIssues(links) {
  return (Array.isArray(links) ? links : []).filter((l) => l && l.fromPr === true && typeof l.path === 'string' && l.path).map((l) => ({
    severity: 'major', lens: 'security', title: 'Link out of the repository', location: l.path,
    detail: `This pull request adds or changes the symbolic link ${plainPath(l.path)}, which points outside the repository. The pull request was not reviewed: no reviewer is started on a checkout with such a link. Remove the link, or point it at a path inside the repository.`,
    consequence: 'a build, a test or a tool that follows the link reads or writes files outside the repository.',
    evidence: 'git lists the path as a symbolic link (mode 120000) whose target is outside the checkout.',
  }));
}

export function requireWritesOutputs(ctx, script) {
  if (ctx?.bench === true || ctx?.writesOutputs === true) return;
  throw new Error(`${script}: this Worca does not keep the review agents' writes to their own output files, so the review was not started. `
    + 'Run reviews on a newer Worca: update the image or the app, with the plugin from the same release.');
}

export function requireConfined(ctx, script) {
  if (ctx?.bench === true || ctx?.confineReads === true) return;
  throw new Error(`${script}: this run's guardrail set does not keep file reads inside the run's folders, so the review was not started. `
    + 'Run reviews with the Confined set: in the New run form under Advanced, Guardrails; on the command line with --guardrails confined; on a rule with guardrailsId "confined".');
}
