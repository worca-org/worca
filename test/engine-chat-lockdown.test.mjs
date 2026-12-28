import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getEngine } from '../src/core/engines/index.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { fakeCopilot } from './helpers/fake-copilot.mjs';
import { fakeCursor } from './helpers/fake-cursor.mjs';
import { fakeGemini, fakeQwen } from './helpers/fake-gemini-family.mjs';
import { fakeGoose } from './helpers/fake-goose.mjs';
import { fakeOpencode } from './helpers/fake-opencode.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX fake CLIs' } : {};
const copilotTools = new URL('./fixtures/copilot/tools.jsonl', import.meta.url).pathname;
const valueOf = (args, flag) => args[args.indexOf(flag) + 1];
const missing = (wanted, have) => wanted.filter((w) => !have.includes(w));

const CHATS = {
  codex: { fake: fakeCodex, session: 'codex:00000000-0000-4000-8000-0000000000aa', resumed: '00000000-0000-4000-8000-0000000000aa', seen: (f) => {
    const args = f.args();
    return { args, env: f.env(), servers: args.flatMap((a) => /^mcp_servers\.([^.]+)\./.exec(a)?.[1] ?? []), open: [
      ...missing(['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'browser_use', 'computer_use', 'in_app_browser', 'image_generation', 'multi_agent', 'multi_agent_v2', 'tool_suggest', 'goals', 'hooks'],
        args.filter((_a, i) => args[i - 1] === '--disable')),
      ...missing(['web_search="disabled"', '--ignore-rules', '--ignore-user-config'], args)] };
  } },
  copilot: { fake: (dir) => fakeCopilot(dir, { fixture: copilotTools, envNames: ['ASK_COMMAND_TOKEN', 'WORCA_TEST_SECRET_X'] }), session: 'copilot:745aadb8-8bd7-4390-b820-3f2142b0def3', resumed: '--resume=745aadb8-8bd7-4390-b820-3f2142b0def3', seen: (f) => {
    const { argv, env, mcp } = f.record();
    return { args: argv, env, servers: Object.keys(JSON.parse(mcp).mcpServers), open: [
      ...missing(['--available-tools=worca', '--disable-builtin-mcps', '--no-custom-instructions', '--disallow-temp-dir'], argv),
      ...argv.filter((a) => a.startsWith('--allow') && a !== '--allow-tool=worca')] };
  } },
  goose: { fake: fakeGoose, model: 'google/gemini-3-flash', session: 'goose:worca-1-a', resumed: 'worca-1-a', seen: (f) => {
    const { args, env, wrappers } = f.record();
    return { args, env: { ...env, ASK_COMMAND_TOKEN: env.WORCAMCP1_ASK_COMMAND_TOKEN }, servers: Object.keys(wrappers).map((p) => basename(p)),
      open: [...missing(['--no-profile'], args), ...args.filter((a) => a === '--with-builtin'), ...(env.HOME === process.env.HOME ? ['the extensions in the home of the user'] : [])] };
  } },
  opencode: { fake: (dir) => fakeOpencode(dir, 'ok', { version: '1.19.4' }), model: 'anthropic/claude-sonnet-5-5', session: 'opencode:ses_abc123', resumed: 'ses_abc123', seen: (f) => {
    const { agent, mcp } = f.config();
    const [server, ...more] = Object.keys(mcp);
    const { permission } = agent[valueOf(f.args(), '--agent')];
    return { args: f.args(), env: f.env(), servers: [server.replace(/^(worca)[a-z0-9]+$/, '$1'), ...more], open: [
      ...(JSON.stringify(permission) === JSON.stringify({ '*': 'deny', [`${server}_*`]: 'allow' }) ? [] : [JSON.stringify(permission)]),
      ...['general', 'explore'].filter((a) => agent[a]?.disable !== true), ...missing(['--pure'], f.args()),
      ...(f.env().OPENCODE_DISABLE_PROJECT_CONFIG === '1' ? [] : ['the config of the project'])] };
  } },
  qwen: { fake: fakeQwen, session: 'qwen:stored-1', resumed: 'stored-1', seen: (f) => {
    const { args, env, system } = f.record();
    const { mcpServers, disableAllHooks } = JSON.parse(system);
    return { args, env, servers: [...new Set([...Object.keys(mcpServers), valueOf(args, '--allowed-mcp-server-names')])], open: [
      ...missing(['run_shell_command', 'exec', 'monitor', 'read_file', 'write_file', 'edit', 'notebook_edit', 'glob', 'grep_search', 'list_directory', 'web_fetch', 'web_search', 'agent', 'skill', 'tool_call', 'cron_create', 'workflow'], valueOf(args, '--exclude-tools').split(',')),
      ...missing(['__worca_no_core_tool__'], valueOf(args, '--core-tools').split(',')), ...(disableAllHooks === true ? [] : ['hooks'])] };
  } },
};

test('a chat on every engine starts with no shell, file or web tool and only Worca\'s server; an engine that cannot do it refuses', POSIX, async () => {
  const chat = (name, fake, model, resumeSessionId) => {
    const cwd = tmpDir('chat-lockdown-');
    const mcpConfigPath = join(cwd, 'mcp.json');
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { worca: { type: 'stdio', command: '/usr/bin/node', args: ['/s.mjs'] } } }));
    return getEngine(name).run({ cwd, bin: fake.bin, prompt: 'p', model, resumeSessionId, mcpConfigPath, askLockdown: true, sandbox: 'read-only', envScrub: true, envAllowlist: [],
      spawnEnv: { ASK_COMMAND_TOKEN: 'tok-1' }, usageDir: join(cwd, 'usage'), scratchBase: join(cwd, 'scratch'), onEvent: () => {} });
  };
  await withEnv({ WORCA_TEST_SECRET_X: 'leak-me' }, () => checkRows([
    ...Object.entries(CHATS).flatMap(([name, { fake, model, session, resumed, seen }]) => [undefined, session].map((resume) => ({ name: `${name}, ${resume ? 'resumed' : 'new'}`, run: async () => {
      const f = fake(tmpDir('chat-lockdown-bin-'), 'ok');
      await chat(name, f, model, resume);
      const { args, env, servers, open } = seen(f);
      assert.deepEqual({ open, servers: [...new Set(servers)], token: env.ASK_COMMAND_TOKEN, secret: env.WORCA_TEST_SECRET_X ?? null, resumed: args.includes(resumed) },
        { open: [], servers: ['worca'], token: 'tok-1', secret: null, resumed: !!resume });
    } }))),
    ...[['cursor', fakeCursor], ['gemini', fakeGemini]].map(([name, fake]) => ({ name: `${name} refuses`, run: async () => {
      const f = fake(tmpDir('chat-lockdown-bin-'), 'ok');
      await assert.rejects(chat(name, f));
      assert.equal(f.record(), null, 'no process started');
    } })),
  ]));
});
