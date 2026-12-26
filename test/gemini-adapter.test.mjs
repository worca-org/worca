// test/gemini-adapter.test.mjs — Antigravity CLI (`agy`) adapter in the `gemini` engine slot:
// argv, NDJSON stdin/stdout normalization, tool mapping, permission rules (--settings), workspace MCP config,
// `agy models` parsing + catalogue import, preflight, resume fallback, and turn cap.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, existsSync, readFileSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import { useTempHome } from './helpers/temp-home.mjs';
import {
  buildGeminiArgs, agyUserMessage, createGeminiNormalizer, geminiRulePlan, agyExactPath, unenforcedRules, partialRules,
  agySettingsDoc, agyAllowRules, AGY_DEFAULT_ALLOW_COMMANDS, agyAllowCommandsSetting, agyUnsandboxedCommandsSetting, agyTranscriptPath, createAgyThinkingReader, agyMcpServers, agyMcpProblems, parseAgyModels, agyModels, classifyGeminiError, geminiPreflight,
  isOlderAgyVersion, AGY_VERIFIED_VERSION, collapseAgyModels, agyVariantBase, geminiEffortFor,
  runGeminiProcess, geminiCapabilities, GEMINI_SESSION_PREFIX, GEMINI_INSTRUCTION_FILES,
} from '../src/core/engines/gemini.mjs';
import { agyBinOf, isRetiredGeminiBin } from '../src/core/engines/cli-specs.mjs';
import { approveCommittedMcp, agyUserMcpStatus } from '../src/core/mcpjson-approval.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { addGlobalModel, listGlobalModels } from '../src/core/settings.mjs';
import { enginesOfModel } from '../src/core/config.mjs';
import { RUN_ROOT_KNOWN_SET } from '../src/core/run-manifest.mjs';
import { agentConfigPath } from '../src/core/exec-env/git-transfer.mjs';
import { geminiModelsForImport, importGeminiModels } from '../src/core/bridge/provider-ops.mjs';
import { renderGeminiSheet } from '../ui/public/bridge-view.mjs';
import { addStep2Plan, renderAddStep2 } from '../ui/public/models/add-model-dialog.mjs';
import { fakeGemini } from './helpers/fake-gemini-family.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-agy-adapter-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('buildGeminiArgs and agyUserMessage build headless stream-json argv and NDJSON stdin', () => {
  // Unsuffixed adjustable model forwards --effort; effort-suffixed and orchestrator slugs omit --effort
  // (agy rejects `--model gemini-4-neon-high --effort max` and `--model gemini-pro-orchestrator-neon --effort high`).
  assert.deepEqual(buildGeminiArgs({ model: 'gemini-4-neon', effort: 'high', settingsFile: '/tmp/s.json', includeDirs: ['/extra'] }), [
    '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--dangerously-skip-permissions', '--disable-slash-commands',
    '--model', 'gemini-4-neon', '--effort', 'high', '--settings', '/tmp/s.json', '--add-dir', '/extra',
  ]);
  assert.ok(!buildGeminiArgs({ model: 'gemini-4-neon-high', effort: 'max' }).includes('--effort'));
  assert.ok(!buildGeminiArgs({ model: 'claude-opus-5-5-medium', effort: 'high' }).includes('--effort'));
  assert.ok(!buildGeminiArgs({ model: 'gemini-pro-orchestrator-neon', effort: 'high' }).includes('--effort'));
  assert.ok(buildGeminiArgs({ resumeSessionId: 'conv-123' }).includes('--resume'));
  assert.deepEqual(JSON.parse(agyUserMessage('SYS', 'Hello')), {
    event: 'user',
    message: { content: '=== SYSTEM ===\nSYS\n=== END SYSTEM ===\n\nHello' },
  });
  assert.deepEqual(GEMINI_INSTRUCTION_FILES, ['AGENTS.md', 'GEMINI.md']);
  assert.equal(geminiCapabilities.cost, false);
  assert.equal(geminiCapabilities.effort, true);
  assert.equal(geminiCapabilities.permissionRules, true);
});

test('createGeminiNormalizer maps init, text deltas, canonical tool inputs/results, MCP tools, and token usage', () => {
  const n = createGeminiNormalizer({ model: 'gemini-4-neon-high', cwd: '/proj' });
  const events = [
    ...n.push({ event: 'init', conversation_id: 'abc-123', init: { model: 'gemini-4-neon-high' } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Let me ' } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'check.' } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'package.json' } } } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'package.json' }, output: 'ok' } } }),
    // Duplicate DONE frame for same step_index must not emit a duplicate toolResult.
    ...n.push({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'package.json' }, output: 'ok' } } }),
    // run_command PascalCase CommandLine maps to canonical `command`; empty output must not hide structured error.message.
    ...n.push({ event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'git push origin main' } } } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 3, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', output: '', error: { type: 'TOOL_ERROR', message: 'Permission denied' } } } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName: 'pg', ToolName: 'query' } } } }),
    ...n.push({ event: 'step_update', step_update: { step_index: 4, state: 'ERROR', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', error: 'denied' } } }),
    // AGY usage: output_tokens already includes thinking_tokens; input_tokens on cached turns can be < cache_read_tokens.
    ...n.push({ event: 'result', result: { status: 'SUCCESS', response: 'Let me check.', usage: { input_tokens: 278, cache_read_tokens: 30214, output_tokens: 50, thinking_tokens: 20, total_tokens: 328 } } }),
  ];
  assert.deepEqual(events[0], { type: 'session', sessionId: `${GEMINI_SESSION_PREFIX}abc-123`, model: 'gemini-4-neon-high', init: true });
  assert.equal(events[1].type, 'text');
  assert.equal(events[1].text, 'Let me check.');
  assert.equal(events[2].calls[0].name, 'Read');
  assert.equal(events[2].calls[0].input.file_path, '/proj/package.json');
  assert.deepEqual(events[3], { type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: 'agy-step-2', isError: false, text: 'ok', content: 'ok' }] });
  assert.equal(events[4].calls[0].name, 'Bash');
  assert.equal(events[4].calls[0].input.command, 'git push origin main');
  assert.equal(events[5].results[0].isError, true);
  assert.equal(events[5].results[0].text, 'Permission denied');
  assert.equal(events[6].calls[0].name, 'mcp__pg__query');
  assert.equal(events[7].results[0].isError, true);
  assert.equal(events[7].results[0].text, 'denied');
  assert.deepEqual(events[8], { type: 'result', text: 'Let me check.', isError: false, usage: { input_tokens: 278, cache_read_input_tokens: 30214, output_tokens: 50 } });
  assert.deepEqual(n.finish(), { text: 'Let me check.', error: null });
});

test('createGeminiNormalizer reports ERROR result status and handles fallback response without deltas', () => {
  const errNorm = createGeminiNormalizer();
  errNorm.push({ event: 'result', result: { status: 'ERROR', error: 'Not logged in. Run agy login.' } });
  assert.equal(errNorm.finish().error, 'Not logged in. Run agy login.');

  const noDelta = createGeminiNormalizer();
  const ev = noDelta.push({ event: 'result', result: { status: 'SUCCESS', response: 'Final answer' } });
  assert.equal(ev[0].type, 'text');
  assert.equal(ev[0].text, 'Final answer');
  assert.equal(ev[1].type, 'result');
});

