import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { readRunManifest } from '../src/core/run-manifest.mjs';
import { writeGuardrailSet } from '../src/core/guardrail-store.mjs';
import { gateRules } from '../src/core/guardrails.mjs';
import { projectKey } from '../src/core/store.mjs';
import { addManualServer, createSet, putMember, setProjectAssignment, putPolicyServer } from '../src/core/mcp/store.mjs';

useTempHome(after);

const PG_SECRET = 'pg-secret-value-1';
const SENTRY_SECRET = 'sntrys_token_value_2';

const DEF = {};
let catalogReady = null;
const ensureCatalog = () => (catalogReady ||= (async () => {
  DEF.pg = await addManualServer('pg', {
    type: 'stdio', command: 'node', args: ['/srv/pg.js'], env: { PGPASSWORD: { field: 'password' } },
    fields: [{ key: 'password', label: 'Password', secret: true, required: true }], description: 'Read-only replica',
  });
  DEF.sentry = await addManualServer('sentry', {
    type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: { field: 'token', prefix: 'Bearer ' } },
    fields: [{ key: 'token', label: 'Sentry token', secret: true, required: true }], description: 'Sentry issues',
  });
  await putPolicyServer('acme/platform/github', { def: { type: 'http', url: 'https://gh.example.com/mcp', fields: [], description: 'GitHub' }, hash: 'h1' });
})());
const rand = () => Math.random().toString(36).slice(2, 7);

async function fixture() {
  await ensureCatalog();
  const dir = gitDir('mcp-run');
  const set = await createSet(`Billing ${rand()}`);
  await putMember(set.id, 'manual:pg', { enabled: true, values: {}, secrets: { password: PG_SECRET } }, { def: DEF.pg });
  await putMember(set.id, 'manual:sentry', { enabled: true, values: {}, secrets: { token: SENTRY_SECRET } }, { def: DEF.sentry });
  await setProjectAssignment(projectKey(dir), { sets: [set.id], includeGeneral: false });
  return { dir, set };
}

function runners(seen) {
  const record = (ctx) => seen.push({ ctx, file: ctx.mcpConfigPath ? readFileSync(ctx.mcpConfigPath, 'utf8') : null });
  return {
    producer: async (ctx) => { record(ctx); return { status: 'ok', summary: 'ok' }; },
    verifier: async (ctx) => { record(ctx); return { status: 'ok', issues: [], review: { issues: [] }, summary: '' }; },
  };
}
const serversOf = (rec) => Object.keys(JSON.parse(rec.file).mcpServers).sort();

test('a run gets its target\'s registry copies; a deny rule reaches them and counts in denyCount; nothing secret is persisted', async () => {
  const { dir, set } = await fixture();
  const gr = await writeGuardrailSet({ name: `Deny pg ${set.id}`, settings: { honorProjectSettings: true, envScrub: false, envAllowlist: [], protectedPaths: [], deny: ['mcp__pg__query'] } });
  const seen = [];
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, runners: runners(seen), guardrailsId: gr.id });
  assert.equal((await orch.run()).status, 'done');
  assert.deepEqual(serversOf(seen[0]), [`pg_${set.slug}`, `sentry_${set.slug}`]);
  assert.deepEqual(gateRules(orch.guardrailPermissionRules).deny, ['mcp__pg__query', `mcp__pg_${set.slug}__query`]);
  assert.equal('mcpOptOut' in orch._buildResumePoint(null), false, 'no opt-out (propose_run, chains, CLI): none rides the resume point');
  const manifest = await readRunManifest(join(orch.getState().pipelineDir));
  assert.ok(manifest.guardrails.denyCount >= 2, 'the added rule and its copy are counted');
  const persisted = JSON.stringify(manifest) + JSON.stringify(readPipelineForResume(orch.state.id).row)
    + await readFile(join(orch.getState().pipelineDir, 'live-log.ndjson'), 'utf8');
  for (const s of [PG_SECRET, SENTRY_SECRET]) {
    assert.ok(!persisted.includes(s), 'no secret value in run.json, the row or the log');
    assert.ok(seen.every((r) => !r.file.includes(s)), 'mcp.json carries refs only');
  }
});

