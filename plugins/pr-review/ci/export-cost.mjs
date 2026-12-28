// Usage: --worca-app <dir> --log <file> --out <dir>. Always exits 0.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipelineDirOf } from './outcome.mjs';

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv) {
  const app = arg(argv, '--worca-app');
  const logFile = arg(argv, '--log');
  const out = arg(argv, '--out');
  let costUsd = null;
  try {
    const pipelineDir = pipelineDirOf(readFileSync(logFile, 'utf8'));
    if (!pipelineDir) throw new Error('the log names no pipeline directory');
    const base = resolve(app);
    const { resolvePipelineId } = await import(pathToFileURL(join(base, 'src/core/artifacts.mjs')).href);
    const { findPipelineRowById } = await import(pathToFileURL(join(base, 'src/core/runs/run-rows.mjs')).href);
    const id = resolvePipelineId(pipelineDir);
    if (!id) throw new Error('the pipeline directory has no run id');
    const row = findPipelineRowById(id);
    if (!row) throw new Error('the run has no record');
    const value = Number(row.total_cost_usd);
    if (row.total_cost_usd === null || row.total_cost_usd === undefined || !Number.isFinite(value)) throw new Error('the run has no recorded cost');
    costUsd = value;
  } catch (e) {
    process.stderr.write(`pr-review: could not read the run's cost: ${e?.message ?? e}\n`);
  }
  try {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'cost.json'), JSON.stringify({ version: 1, costUsd }));
  } catch (e) {
    process.stderr.write(`pr-review: could not write the cost: ${e?.message ?? e}\n`);
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
