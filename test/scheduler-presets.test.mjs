import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const H = 'X-Forwarded-Email';
let sandboxHome, projectsRoot, srv, base, project, projectDir;
const prevEnv = {};
const JSONH = { 'Content-Type': 'application/json' };
const send = (method, p, b, who) => fetch(`${base}${p}`, { method, headers: { ...JSONH, ...(who ? { [H]: who } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) });
const post = (p, b, who) => send('POST', p, b ?? {}, who);

before(async () => {
  sandboxHome = tmpDir('worca-cc-presets-home-');
  projectsRoot = tmpDir('worca-cc-presets-proot-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_PROJECTS_ROOT', 'WORCA_MOCK', 'WORCA_IDENTITY_HEADER']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_PROJECTS_ROOT = projectsRoot;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_IDENTITY_HEADER = H;
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1,::1';
  const mod = await import('../ui/server.mjs');
  await (await import('../src/core/settings.mjs')).setChatPrefs({ replyToRuns: false });
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const { addProject } = await import('../src/core/projects.mjs');
  projectDir = templateRepo('presetsapi', { branch: 'main', user: true });
  project = (await addProject({ name: 'presetsapi', path: projectDir })).find((p) => p.name === 'presetsapi');
});
after(async () => {
  if (srv) await Promise.race([
    new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
    new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
  ]);
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10 });
  await rm(projectsRoot, { recursive: true, force: true, maxRetries: 10 });
  if (projectDir) await rm(projectDir, { recursive: true, force: true, maxRetries: 10 });
});

const savePreset = async (name, setup) => (await (await post('/api/presets', { name, scope: { kind: 'project', projectDir: project.path },
  setup: { workflowId: 'wf_default', mock: true, humanInLoop: false, ...setup }, basis: { projectDir: project.path } })).json()).preset;
const runNow = async (id) => (await post(`/api/schedules/${id}/run-now`)).json();

test('a ticket from an Ask card never fires on Permissive, whatever the preset resolves to', async () => {
  const preset = await savePreset('Loose', {});
  const { createTicket } = await import('../src/core/scheduler.mjs');
  const { prepare, GUARDRAILS_DEFAULT_META_KEY } = await import('../src/core/db.mjs');
  const ticket = () => createTicket({ title: 'nightly', projectDir: project.path, runAtMs: Date.now() + 86400000,
    request: { projectDir: project.path, prompt: 'nightly', guardrailsId: 'normal', internal: { presetName: 'Loose' } },
    askThreadId: 'th_test', askCardId: 'card_test', presetId: preset.id });
  prepare("INSERT OR REPLACE INTO store_meta (key, kind, data) VALUES (?, 'setting', ?)").run(GUARDRAILS_DEFAULT_META_KEY, JSON.stringify('permissive'));
  try {
    const now = await runNow(ticket().id);
    assert.equal(now.status, 'failed');
    assert.match(now.failReason, /scheduled from Chat and the run preset "Loose" now resolves to Permissive guardrails/);
    assert.equal(now.pipelineId ?? null, null, 'no run was started');
  } finally {
    prepare('DELETE FROM store_meta WHERE key = ?').run(GUARDRAILS_DEFAULT_META_KEY);
  }
  const fresh = await runNow(ticket().id);
  assert.doesNotMatch(String(fresh.failReason || ''), /resolves to Permissive/);
});

