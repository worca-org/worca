// test/ask-tool-families.test.mjs — the chat's tool families joined into one list: the order of every tool with everything
// on, what a hidden family's tools answer, and how the join treats a family that brings no switch of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { createAskTools as joinTools } from '../src/core/ask/tools.mjs';
import { TOOL_FAMILIES, allToolFamilies } from '../src/core/ask/tool-families.mjs';
import { createAskTools, AskToolError } from './helpers/ask-tools.mjs';
import { securityToolFamily } from '../src/core/ask/security-tools.mjs';
import { sequenceToolFamily } from '../src/core/ask/sequence-tools.mjs';
import { chatWidgetsToolFamily } from '../src/core/ask/widget-tools.mjs';

const noop = () => {};
const BASE = { limits: ASK_LIMITS, redact: (s) => s };
const names = (tools) => tools.list().map((d) => d.name);
/** Every optional bundle on, and the families the bundles bring. */
const everything = (over = {}) => ({ ...BASE, scopeSwitch: {}, listPresets: () => [], scripts: { enabled: true }, composer: {}, design: {},
  models: {}, proxy: {}, clones: {}, projectChanges: {}, workspaceChanges: {}, actions: {}, mcpServers: {},
  web: { search: noop, allowedDomains: ['example.com'] }, files: {}, commands: {}, showFiles: {}, chatActions: {},
  runChanges: { check: noop, follows: () => true }, chatQuestions: {}, tabs: { open: noop, startDesign: noop },
  security: { secrets: noop }, envProposals: {}, chatWidgets: {}, sequences: { validate: noop },
  toolFamilies: [securityToolFamily, sequenceToolFamily, chatWidgetsToolFamily], ...over });
/** What the call answers when it is refused: the text the model reads. */
async function refusal(tools, name, input = {}) {
  try { await tools.call(name, input); } catch (err) {
    assert.ok(err instanceof AskToolError, `${name}: ${err && err.stack}`);
    return err.message;
  }
  return null;
}

const ALWAYS = ['list_projects', 'list_branches', 'list_workflows', 'list_runs', 'list_people', 'get_run', 'get_run_diff', 'track_run', 'propose_run',
  'propose_workflow', 'read_attachment',
  'list_diff_comments', 'add_diff_comment', 'reply_to_diff_comment', 'resolve_diff_comment', 'delete_diff_comment',
  'open_worktree', 'list_worktrees', 'remove_worktree', 'git',
  'list_run_artifacts', 'read_run_artifact', 'get_run_progress', 'get_run_logs', 'get_step_transcript', 'get_run_timeline',
  'get_team_metrics', 'list_team_metrics_runs', 'push_team_metrics', 'propose_metrics_change',
  'get_team_policy', 'propose_policy_change',
  'get_away_mode', 'set_away_now', 'set_run_away_mode', 'propose_away_mode_change',
  'list_memory', 'read_memory', 'remember', 'forget',
  'list_schedules', 'get_schedule', 'list_schedule_activity', 'preview_schedule', 'propose_schedule_change',
  'pause_schedule', 'resume_schedule', 'skip_next_run', 'mark_schedule_activity_read',
  'list_task_sources', 'find_tasks', 'get_task'];

test('the whole list, everything on, in its order', () => {
  const all = names(createAskTools(everything()));
  assert.deepEqual(all, [...ALWAYS.slice(0, 10), 'propose_scope_switch', ...ALWAYS.slice(10), 'list_presets',
    'list_scripts', 'get_script', 'save_script', 'test_script',
    'build_workflow', 'draft_agent', 'draft_script', 'get_agent', 'get_workflow',
    'get_design', 'start_design_build', 'change_design', 'design_questions',
    'list_models', 'get_providers', 'test_provider', 'list_copilot_models', 'list_endpoint_models', 'propose_model_change',
    'get_network_proxy', 'test_network_proxy', 'propose_network_proxy_change', 'propose_corporate_proxy_on',
    'propose_clone_project', 'propose_project_change', 'propose_workspace_change',
    'get_project_actions', 'get_workspace_stacks', 'get_run_checkout', 'list_running_actions', 'propose_actions_change',
    'list_mcp_servers', 'discover_mcp_servers', 'propose_mcp_change',
    'propose_web_access', 'web_fetch', 'web_search',
    'read_file', 'grep', 'glob',
    'run_command', 'read_output', 'wait_for', 'stop_command', 'list_blocks',
    'show_files',
    'list_settings', 'change_setting', 'pause_run', 'resume_run', 'propose_stop_run', 'send_direction', 'propose_pull_request',
    'propose_changes',
    'ask_question',
    'open_tab', 'screenshot_tab', 'read_tab',
    'start_design',
    'get_security_posture', 'get_execution_environments', 'get_project_environment', 'get_secrets_status',
    'propose_environment_spec_change', 'propose_environment_build',
    'propose_run_sequence',
    'set_widgets', 'get_widgets']);
  assert.equal(new Set(all).size, all.length, 'each tool once');
});

