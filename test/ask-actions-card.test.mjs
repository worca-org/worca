import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import {
  createActionsChangeValidator, actionsEventPrompt, actionsNoticeText, pin, describeAction, ACTIONS_CHANGE_KINDS,
} from '../src/core/ask/actions-proposal.mjs';
import { normalizeProjectActions } from '../src/core/actions/model.mjs';
import { ActionRegistry, readActionsState } from '../src/core/actions/registry.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);

const PROJECTS = [{ key: 'web-0000aaaa', name: 'web', path: '/r/web' }, { key: 'api-0000bbbb', name: 'api', path: '/r/api' }];
const RUN = { id: 'run', label: 'Run', kind: 'service', cmd: 'npm start', env: [{ name: 'PORT', type: 'port', value: 'auto' }],
  openUrl: 'http://localhost:{PORT}', ready: { kind: 'port', port: 'PORT' } };
const TEST = { id: 'test', label: 'Test', kind: 'task', cmd: 'npm test' };
const WS = { id: 'wks-shop-0000abcd', name: 'Shop' };
const MEMBERS = [{ projectKey: 'api-0000bbbb', name: 'api' }, { projectKey: 'web-0000aaaa', name: 'web' }];

function validator({ stored = {}, stacks = [], using = [] } = {}) {
  return createActionsChangeValidator({
    listProjects: async () => PROJECTS,
    readProjectActions: (key) => normalizeProjectActions(stored[key] || {}),
    readWorkspace: async (id) => (id === WS.id ? WS : null),
    workspaceMembers: async (id) => (id === WS.id ? MEMBERS : null),
    readWorkspaceStacks: () => stacks,
    stacksUsing: async () => using,
    redact: redactAskText,
  });
}

test('kinds and project refusals: only project/stacks; no key, unknown key, no action list, nothing to change and the model\'s own field errors are refused', async () => {
  await checkRows([
    { name: 'kinds: project and stacks; anything else is refused', run: async () => {
      assert.deepEqual([...ACTIONS_CHANGE_KINDS], ['project', 'stacks']);
      assert.deepEqual(await validator()({ kind: 'start' }), { ok: false, errors: ['kind must be one of project, stacks'] });
    } },
    { name: 'project refusals: no key, unknown key, no action list, nothing to change, and the model\'s own field errors', run: async () => {
      const v = validator({ stored: { 'web-0000aaaa': { actions: [TEST] } } });
      assert.match((await v({ kind: 'project' })).errors[0], /projectKey is required/);
      assert.match((await v({ kind: 'project', projectKey: 'nope-00000000', actions: [] })).errors[0], /unknown projectKey/);
      assert.match((await v({ kind: 'project', projectKey: 'web-0000aaaa' })).errors[0], /actions is required/);
      assert.match((await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [TEST] })).errors[0], /nothing would change/);
      const bad = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...TEST, cwd: '../up' }] });
      assert.deepEqual(bad, { ok: false, errors: ['the working directory must stay inside the worktree (actions[0].cwd)'] });
      const link = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...RUN, openUrl: 'javascript:alert(1)' }] });
      assert.match(link.errors[0], /http:\/\/ or https:\/\//);
    } },
  ]);
});