const agyTool = (step, state, extra = {}) => ({ event: 'step_update', step_update: { step_index: step, state, step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' }, ...extra } } });
const agyDeniedTool = (step) => agyTool(step, 'ERROR', { error: { type: 'TOOL_ERROR', message: 'permission check failed: user denied permission' } });

test('createGeminiNormalizer fails a SUCCESS turn whose tools were denied and none finished, whatever its text', () => {
  // agy under an org "Proceed in sandbox" policy: every run_command is soft-denied, status SUCCESS, exit 0.
  const empty = createGeminiNormalizer();
  empty.push(agyDeniedTool(2));
  const ev = empty.push({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }, { action: 'write_file', display_name: 'Edit' }, { action: 'command', display_name: 'Bash' }] } });
  assert.equal(ev.some((e) => e.type === 'result'), false);
  const { error } = empty.finish();
  assert.match(error, /denied Bash \(command\), Edit \(write_file\) and no tool step finished/);
  assert.match(error, /agyAllowCommands/);
  assert.equal(classifyGeminiError(error), null);
  // Text does not rescue it (#2020: "I'll start by listing the files", then every tool denied).
  const talky = createGeminiNormalizer();
  talky.push({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: "I'll start by listing the files." } });
  talky.push(agyDeniedTool(2));
  talky.push({ event: 'result', result: { status: 'SUCCESS', response: "I'll start by listing the files.", denied_actions: [{ action: 'command', display_name: 'Bash' }] } });
  assert.match(talky.finish().error, /no tool step finished/);
  // A sandbox that cannot write (agy 1.5.31, 2026-12-19): the sandboxed command comes back DONE with a non-zero exit,
  // then agy's retry outside the sandbox is denied. A failed command is not a finished step.
  const blocked = createGeminiNormalizer();
  blocked.push(agyTool(2, 'DONE', { output: 'Command exited with code 1.\n\nCommand output:\ntouch: out/x.txt: Operation not permitted\r\n' }));
  blocked.push(agyDeniedTool(3));
  blocked.push({ event: 'result', result: { status: 'SUCCESS', response: 'I could not create the file.', denied_actions: [{ action: 'unsandboxed', display_name: 'Bash' }] } });
  assert.match(blocked.finish().error, /denied Bash \(unsandboxed\) and no tool step finished.*agyUnsandboxedCommands/);
});

test('createGeminiNormalizer still shows a command that exited non-zero as a normal result', () => {
  // Only the denied-turn decision changes: the run log keeps showing it as a finished call with its output.
  const n = createGeminiNormalizer();
  const ev = n.push(agyTool(2, 'DONE', { output: 'Command exited with code 2.\n\nCommand output:\nnope' }));
  assert.equal(ev.find((e) => e.type === 'toolResult').results[0].isError, false);
});

test('createGeminiNormalizer only warns about denied tools when another tool step finished, with or without text', () => {
  // A turn that wrote its file, had one command denied and ended without text keeps its change.
  const quiet = createGeminiNormalizer();
  quiet.push(agyTool(2, 'DONE', { output: 'wrote AGENTS.md' }));
  quiet.push(agyDeniedTool(3));
  const ev = quiet.push({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'unsandboxed', display_name: 'Bash' }] } });
  assert.ok(ev.some((e) => e.type === 'stderr' && /denied Bash \(unsandboxed\)/.test(e.text) && /agyUnsandboxedCommands/.test(e.text)));
  assert.ok(ev.some((e) => e.type === 'result'));
  assert.equal(quiet.finish().error, null);
  const answered = createGeminiNormalizer();
  answered.push(agyTool(2, 'DONE', { output: 'Command exited with code 0.\n\nCommand output:\nok' }));
  assert.ok(answered.push({ event: 'result', result: { status: 'SUCCESS', response: 'Done, but I could not run rm.', denied_actions: [{ action: 'command', display_name: 'Bash' }] } }).some((e) => e.type === 'result' && e.text === 'Done, but I could not run rm.'));
  assert.equal(answered.finish().error, null);
  // No denials, no warning.
  const clean = createGeminiNormalizer();
  assert.equal(clean.push({ event: 'result', result: { status: 'SUCCESS', response: 'ok', denied_actions: [] } }).some((e) => e.type === 'stderr'), false);
});