test('every way to start a run keeps the guardrail set the person picked, and a chat card that names none starts on Normal, not on a Permissive default', async () => {
  const { _testing: { ctx } } = await import('../ui/server.mjs');
  const { createThread, appendMessage, findCard, newAskId } = await import('../src/core/ask/store.mjs');
  const { prepare, GUARDRAILS_DEFAULT_META_KEY } = await import('../src/core/db.mjs');
  const { writeGuardrailSet } = await import('../src/core/guardrail-store.mjs');
  const own = (await writeGuardrailSet({ name: 'No network', settings: { deny: ['Bash(curl:*)'] } })).id;

  const request = { projectDir: project.path, prompt: 'x', title: 'Tidy', workflowId: 'wf_default', sourceBranch: 'main', mock: true };
  const later = { scheduledFor: new Date(Date.now() + 86400000).toISOString() };
  const weekly = { repeat: { rule: { freq: 'weekly', weekdays: ['mo'], time: '02:00', tz: 'UTC' } } };
  const pick = (id) => (id ? { guardrailsId: id } : {});
  const inChat = (card) => {
    const [askThreadId, askCardId] = [createThread({ title: 'Tidy' }).id, newAskId('card')];
    appendMessage(askThreadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: askCardId, state: 'proposed', card }] });
    return { askThreadId, askCardId };
  };
  const runCard = (id) => ({ target: 'project', projectKey: project.key, projectName: 'presetsapi', projectDir: project.path, workflowId: 'wf_default',
    title: 'Tidy', brief: 'x', sourceBranch: 'main', guardrailsId: id || 'normal', named: id ? ['guardrails'] : [] });
  const start = async (body) => (await (await post('/api/run', { ...request, ...body })).json());
  const fired = async (made) => runNow(made.scheduleId || made.runId);
  const doors = {
    'New run': (id) => start(pick(id)),
    'a schedule': async (id) => fired(await start({ ...pick(id), ...later })),
    'a repeating schedule': async (id) => fired(await start({ ...pick(id), ...weekly })),
    'a schedule that follows a preset': async (id) => fired(await start({ presetId: (await savePreset(`Preset ${id}`, pick(id))).id, ...later })),
    'a schedule that changes the set of its preset': async (id) => fired(await start({ ...pick(id), presetId: (await savePreset(`Changed ${id}`, pick('permissive'))).id, ...later })),
    'Start on a chat card': (id) => start({ ...pick(id), ...inChat(runCard(id)) }),
    'a chat card for later': async (id) => fired(await start({ ...pick(id), ...inChat(runCard(id)), ...later })),
    'a chat card Worca starts itself': async (id) => {
      const card = runCard(id);
      const { askThreadId: threadId, askCardId: cardId } = inChat(card);
      await ctx.autoStarter.start({ threadId, cardId, card, viewer: null, actor: 'local' });
      return findCard(threadId, cardId).block;
    },
    'a chat card that changes an ended run': async (id) => {
      const { askThreadId, askCardId } = inChat({ type: 'changes', text: 'x', pipelineId: null, run: { ...request, ...pick(id) },
        landing: { kind: 'follow-up', title: 'Follow-up', start: 'Start follow-up', target: { featureId: null, sourceBranch: 'main', index: null } } });
      return (await (await post(`/api/ask/threads/${askThreadId}/cards/${askCardId}`, { verb: 'start' })).json()).block.card.result;
    },
  };
  const rows = [
    ...Object.keys(doors).map((door) => [door, own, own]),
    ['New run', null, 'permissive'],
    ['Start on a chat card', null, 'normal'],
    ['a chat card for later', null, 'normal'],
    ['a chat card Worca starts itself', null, 'normal'],
    ['a chat card that changes an ended run', 'permissive', 'normal'],
  ];

  prepare("INSERT OR REPLACE INTO store_meta (key, kind, data) VALUES (?, 'setting', ?)").run(GUARDRAILS_DEFAULT_META_KEY, JSON.stringify('permissive'));
  try {
    for (const [door, picked, want] of rows) {
      const { runId, ...rest } = await doors[door](picked);
      const entry = ctx.runs.get(runId);
      assert.ok(entry, `${door}, picked ${picked}, no run: ${JSON.stringify(rest)}`);
      entry.orch.stop('test');
      assert.equal(entry.orch.guardrailsId, want, `${door}, picked ${picked}`);
    }
  } finally {
    prepare('DELETE FROM store_meta WHERE key = ?').run(GUARDRAILS_DEFAULT_META_KEY);
    await stopAndSettle(ctx.runs);
  }
});