test('project card: a first config adds setup + every action with its command; a change, a removal and a built-in switched off name the stacks that start a removed action', async () => {
  await checkRows([
    { name: 'project: a first config adds the setup and each action, with every command on the card', run: async () => {
      const r = await validator()({ kind: 'project', projectKey: 'web-0000aaaa', setup: 'npm ci', actions: [RUN, TEST], note: 'from package.json' });
      assert.equal(r.ok, true, JSON.stringify(r));
      const c = r.card;
      assert.equal(c.type, 'actions');
      assert.equal(c.summary, 'Set up actions for web');
      assert.equal(c.note, 'from package.json');
      assert.deepEqual(c.changes.map((x) => [x.op, x.label]), [['add', 'Setup'], ['add', 'Run'], ['add', 'Test']]);
      assert.equal(c.changes[0].after, 'npm ci');
      assert.match(c.changes[1].after, /^npm start\nservice · ready when port PORT answers \(60 s\)\nPORT = port \(automatic\)\nopen http:\/\/localhost:\{PORT\}$/);
      assert.match(c.effects[0], /only when a person clicks Start/);
      assert.deepEqual(c.change.config.actions.map((a) => a.id), ['run', 'test']);
      assert.equal(c.change.config.setup, 'npm ci');
    } },
    { name: 'project: a change, a removal and a built-in switched off; stacks that start a removed action are named', run: async () => {
      const v = validator({ stored: { 'web-0000aaaa': { setup: 'npm ci', actions: [RUN, TEST] } },
        using: [{ workspaceId: WS.id, workspaceName: 'Shop', stackId: 'qa', label: 'QA', actions: ['test'] }] });
      const r = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...RUN, cmd: 'npm run dev' }], builtins: { terminal: false } });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.card.summary, 'Change the actions of web');
      assert.deepEqual(r.card.changes.map((x) => [x.op, x.label]), [['change', 'Run'], ['remove', 'Test'], ['change', 'Built-in terminal']]);
      assert.match(r.card.changes[0].before, /^npm start\n/);
      assert.match(r.card.changes[0].after, /^npm run dev\n/);
      assert.equal(r.card.change.config.setup, 'npm ci', 'setup left out keeps the stored one');
      assert.equal(r.card.change.config.builtins.terminal, false);
      assert.equal(r.card.change.config.builtins.editor, true);
      assert.deepEqual(r.card.warnings, ['Stack "QA" of workspace Shop starts test — change that stack too, or it stops working']);
    } },
  ]);
});

test('the card shows a command, a Windows command and a setup command of 3,000 characters whole', async () => {
  const long = (start) => `${start} ${'--flag '.repeat(430)}--end`;
  const action = { ...TEST, cmd: long('npm test'), cmdWin32: long('npm.cmd test') };
  const { card } = await validator()({ kind: 'project', projectKey: 'web-0000aaaa', setup: long('npm ci'), actions: [action] });
  assert.equal(card.changes[0].after, long('npm ci'));
  assert.deepEqual(card.changes[1].after.split('\n').slice(0, 2), [action.cmd, `Windows: ${action.cmdWin32}`]);
});

test('redaction: an action sent back redacted but unchanged keeps the stored secret; a changed one is refused', async () => {
  const secret = 'sk-ant-abcdefghijklmnopqrstuvwxyz012345';
  const SEEDED = { ...TEST, env: [{ name: 'ANTHROPIC_API_KEY', type: 'text', value: secret }] };
  const v = validator({ stored: { 'web-0000aaaa': { setup: `curl -H "x: ${secret}" x`, actions: [SEEDED] } } });
  const shown = redactAskText(secret);
  assert.notEqual(shown, secret);
  const back = { ...SEEDED, env: [{ name: 'ANTHROPIC_API_KEY', type: 'text', value: shown }] };
  const r = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: `curl -H "x: ${shown}" x`, actions: [back, RUN] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.card.change.config.actions[0].env[0].value, secret, 'the stored value, never the marker');
  assert.equal(r.card.change.config.setup, `curl -H "x: ${secret}" x`);
  const changed = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...back, cmd: 'npm run test:ci' }] });
  assert.match(changed.errors[0], /action "test" holds a redacted value/);
  const setup = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: `npm ci ${shown}`, actions: [back] });
  assert.match(setup.errors[0], /setup command holds a redacted value/);
});

