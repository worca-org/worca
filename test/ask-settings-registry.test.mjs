import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsRegistry } from '../src/core/ask/settings-registry.mjs';

const PROJECT = { key: 'shop-1a2b3c4d', name: 'shop', path: '/p/shop' };
const MODELS = [
  { id: 'claude-opus-5-5', efforts: ['medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-sonnet-5', efforts: ['medium', 'high'] },
];
const SCHED = { graceMin: 'scheduleGraceMin', ifMissed: 'scheduleIfMissed', maxFailures: 'scheduleMaxFailures' };
function applyBody(s, body) {
  const [[key, v]] = Object.entries(body);
  if (key === 'schedule') { for (const [k, x] of Object.entries(v)) { if (x === null || x === '') delete s[SCHED[k]]; else s[SCHED[k]] = x; } return; }
  if (key === 'sync') { s.sync = { ...(s.sync || {}) }; for (const [k, x] of Object.entries(v)) { if (x === null) delete s.sync[k]; else s.sync[k] = x; } return; }
  if (key === 'chat') { s.chat = { ...(s.chat || {}), notify: { ...((s.chat || {}).notify || {}), ...v.notify } }; return; }
  if (key === 'workspaceScan') { if (v) s.workspaces = { scan: v }; else delete s.workspaces; return; }
  if (key === 'theme') { if (v === '' || v === 'system') delete s.theme; else s.theme = v; return; }
  if (v === '' || v === null) delete s[key]; else s[key] = v;
}
function setup({ settings = {}, own = {}, writable = true, projectIds = null } = {}) {
  const s = { ...settings };
  const layer = { ...own };
  const bodies = []; const patches = []; const slots = [];
  const reg = createSettingsRegistry({
    readSettings: () => s,
    roles: () => [{ key: 'planner', label: 'Planner' }],
    listModels: async () => MODELS,
    assertSlotModels: async (items) => {
      slots.push(...items);
      for (const it of items) if (!MODELS.some((m) => m.id === it.value.model)) throw new Error(`${it.id}: unknown model "${it.value.model}" — add it to the catalog first`);
    },
    projectSettingIds: (roles) => projectIds || ['run.engine', 'pipelineCostLimitUsd', 'askMaxTurns', 'askWeb', 'nightMode.enabled', 'skillMount', ...roles.map((r) => `models.claude.steps.${r}`)],
    resolveSetting: (id) => {
      const dflt = id === 'askMaxTurns' ? 400 : null;
      return { value: layer[id] ?? dflt, source: layer[id] !== undefined ? 'project' : 'default', layers: { project: layer[id], user: undefined, team: undefined, default: dflt } };
    },
    assertProjectSettingsPatch: (patch) => Object.entries(patch).map(([id, value]) => {
      if (id === 'askMaxTurns' && value !== null && !(Number.isSafeInteger(value) && value >= 1 && value <= 500)) throw Object.assign(new Error('askMaxTurns must be an integer between 1 and 500'), { status: 400 });
      return { entry: { id, ...(id.startsWith('models.') ? { family: 'steps', engine: 'claude' } : {}) }, value };
    }),
    projects: async () => [PROJECT],
    scanDefaults: { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' },
    ...(writable ? {
      applyUser: async (body) => { bodies.push(body); applyBody(s, body); },
      applyProject: async (p, patch) => { patches.push([p.key, patch]); for (const [k, v] of Object.entries(patch)) { if (v === null) delete layer[k]; else layer[k] = v; } },
    } : {}),
  });
  return { reg, s, layer, bodies, patches, slots };
}

test('list_settings rows: user scope lists the Settings page, never a secret, a folder, a command or the chat\'s own powers', async () => {
  const { reg } = setup();
  const out = await reg.list({ scope: 'user' });
  const ids = out.settings.map((r) => r.id);
  for (const id of ['theme', 'uiLevel', 'pipelineCostLimitUsd', 'sync.beforeRun', 'schedule.graceMin', 'chat.notify.done', 'askMaxTurns', 'models.claude.ask', 'models.claude.memoryDefrag', 'run.engine', 'models.claude.steps.planner', 'workspaceScan.scanEffort', 'updateCheck']) assert.ok(ids.includes(id), id);
  for (const id of ids) assert.ok(!/^(root|projectsRoot|actions|askWeb|chat\.scriptTools|chat\.channels|nightMode|providers|speech)(\.|$)/.test(id), `never listed: ${id}`);
  assert.ok((await reg.list({ scope: 'user', query: 'sync.' })).settings.every((r) => r.id.startsWith('sync.')));
});
