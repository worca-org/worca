import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { createAskTools } from './helpers/ask-tools.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { addLine, readList } from '../src/core/memory/list.mjs';

useTempHome(after);

const AA = 'aa-0000aaaa'; const BB = 'bb-0000bbbb'; const CC = 'cc-0000cccc'; const WS = 'wks-ab-0000abcd';
const CATALOG = { projects: [AA, BB, CC].map((key) => ({ key, name: key.slice(0, 2), path: `/p/${key}` })), workspaces: [{ id: WS, name: 'AB', projectKeys: [AA, BB] }], workflows: [] };
const P = (projectKey) => ({ projectKey });
const linesOf = (where) => readList(where).lines.map((line) => line.text);
const refused = async (call, why) => assert.equal((await call).ok, false, why);

function gated(scope, { chat = true } = {}) {
  const seen = [];
  const ok = (type) => async (input) => { seen.push([type, input]); return { ok: true, card: { type } }; };
  const tools = createAskTools({
    limits: ASK_LIMITS, redact: (s) => s, buildCatalog: async () => CATALOG,
    ...(chat ? { pinnedScope: () => scope } : {}),
    validateProposal: ok('run'),
    workflow: { propose: async (o) => { seen.push(['workflow', o]); return { ok: true, mode: o.mode }; } },
    turnOrigin: 'person', listPeople: async (where) => { seen.push(['people', where]); return [{ name: 'ana', runs: 1 }]; },
    metrics: { validateChange: ok('metrics') }, policy: { validateChange: ok('policy') }, away: { validateChange: ok('away') },
    actions: { validateChange: ok('actions') }, projectChanges: { validateChange: ok('project') }, workspaceChanges: { validateChange: ok('workspace') },
    chatActions: { settings: { check: async (r) => { seen.push(['setting', r]); return { ok: true, def: { id: r.id, scope: r.scope }, project: r.projectKey ? { key: r.projectKey } : null, value: r.value, before: { text: 'a' }, after: { text: 'b' } }; } } },
  });
  return { tools, seen };
}

test('the scope gate: acting tools refuse a project or workspace outside the chat scope; nothing named takes the scope (No project → noProject for propose_run); reads stay open; no reader = no chat = no gate', async () => {
  await checkRows([
    { name: 'propose_run in No project: nothing named → noProject:true; a named project is refused, never validated', run: async () => {
      const { tools, seen } = gated(null);
      assert.deepEqual(await tools.call('propose_run', { brief: 'x' }), { ok: true, card: { type: 'run' } });
      assert.deepEqual(seen[0], ['run', { brief: 'x', noProject: true }]);
      await refused(tools.call('propose_run', { brief: 'x', projectKey: AA }));
      assert.equal(seen.length, 1);
    } },
    { name: 'propose_run in a project chat: nothing named → the project; noProject:true passes; another project or a workspace is refused', run: async () => {
      const { tools, seen } = gated(P(AA));
      await tools.call('propose_run', { brief: 'x' });
      await tools.call('propose_run', { brief: 'x', noProject: true });
      assert.deepEqual(seen.map((s) => s[1]), [{ brief: 'x', projectKey: AA }, { brief: 'x', noProject: true }]);
      await tools.call('propose_run', { brief: 'x', noProject: true, projectKey: BB });
      assert.deepEqual(seen[2], ['run', { brief: 'x', noProject: true, projectKey: BB }], 'noProject plus a key skips the gate: validateProposal answers tooManyTargets');
      await tools.call('propose_away_mode_change', { level: 'user', projectKey: BB, set: {} });
      assert.equal(seen[3][0], 'away', 'a user-level Away change names no project target');
      await refused(tools.call('propose_run', { brief: 'x', projectKey: BB }));
      await refused(tools.call('propose_run', { brief: 'x', workspaceId: WS }));
    } },
    { name: 'a workspace chat: the workspace and its member projects are in scope; any other project is not', run: async () => {
      const { tools, seen } = gated({ workspaceId: WS });
      await tools.call('propose_run', { brief: 'x', projectKey: BB });
      assert.deepEqual(seen[0], ['run', { brief: 'x', projectKey: BB }]);
      await refused(tools.call('propose_run', { brief: 'x', projectKey: CC }));
    } },
    { name: 'every other acting tool: a target outside the scope is refused in its own shape, and the core is never reached', run: async () => {
      const { tools, seen } = gated(P(AA));
      await refused(tools.call('propose_metrics_change', { kind: 'record', projectKey: BB, record: false }));
      await refused(tools.call('propose_policy_change', { kind: 'edit', projectKey: BB }));
      await refused(tools.call('propose_away_mode_change', { level: 'project', projectKey: BB, set: { enabled: true } }));
      await refused(tools.call('propose_actions_change', { kind: 'project', projectKey: BB, actions: [] }));
      await refused(tools.call('propose_actions_change', { kind: 'stacks', workspaceId: WS, stacks: [] }));
      await refused(tools.call('propose_project_change', { kind: 'sandbox', projectKey: BB, backend: 'docker', network: 'open' }));
      await refused(tools.call('propose_workspace_change', { kind: 'rename', workspaceId: WS, name: 'X' }));
      await refused(tools.call('propose_workspace_change', { kind: 'remove_member', workspaceId: WS, projectKey: AA }), 'the member is in scope, its workspace is not');
      await refused(tools.call('change_setting', { id: 'theme', scope: 'project', projectKey: BB, value: 'dark' }));
      await addLine(BB, { text: 'theirs' });
      await refused(tools.call('remember', { where: 'project', projectKey: BB, text: 'mine' }));
      await refused(tools.call('forget', { where: 'project', projectKey: BB, line: 'theirs' }));
      await assert.rejects(tools.call('propose_workflow', { task: 't', projectKey: BB }), { name: 'AskToolError' });
      assert.deepEqual([seen, linesOf(BB)], [[], ['theirs']]);
    } },
    { name: 'No project, nothing named: memory writes and propose_workflow say there is no project; a workspace create and the memory for everywhere are no target', run: async () => {
      const { tools, seen } = gated(null);
      await refused(tools.call('remember', { where: 'project', text: 'b' }));
      await assert.rejects(tools.call('propose_workflow', { task: 't' }), { name: 'AskToolError' });
      await tools.call('propose_workspace_change', { kind: 'create', name: 'X', projectKeys: [AA, BB] });
      await tools.call('remember', { where: 'everywhere', text: 'for all' });
      assert.deepEqual([seen.map((s) => s[0]), linesOf('everywhere')], [['workspace'], ['for all']]);
    } },
    { name: 'reads stay open: list_people on another project, in No project and in a project chat', run: async () => {
      for (const scope of [null, P(AA)]) {
        const { tools, seen } = gated(scope);
        assert.deepEqual((await tools.call('list_people', { projectKey: BB })).map((person) => person.name), ['ana']);
        assert.deepEqual(seen[0], ['people', { projectKey: BB }]);
      }
    } },
    { name: 'no scope reader = no chat: nothing is filled and nothing refused (unit fakes, reader-only hosts)', run: async () => {
      const { tools, seen } = gated(null, { chat: false });
      await tools.call('propose_run', { brief: 'x', projectKey: BB });
      await tools.call('propose_run', { brief: 'x' });
      assert.deepEqual(seen.map((s) => s[1]), [{ brief: 'x', projectKey: BB }, { brief: 'x' }]);
    } },
  ]);
});