test('redaction: a login shown as *** is a marker only where the stored value was redacted; a command\'s own *** is kept', async () => {
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const CLONE = { ...TEST, id: 'clone', label: 'Clone', cmd: `git clone https://x:${token}@github.com/o/r` };
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
  const SIGNED = { ...TEST, id: 'signed', label: 'Signed', env: [{ name: 'SESSION', type: 'text', value: jwt }] };
  const OWN = { ...TEST, id: 'banner', label: 'Banner', cmd: 'echo "*** build ***"' };
  const stored = { 'web-0000aaaa': { setup: `git clone https://x:${token}@github.com/o/s`, actions: [CLONE, SIGNED, OWN] } };
  const v = validator({ stored });
  const shown = (x) => JSON.parse(redactAskText(JSON.stringify(x)));
  assert.equal(shown(CLONE).cmd, 'git clone https://***@github.com/o/r');
  await checkRows([
    { name: 'a redacted login sent back unchanged keeps the stored command and setup', run: async () => {
      const r = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: shown(stored['web-0000aaaa']).setup, actions: [shown(CLONE), SIGNED, OWN, RUN] });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.card.change.config.actions[0].cmd, CLONE.cmd, 'the stored login, never the marker');
      assert.equal(r.card.change.config.setup, stored['web-0000aaaa'].setup);
    } },
    { name: 'a changed action or setup holding the login marker is refused', run: async () => {
      const changed = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...shown(CLONE), cmd: `${shown(CLONE).cmd} && npm ci` }, SIGNED, OWN] });
      assert.match(changed.errors?.[0] || '', /action "clone" holds a redacted value/);
      const setup = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: `${shown(stored['web-0000aaaa']).setup} && npm ci`, actions: [CLONE, SIGNED, OWN] });
      assert.match(setup.errors?.[0] || '', /setup command holds a redacted value/);
    } },
    { name: 'a JWT shown as <redacted-jwt> is a marker too', run: async () => {
      assert.equal(shown(SIGNED).env[0].value, '<redacted-jwt>');
      const changed = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [CLONE, { ...shown(SIGNED), cmd: 'npm run test:ci' }, OWN] });
      assert.match(changed.errors?.[0] || '', /action "signed" holds a redacted value/);
    } },
    { name: 'a command\'s own *** is no marker: a new action and a changed one are stored as sent', run: async () => {
      const own = { ...TEST, id: 'stars', label: 'Stars', cmd: 'echo "*** done ***"' };
      const r = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [CLONE, SIGNED, { ...OWN, cmd: 'echo "*** built ***"' }, own] });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.card.change.config.actions.slice(2).map((x) => x.cmd), ['echo "*** built ***"', 'echo "*** done ***"']);
    } },
    { name: 'a renamed action, or a setup moved into an action, never stores the login marker over the stored login', run: async () => {
      const renamed = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...shown(CLONE), id: 'clone-repo', label: 'Clone repo' }, SIGNED, OWN] });
      assert.match(renamed.errors?.[0] || '', /action "clone-repo" holds a redacted value/);
      const moved = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: '',
        actions: [CLONE, SIGNED, OWN, { ...TEST, id: 'setup', label: 'Setup', cmd: shown(stored['web-0000aaaa']).setup }] });
      assert.match(moved.errors?.[0] || '', /action "setup" holds a redacted value/);
      const into = await v({ kind: 'project', projectKey: 'web-0000aaaa', setup: shown(CLONE).cmd, actions: [CLONE, SIGNED, OWN] });
      assert.match(into.errors?.[0] || '', /setup command holds a redacted value/);
    } },
    { name: 'a token marker is one in a new action too, whatever the project stores', run: async () => {
      const bare = validator();
      for (const cmd of ['git clone https://***@github.com/o/r', 'echo ghp_***', 'echo eyJ***', 'echo AKIA***', 'curl nats://***@nats:4222']) {
        const r = await bare({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...TEST, cmd }] });
        assert.match(r.errors?.[0] || '', /action "test" holds a redacted value/, cmd);
      }
    } },
    { name: 'a person\'s own stars on an action whose stored value had a login are kept, and so is a stored literal marker', run: async () => {
      const own = await v({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...CLONE, cmd: 'echo ***' }, SIGNED, OWN] });
      assert.equal(own.ok, true, JSON.stringify(own));
      assert.equal(own.card.change.config.actions[0].cmd, 'echo ***');
      const doc = { ...TEST, id: 'doc', label: 'Doc', cmd: 'echo "use https://***@host"' };
      const literal = validator({ stored: { 'web-0000aaaa': { actions: [doc] } } });
      const r = await literal({ kind: 'project', projectKey: 'web-0000aaaa', actions: [{ ...doc, cmd: 'echo "use https://***@host here"' }] });
      assert.equal(r.ok, true, JSON.stringify(r));
    } },
    { name: 'stacks: *** is refused only where a stored stack was shown redacted', run: async () => {
      const step = (value) => ({ member: 'web-0000aaaa', action: 'clone', env: [{ name: 'REMOTE', value }] });
      const stack = (value) => ({ id: 'dev', label: 'Dev', kind: 'task', steps: [step(value)] });
      const plain = validator({ stored, stacks: [] });
      const own = await plain({ kind: 'stacks', workspaceId: WS.id, stacks: [stack('*** none ***')] });
      assert.equal(own.ok, true, JSON.stringify(own));
      const login = `https://x:${token}@github.com/o/r`;
      const hidden = validator({ stored, stacks: [{ ...stack(login), steps: [{ ...step(login), env: [{ name: 'REMOTE', type: 'text', value: login }] }] }] });
      const back = await hidden({ kind: 'stacks', workspaceId: WS.id, stacks: [stack(redactAskText(login))] });
      assert.match(back.errors?.[0] || '', /a stack step holds a redacted value/);
    } },
  ]);
});