test('the Workflows chat, everything on: its own tools and the two canvas tools, in the same order', () => {
  assert.deepEqual(names(createAskTools(everything({ askMode: 'composer' }))), ['list_projects', 'list_workflows', 'read_attachment',
    'list_scripts', 'get_script', 'test_script',
    'get_canvas', 'edit_canvas', 'build_workflow', 'draft_agent', 'draft_script', 'get_agent', 'get_workflow',
    'list_models', 'web_fetch', 'web_search', 'read_file', 'grep', 'glob']);
});

test('a listed tool is its name, its text and its input, nothing else', () => {
  for (const d of createAskTools(everything()).list()) assert.deepEqual(Object.keys(d), ['name', 'description', 'inputSchema'], d.name);
});

// What the model reads when it calls a tool this chat does not have.
const DESIGN = 'only a chat with a design builds a design';
const TABS = "the tool panel's tabs are not reachable from this chat on this worca";
const HIDDEN = {
  list_scripts: 'scripts are unavailable in this session', get_script: 'scripts are unavailable in this session',
  save_script: 'scripts are unavailable in this session', test_script: 'scripts are unavailable in this session',
  get_canvas: "only the Workflows view's chat edits a canvas", edit_canvas: "only the Workflows view's chat edits a canvas",
  build_workflow: "only the Workflows view's chat edits a canvas", draft_agent: "only the Workflows view's chat edits a canvas",
  draft_script: "only the Workflows view's chat edits a canvas", get_agent: "only the Workflows view's chat edits a canvas",
  get_workflow: "only the Workflows view's chat edits a canvas",
  get_design: DESIGN, start_design_build: DESIGN, change_design: DESIGN, design_questions: DESIGN,
  list_models: 'models are unavailable', get_providers: 'models are unavailable', test_provider: 'models are unavailable',
  list_copilot_models: 'models are unavailable', list_endpoint_models: 'models are unavailable', propose_model_change: 'models are unavailable',
  get_network_proxy: 'the corporate proxy tools are unavailable', test_network_proxy: 'the corporate proxy tools are unavailable',
  propose_network_proxy_change: 'the corporate proxy tools are unavailable', propose_corporate_proxy_on: 'the corporate proxy tools are unavailable',
  propose_clone_project: 'cloning is unavailable', propose_project_change: 'adding projects is unavailable',
  propose_workspace_change: 'workspace changes are unavailable',
  get_project_actions: 'actions are unavailable', get_workspace_stacks: 'actions are unavailable', get_run_checkout: 'actions are unavailable',
  list_running_actions: 'actions are unavailable', propose_actions_change: 'actions are unavailable',
  list_mcp_servers: 'MCP servers are unavailable', discover_mcp_servers: 'MCP servers are unavailable', propose_mcp_change: 'MCP servers are unavailable',
  propose_web_access: 'web access is switched off for this chat — the user turns it on in Settings → Chat → Web access',
  web_fetch: 'web access is switched off for this chat — the user turns it on in Settings → Chat → Web access',
  web_search: 'web access is switched off for this chat — the user turns it on in Settings → Chat → Web access',
  read_file: 'this chat reads files with its own tools', grep: 'this chat reads files with its own tools', glob: 'this chat reads files with its own tools',
  run_command: 'agent mode is off here: commands cannot run in this chat on this worca', read_output: 'agent mode is off here: commands cannot run in this chat on this worca',
  wait_for: 'agent mode is off here: commands cannot run in this chat on this worca', stop_command: 'agent mode is off here: commands cannot run in this chat on this worca',
  list_blocks: 'agent mode is off here: commands cannot run in this chat on this worca',
  list_settings: 'unavailable', change_setting: 'unavailable', pause_run: 'unavailable', resume_run: 'unavailable', propose_stop_run: 'unavailable',
  send_direction: 'unavailable', propose_pull_request: 'unavailable', propose_changes: 'unavailable',
  open_tab: TABS, screenshot_tab: TABS, read_tab: TABS,
};

