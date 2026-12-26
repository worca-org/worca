import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadScriptRegistry } from './script-registry.mjs';
import { runBenchOnce } from './script-bench.mjs';
import { normalizeCases, evaluateExpect } from '../shared/graph/script-cases.mjs';

async function runOneCase(key, kase, registry, deps) {
  const request = {
    key,
    params: kase.params || {},
    inputs: kase.inputs || {},
    cwd: { kind: 'scratch' },
    ...(kase.ports ? { ports: kase.ports } : {}),
    ...(kase.timeoutMs ? { timeoutMs: kase.timeoutMs } : {}),
  };
  const benchDeps = { registry, agentKeys: [] };
  if (typeof deps.onBench === 'function') benchDeps.onBench = deps.onBench;
  if (typeof deps.onLine === 'function') {
    benchDeps.onLine = (ev) => deps.onLine({ key, caseId: kase.id, stream: ev && ev.stream, text: ev && ev.text });
  }
  if (deps.runner) benchDeps.runner = deps.runner;
  if (deps.home) benchDeps.home = deps.home;
  if (deps.platform) benchDeps.platform = deps.platform;
  try {
    return await runBenchOnce(request, benchDeps);
  } catch (e) {
    return {
      status: 'error', exitCode: null, runtime: null, durationMs: 0, summary: '', warnings: [],
      fired: [], outputs: {}, verdict: null, envelopePath: null,
      error: { message: e && e.message ? e.message : String(e), tail: [] },
      expect: null, draft: false,
    };
  }
}

export async function runPluginScriptCases(absDir, deps = {}) {
  const dir = join(absDir, 'scripts');
  const out = { scripts: [], passed: 0, failed: 0, unchecked: 0, stopped: false, problems: [] };
  const stopRequested = typeof deps.stopRequested === 'function' ? deps.stopRequested : () => false;
  if (!existsSync(dir)) return out;
  // Why: With the host's agent keys here, a script named like an agent is skipped and its cases never run.
  const registry = loadScriptRegistry({
    scriptsDir: dir, userScriptsDir: null, includePlugins: false, agentKeys: [],
  });
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.meta.json')).sort()) {
    const key = f.slice(0, -'.meta.json'.length);
    const meta = registry[key];
    if (!meta) continue;
    const casesFile = join(dir, `${key}.tests.json`);
    if (!existsSync(casesFile)) continue;
    let raw = null;
    try { raw = JSON.parse(readFileSync(casesFile, 'utf8')); }
    catch (e) { out.problems.push(`scripts/${key}.tests.json: invalid JSON (${e.message})`); continue; }
    const { cases, errors } = normalizeCases(raw, meta, { shipped: true });
    for (const e of errors) out.problems.push(`scripts/${key}.tests.json: ${e}`);
    if (!cases.length) continue;
    const row = { key, runtime: meta.runtime, cases: [] };
    for (const kase of cases) {
      if (stopRequested()) { out.stopped = true; break; }
      const result = await runOneCase(key, kase, registry, deps);
      const ev = evaluateExpect(kase.expect, result);
      const checked = !!ev;
      const broke = result.status === 'error' || result.status === 'timeout' || result.status === 'stopped';
      const stopped = result.status === 'stopped';
      const pass = !stopped && (checked ? ev.pass : !broke);
      const why = broke ? [result.error ? result.error.message : result.status] : [];
      const diffs = checked ? [...ev.diffs, ...(ev.pass && !stopped ? [] : why)] : why;
      if (!pass) out.failed += 1;
      else if (checked) out.passed += 1;
      else out.unchecked += 1;
      row.cases.push({
        caseId: kase.id, name: kase.name, status: result.status,
        checked, pass, diffs, durationMs: result.durationMs || 0,
      });
      if (result.status === 'stopped') { out.stopped = true; break; }
    }
    if (row.cases.length) out.scripts.push(row);
    if (out.stopped) break;
  }
  return out;
}