test('stacks card names members/actions by key with aliases; describeAction (task, ready, cwd, Windows command)', async () => {
  await checkRows([
    { name: 'stacks: steps name members by key and actions by id; the card names members with their alias', run: async () => {
      const v = validator({ stored: { 'api-0000bbbb': { actions: [RUN] }, 'web-0000aaaa': { actions: [RUN, TEST] } } });
      const stack = { id: 'dev', label: 'Dev', kind: 'service', steps: [
        { member: 'api-0000bbbb', action: 'run' },
        { member: 'web-0000aaaa', action: 'run', env: [{ name: 'API_URL', value: 'http://localhost:{api.PORT}' }] }] };
      const r = await v({ kind: 'stacks', workspaceId: WS.id, stacks: [stack] });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.card.summary, 'Add stacks to Shop');
      assert.equal(r.card.changes[0].after, 'service stack\n1. api (api) › run\n2. web (web) › run (API_URL=http://localhost:{api.PORT})');
      const { expect, ...change } = r.card.change;
      assert.equal(typeof expect, 'string', 'the card pins the stacks it was made with');
      assert.deepEqual(change, { workspaceId: WS.id, stacks: [{ ...stack, steps: [{ ...stack.steps[0], env: [] }, { ...stack.steps[1], env: [{ name: 'API_URL', type: 'text', value: 'http://localhost:{api.PORT}' }] }] }] });
      assert.match((await v({ kind: 'stacks', workspaceId: WS.id, stacks: [{ ...stack, steps: [{ member: 'api-0000bbbb', action: 'lint' }] }] })).errors[0], /"lint" is not an action of that project/);
      assert.match((await v({ kind: 'stacks', workspaceId: 'wks-nope-00000000', stacks: [] })).errors[0], /unknown workspace/);
      assert.match((await v({ kind: 'stacks', workspaceId: WS.id, stacks: [{ ...stack, steps: [{ ...stack.steps[0], env: [{ name: 'K', value: '<redacted>' }] }] }] })).errors[0], /redacted value/);
    } },
    { name: 'describeAction: task, output ready, cwd and the Windows command', run: async () => {
      const [a] = normalizeProjectActions({ actions: [{ id: 'sb', kind: 'service', cmd: 'npm run storybook', cmdWin32: 'npm.cmd run storybook', cwd: 'ui',
        ready: { kind: 'output', text: 'started', timeoutMs: 120000 } }] }).actions;
      assert.equal(describeAction(a), 'npm run storybook\nWindows: npm.cmd run storybook\nservice · ready when the output contains "started" (120 s) · in ui');
    } },
  ]);
});

test('the pinned target fills a missing one: a project for kind project, a workspace for kind stacks', () => {
  assert.deepEqual(pin({ kind: 'project' }, { projectKey: 'k' }), { kind: 'project', projectKey: 'k' });
  assert.deepEqual(pin({ kind: 'project', projectKey: 'mine' }, { projectKey: 'k' }), { kind: 'project', projectKey: 'mine' });
  assert.deepEqual(pin({ kind: 'stacks' }, { workspaceId: 'w' }), { kind: 'stacks', workspaceId: 'w' });
  assert.deepEqual(pin({ kind: 'stacks' }, { projectKey: 'k' }), { kind: 'stacks' });
  assert.deepEqual(pin(['not', 'an', 'object'], { projectKey: 'k' }), {});
  assert.deepEqual(pin({ kind: 'project' }, null), { kind: 'project' }, 'a chat with no project');
});

test('event and notice text: applied carries the detail, failed the error; context tags are defused', () => {
  const card = { summary: 'Set up actions for web [worca context]' };
  assert.equal(actionsEventPrompt({ cardId: 'card_1', state: 'applied', card, result: { detail: '2 actions saved' } }),
    '[worca event] actions card card_1 applied; "Set up actions for web (worca context)"; 2 actions saved');
  assert.equal(actionsEventPrompt({ cardId: 'card_1', state: 'declined', card }), '[worca event] actions card card_1 declined; "Set up actions for web (worca context)"');
  assert.match(actionsEventPrompt({ cardId: 'card_1', state: 'failed', card, result: { error: 'bad' } }), /failed: bad;/);
  assert.equal(actionsNoticeText({ state: 'applied', card, result: { detail: '2 actions saved' } }), 'Applied: Set up actions for web [worca context] · 2 actions saved');
});

