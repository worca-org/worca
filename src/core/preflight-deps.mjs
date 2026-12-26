import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { cmpVersions } from './preflight-node.mjs';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function core(v) {
  return String(v).trim().replace(/^v/i, '').split(/[-+]/, 1)[0].split('.').map((s) => parseInt(s, 10) || 0);
}

export function satisfies(installed, spec) {
  const s = String(spec).trim();
  const m = /^([\^~]?)v?(\d+(?:\.\d+){0,2})$/.exec(s);
  if (!m) return true;
  const [op, want] = [m[1], m[2]];
  if (op === '') return cmpVersions(installed, want) === 0;
  if (cmpVersions(installed, want) < 0) return false;
  const [iMaj, iMin] = core(installed);
  const [wMaj, wMin] = core(want);
  if (op === '~') return iMaj === wMaj && iMin === wMin;
  if (wMaj !== 0) return iMaj === wMaj;
  if (wMin !== 0) return iMaj === 0 && iMin === wMin;
  return cmpVersions(installed, want) === 0;
}

export function installedVersion(name, root) {
  let dir = root;
  for (;;) {
    // Why: require.resolve fails when a package's `exports` hides package.json: worca would not start.
    const pkg = readJson(path.join(dir, 'node_modules', name, 'package.json'));
    if (pkg) return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function checkDeps(root = PACKAGE_ROOT) {
  const deps = readJson(path.join(root, 'package.json'))?.dependencies || {};
  const problems = [];
  for (const [name, spec] of Object.entries(deps)) {
    const installed = installedVersion(name, root);
    if (installed === null || !satisfies(installed, spec)) problems.push({ name, spec, installed });
  }
  return problems;
}

export function formatDepsProblems(problems, root = PACKAGE_ROOT) {
  const lines = problems.map((p) => (p.installed === null
    ? `  missing   ${p.name}@${p.spec}`
    : `  outdated  ${p.name}@${p.spec} (installed ${p.installed})`));
  return (
    `\nworca: installed dependencies do not match package.json:\n` +
    `${lines.join('\n')}\n` +
    `  This usually means package.json changed (e.g. after \`git pull\`) since the\n` +
    `  last install. Run \`npm ci\` in ${root}, then re-run.\n\n`
  );
}

export function preflightDeps(io = {}) {
  const root = io.root || PACKAGE_ROOT;
  const exit = io.exit || ((c) => process.exit(c));
  const err = io.err || ((s) => process.stderr.write(s));
  const problems = checkDeps(root);
  if (problems.length === 0) return;
  err(formatDepsProblems(problems, root));
  return exit(1);
}
