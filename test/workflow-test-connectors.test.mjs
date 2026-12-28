import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readRunManifest } from '../src/core/run-manifest.mjs';
import { projectKey } from '../src/core/store.mjs';
import { addManualServer, createSet, putMember, setProjectAssignment, recordTest } from '../src/core/mcp/store.mjs';
import { materializeForTest } from '../src/core/mcp/test.mjs';
import { viewContext } from '../src/core/mcp/views.mjs';
import { MOCK_CONNECTOR_PATH } from '../src/core/mcp/mock-connector.mjs';
import { runOpts } from '../src/core/phases.mjs';
import { CONNECTOR_CALLS_FILE } from '../src/core/workflow-tests/connectors.mjs';

useTempHome(after);
const scratch = [];
after(async () => { await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true }))); });

const PG_SECRET = 'pg-secret-value-1';
const SENTRY_SECRET = 'sntrys_token_value_2';
const rand = () => Math.random().toString(36).slice(2, 7);
let defs = null;
async function fixture() {
  defs ||= {
    pg: await addManualServer('pg', {
      type: 'stdio', command: 'node', args: ['/srv/pg.js'], env: { PGPASSWORD: { field: 'password' } },
      fields: [{ key: 'password', label: 'Password', secret: true, required: true }], description: 'Read-only replica',
    }),
    sentry: await addManualServer('sentry', {
      type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: { field: 'token', prefix: 'Bearer ' } },
      fields: [{ key: 'token', label: 'Sentry token', secret: true, required: true }], description: 'Sentry issues',
    }),
  };
  const dir = gitDir('wft-conn');
  const set = await createSet(`Billing ${rand()}`);
  await putMember(set.id, 'manual:pg', { enabled: true, values: {}, secrets: { password: PG_SECRET } }, { def: defs.pg });
  await putMember(set.id, 'manual:sentry', { enabled: true, values: {}, secrets: { token: SENTRY_SECRET } }, { def: defs.sentry });
  await setProjectAssignment(projectKey(dir), { sets: [set.id], includeGeneral: false });
  const m = materializeForTest(await viewContext(), set.id, 'manual:pg');
  await recordTest(set.id, 'manual:pg', { at: new Date().toISOString(), ok: true, error: null, fingerprint: m.fingerprint,
    tools: ['query'],
    toolDefs: [{ name: 'query', description: 'Run a read-only query', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
  return { dir, set };
}
const runners = (seen) => {
  const record = (ctx) => seen.push({ ctx, file: ctx.mcpConfigPath ? readFileSync(ctx.mcpConfigPath, 'utf8') : null });
  return {
    producer: async (ctx) => { record(ctx); return { status: 'ok', summary: 'ok' }; },
    verifier: async (ctx) => { record(ctx); return { status: 'ok', issues: [], review: { issues: [] }, summary: '' }; },
  };
};

test('a pretend try starts only stand-ins of the connectors, and no secret reaches the step', async () => {
  const { dir, set } = await fixture();
  const seen = [];
  const pg = `pg_${set.slug}`;
  const r = runners(seen);
  const producer = r.producer;
  let orch = null;
  r.producer = async (ctx) => {
    orch._onSessionEvent('producer', { init: true, mcpServers: [{ name: pg, status: 'connected' }] }, {});
    await orch._manifestWrites;
    return producer(ctx);
  };
  orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, runners: r,
    workflowTest: true, testConnectors: 'pretend' });
  assert.equal((await orch.run()).status, 'done');
  const pipelineDir = orch.getState().pipelineDir;
  const servers = JSON.parse(seen[0].file).mcpServers;
  assert.deepEqual(Object.keys(servers), [pg], 'sentry has no recorded tools: switched off');
  assert.deepEqual([servers[pg].command, servers[pg].args[0], servers[pg].args[2], servers[pg].args[6]],
    [process.execPath, MOCK_CONNECTOR_PATH, pg, join(pipelineDir, CONNECTOR_CALLS_FILE)]);
  assert.equal('env' in servers[pg], false);
  assert.deepEqual(JSON.parse(readFileSync(servers[pg].args[4], 'utf8')).map((t) => t.name), ['query']);
  for (const s of [PG_SECRET, SENTRY_SECRET]) assert.ok(!seen[0].file.includes(s), 'no secret in mcp.json');
  assert.doesNotMatch(seen[0].file, /MCPSECRET_/);
  assert.deepEqual(seen[0].ctx.mcpEnv, {}, 'no secret env reaches the spawn');
  assert.deepEqual([seen[0].ctx.testConnectors, seen[0].ctx.mcpStrict], ['pretend', true]);
  const o = runOpts(seen[0].ctx, { role: 'producer', prompt: 'p', systemPrompt: 's', allowedTools: [] });
  assert.equal(o.strictMcpConfig, true);
  assert.ok(o.disallowedTools.includes('mcp__claude_ai_*'));
  assert.ok(!JSON.stringify(o.spawnEnv || {}).includes(PG_SECRET));
  assert.ok((await readRunManifest(pipelineDir)).warnings.some((w) => w.includes(`sentry_${set.slug}`)));
  assert.deepEqual(orch.mcpLayer.copies.map((c) => c.name), [pg]);
  assert.deepEqual(Object.keys(orch.mcpLayer.servers), [pg]);
  assert.equal(orch.mcpLayer.servers[pg].command, process.execPath);
});