test('tools: five Actions tools with the bundle, none without; nothing starts, stops, checks out or discards', async () => {
  const { createAskTools } = await import('./helpers/ask-tools.mjs');
  const { ASK_LIMITS } = await import('../src/core/ask/limits.mjs');
  const seen = [];
  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const t = createAskTools({
    limits: ASK_LIMITS, redact: redactAskText, pinnedScope: () => ({ projectKey: 'web-0000aaaa' }), pins: { actions: pin },
    lookupPipelineRow: (key, id) => (id === 'p1' ? { id: 'p1', project_key: key } : null), findPipelineRowById: () => null,
    actions: {
      projectActions: async (key) => (key === 'web-0000aaaa' ? { projectKey: key, setup: `echo ${secret}`, actions: [] } : null),
      workspaceStacks: async () => null,
      runCheckout: async (row) => ({ runId: row.id, instances: [{ status: 'ready', tail: [{ stream: 'out', text: `token ${secret}` }] }] }),
      runningActions: async () => ({ serverRunning: true, instances: [] }),
      validateChange: async (inp) => { seen.push(inp); return { ok: true, card: { type: 'actions' } }; },
    },
  });
  const names = t.list().map((d) => d.name);
  for (const n of ['get_project_actions', 'get_workspace_stacks', 'get_run_checkout', 'list_running_actions', 'propose_actions_change']) assert.ok(names.includes(n), n);
  assert.deepEqual(names.filter((n) => /start|stop|discard|check_?out_run|run_action|setup/i.test(n) && !/checkout$/.test(n)), [], 'no tool runs anything');
  const pa = await t.call('get_project_actions', {});
  assert.equal(pa.projectKey, 'web-0000aaaa', 'the pinned project');
  assert.ok(!pa.setup.includes(secret), 'commands are redacted');
  const rc = await t.call('get_run_checkout', { id: 'p1', projectKey: 'web-0000aaaa' });
  assert.ok(!rc.instances[0].tail[0].text.includes(secret), 'log lines are redacted');
  await assert.rejects(t.call('get_workspace_stacks', {}), /workspaceId is required/);
  await assert.rejects(t.call('get_project_actions', { projectKey: 'nope-00000000' }), /unknown projectKey/);
  await t.call('propose_actions_change', { kind: 'project', actions: [] });
  assert.deepEqual(seen, [{ kind: 'project', actions: [], projectKey: 'web-0000aaaa' }]);
  const bare = createAskTools({ limits: ASK_LIMITS });
  assert.equal(bare.list().some((d) => /actions|checkout|stacks/.test(d.name)), false);
});

test('every Actions tool that reads hides a token from the model', async () => {
  const { createAskTools } = await import('./helpers/ask-tools.mjs');
  const { ASK_LIMITS } = await import('../src/core/ask/limits.mjs');
  const holds = async () => ({ cmd: `echo ghp_${'a1B2'.repeat(9)}` });
  const t = createAskTools({ limits: ASK_LIMITS, redact: redactAskText, lookupPipelineRow: (key, id) => ({ id, project_key: key }), findPipelineRowById: () => null,
    actions: { projectActions: holds, workspaceStacks: holds, runCheckout: holds, runningActions: holds } });
  for (const [tool, input] of [['get_project_actions', { projectKey: 'web-0000aaaa' }], ['get_workspace_stacks', { workspaceId: WS.id }],
    ['get_run_checkout', { id: 'p1', projectKey: 'web-0000aaaa' }], ['list_running_actions', {}]]) {
    assert.deepEqual(await t.call(tool, input), { cmd: 'echo ghp_<redacted>' }, tool);
  }
});

