#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeTimings, tierFiles, untimedWarning, writeTimings } from './test.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export const completenessLine = (files, timings) => untimedWarning(files, timings) ?? '0 test files have no recorded timing';

export function timingFiles(paths) {
  const out = [];
  const walk = (p) => {
    if (statSync(p).isDirectory()) for (const e of readdirSync(p).sort()) walk(join(p, e));
    else if (p.endsWith('.json')) out.push(p);
  };
  for (const p of paths) walk(resolve(p));
  return out;
}

export function sumTimings(measured, files) {
  const rows = [], missing = [], duplicated = [];
  for (const file of files) {
    const found = measured.filter((m) => Object.hasOwn(m, file));
    if (!found.length) missing.push(file);
    if (found.length > 1) duplicated.push(file);
    rows.push({ file, seconds: found.length ? found[0][file] : null });
  }
  const total = Math.round(rows.reduce((a, r) => a + (r.seconds ?? 0), 0) * 100) / 100;
  return { rows, total, missing, duplicated };
}

function sumMain(args) {
  const [list, ...paths] = args;
  if (!list || !paths.length) { console.error('usage: test-timings-merge --sum test/a.test.mjs,test/b.test.mjs <dir|file>...'); process.exit(2); }
  let files;
  try { files = timingFiles(paths); } catch (e) { console.error(e.message); process.exit(2); }
  if (!files.length) { console.error('no .json timing files found'); process.exit(2); }
  const measured = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const r = sumTimings(measured, list.split(',').filter(Boolean));
  console.log('| file | seconds |\n|---|---|');
  for (const { file, seconds } of r.rows) console.log(`| ${file} | ${seconds === null ? '—' : seconds.toFixed(2)} |`);
  console.log(`| Total | ${r.total.toFixed(2)} |`);
  for (const f of r.missing) console.error(`${f} has no timing in the given files`);
  for (const f of r.duplicated) console.error(`${f} appears in ${measured.filter((m) => Object.hasOwn(m, f)).length} timing files`);
  process.exit(r.missing.length || r.duplicated.length ? 1 : 0);
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--sum') return sumMain(args.slice(1));
  if (!args.length) { console.error('usage: test-timings-merge <dir|file>...'); process.exit(2); }
  let files;
  try { files = timingFiles(args); } catch (e) { console.error(e.message); process.exit(2); }
  if (!files.length) { console.error('no .json timing files found'); process.exit(2); }
  const measured = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const base = JSON.parse(readFileSync(join(ROOT, 'test', 'timings.json'), 'utf8'));
  const merged = mergeTimings(base, measured, (k) => existsSync(join(ROOT, k)));
  writeTimings(ROOT, merged);
  const n = new Set(measured.flatMap((m) => Object.keys(m))).size;
  console.log(`test/timings.json: ${n} files re-timed from ${files.length} file(s), ${Object.keys(merged).length} files in all`);
  console.log(completenessLine([...tierFiles(ROOT, 'fast').files, ...tierFiles(ROOT, 'slow').files], merged));
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main();