test('a hidden family: none of its tools is listed, and a call answers why', async () => {
  const bare = createAskTools(BASE);
  const listed = names(bare);
  assert.deepEqual(listed, ALWAYS);
  for (const [name, text] of Object.entries(HIDDEN)) {
    assert.equal(listed.includes(name), false, `${name} is hidden`);
    assert.equal(await refusal(bare, name, name === 'get_script' ? { key: 'x' } : {}), `${name}: ${text}`);
  }
});

test('a hidden tool of a family that is on: scripts to write, a canvas in an Ask chat, a search without an address', async () => {
  const readOnly = createAskTools({ ...BASE, scripts: { enabled: false } });
  assert.deepEqual(names(readOnly).filter((n) => n.endsWith('_script') || n === 'list_scripts'), ['list_scripts', 'get_script']);
  for (const n of ['save_script', 'test_script']) {
    assert.equal(await refusal(readOnly, n), `${n}: creating and running scripts is switched off for this chat — the user turns it back on in Settings → Chat`);
  }
  const drafts = createAskTools({ ...BASE, composer: { canvas: noop, edit: noop } });
  assert.ok(names(drafts).includes('draft_agent'));
  for (const n of ['get_canvas', 'edit_canvas']) {
    assert.equal(names(drafts).includes(n), false);
    assert.equal(await refusal(drafts, n), `${n}: only the Workflows view's chat edits a canvas`);
  }
  const web = createAskTools({ ...BASE, web: { allowedDomains: [] } });
  assert.deepEqual(names(web).filter((n) => n.startsWith('web_') || n === 'propose_web_access'), ['propose_web_access', 'web_fetch']);
  assert.equal(await refusal(web, 'web_search', { query: 'x' }), 'web_search: no search endpoint is configured — the user sets one in Settings → Chat → Web access');
});

test('a call with a part missing hears that first, in a chat without the tool too: get_script, start_design', async () => {
  const bare = createAskTools(BASE);
  assert.equal(await refusal(bare, 'get_script'), 'get_script: key is required');
  assert.equal(names(bare).includes('start_design'), false);
  assert.equal(await refusal(bare, 'start_design'), 'start_design: brief is required');
  assert.equal(await refusal(bare, 'start_design', { brief: 'a page', kind: 'song' }), 'start_design: kind is one of web, presentation, pitch, video, document');
  assert.equal(await refusal(bare, 'start_design', { brief: 'a page', kind: 'web' }), `start_design: ${TABS}`);
});

test('a family listed without its bundle keeps its tools and says so itself; list_presets, unlisted, still answers an empty list', async () => {
  const bare = createAskTools(BASE);
  for (const [name, input, text] of [
    ['get_team_metrics', {}, 'get_team_metrics: team metrics are unavailable in this session'],
    ['propose_metrics_change', {}, 'propose_metrics_change: team metrics are unavailable in this session'],
    ['get_team_policy', { projectKey: 'a' }, 'get_team_policy: team policy is unavailable in this session'],
    ['get_away_mode', {}, 'get_away_mode: unavailable'],
    ['read_memory', { scope: 'project', projectKey: 'a', name: 'x' }, 'memory tools are unavailable'],
    ['list_schedules', {}, 'list_schedules: scheduled runs are unavailable'],
    ['list_task_sources', {}, 'list_task_sources: task sources are unavailable'],
  ]) assert.equal(await refusal(bare, name, input), text);
  assert.equal(names(bare).includes('list_presets'), false);
  assert.deepEqual(await bare.call('list_presets', {}), { presets: [] });
});

test('a call of a hidden tool with an input that is no object names the input; an unknown tool stays unknown', async () => {
  const bare = createAskTools(BASE);
  assert.equal(await refusal(bare, 'list_models', 'x'), 'list_models: input must be an object');
  assert.equal(await refusal(bare, 'no_such_tool'), 'unknown tool: no_such_tool');
});

