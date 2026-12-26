import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { posix } from './helpers/posix-path.mjs';

const ROOTS = ['src', 'ui'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor']);

function files() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (SKIP_DIRS.has(e)) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|js|json|css|html)$/.test(e)) out.push(posix(p));
    }
  };
  for (const r of ROOTS) walk(r);
  return out;
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

const BANNED = [
  [/\bbuildStepperManifest\b/, 'the v1 stepper manifest builder', ['src/core/db.mjs']],
  [/\brewriteStepperForDecomposition\b/, 'the decomposition manifest rewrite', []],
  [/\bresolveWorkflow\b/, 'the v1 topology resolver', []],
  [/\bCLIENT_DEFAULT_STEPPER\b|\bnormalizePhase\b|\blocateInManifest\b|\badvanceRun\b|\bbuildRunGraph\b|\brunStatusOf\b/,
    'the v1 client stepper + column painter', []],
  [/\b(consumes|optionalConsumes|produces|connectsTo|loopSource)\s*:/,
    'a v1 sidecar wiring field', ['src/shared/workspace-map/', 'src/core/workspace-map/']],
  [/\bCHANNEL_IDS\b|\bPRESEEDED_CHANNELS\b|\bentrySeedChannels\b|\bvalidateWorkflow\b/,
    'the v1 channel / validator vocabulary', []],
  [/\bwf_default_v2\b/, 'the coexistence alias', ['src/core/db.mjs']],
  [/(_emit|\.on|\.once)\(\s*['"]phase['"]/, 'the phase event (emitter or listener)', []],
  [/EVENT_NAMES\s*=\s*\[[^\]]*['"]phase['"]/, 'phase in EVENT_NAMES', []],
  [/\bwriteWorkflow\b/, 'the v1 template writer outside workflows.mjs', ['src/core/workflows.mjs']],
  [/(?<![\w-])(?:runners|channels|workflow-validator)\.mjs\b/, 'a deleted module', []],
];

const allowed = (f, allow) => allow.some((a) => (a.endsWith('/') ? f.startsWith(a) : a === f));

function remnantHits(entries) {
  const hits = [];
  for (const [f, raw] of entries) {
    const text = stripComments(raw);
    for (const [re, why, allow] of BANNED) {
      if (allowed(f, allow)) continue;
      if (re.test(text)) hits.push(`${f}: ${why} (${re})`);
    }
  }
  return hits;
}

test('no v1 engine remnant survives in src/ or ui/', () => {
  const hits = remnantHits(files().map((f) => [f, readFileSync(f, 'utf8')]));
  assert.deepEqual(hits, [], `v1 remnants found:\n${hits.join('\n')}`);
});

const AGENT_KEYS = ['planner', 'refiner', 'implementer', 'reviewer', 'decomposer',
  'planReviewer', 'manualTestsChecklist', 'manualWebUiTesting', 'workspaceReviewer', 'memoryDefragmenter'];
const KEY_ALLOW = new Set([
  'src/core/agent-registry.mjs',
  'src/core/engines/mock.mjs',
  'src/core/graph/seed-templates.mjs',
  'src/core/graph/builtin-workflows.mjs',
  'src/core/graph/build-plan-workflow.mjs',
  'src/core/automation-templates.mjs',
  'src/core/auto/recipes.mjs',
]);

const ENGINE_CODE = new RegExp(['^src/core/(graph|orchestrator|run-harness|auto)',
  '^src/core/run-(engine-gate|git-setup|memory|teardown|folder-members|merge-bases|code-graph|text)\\.',
  '^src/core/(night/harness-night|exec-env/harness-exec|workflow-tests/try-profile|ask-forms|node-pick)\\.',
  '^src/shared/graph/(assemble|isomorphic|flow-layout)', '^src/shared/run-steps\\.', '^ui/public/(graph|auto-proposal)'].join('|'));

test('no agent-key literal drives engine or UI control flow', () => {
  const read = files();
  for (const f of ['src/core/run-engine-gate.mjs', 'src/core/run-teardown.mjs', 'src/core/night/harness-night.mjs', 'src/shared/run-steps.mjs']) {
    assert.ok(read.includes(f) && ENGINE_CODE.test(f), `${f} is read`);
  }
  const hits = [];
  for (const f of read) {
    if (KEY_ALLOW.has(f) || !ENGINE_CODE.test(f)) continue;
    const text = stripComments(readFileSync(f, 'utf8'));
    for (const k of AGENT_KEYS) {
      if (new RegExp(`['"\`]${k}['"\`]`).test(text)) hits.push(`${f}: hardcodes agent key "${k}"`);
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});
