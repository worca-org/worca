import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GUARDRAIL_PRESETS, guardrailsToPermissionRules } from '../src/core/guardrails.mjs';
import { listEngines } from '../src/core/engines/index.mjs';
import { engineUnenforced } from '../src/core/run-engine-gate.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { fakeCopilot } from './helpers/fake-copilot.mjs';
import { fakeCursor } from './helpers/fake-cursor.mjs';
import { fakeGemini, fakeQwen } from './helpers/fake-gemini-family.mjs';
import { fakeGoose } from './helpers/fake-goose.mjs';
import { fakeOpencode } from './helpers/fake-opencode.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX fake CLIs' } : {};
const copilotTools = new URL('./fixtures/copilot/tools.jsonl', import.meta.url).pathname;
const rules = { deny: [...guardrailsToPermissionRules(GUARDRAIL_PRESETS.secure).deny, 'Bash(acme deploy:*)', 'Read(vault/keys.txt)', 'WebSearch', 'mcp__acme__drop_table'] };

const HOLDS = {
  codex: { fake: fakeCodex, denied: (f) => [...readFileSync(join(f.env().CODEX_HOME, 'rules', 'worca.rules'), 'utf8').split('\n'), ...f.args()],
    Bash: (words) => `prefix_rule(pattern=${JSON.stringify(words.split(' '))}, decision="forbidden"`, WebSearch: 'web_search="disabled"', mcp: 'mcp_servers.acme.disabled_tools=["drop_table"]' },
  copilot: { fake: (dir) => fakeCopilot(dir, { fixture: copilotTools }), denied: (f) => f.record().argv.filter((a) => /^--(deny-tool|excluded-tools)=/.test(a)),
    Bash: (words) => `shell(${words}${words.includes(' ') ? '' : ':*'})`, Edit: 'write(', WebSearch: 'web_search', mcp: 'acme(drop_table)' },
  cursor: { fake: fakeCursor, denied: (f) => JSON.parse(f.record().cli).permissions.deny, Bash: (words) => `Shell(${words})`, Read: 'Read(', Edit: 'Write(' },
  gemini: { fake: fakeGemini, denied: (f) => JSON.parse(f.record().settings).permissions.deny,
    Bash: (words) => `command(${words})`, Read: 'read_file(', Edit: 'write_file(', WebFetch: 'read_url(*)', mcp: 'mcp(acme/drop_table)' },
  goose: { fake: fakeGoose, denied: () => [] },
  opencode: { fake: fakeOpencode, denied: (f) => Object.entries(f.config().permission).flatMap(([tool, v]) => (v === 'deny' ? [tool] : Object.keys(v).filter((p) => v[p] === 'deny').map((p) => `${tool} ${p}`))),
    Bash: (words, open) => `bash ${words}${open ? ' *' : ''}`, Read: 'read ', Edit: 'edit ', WebSearch: 'websearch', mcp: 'acme_drop_table' },
  qwen: { fake: fakeQwen, denied: (f) => JSON.parse(f.record().system).permissions.deny,
    Bash: (words, open) => `Bash(${words}${open ? ':*' : ''})`, Read: 'Read(', Edit: 'Edit(', WebFetch: 'WebFetch', WebSearch: 'WebSearch', mcp: 'mcp__acme__drop_table' },
};

function holds(engine, denied, rule) {
  const [, tool, body] = /^(\w+?)(?:\((.*)\))?$/.exec(rule);
  const token = engine[tool.startsWith('mcp__') ? 'mcp' : tool];
  if (!token) return false;
  if (tool === 'Bash') return denied.some((d) => d.includes(token(body.replace(/:\*$/, ''), body.endsWith(':*'))));
  if (!body) return denied.some((d) => d.includes(token));
  const path = body.replace(/^(\/\/\*\*\/|\/\/|~\/|\*\*\/)/, '').replace(/\/\*\*$/, '');
  const inHome = (d) => d.includes('~/') || d.includes(homedir());
  return denied.some((d) => d.includes(token) && d.includes(path) && inHome(d) === body.startsWith('~/'));
}

test('every engine holds each deny rule of a Strict set or names it as not held', POSIX, async () => {
  const engines = listEngines().filter((e) => !['claude', 'mock'].includes(e.name));
  await checkRows(engines.map(({ name, run }) => ({ name, run: async () => {
    const cwd = tmpDir('deny-rules-');
    const mcpConfigPath = join(cwd, 'mcp.json');
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { acme: { type: 'stdio', command: process.execPath, args: ['/s.mjs'] } } }));
    const fake = HOLDS[name].fake(tmpDir('deny-rules-bin-'), 'ok');
    await run({ cwd, bin: fake.bin, prompt: 'p', model: name === 'opencode' ? 'anthropic/m' : undefined, permissionRules: rules, mcpConfigPath, noGit: true, usageDir: join(cwd, 'usage'), scratchBase: join(cwd, 'scratch'), onEvent: () => {} });
    const denied = HOLDS[name].denied(fake);
    const named = engineUnenforced(null, rules, name);
    assert.deepEqual(rules.deny.filter((rule) => !named.includes(rule) && !holds(HOLDS[name], denied, rule)), []);
  } })));
});