// The join itself, over families made up here.
const def = (name, more = {}) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, ...more });
const joined = (toolFamilies) => joinTools({ ...BASE, toolFamilies });

test('without a list the core tools are all there is: no family tool is listed or known', async () => {
  for (const list of [undefined, null, []]) {
    const core = joined(list);
    assert.deepEqual(names(core), ['list_projects', 'list_branches', 'list_workflows', 'list_runs', 'list_people', 'get_run', 'get_run_diff', 'track_run',
      'propose_run', 'propose_workflow', 'read_attachment', 'list_run_artifacts', 'read_run_artifact']);
    assert.equal(await refusal(core, 'list_memory'), 'unknown tool: list_memory');
  }
});

test('a list may name the places of the core groups; a group it leaves out comes first', () => {
  const one = () => ({ defs: [def('one')], handlers: { one: async () => 1 } });
  const two = () => ({ defs: [def('two')], handlers: { two: async () => 2 } });
  const runFiles = ['list_run_artifacts', 'read_run_artifact'];
  const main = names(joined([])).filter((n) => !runFiles.includes(n));
  assert.deepEqual(names(joined([one, two])), [...main, ...runFiles, 'one', 'two']);
  assert.deepEqual(names(joined(['runFiles', one, 'main', two])), [...runFiles, 'one', ...main, 'two']);
  assert.deepEqual(names(joined([one, 'main', two])), [...runFiles, 'one', ...main, 'two']);
});

test('one switch hides a family from the list and refuses its calls, asked for each time; a family without one is always there', async () => {
  let there = false; let ran = 0;
  const switched = () => ({ when: () => there, off: (tool, input) => `${tool}: not here (${Object.keys(input).join()})`,
    defs: [def('a'), def('b', { when: () => false })], handlers: { a: async () => { ran += 1; return 'a'; }, b: async () => { ran += 1; return 'b'; } } });
  const silent = () => ({ when: () => false, defs: [def('c')], handlers: { c: async () => { ran += 1; return 'c'; } } });
  const plain = () => ({ defs: [def('d')], handlers: { d: async (input) => input } });
  const tools = joined([switched, silent, plain]);
  const mine = () => names(tools).filter((n) => n.length === 1);
  assert.deepEqual(mine(), ['d']);
  assert.equal(await refusal(tools, 'a', { x: 1 }), 'a: not here (x)');
  assert.equal(await refusal(tools, 'b'), 'b: not here ()');
  assert.equal(await refusal(tools, 'c'), 'c: unavailable', 'a family with no text of its own');
  assert.deepEqual(await tools.call('d', { y: 2 }), { y: 2 });
  assert.equal(ran, 0, 'a refused call never reaches the tool');
  there = true;
  assert.deepEqual(mine(), ['a', 'd'], 'a tool with a switch of its own stays hidden');
  assert.equal(await tools.call('a', {}), 'a');
  assert.equal(await refusal(tools, 'b'), 'b: not here ()');
  assert.deepEqual(tools.list().find((d) => d.name === 'a'), def('a'), 'the switch is not part of what the model reads');
  assert.equal('when' in tools.list().find((d) => d.name === 'a'), false);
});

test('a tool two families bring is the first one\'s, and no family replaces a core tool', async () => {
  const first = () => ({ when: () => false, off: () => 'the first', defs: [def('same')], handlers: { same: async () => 1, get_run: async () => 'mine' } });
  const second = () => ({ defs: [def('same')], handlers: { same: async () => 2 } });
  const tools = joined([first, second]);
  assert.equal(await refusal(tools, 'same'), 'the first');
  assert.equal(await refusal(tools, 'get_run'), 'get_run: id is required');
});

test('the whole list for a chat: the tools of every chat first, then what its bundles bring, each once', () => {
  const mine = () => ({}); const late = () => ({});
  assert.deepEqual(allToolFamilies([mine, TOOL_FAMILIES[1], late, mine]), [...TOOL_FAMILIES, mine, late]);
  for (const none of [undefined, null, 'main']) assert.deepEqual(allToolFamilies(none), [...TOOL_FAMILIES]);
  assert.ok(Object.isFrozen(TOOL_FAMILIES));
});