test('state file: the log tail is masked before a line is cut, and a private key on several lines is masked on each', () => {
  const reg = new ActionRegistry({ pidFile: null, stateFile: null });
  const slot = { tail: [], snap: {} };
  reg.instances.set('i1', slot);
  for (const text of [`${'x '.repeat(190)}https://bot:Sup3rSecretPw@git.example.test/repo.git`, '-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkq', '-----END PRIVATE KEY-----', 'ready']) reg._line('i1', 'out', text);
  const tail = reg._tailOf(slot).map((l) => l.text);
  assert.equal(tail[0].length, 400);
  assert.doesNotMatch(tail.join('\n'), /bot|Sup|MIIE/);
  assert.deepEqual(tail.slice(1), ['<redacted>', '<redacted>', '<redacted>', 'ready']);
});

const waitForTheExitToReachTheFile = (stateFile, instanceId) => waitFor(() => {
  const now = readActionsState(stateFile);
  return now.instances.some((s) => s.instanceId === instanceId && s.status === 'exited') && now;
});

test('state file: an instance with its status, ports and log tail; a dead server reads as nothing running', async () => {
  const dir = tmpDir('worca-act-state-');
  try {
    const stateFile = join(dir, 'state.json');
    const reg = new ActionRegistry({ pidFile: join(dir, 'live.json'), stateFile });
    const [action] = normalizeProjectActions({ actions: [{ id: 'hello', kind: 'task', cmd: 'echo hello-from-action' }] }).actions;
    const snap = await reg.start({ runId: 'r1', member: 'm1', worktreeDir: dir, branch: 'feat', action });
    await reg.waitFor(snap.instanceId, (s) => s.status === 'exited');
    const st = await waitForTheExitToReachTheFile(stateFile, snap.instanceId);
    assert.equal(st.serverRunning, true);
    const inst = st.instances.find((s) => s.instanceId === snap.instanceId);
    assert.equal(inst.status, 'exited');
    assert.equal(inst.exitCode, 0);
    assert.ok(inst.tail.some((l) => l.stream === 'sys' && /echo hello-from-action/.test(l.text)), 'the command line');
    assert.ok(inst.tail.some((l) => l.text === 'hello-from-action'), 'the output');

    const doc = JSON.parse(await readFile(stateFile, 'utf8'));
    await writeFile(stateFile, JSON.stringify({ ...doc, ownerPid: 2 ** 22 + 7, instances: [{ ...inst, status: 'ready' }] }));
    const gone = readActionsState(stateFile, { isAlive: () => false });
    assert.equal(gone.serverRunning, false);
    assert.equal(gone.instances[0].status, 'stopped', 'its processes went with the server');
    assert.deepEqual(readActionsState(join(dir, 'missing.json')), { serverRunning: false, instances: [] });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('deployment header: actions=off is rendered only when actions are off', async () => {
  const { buildContextHeader } = await import('../src/core/ask/prompt.mjs');
  const head = buildContextHeader({ now: '2026-10-02T10:00:00Z', deployment: { deployment: 'hosted', projectsRoot: '/data/projects', github: 'app', actions: 'off' } });
  assert.match(head, /deployment: hosted projects root \/data\/projects github=app actions=off/);
  const on = buildContextHeader({ now: '2026-10-02T10:00:00Z', deployment: { deployment: 'hosted', projectsRoot: '/data/projects', github: 'app' } });
  assert.doesNotMatch(on, /actions=/);
});

let homeDir, prevHome, srv, base, mod, store, project, ws;
const created = [];
const JSONH = { 'Content-Type': 'application/json' };
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();
function freshRepo() {
  const dir = templateRepo('askact-repo', { branch: 'main', user: true,
    files: { 'package.json': '{"scripts":{"start":"node server.js","test":"node -e 1"}}\n' } });
  created.push(dir);
  return dir;
}

before(async () => {
  homeDir = tmpDir('worca-cc-askact-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  closeDbForTests();
  mod = await import('../ui/server.mjs');
  store = await import('../src/core/ask/store.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const dirs = [await freshRepo(), await freshRepo()];
  const projects = [];
  for (const dir of dirs) {
    const r = await post('/api/projects', { name: `p-${Math.random().toString(16).slice(2, 8)}`, path: dir });
    assert.equal(r.status, 200, await r.clone().text());
    projects.push((await r.json()).projects.find((p) => p.path === dir));
  }
  project = projects[0];
  const r = await post('/api/workspaces', { name: 'Act WS', projectPaths: dirs });
  assert.equal(r.status, 201, await r.clone().text());
  ws = (await r.json()).workspace;
});

after(async () => {
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  for (const [rid, r] of mod._testing.ctx.runs) if (r.autoRescan) { try { r.orch.stop(); } catch {} mod._testing.ctx.runs.delete(rid); }
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  closeDbForTests();
  for (const d of [homeDir, ...created]) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

async function seedCard(card) {
  const thread = (await (await post('/api/ask/threads', {})).json()).thread;
  await post(`/api/ask/threads/${thread.id}/messages`, { text: 'hello', model: 'claude-opus-5-5', effort: 'high' });
  await waitFor(async () => (await snapshot(thread.id)).messages.some((m) => m.role === 'assistant' && m.status === 'done'));
  const cardId = `card_${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
  store.appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'proposed', card: { type: 'actions', changes: [], warnings: [], effects: [], ...card } }] });
  return { threadId: thread.id, cardId };
}
const noticeOf = async (threadId) => (await snapshot(threadId)).messages.filter((m) => m.role === 'user' && (m.blocks || []).some((b) => b.kind === 'notice' && b.synthetic)).map((m) => m.blocks[0].text);
const storedActions = async (key) => (await (await fetch(`${base}/api/projects/${key}/actions`)).json()).config;

test('route: decline stores nothing; apply stores the project config through the same validation; a stack card applies against the members\' current actions and a stale one fails storing nothing', async () => {
  await checkRows([
    { name: 'route: decline stores nothing; apply stores the project config through the same validation; then it is applied', run: async () => {
      const config = { setup: 'npm ci', actions: [RUN, TEST] };
      const d = await seedCard({ kind: 'project', summary: 'Set up actions for p', projectKey: project.key, change: { projectKey: project.key, config } });
      assert.equal((await post(`/api/ask/threads/${d.threadId}/cards/${d.cardId}`, { state: 'started' })).status, 400);
      let r = await post(`/api/ask/threads/${d.threadId}/cards/${d.cardId}`, { state: 'declined' });
      assert.equal((await r.json()).block.state, 'declined');
      assert.deepEqual(await waitFor(async () => { const n = await noticeOf(d.threadId); return n.length ? n : null; }), ['Declined: Set up actions for p']);
      assert.deepEqual((await storedActions(project.key)).actions, []);

      const a = await seedCard({ kind: 'project', summary: 'Set up actions for p', projectKey: project.key, change: { projectKey: project.key, config } });
      r = await post(`/api/ask/threads/${a.threadId}/cards/${a.cardId}`, { state: 'applied' });
      assert.equal(r.status, 200, await r.clone().text());
      const j = await r.json();
      assert.equal(j.block.state, 'applied', JSON.stringify(j.block));
      assert.equal(j.block.card.result.detail, '2 actions and a setup command saved');
      const saved = await storedActions(project.key);
      assert.equal(saved.setup, 'npm ci');
      assert.deepEqual(saved.actions.map((x) => x.id), ['run', 'test']);
      assert.deepEqual(await waitFor(async () => { const n = await noticeOf(a.threadId); return n.length ? n : null; }), ['Applied: Set up actions for p · 2 actions and a setup command saved']);
      assert.equal((await post(`/api/ask/threads/${a.threadId}/cards/${a.cardId}`, { state: 'applied' })).status, 409, 'applied once');
    } },
    { name: 'route: a stack card is applied against the members\' current actions; a stale one fails and stores nothing', run: async () => {
      const stacks = [{ id: 'dev', label: 'Dev', kind: 'service', steps: [{ member: project.key, action: 'run', env: [] }] }];
      const ok = await seedCard({ kind: 'stacks', summary: 'Add stacks to Act WS', workspaceId: ws.id, change: { workspaceId: ws.id, stacks } });
      let j = await (await post(`/api/ask/threads/${ok.threadId}/cards/${ok.cardId}`, { state: 'applied' })).json();
      assert.equal(j.block.state, 'applied', JSON.stringify(j.block));
      assert.equal(j.block.card.result.detail, '1 stack saved');
      assert.deepEqual((await (await fetch(`${base}/api/workspaces/${ws.id}/actions`)).json()).stacks.map((s) => s.id), ['dev']);

      const stale = [{ id: 'qa', label: 'QA', kind: 'task', steps: [{ member: project.key, action: 'lint', env: [] }] }];
      const bad = await seedCard({ kind: 'stacks', summary: 'Change the stacks of Act WS', workspaceId: ws.id, change: { workspaceId: ws.id, stacks: stale } });
      j = await (await post(`/api/ask/threads/${bad.threadId}/cards/${bad.cardId}`, { state: 'applied' })).json();
      assert.equal(j.block.state, 'failed');
      assert.match(j.block.error, /"lint" is not an action of that project/);
      assert.deepEqual((await (await fetch(`${base}/api/workspaces/${ws.id}/actions`)).json()).stacks.map((s) => s.id), ['dev'], 'unchanged');
    } },
  ]);
});

test('the real deps: the parent validator and get_run_checkout read the stored config and the run rows', async () => {
  const { validateActionsChange, defaultActionsDeps } = await import('../src/core/ask/actions-deps.mjs');
  const r = await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [RUN] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.card.changes.map((x) => [x.op, x.label]), [['remove', 'Test']]);
  assert.deepEqual(r.card.warnings, [], 'the Dev stack starts run, which stays');
  const r2 = await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [TEST] });
  assert.match(r2.card.warnings[0], /^Stack "Dev" of workspace Act WS starts run/);
  const deps = defaultActionsDeps().actions;
  const pa = await deps.projectActions(project.key);
  assert.deepEqual(pa.stacksUsingIt.map((s) => s.stackId), ['dev']);
  assert.deepEqual((await deps.workspaceStacks(ws.id)).members.map((m) => m.alias).length, 2);
  assert.deepEqual(await deps.runningActions(), { serverRunning: false, instances: [] });
});

test('apply: a card made before the actions or the stacks changed is refused, and the newer ones stay', async () => {
  const { validateActionsChange, applyActionsChange } = await import('../src/core/ask/actions-deps.mjs');
  const { writeProjectActions, readProjectActions } = await import('../src/core/config.mjs');
  const { updateWorkspaceStacks, readWorkspaceStacks } = await import('../src/core/workspaces.mjs');
  const withToken = (value) => ({ ...RUN, env: [...RUN.env, { name: 'API_TOKEN', type: 'text', value }] });
  writeProjectActions(project.key, { actions: [withToken('old-value'), TEST] });
  const card = (await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [withToken('old-value')] })).card;
  writeProjectActions(project.key, { actions: [withToken('new-value'), TEST] });
  await assert.rejects(applyActionsChange(card), { code: 'STALE', message: /^the actions of .+ changed since this card was made; ask the chat again$/ });
  assert.match(JSON.stringify(readProjectActions(project.key)), /new-value/);
  const again = (await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [withToken('new-value')] })).card;
  assert.equal((await applyActionsChange(again)).ok, true, 'a card of the actions as they are applies');

  const dev = { id: 'dev', label: 'Dev', kind: 'service', steps: [{ member: project.key, action: 'run', env: [] }] };
  const other = (label) => [dev, { ...dev, id: 'two', label }];
  const stacks = (await validateActionsChange({ kind: 'stacks', workspaceId: ws.id, stacks: other('Second') })).card;
  await updateWorkspaceStacks(ws.id, other('Meanwhile'));
  await assert.rejects(applyActionsChange(stacks), { code: 'STALE', message: /^the stacks of .+ changed since/ });
  assert.deepEqual(readWorkspaceStacks(ws.id).map((s) => s.label), ['Dev', 'Meanwhile']);
});

test('apply: stacks saved while the card reads the members are not overwritten', async () => {
  const { validateActionsChange, applyActionsChange } = await import('../src/core/ask/actions-deps.mjs');
  const { writeProjectActions } = await import('../src/core/config.mjs');
  const { updateWorkspaceStacks, readWorkspaceStacks, workspaceMembers } = await import('../src/core/workspaces.mjs');
  writeProjectActions(project.key, { actions: [TEST] });
  const stack = (label) => [{ id: 'ci', label, kind: 'task', steps: [{ member: project.key, action: 'test', env: [] }] }];
  await updateWorkspaceStacks(ws.id, stack('Before'));
  const { card } = await validateActionsChange({ kind: 'stacks', workspaceId: ws.id, stacks: stack('Card') });
  const members = async (id) => { await updateWorkspaceStacks(id, stack('Meanwhile')); return workspaceMembers(id); };
  await assert.rejects(applyActionsChange(card, { members }), { code: 'STALE' });
  assert.deepEqual(readWorkspaceStacks(ws.id).map((s) => s.label), ['Meanwhile']);
});
