// Usage: --worca-app <dir> --log <file>... --out <dir> [--cost-limit USD] [--extra <file>].... Always exits 0.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipelineDirOf } from './outcome.mjs';

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function pauseReasonOf(text) {
  try { return JSON.parse(text)?.pauseReason ?? null; } catch { return null; }
}

export function knownCost(row, steps) {
  const total = row.total_cost_usd === null || row.total_cost_usd === undefined ? Number.NaN : Number(row.total_cost_usd);
  if (!Number.isFinite(total)) return null;
  const modelSteps = steps.filter((s) => s.agent_key !== null && s.agent_key !== undefined);
  if (row.status === 'done') {
    if (total > 0) return total;
    return total === 0 && modelSteps.length === 0 ? 0 : null;
  }
  if (row.status === 'paused' && pauseReasonOf(row.resume_point) === 'cost_pipeline') {
    const ran = modelSteps.filter((s) => !(s.status === 'paused' && !(Number(s.cost_usd) > 0)));
    return total > 0 && ran.every((s) => Number(s.cost_usd) > 0) ? total : null;
  }
  return null;
}

function argAll(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === name && argv[i + 1] !== undefined) out.push(argv[i + 1]);
  return out;
}

async function costOfLog(app, logFile) {
  const started = existsSync(logFile);
  let costUsd = null;
  if (!started) return { started, cost: costUsd };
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
    const { getDb } = await import(pathToFileURL(join(base, 'src/core/db.mjs')).href);
    const steps = getDb().prepare('SELECT agent_key, cost_usd, status FROM pipeline_steps WHERE pipeline_id = ?').all(row.id);
    costUsd = knownCost(row, steps);
    if (costUsd === null) process.stderr.write(`pr-review: the run's cost is not known (status ${row.status})\n`);
  } catch (e) {
    process.stderr.write(`pr-review: could not read the run's cost: ${e?.message ?? e}\n`);
  }
  return { started, cost: costUsd };
}

export async function main(argv) {
  const app = arg(argv, '--worca-app');
  const logs = argAll(argv, '--log');
  const out = arg(argv, '--out');
  const limitText = arg(argv, '--cost-limit');
  const limit = /^[0-9]+(\.[0-9]+)?$/.test(limitText ?? '') ? Number(limitText) : null;
  const costs = [];
  for (const log of logs) costs.push(await costOfLog(app, log));
  let costUsd = costs.length === 1 ? costs[0].cost : null;
  if (costs.length > 0 && limit !== null) {
    costUsd = Math.round(costs.reduce((sum, c) => sum + (c.started ? c.cost ?? limit : 0), 0) * 100) / 100;
  }
  for (const extra of argAll(argv, '--extra').filter((f) => existsSync(f))) {
    if (costUsd === null) break;
    let more = null;
    try { more = JSON.parse(readFileSync(extra, 'utf8')).costUsd; } catch {}
    costUsd = Number.isFinite(more) && more >= 0 ? Math.round((costUsd + more) * 100) / 100 : null;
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