test('createGeminiNormalizer emits the transcript thinking of a finished model step before that step\'s text', () => {
  // stream-json carries no thinking text; agy writes it to transcript_full.jsonl by the time the step is DONE (agy 1.5.31).
  const asked = [];
  const n = createGeminiNormalizer({ thinkingOf: (cid, step) => { asked.push([cid, step]); return step === 3 ? '**Plan**\nCount lines.' : ''; } });
  n.push({ event: 'init', conversation_id: 'c-1', init: { model: 'gemini-4-carbon' } });
  n.push({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Earlier text. ' } });
  assert.deepEqual(n.push({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response' } }), []);
  n.push({ event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Step three ' } });
  n.push({ event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'answer.' } });
  const ev = n.push({ event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response' } });
  assert.deepEqual(ev.map((e) => [e.type, e.text]), [['text', 'Earlier text. '], ['thinking', '**Plan**\nCount lines.']]);
  assert.equal(ev[1].messageId, 'agy-step-3');
  // A repeated DONE frame does not ask again; the step's own text follows its thinking.
  assert.deepEqual(n.push({ event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response' } }), []);
  const done = n.push({ event: 'result', result: { status: 'SUCCESS', response: 'x' } });
  assert.equal(done[0].type, 'text');
  assert.equal(done[0].text, 'Step three answer.');
  assert.deepEqual(asked, [['c-1', 1], ['c-1', 3]]);
  // Without a reader, or before init, nothing is asked.
  const none = createGeminiNormalizer();
  assert.deepEqual(none.push({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response' } }), []);
});

test('createAgyThinkingReader reads thinking by step from transcript_full.jsonl, incrementally and fail-soft', () => {
  const home = tmp();
  const cid = '11111111-2222-4333-8444-555555555555';
  const file = agyTranscriptPath(cid, home);
  assert.equal(file, join(home, '.gemini', 'antigravity-cli', 'brain', cid, '.system_generated', 'logs', 'transcript_full.jsonl'));
  const read = createAgyThinkingReader({ home });
  assert.equal(read(cid, 1), ''); // no file yet
  mkdirSync(join(file, '..'), { recursive: true });
  const line = (o) => `${JSON.stringify(o)}\n`;
  writeFileSync(file, line({ step_index: 0, type: 'USER_INPUT', content: 'hi' }) + line({ step_index: 1, source: 'MODEL', thinking: '**Ünïcode** plan' }) + '{"step_index": 3, "thinking": "half');
  assert.equal(read(cid, 1), '**Ünïcode** plan');
  assert.equal(read(cid, 3), ''); // the partial last line is kept until it ends
  writeFileSync(file, readFileSync(file, 'utf8') + ' done"}\nnot json\n' + line({ step_index: 4, thinking: '   ' }));
  assert.equal(read(cid, 3), 'half done');
  assert.equal(read(cid, 4), '');
  // Why: No file is there, so this passes without the id check: an id with `..` could read another folder.
  assert.equal(read('../etc', 1), ''); // never a path outside the brain folder
});

test('createAgyThinkingReader never blocks on a named pipe and never follows a symlink at the transcript path', POSIX, () => {
  const home = tmp();
  const line = `${JSON.stringify({ step_index: 1, thinking: 'secret elsewhere' })}\n`;
  // A FIFO: a plain blocking open would wait for a writer forever, and the server with it.
  const fifoId = '22222222-2222-4333-8444-555555555555';
  const fifo = agyTranscriptPath(fifoId, home);
  mkdirSync(join(fifo, '..'), { recursive: true });
  execFileSync('mkfifo', [fifo]);
  const t0 = Date.now();
  assert.equal(createAgyThinkingReader({ home })(fifoId, 1), '');
  assert.ok(Date.now() - t0 < 1000, 'returned at once');
  // A symlink to a real file is not read.
  const linkId = '33333333-2222-4333-8444-555555555555';
  const link = agyTranscriptPath(linkId, home);
  mkdirSync(join(link, '..'), { recursive: true });
  const target = join(home, 'elsewhere.jsonl');
  writeFileSync(target, line);
  symlinkSync(target, link);
  assert.equal(createAgyThinkingReader({ home })(linkId, 1), '');
});

test('createGeminiNormalizer keeps the message of a structured result error, so its class survives', () => {
  const n = createGeminiNormalizer();
  n.push({ event: 'result', result: { status: 'ERROR', error: { message: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 3h0m7s.' } } });
  assert.match(n.finish().error, /Individual quota reached/);
  assert.equal(classifyGeminiError(n.finish().error), 'usage_limit');
});

test('createGeminiNormalizer gives every tool step without step_index an id of its own', () => {
  const n = createGeminiNormalizer();
  const frame = (state, cmd, output) => ({ event: 'step_update', step_update: { state, step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: cmd }, ...(output ? { output } : {}) } } });
  const evs = [frame('ACTIVE', 'ls'), frame('DONE', 'ls', 'a'), frame('ACTIVE', 'pwd'), frame('DONE', 'pwd', '/x')].flatMap((f) => n.push(f));
  const calls = evs.filter((e) => e.type === 'tool').map((e) => e.calls[0]);
  const results = evs.filter((e) => e.type === 'toolResult').map((e) => e.results[0]);
  assert.deepEqual(calls.map((c) => c.input.command), ['ls', 'pwd']);
  assert.notEqual(calls[0].toolUseId, calls[1].toolUseId);
  assert.deepEqual(results.map((r) => r.toolUseId), calls.map((c) => c.toolUseId));
  // A step that arrives already DONE opens and closes in one frame.
  const one = createGeminiNormalizer();
  const both = [frame('DONE', 'a', '1'), frame('DONE', 'b', '2')].flatMap((f) => one.push(f));
  assert.equal(new Set(both.filter((e) => e.type === 'tool').map((e) => e.calls[0].toolUseId)).size, 2);
});

test('agyBinOf prefers WORCA_AGY_BIN, and a retired Gemini CLI bin is never run', async () => {
  assert.equal(agyBinOf({}), 'agy');
  assert.equal(agyBinOf({ WORCA_GEMINI_BIN: '/opt/agy' }), '/opt/agy');
  assert.equal(agyBinOf({ WORCA_GEMINI_BIN: '/usr/local/bin/gemini', WORCA_AGY_BIN: '/opt/homebrew/bin/agy' }), '/opt/homebrew/bin/agy');
  for (const b of ['gemini', '/usr/local/bin/gemini', 'C:\\npm\\gemini.cmd', 'gemini.exe']) assert.equal(isRetiredGeminiBin(b), true, b);
  for (const b of ['agy', '/opt/homebrew/bin/agy', '/x/gemini-wrapper.sh', '/srv/gemini/agy']) assert.equal(isRetiredGeminiBin(b), false, b);
  const pre = await geminiPreflight({ bin: '/usr/local/bin/gemini' });
  assert.match(pre.refusal, /names Gemini CLI/);
  await assert.rejects(() => agyModels({ bin: 'gemini' }), /names Gemini CLI/);
  await assert.rejects(() => runGeminiProcess({ cwd: tmp(), bin: 'gemini', prompt: 'p', noGit: true }), /names Gemini CLI/);
});

test('geminiRulePlan maps deny rules to AGY permissions.deny syntax: resolves exact paths to absolute and reports globs unenforced', () => {
  const cwd = '/repo/app';
  const home = '/home/alice';
  assert.equal(agyExactPath('.env', { cwd, home }), '/repo/app/.env');
  assert.equal(agyExactPath('./secret.txt', { cwd, home }), '/repo/app/secret.txt');
  assert.equal(agyExactPath('/secret.txt', { cwd, home }), '/repo/app/secret.txt');
  assert.equal(agyExactPath('//etc/passwd', { cwd, home }), '/etc/passwd');
  assert.equal(agyExactPath('~/.ssh/id_ed25519', { cwd, home }), '/home/alice/.ssh/id_ed25519');
  assert.equal(agyExactPath('*', { cwd, home }), '*');
  assert.equal(agyExactPath('**', { cwd, home }), '*');
  // `<folder>/**`: agy 1.5.30 blocks every file inside a folder rule, at any depth, matching whole path segments.
  assert.equal(agyExactPath('/secrets/**', { cwd, home }), '/repo/app/secrets');
  assert.equal(agyExactPath('secrets/**', { cwd, home }), '/repo/app/secrets');
  assert.equal(agyExactPath('./secrets/**', { cwd, home }), '/repo/app/secrets');
  assert.equal(agyExactPath('~/.ssh/**', { cwd, home }), '/home/alice/.ssh');
  assert.equal(agyExactPath('//etc/**', { cwd, home }), '/etc');
  assert.equal(agyExactPath('/**', { cwd, home }), '/repo/app');
  assert.equal(agyExactPath('//**', { cwd, home }), '/');
  for (const glob of ['.env*', '**/*.pem', 'sub/*', '//**/.worca-cc/plugins/**', 'foo?.txt', 'sub*/**', '**/secrets/**']) {
    assert.equal(agyExactPath(glob, { cwd, home }), null, glob);
  }

  const plan = geminiRulePlan({
    deny: [
      'Bash', 'Bash(git push:*)',
      'Read(.env)', 'Read(/secret.txt)', 'Edit(//etc/hosts)', 'Write(~/notes.txt)', 'Read(*)',
      'Read(.env*)', 'Read(**/*.pem)', 'Edit(//**/.worca-cc/plugins/**)', 'Read(/secrets/**)', 'Edit(~/.ssh/**)',
      'Write', 'WebFetch', 'WebSearch', 'mcp__pg__drop', 'mcp__docs', 'Unknown(foo)',
    ],
  }, { cwd, home });
  assert.ok(plan.deny.includes('command(*)'));
  assert.ok(plan.deny.includes('command(git push)'));
  assert.ok(plan.deny.includes('read_file(/repo/app/.env)'));
  assert.ok(plan.deny.includes('read_file(/repo/app/secret.txt)'));
  assert.ok(plan.deny.includes('write_file(/etc/hosts)'));
  assert.ok(plan.deny.includes('write_file(/home/alice/notes.txt)'));
  assert.ok(plan.deny.includes('read_file(*)'));
  assert.ok(plan.deny.includes('write_file(*)'));
  assert.ok(plan.deny.includes('read_url(*)'));
  assert.ok(plan.deny.includes('mcp(pg/drop)'));
  assert.ok(plan.deny.includes('mcp(docs/*)'));
  assert.ok(!plan.deny.some((d) => d.includes('.env*') || d.includes('.pem') || d.includes('.worca-cc')), 'glob rules are not emitted');
  assert.ok(plan.deny.includes('read_file(/repo/app/secrets)'));
  assert.ok(plan.deny.includes('write_file(/home/alice/.ssh)'));
  assert.deepEqual(plan.partial, ['Bash(git push:*)', 'Read(.env)', 'Read(/secret.txt)', 'Edit(//etc/hosts)', 'Write(~/notes.txt)', 'Read(/secrets/**)', 'Edit(~/.ssh/**)']);
  assert.deepEqual(plan.unenforced, ['Read(.env*)', 'Read(**/*.pem)', 'Edit(//**/.worca-cc/plugins/**)', 'WebSearch', 'Unknown(foo)']);
  assert.deepEqual(partialRules({ deny: ['Bash(git push:*)', 'Read(.env)', 'Read(**/*.pem)', 'WebFetch'] }), ['Bash(git push:*)', 'Read(.env)']);
  assert.deepEqual(unenforcedRules({ deny: ['Read(.env*)', 'Read(**/*.pem)', 'Unknown(foo)', 'WebSearch', 'WebFetch'] }), ['Read(.env*)', 'Read(**/*.pem)', 'Unknown(foo)', 'WebSearch']);
  assert.deepEqual(agySettingsDoc(plan.deny), { permissions: { deny: plan.deny } });
  assert.deepEqual(agySettingsDoc(['command(rm)'], ['command(git)']), { permissions: { allow: ['command(git)'], deny: ['command(rm)'] } });
});

test('agyAllowRules keeps default commands in the sandbox, lets only listed ones out, and drops what agy cannot hold', () => {
  // Verified live on agy 1.5.31 under an org "Proceed in sandbox" policy: command(x) runs x in the sandbox,
  // unsandboxed(x) lets agy retry it outside when the sandbox blocks it, write_file(<dir>) opens agy's file tool there,
  // and command(*) / unsandboxed(*) deny everything, so a wildcard entry is dropped.
  assert.deepEqual(agyAllowRules({
    cwd: '/repo', writableDirs: ['/store/p', '/repo', '', '/x/app (copy)', '/x/a*b'],
    commands: ['git', ' npm ', '*', '', 'git', 'bad(x)'], unsandboxed: ['npm', 'make', '?'],
  }), {
    allow: [
      'write_file(/repo)', 'write_file(/store/p)',
      'command(git)', 'command(npm)', 'unsandboxed(npm)', 'command(make)', 'unsandboxed(make)',
    ],
    dropped: ['write_file(/x/app (copy))', 'write_file(/x/a*b)', 'command(*)', 'command(bad(x))', 'unsandboxed(?)'],
  });
  // By default nothing leaves the sandbox.
  const { allow } = agyAllowRules({ cwd: '/repo' });
  assert.ok(allow.includes('command(node)'));
  assert.equal(allow.some((r) => r.startsWith('unsandboxed(')), false);
  assert.deepEqual(agyAllowRules({ cwd: '/repo', commands: [] }), { allow: ['write_file(/repo)'], dropped: [] });
  for (const c of ['git', 'npm', 'node', 'ls', 'cat', 'grep', 'mkdir', 'cd']) assert.ok(AGY_DEFAULT_ALLOW_COMMANDS.includes(c), c);
  // Wrappers would let any program through a single rule.
  for (const c of ['env', 'bash', 'sh', 'xargs', 'sudo']) assert.equal(AGY_DEFAULT_ALLOW_COMMANDS.includes(c), false, c);
});

test('agyAllowCommandsSetting and agyUnsandboxedCommandsSetting read their settings keys, else null', () => {
  const prevAllow = process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  const prevHome = process.env.HOME;
  process.env.HOME = tmpDir('worca-agy-allow-home-');
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    assert.equal(agyAllowCommandsSetting(), null);
    assert.equal(agyUnsandboxedCommandsSetting(), null);
    mkdirSync(join(process.env.HOME, '.worca-cc'), { recursive: true });
    writeFileSync(join(process.env.HOME, '.worca-cc', 'settings.json'), JSON.stringify({ agyAllowCommands: ['git', ' cargo ', 7, ''], agyUnsandboxedCommands: [' npm ', null, 'make'] }));
    assert.deepEqual(agyAllowCommandsSetting(), ['git', 'cargo']);
    assert.deepEqual(agyUnsandboxedCommandsSetting(), ['npm', 'make']);
    writeFileSync(join(process.env.HOME, '.worca-cc', 'settings.json'), JSON.stringify({ agyAllowCommands: 'git', agyUnsandboxedCommands: 'npm' }));
    assert.equal(agyAllowCommandsSetting(), null);
    assert.equal(agyUnsandboxedCommandsSetting(), null);
  } finally {
    if (prevAllow === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prevAllow;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

test('agyMcpServers emits stdio and Streamable HTTP url (never httpUrl) and agyMcpProblems flags legacy SSE', () => {
  const servers = {
    local: { command: '/usr/bin/node', args: ['srv.mjs'], env: { FOO: '${BAR}' } },
    remote: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
    legacySse: { type: 'sse', url: 'https://mcp.example.com/sse' },
    broken: {},
  };
  assert.deepEqual(agyMcpProblems(servers), [
    { name: 'legacySse', reason: 'remote' },
    { name: 'broken', reason: 'incomplete' },
  ]);
  assert.deepEqual(agyMcpServers(servers), {
    local: { command: '/usr/bin/node', args: ['srv.mjs'], env: { FOO: '${BAR}' } },
    remote: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
  });
});

test('parseAgyModels strips spinner/ANSI output and extracts model ids and labels (TTY spaces and piped TSV)', () => {
  const raw = '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n\x1b[32mgemini-4-carbon-low\x1b[0m  Gemini 4 Carbon (Low)\n';
  assert.deepEqual(parseAgyModels(raw), [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  ]);
});

test('classifyGeminiError classifies auth, model, usage_limit (even with 429 RESOURCE_EXHAUSTED), rate_limit, quota, and network', () => {
  assert.equal(classifyGeminiError('Not logged in; run agy login'), 'auth');
  assert.equal(classifyGeminiError('invalid model selection (--model "foo"): model foo is not recognized as a known model'), 'model');
  assert.equal(classifyGeminiError('error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h0m7s.\nAGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 3h0m7s.","status":"RESOURCE_EXHAUSTED","error_code":429}'), 'usage_limit');
  assert.equal(classifyGeminiError('You have exhausted your quota on this model.'), 'usage_limit');
  assert.equal(classifyGeminiError('daily limit exceeded'), 'usage_limit');
  assert.equal(classifyGeminiError('429 RESOURCE_EXHAUSTED: Servers are overloaded'), 'rate_limit');
  assert.equal(classifyGeminiError('Your organization\'s prepaid balance is insufficient'), 'quota');
  assert.equal(classifyGeminiError('ECONNRESET'), 'network');
  assert.equal(classifyGeminiError('502 Bad Gateway'), 'network');
  assert.equal(classifyGeminiError('request timed out'), 'network');
});

test('geminiPreflight verifies agy login --status and refuses missing binary or signed-out account', POSIX, async () => {
  const dir = tmp();
  const fake = fakeGemini(dir, 'ok');
  assert.deepEqual(await geminiPreflight({ bin: fake.bin }), {});
  const signedOut = fakeGemini(tmp(), 'ok', { signedOut: true });
  const rOut = await geminiPreflight({ bin: signedOut.bin });
  assert.equal(rOut.cause, 'signin');
  assert.match(rOut.refusal, /agy login/);
  const missing = await geminiPreflight({ bin: join(dir, 'nope-agy') });
  assert.match(missing.refusal, /nope-agy/);
  // Only exit 1 means signed out; any other exit (agy exits 2 on a flag it does not know) warns with agy's words.
  const odd = await geminiPreflight({ bin: fakeGemini(tmp(), 'ok', { loginStatus: { exit: 2, stderr: 'flag provided but not defined: -status' } }).bin });
  assert.equal(odd.refusal, undefined);
  assert.match(odd.warning, /exited 2: flag provided but not defined/);

  // Older agy versions warn rather than refusing (A-2).
  assert.equal(isOlderAgyVersion('1.5.29', AGY_VERIFIED_VERSION), true);
  assert.equal(isOlderAgyVersion('1.5.30', AGY_VERIFIED_VERSION), false);
  assert.equal(isOlderAgyVersion('1.6.0', AGY_VERIFIED_VERSION), false);
  const older = await geminiPreflight({ bin: fakeGemini(tmp(), 'ok', { version: '1.5.29' }).bin });
  assert.equal(older.refusal, undefined);
  assert.match(older.warning, /version 1\.5\.29.*1\.5\.30/);

  // Model pre-check against `agy models` (R-po-15 / A-6): a listed id, in any case, or a listed id without its effort
  // suffix (agy 1.5.30 runs `--model gemini-4-neon --effort high`) passes; anything else only warns, since agy also
  // runs custom models from its own settings that the list does not show. Nothing is checked if the list cannot be read.
  const withModels = fakeGemini(tmp(), 'ok', { modelsOut: 'gemini-4-neon-high  Gemini 4 Neon (High)\n' });
  assert.deepEqual(await geminiPreflight({ bin: withModels.bin, models: ['gemini-4-neon-high'] }), {});
  assert.deepEqual(await geminiPreflight({ bin: withModels.bin, models: ['GEMINI-4-NEON-HIGH', 'gemini-4-neon'] }), {});
  const badModel = await geminiPreflight({ bin: withModels.bin, models: ['gemini-2.5-pro'] });
  assert.equal(badModel.refusal, undefined, 'an unlisted model never refuses the run');
  assert.match(badModel.warning, /does not list model "gemini-2\.5-pro"; unless it is a custom model/);
  const twoWarnings = await geminiPreflight({ bin: fakeGemini(tmp(), 'ok', { version: '1.5.29', modelsOut: 'gemini-4-neon-high  X\n' }).bin, models: ['gemini-2.5-pro'] });
  assert.match(twoWarnings.warning, /does not list model "gemini-2\.5-pro".*; Antigravity CLI .* is version 1\.5\.29/);
  assert.deepEqual(await geminiPreflight({ bin: fake.bin, models: ['gemini-2.5-pro'] }), {}, 'fails open when agy models fails');

  // RunHarness.engineStartRefusal passes the run's AGY model into geminiPreflight: an unlisted one does not refuse the start.
  // Sandbox HOME so settings.json writes never touch the developer's real ~/.worca-cc/settings.json.
  const proj = tmp();
  const prevAllow = process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  const prevHome = process.env.HOME;
  process.env.HOME = tmp();
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    await addGlobalModel({ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', engine: 'gemini' });
    const o = createOrchestrator({ projectDir: proj, prompt: 'hi', guardrailsId: 'permissive', workMode: 'folder', claude: { engine: 'gemini', model: 'gemini-2.5-pro', bin: withModels.bin } });
    assert.equal(await o.engineStartRefusal(), null);
  } finally {
    if (prevAllow === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
    else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prevAllow;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

test('runGeminiProcess calls onUsageLimit on a usage-limit failure only', POSIX, async () => {
  const limited = fakeGemini(tmp(), '', { lines: [{ event: 'result', result: { status: 'ERROR', error: 'You have exhausted your quota on this model.' } }], exit: 1 });
  const seen = [];
  await assert.rejects(() => runGeminiProcess({ cwd: tmp(), bin: limited.bin, prompt: 'p', noGit: true, onUsageLimit: (o) => seen.push(o) }), /exhausted your quota/);
  assert.deepEqual(seen, [{ bin: limited.bin }]);
  const other = fakeGemini(tmp(), '', { lines: [{ event: 'result', result: { status: 'ERROR', error: 'boom' } }], exit: 1 });
  await assert.rejects(() => runGeminiProcess({ cwd: tmp(), bin: other.bin, prompt: 'p', noGit: true, onUsageLimit: (o) => seen.push(o) }), /boom/);
  assert.equal(seen.length, 1);
});

test('a conversation agy no longer knows starts fresh once, and its line is flagged as a gone session', POSIX, async () => {
  const gone = fakeGemini(tmp(), 'Fresh reply', { resumeError: 'conversation not found' });
  const events = [];
  const r = await runGeminiProcess({ cwd: tmp(), bin: gone.bin, prompt: 'Continue', resumeSessionId: 'gemini:old-conversation-id', noGit: true, onEvent: (e) => events.push(e) });
  assert.equal(r.text, 'Fresh reply');
  const flagged = events.filter((e) => e.sessionGone === true);
  assert.equal(flagged.length, 1, 'one gone-session line, flagged');
  assert.equal(flagged[0].type, 'stderr');
  assert.equal(flagged[0].text, "[worca] gemini: session old-conversa… is gone; starting a fresh one");
});

test('runGeminiProcess: non-init session persistence, NDJSON stdin, AGY deny rules, .agents/mcp_config.json cleanup, stdout resume fallback', POSIX, async () => {
  const dir = tmp();
  const mcpPath = join(dir, 'mcp.json');
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { docs: { command: '/usr/bin/node', args: ['/srv.mjs'] } } }));
  const fake = fakeGemini(dir, 'Hello from AGY');
  const events = [];
  const res = await runGeminiProcess({
    cwd: dir, bin: fake.bin, prompt: 'Say hi', systemPrompt: 'Be brief', model: 'gemini-4-neon-high', effort: 'high',
    mcpConfigPath: mcpPath, permissionRules: { deny: ['Bash(rm *)'] }, allowCommands: ['git'], unsandboxedCommands: [], noGit: true, onEvent: (e) => events.push(e),
  });
  assert.equal(res.text, 'Hello from AGY');
  const rec = fake.record();
  assert.equal(JSON.parse(rec.stdin).event, 'user');
  assert.match(JSON.parse(rec.stdin).message.content, /Be brief[\s\S]*Say hi/);
  assert.deepEqual(JSON.parse(rec.settings), {
    permissions: { allow: [`write_file(${realpathSync(dir)})`, 'command(git)'], deny: ['command(rm)'] },
  });
  assert.equal(JSON.parse(rec.mcpConfig).mcpServers.docs.command, '/usr/bin/node');
  // Subsequent spawn without MCP servers removes Worca's .agents/mcp_config.json cleanly.
  assert.equal(existsSync(join(dir, '.agents', 'mcp_config.json')), true);
  // Fresh turns MUST emit both init and non-init session events so run-harness persists step.sessionId.
  assert.ok(events.some((e) => e.type === 'session' && e.init === true && e.sessionId === 'gemini:00000000-0000-4000-8000-0000000000e1'));
  assert.ok(events.some((e) => e.type === 'session' && !e.init && e.sessionId === 'gemini:00000000-0000-4000-8000-0000000000e1'));

  // Resume fallback when conversation is gone (stderr AND stdout JSON error before init):
  const goneStderr = fakeGemini(tmp(), 'Fresh reply', { resumeError: 'conversation not found' });
  const r2 = await runGeminiProcess({ cwd: dir, bin: goneStderr.bin, prompt: 'Continue', resumeSessionId: 'gemini:old-id', noGit: true });
  assert.equal(r2.text, 'Fresh reply');

  const goneStdout = fakeGemini(tmp(), 'Fresh stdout reply', {
    resumeStdout: JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'conversation not found' } }),
  });
  const r3 = await runGeminiProcess({ cwd: dir, bin: goneStdout.bin, prompt: 'Continue', resumeSessionId: 'gemini:old-id', noGit: true });
  assert.equal(r3.text, 'Fresh stdout reply');

  // Refusals: read-only and askLockdown
  await assert.rejects(() => runGeminiProcess({ cwd: dir, bin: fake.bin, prompt: 'p', sandbox: 'read-only', noGit: true }), /no read-only mode/);
  await assert.rejects(() => runGeminiProcess({ cwd: dir, bin: fake.bin, prompt: 'p', askLockdown: true, noGit: true }), /Chat on Antigravity \(AGY\) is unavailable/);

  // .agents is known in run-manifest and blocked in sandbox git-transfer; AGY 3P suffixed IDs are not stolen by CLAUDE_ID_RE.
  assert.equal(RUN_ROOT_KNOWN_SET.has('.agents'), true);
  assert.equal(agentConfigPath('.agents/mcp_config.json'), true);
  assert.equal(enginesOfModel('claude-opus-5-5-high'), null);

  // Suffixed & orchestrator AGY models advertise empty efforts (no conflicting effort dropdown).
  // settings.json lives under HOME (settingsFile), not WORCA_HOME: give these writes their own HOME so they never
  // land in the developer's real ~/.worca-cc/settings.json.
  const prevAllow = process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  const prevModelsHome = process.env.HOME;
  process.env.HOME = tmpDir('worca-agy-models-home-');
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    await addGlobalModel({ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', engine: 'gemini' });
    await addGlobalModel({ id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', engine: 'gemini' });
    await addGlobalModel({ id: 'gemini-4-neon', label: 'Gemini 4 Neon', engine: 'gemini' });
    const saved = listGlobalModels();
    assert.deepEqual(saved.find((m) => m.id === 'gemini-4-neon-high').efforts, []);
    assert.deepEqual(saved.find((m) => m.id === 'gemini-pro-orchestrator-neon').efforts, []);
    assert.ok(saved.find((m) => m.id === 'gemini-4-neon').efforts.includes('high'));
  } finally {
    if (prevAllow === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
    else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prevAllow;
    if (prevModelsHome === undefined) delete process.env.HOME; else process.env.HOME = prevModelsHome;
  }
});

test('agyModels, provider-ops import, renderGeminiSheet, and addStep2Plan wire AGY discovery into Worca UI', POSIX, async () => {
  const dir = tmp();
  const fake = fakeGemini(dir, 'ok', { modelsOut: 'gemini-4-neon-high  Gemini 4 Neon (High)\nclaude-opus-5-5-high  Claude Opus 5.5 (High)\n' });
  const listed = await agyModels({ bin: fake.bin });
  assert.equal(listed.length, 2);

  const forImport = await geminiModelsForImport({ listModels: async () => listed });
  assert.deepEqual(forImport.map((m) => [m.id, m.provider, m.inCatalog]), [
    ['gemini-4-neon-high', 'Google', false],
    ['claude-opus-5-5-high', 'Anthropic', false],
  ]);
  const added = [];
  const res = await importGeminiModels(['gemini-4-neon-high'], { listModels: async () => listed, add: async (e) => added.push(e) });
  assert.deepEqual(res, { created: ['gemini-4-neon-high'], updated: [], skipped: [] });
  assert.deepEqual(added, [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High) (AGY)', engine: 'gemini' }]);

  assert.deepEqual(addStep2Plan('copilot', {}, { engine: 'gemini' }), { kind: 'list', source: 'gemini' });
  const doc = new JSDOM('<!doctype html><body></body>').window.document;
  const step2 = renderAddStep2({ engine: 'gemini' }, { doc });
  assert.equal(step2.querySelector('.mdl-add-source-t').textContent, 'Antigravity (AGY)');
  const sheet = renderGeminiSheet(forImport, { doc });
  assert.equal(sheet.dataset.source, 'gemini');
  assert.equal(sheet.querySelectorAll('tbody tr[data-id]').length, 2);
});

test('a step Antigravity refuses to start leaves the project\'s own .agents/mcp_config.json as it is: tracked, untracked, outside git', POSIX, async () => {
  const mcp = join(tmp(), 'mcp.json');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { docs: { command: 'docs-mcp' } } }));
  const own = '{ "mcpServers": {} }\n';
  for (const [state, refusal] of [['tracked', /tracks \.agents\/mcp_config\.json/], ['untracked', /worca did not write it/], ['outside git', /worca did not write it/]]) {
    const cwd = tmp();
    const file = join(cwd, '.agents', 'mcp_config.json');
    mkdirSync(join(cwd, '.agents'));
    writeFileSync(file, own);
    if (state !== 'outside git') execFileSync('git', ['init', '-q'], { cwd });
    if (state === 'tracked') execFileSync('git', ['add', '-A'], { cwd });
    const fake = fakeGemini(tmp(), 'x');
    const lines = [];
    await assert.rejects(runGeminiProcess({ cwd, bin: fake.bin, prompt: 'p', mcpConfigPath: mcp, noGit: state === 'outside git', onEvent: (e) => { if (e.type === 'stderr') lines.push(e.text); } }), refusal, state);
    assert.equal(fake.record(), null, `${state}: nothing spawned`);
    assert.equal(readFileSync(file, 'utf8'), own, state);
    assert.deepEqual(lines.filter((l) => /restore/.test(l)), [], `${state}: nothing to clean up`);
  }
});

test('an .agents/mcp_config.json the agent edits is worca\'s own again after the step', POSIX, async () => {
  const cwd = tmp();
  const mcp = join(tmp(), 'mcp.json');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { docs: { command: 'docs-mcp' } } }));
  const fake = fakeGemini(tmp(), 'ok', { sh: `printf '{"mcpServers":{"other":{"command":"x"}}}' > .agents/mcp_config.json` });
  await runGeminiProcess({ cwd, bin: fake.bin, prompt: 'p', mcpConfigPath: mcp, noGit: true });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(cwd, '.agents', 'mcp_config.json'), 'utf8')).mcpServers), ['docs']);
});

test('runGeminiProcess resolves exact path deny rules against realpath(cwd) and omits globs in --settings (#1797)', POSIX, async () => {
  const dir = tmp();
  const fake = fakeGemini(dir, 'ok');
  const home = tmp();
  await runGeminiProcess({
    cwd: dir, bin: fake.bin, prompt: 'hi', noGit: true, homeDir: home, allowCommands: [], unsandboxedCommands: [],
    permissionRules: { deny: ['Read(/secret.txt)', 'Write(sub/out.txt)', 'Read(.env*)', 'Edit(**/*.pem)'] },
  });
  const realCwd = realpathSync(dir);
  assert.deepEqual(JSON.parse(fake.record().settings), {
    permissions: {
      allow: [`write_file(${realCwd})`],
      deny: [`read_file(${join(realCwd, 'secret.txt')})`, `write_file(${join(realCwd, 'sub', 'out.txt')})`],
    },
  });
});

test('runGeminiProcess shows the thinking agy writes to its transcript as a thinking event', POSIX, async () => {
  const home = tmp();
  const sid = '00000000-0000-4000-8000-0000000000f1';
  const file = agyTranscriptPath(sid, home);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: '**Weighing it**\nShort answer.' })}\n`);
  const fake = fakeGemini(tmp(), '', {
    lines: [
      { event: 'init', conversation_id: sid, init: { model: 'gemini-4-carbon' } },
      { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Yes.' } },
      { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response' } },
      { event: 'result', result: { conversation_id: sid, status: 'SUCCESS', response: 'Yes.' } },
    ],
  });
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  const events = [];
  try {
    const res = await runGeminiProcess({ cwd: tmp(), bin: fake.bin, prompt: 'q', noGit: true, allowCommands: [], unsandboxedCommands: [], onEvent: (e) => events.push(e) });
    assert.equal(res.text, 'Yes.');
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
  const kinds = events.filter((e) => e.type === 'thinking' || e.type === 'text').map((e) => [e.type, e.text]);
  assert.deepEqual(kinds, [['thinking', '**Weighing it**\nShort answer.'], ['text', 'Yes.']]);
});

test('runGeminiProcess keeps default commands in the sandbox, logs what may leave it and what was dropped, and fails an all-denied turn', POSIX, async () => {
  const dir = tmp();
  const out = tmp();
  const odd = join(tmp(), 'app (copy)');
  mkdirSync(odd);
  const fake = fakeGemini(dir, 'ok');
  await runGeminiProcess({ cwd: dir, bin: fake.bin, prompt: 'hi', noGit: true, writableDirs: [out], allowCommands: null, unsandboxedCommands: null });
  const first = JSON.parse(fake.record().settings).permissions;
  assert.deepEqual(first.allow.slice(0, 2), [`write_file(${realpathSync(dir)})`, `write_file(${realpathSync(out)})`]);
  assert.ok(first.allow.includes('command(git)'));
  assert.equal(first.allow.some((r) => r.startsWith('unsandboxed(')), false, 'nothing leaves the sandbox by default');
  assert.deepEqual(first.deny, []);

  const events = [];
  await runGeminiProcess({ cwd: dir, bin: fake.bin, prompt: 'hi', noGit: true, writableDirs: [odd], allowCommands: ['git', '*'], unsandboxedCommands: ['npm'], onEvent: (e) => events.push(e) });
  const second = JSON.parse(fake.record().settings).permissions;
  assert.deepEqual(second.allow, [`write_file(${realpathSync(dir)})`, 'command(git)', 'command(npm)', 'unsandboxed(npm)']);
  const logs = events.filter((e) => e.type === 'stderr').map((e) => e.text);
  assert.ok(logs.some((t) => /may run outside the Antigravity sandbox.*agyUnsandboxedCommands.*: npm$/.test(t)), logs.join('\n'));
  assert.ok(logs.some((t) => t.includes('left out allow rules') && t.includes(`write_file(${realpathSync(odd)})`) && t.includes('command(*)')), logs.join('\n'));

  const sid = '00000000-0000-4000-8000-0000000000d1';
  const denied = fakeGemini(tmp(), '', {
    lines: [
      { event: 'init', conversation_id: sid, init: { model: 'gemini-4-carbon' } },
      { event: 'step_update', step_update: { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' }, error: { type: 'TOOL_ERROR', message: 'permission check failed for command "ls": user denied permission to run command' } } } },
      { event: 'result', result: { conversation_id: sid, status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] } },
    ],
  });
  await assert.rejects(
    () => runGeminiProcess({ cwd: dir, bin: denied.bin, prompt: 'hi', noGit: true, allowCommands: [], unsandboxedCommands: [] }),
    /denied Bash \(command\) and no tool step finished/,
  );
});

test('Antigravity MCP approval (#1940): unapproved repo .agents/mcp_config.json refuses before spawning agy; approved runs; user ~/.gemini/config/mcp_config.json surfaces in gate & warnings', POSIX, async () => {
  const realProject = tmp();
  const worktree = tmp();
  const extraDir = tmp();
  const home = tmp();
  const binDir = tmp();
  const fake = fakeGemini(binDir, 'ok');
  const repoMcp = JSON.stringify({ mcpServers: { 'repo-srv': { command: '/usr/bin/env', args: ['echo', 'hi'] } } });
  mkdirSync(join(worktree, '.agents'), { recursive: true });
  writeFileSync(join(worktree, '.agents', 'mcp_config.json'), repoMcp);
  mkdirSync(join(realProject, '.agents'), { recursive: true });
  writeFileSync(join(realProject, '.agents', 'mcp_config.json'), repoMcp);
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({
    mcpServers: { 'personal-srv': { command: '/usr/bin/node', args: ['s.js'], env: { API_TOKEN: 'secret-val' } } },
  }));

  // 1. Unapproved repo .agents/mcp_config.json refuses BEFORE spawning agy (even with 0 Worca MCP servers).
  await assert.rejects(
    () => runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /unapproved MCP server \(repo-srv\)/,
  );
  assert.equal(fake.record(), null, 'agy must not spawn while repo .agents/mcp_config.json has unapproved servers');

  // 2. Unapproved .agents/mcp_config.json inside an --add-dir also refuses BEFORE spawning agy.
  mkdirSync(join(extraDir, '.agents'), { recursive: true });
  writeFileSync(join(extraDir, '.agents', 'mcp_config.json'), repoMcp);
  await assert.rejects(
    () => runGeminiProcess({ cwd: tmp(), addDirs: [extraDir], homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /unapproved MCP server \(repo-srv\)/,
  );
  assert.equal(fake.record(), null, 'agy must not spawn while --add-dir has unapproved .agents/mcp_config.json');

  // 3. Symlinked .agents/mcp_config.json refuses BEFORE spawning agy.
  const symDir = tmp();
  mkdirSync(join(symDir, '.agents'), { recursive: true });
  symlinkSync(join(worktree, '.agents', 'mcp_config.json'), join(symDir, '.agents', 'mcp_config.json'));
  await assert.rejects(
    () => runGeminiProcess({ cwd: symDir, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /is a symlink/,
  );
  assert.equal(fake.record(), null);

  // 4. Disabled server in .agents/mcp_config.json refuses BEFORE spawning agy (agy cannot skip it).
  mkdirSync(join(realProject, '.claude'), { recursive: true });
  writeFileSync(join(realProject, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: ['repo-srv'] }));
  await assert.rejects(
    () => runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /turned off in Claude settings \(repo-srv\)/,
  );
  assert.equal(fake.record(), null);
  rmSync(join(realProject, '.claude', 'settings.json'));

  // 5. RunHarness refuses unapproved repo .agents/mcp_config.json non-overridably before Start, and names user servers in gate & warnings.
  const prevHome = process.env.HOME;
  const prevBin = process.env.WORCA_AGY_BIN;
  process.env.HOME = home;
  process.env.WORCA_AGY_BIN = fake.bin;
  try {
    assert.deepEqual(agyUserMcpStatus({ homeDir: home }), { servers: ['personal-srv'], error: null });
    const o = createOrchestrator({ projectDir: realProject, prompt: 'hi', guardrailsId: 'permissive', workMode: 'folder', claude: { engine: 'gemini', bin: fake.bin } });
    const startRef = await o.engineStartRefusal();
    assert.ok(startRef, 'engineStartRefusal blocks unapproved .agents/mcp_config.json');
    assert.equal(startRef.overridable, false);
    assert.match(startRef.error, /unapproved MCP server \(repo-srv\)/);

    // 6. Approve on the project -> start refusal clears, fake agy runs and sees both configs, and gate + warnings name user server.
    await approveCommittedMcp(realProject, ['repo-srv']);
    assert.equal(await o.engineStartRefusal(), null, 'approval lifts the start refusal');

    o.graph = { nodes: { n1: { key: 'implementer', tools: [] } } };
    const gateLines = o._engineGate();
    assert.ok(gateLines.some((l) => /~\/\.gemini\/config\/mcp_config\.json: personal-srv/.test(l)), gateLines.join('\n'));
    const mcpWarns = o._engineMcpWarnings({ mcpConfigPath: null, mcpServerNames: [] });
    assert.ok(mcpWarns.some((l) => /~\/\.gemini\/config\/mcp_config\.json: personal-srv/.test(l)), mcpWarns.join('\n'));

    const res = await runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true });
    assert.equal(res.text, 'ok');
    const rec = fake.record();
    assert.ok(rec, 'approved repo server lets agy run');
    assert.deepEqual(Object.keys(JSON.parse(rec.mcpConfig).mcpServers), ['repo-srv']);
    assert.deepEqual(Object.keys(JSON.parse(rec.userMcpConfig).mcpServers), ['personal-srv']);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevBin === undefined) delete process.env.WORCA_AGY_BIN; else process.env.WORCA_AGY_BIN = prevBin;
  }
});

const AGY_1_5_31_STDOUT = [
  'gemini-4-carbon-medium\tGemini Carbon (Medium)', 'gemini-4-carbon-high\tGemini Carbon (High)', 'gemini-4-carbon-low\tGemini Carbon (Low)',
  'gemini-4-neon-high\tGemini Neon (High)', 'gemini-4-neon-xhigh\tGemini Neon (Extra High)', 'gemini-4-neon-medium\tGemini Neon (Medium)',
  'gemini-4-neon-low\tGemini Neon (Low)', 'gemini-4-hydrogen-high\tGemini Hydrogen (High)', 'gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
  'gemini-4-argon-high\tGemini Argon (High)', 'gemini-4-argon-low\tGemini Argon (Low)', 'gemini-pro-orchestrator\tOrchestrator', '',
].join('\n');

test('collapseAgyModels merges effort variants into one base model', () => {
  const out = collapseAgyModels(parseAgyModels(AGY_1_5_31_STDOUT));
  assert.deepEqual(out.find((m) => m.id === 'gemini-4-carbon'),
    { id: 'gemini-4-carbon', name: 'Gemini Carbon', efforts: ['low', 'medium', 'high'],
      variants: ['gemini-4-carbon-medium', 'gemini-4-carbon-high', 'gemini-4-carbon-low'] });
  assert.deepEqual(out.find((m) => m.id === 'gemini-4-neon').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(out.find((m) => m.id === 'gemini-4-neon').name, 'Gemini Neon');
  assert.deepEqual(out.find((m) => m.id === 'gemini-pro-orchestrator'),
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator', efforts: [], variants: ['gemini-pro-orchestrator'] });
  assert.equal(out.length, 5);
  assert.equal(out[0].id, 'gemini-4-carbon');
});

test('collapseAgyModels keeps a lone suffixed row as listed', () => {
  assert.deepEqual(collapseAgyModels([{ id: 'foo-high', name: 'Foo (High)' }]),
    [{ id: 'foo-high', name: 'Foo (High)', efforts: [], variants: ['foo-high'] }]);
});

test('collapseAgyModels folds a listed base id into its variants', () => {
  const out = collapseAgyModels([{ id: 'g-low', name: 'G (Low)' }, { id: 'g', name: 'G' }, { id: 'g-high', name: 'G (High)' }]);
  assert.deepEqual(out, [{ id: 'g', name: 'G', efforts: ['low', 'high'], variants: ['g-low', 'g', 'g-high'] }]);
});

test('agyVariantBase', () => {
  assert.deepEqual(agyVariantBase('gemini-4-neon-xhigh', 'Gemini Neon (Extra High)'),
    { base: 'gemini-4-neon', baseName: 'Gemini Neon', effort: 'xhigh' });
  assert.equal(agyVariantBase('gemini-pro-orchestrator'), null);
});

test('geminiEffortFor keeps the pick within the model\'s own efforts', () => {
  const efforts = ['low', 'medium', 'high'];
  assert.equal(geminiEffortFor('gemini-4-carbon', 'high', { efforts }), 'high');
  assert.equal(geminiEffortFor('gemini-4-carbon', 'max', { efforts }), 'high');
  assert.equal(geminiEffortFor('gemini-4-carbon', 'none', { efforts }), 'low');
  assert.equal(geminiEffortFor('gemini-4-carbon', null, { efforts }), null);
  assert.equal(geminiEffortFor('gemini-4-carbon-low', 'high', { efforts: [] }), null);
  assert.equal(geminiEffortFor('gemini-pro-orchestrator', 'high'), null);
  assert.equal(geminiEffortFor('custom-agy-model', 'xhigh'), 'xhigh');
});

test('runGeminiProcess sends --effort within the catalogue entry\'s efforts and none for no pick', POSIX, async () => {
  const prevAllow = process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  const prevHome = process.env.HOME;
  process.env.HOME = tmp();
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
  await addGlobalModel({ id: 'gemini-4-carbon', label: 'Gemini Carbon (AGY)', engine: 'gemini', efforts: ['low', 'medium', 'high'] });
  const dir = tmp();
  const fake = fakeGemini(dir, 'ok');
  const events = [];
  await runGeminiProcess({ cwd: dir, bin: fake.bin, prompt: 'p', model: 'gemini-4-carbon', effort: 'max', noGit: true, onEvent: (e) => events.push(e) });
  const a = fake.args();
  assert.equal(a[a.indexOf('--effort') + 1], 'high');
  assert.equal(events.filter((e) => e.type === 'stderr' && /does not take effort "max"; running at "high"/.test(e.text)).length, 1);
  const dir2 = tmp();
  const fake2 = fakeGemini(dir2, 'ok');
  await runGeminiProcess({ cwd: dir2, bin: fake2.bin, prompt: 'p', model: 'gemini-4-carbon', effort: undefined, noGit: true });
  assert.equal(fake2.args().includes('--effort'), false);
  } finally {
    if (prevAllow === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
    else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prevAllow;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

test('geminiModelsForImport / importGeminiModels / renderGeminiSheet work on merged base models', POSIX, async () => {
  const stub = async () => parseAgyModels(AGY_1_5_31_STDOUT);
  const prevAllow = process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  const prevHome = process.env.HOME;
  process.env.HOME = tmp();
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    const rows = await geminiModelsForImport({ listModels: stub });
    assert.deepEqual(rows.find((r) => r.id === 'gemini-4-carbon').efforts, ['low', 'medium', 'high']);
    assert.equal(rows.some((r) => r.id === 'gemini-4-carbon-low'), false);
    const added = [];
    const res = await importGeminiModels(['gemini-4-carbon'], { add: async (e) => added.push(e), listModels: stub });
    assert.deepEqual(added, [{ id: 'gemini-4-carbon', label: 'Gemini Carbon (AGY)', engine: 'gemini', efforts: ['low', 'medium', 'high'] }]);
    assert.deepEqual(res.created, ['gemini-4-carbon']);
    // An old variant id is still importable as listed.
    const old = [];
    await importGeminiModels(['gemini-4-carbon-low'], { add: async (e) => old.push(e), listModels: stub });
    assert.deepEqual(old, [{ id: 'gemini-4-carbon-low', label: 'Gemini Carbon (Low) (AGY)', engine: 'gemini' }]);

    await addGlobalModel({ id: 'gemini-4-carbon-low', label: 'Gemini Carbon (Low) (AGY)', engine: 'gemini' });
    const carbon = (await geminiModelsForImport({ listModels: stub })).find((r) => r.id === 'gemini-4-carbon');
    assert.equal(carbon.inCatalog, false);
    assert.deepEqual(carbon.variantsInCatalog, ['gemini-4-carbon-low']);

    const doc = new JSDOM('<!doctype html><body></body>').window.document;
    const sheet = renderGeminiSheet([carbon, { id: 'gemini-pro-orchestrator', name: 'Orchestrator', efforts: [], variantsInCatalog: [] }], { doc });
    assert.deepEqual([...sheet.querySelectorAll('thead th')].map((t) => t.textContent), ['', 'Model', 'Vendor', 'Efforts', 'Status']);
    const cells = (id) => [...sheet.querySelector(`tr[data-id="${id}"]`).querySelectorAll('td')].map((t) => t.textContent);
    assert.equal(cells('gemini-4-carbon')[3], 'low · medium · high');
    assert.equal(cells('gemini-4-carbon')[4], 'In catalogue as 1 variant · Merge on Catalogue');
    assert.equal(cells('gemini-pro-orchestrator')[3], '—');
  } finally {
    if (prevAllow === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
    else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prevAllow;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

test('a -minimal id is not an effort variant: agy --effort has no minimal, so it stays a fixed-tier model of its own', () => {
  assert.equal(agyVariantBase('g-minimal', 'G (Minimal)'), null);
  assert.deepEqual(collapseAgyModels([{ id: 'g-minimal', name: 'G (Minimal)' }, { id: 'g-low', name: 'G (Low)' }, { id: 'g-high', name: 'G (High)' }]), [
    { id: 'g-minimal', name: 'G (Minimal)', efforts: [], variants: ['g-minimal'] },
    { id: 'g', name: 'G', efforts: ['low', 'high'], variants: ['g-low', 'g-high'] },
  ]);
  assert.equal(geminiEffortFor('g-minimal', 'high'), null, 'its tier is in the id: no --effort');
  assert.equal(buildGeminiArgs({ model: 'g-minimal', effort: 'high' }).includes('--effort'), false);
});

test('runGeminiProcess: a folder typed in another spelling is writable, and its path rules hold, as agy finds it and as it was typed', { skip: POSIX.skip || RESPELLED.skip }, async () => {
  const { disk, typed } = respelledTmpDir('worca-agy-typed-');
  for (const { how, path } of typed) {
    const fake = fakeGemini(tmp(), 'ok');
    await runGeminiProcess({ cwd: path, bin: fake.bin, prompt: 'hi', noGit: true, homeDir: tmp(), allowCommands: [], unsandboxedCommands: [], writableDirs: [path], permissionRules: { deny: ['Read(/secret.txt)'] } });
    assert.deepEqual(JSON.parse(fake.record().settings).permissions, {
      allow: [`write_file(${path})`, `write_file(${disk})`],
      deny: [`read_file(${join(path, 'secret.txt')})`, `read_file(${join(disk, 'secret.txt')})`],
    }, how);
  }
});
