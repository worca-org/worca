import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { geminiReplyLines } from './helpers/fake-gemini-family.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getEngine, listEngines } from '../src/core/engines/index.mjs';
import { CODEX_PRICES } from '../src/core/list-prices.mjs';
import { helperCall } from '../src/core/helper-call/index.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';

useTempHome(after, 'worca-engine-cost-');
const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const recorded = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const priced = (text, usd) => text.replace(/"cost":\s*0(?![.\d])/g, () => `"cost":${usd}`);
const copilotSession = (inputTokens, outputTokens) => JSON.stringify({ modelMetrics: { 'gpt-5.4': { usage: { inputTokens, outputTokens } } } });

function cliThatPrints(dir, { out, subSession = '', sessionUsage = '' }) {
  const file = (name, text) => { writeFileSync(join(dir, name), text); return JSON.stringify(join(dir, name)); };
  const bin = join(dir, 'cli');
  writeFileSync(bin, `#!/bin/sh
case "$1" in --version) echo 1.18.23; exit 0;; export) cat ${file('sub-session', subSession)}; exit 0;; esac
prev=; for a in "$@"; do if [ "$prev" = --usage-output-file ]; then cp ${file('session-usage', sessionUsage)} "$a"; fi; prev="$a"; done
cat > /dev/null
cat ${file('out', out)}
`);
  chmodSync(bin, 0o755);
  return bin;
}

const claudeTurn = recorded('ask/plain-text.jsonl');
const [codexIn, codexOut, codexCached = codexIn / 10] = CODEX_PRICES['gpt-5.5'];
const codexUsd = (fresh, cached, output) => (fresh * codexIn + cached * codexCached + output * codexOut) / 1e6;

const TURNS = {
  claude: { model: 'claude-sonnet-5-5', turns: [
    { out: claudeTurn.replace(/"total_cost_usd":[\d.]+/g, '"total_cost_usd":0.25'), usd: 0.25, step: 0.25 },
    { out: claudeTurn.replace(/"total_cost_usd":[\d.]+/g, '"total_cost_usd":0.4'), usd: 0.4, step: 0.4 }] },
  codex: { model: 'gpt-5.5', turns: [
    { out: recorded('codex/exec-command.jsonl'), usd: codexUsd(6557, 28544, 139), step: codexUsd(6557, 28544, 139), tokens: [6557, 139, 28544] },
    { out: recorded('codex/exec-resume.jsonl'), usd: codexUsd(4300, 17408, 5), step: codexUsd(6557, 28544, 139) + codexUsd(4300, 17408, 5), tokens: [4300, 5, 17408] }] },
  opencode: { model: 'anthropic/x', turns: [
    { out: priced(recorded('opencode/task-subagent.jsonl'), 0.01), subSession: priced(recorded('opencode/export-subsession.json'), 0.001), usd: 0.022, step: 0.022, tokens: [12395, 1068, 15570] }] },
  goose: { model: 'google/gemini-2.5-flash', turns: [
    { out: recorded('goose/shell-streamed-text.jsonl').replace(/,"cost_usd":[\d.]+/, ''), tokens: [2516, 92, 0] },
    { out: recorded('goose/shell-streamed-text.jsonl'), usd: 0.0009848, step: 0.0009848, tokens: [2516, 92, 0] }] },
  copilot: { model: 'gpt-5.4', turns: [
    { out: recorded('copilot/tools.jsonl'), sessionUsage: copilotSession(1000, 50), tokens: [1000, 50, 0] },
    { out: recorded('copilot/tools.jsonl'), sessionUsage: copilotSession(2500, 80), tokens: [1500, 30, 0] }] },
  cursor: { turns: [{ out: recorded('cursor/mcp-and-failed-read.jsonl'), tokens: [1200, 40, 0] }] },
  gemini: { turns: [{ out: geminiReplyLines('done').map((l) => JSON.stringify(l)).join('\n'), tokens: [10, 2, 4] }] },
  qwen: { turns: [{ out: recorded('qwen/resume.jsonl'), tokens: [83997, 163, 36807] }] },
};

test('a finished turn of each engine books what its own output reports; a helper call without a price is booked at the list price of its tokens', POSIX, async () => {
  assert.deepEqual(Object.keys(TURNS).sort(), listEngines().map((e) => e.name).filter((n) => n !== 'mock').sort());
  await checkRows(Object.entries(TURNS).map(([engine, { model, turns }]) => ({ name: engine, run: async () => {
    const run = createOrchestrator({ projectDir: tmpDir('worca-engine-cost-'), claude: { engine } });
    run._phase('plan', 0, 'start');
    let resumeSessionId;
    for (const { usd, step, tokens, ...prints } of turns) {
      const cwd = tmpDir('worca-engine-cost-');
      const events = [];
      await getEngine(engine).run({ bin: cliThatPrints(cwd, prints), cwd, prompt: 'x', model, resumeSessionId, onEvent: (e) => {
        events.push(e);
        run._onAgentEvent('planner', e, { engine, model, stepKey: 'plan' });
      } });
      resumeSessionId = events.find((e) => e.type === 'session')?.sessionId;
      const { usage: u = {}, costUsd } = events.find((e) => e.type === 'result');
      if (tokens) assert.deepEqual([u.input_tokens, u.output_tokens, u.cache_read_input_tokens ?? 0], tokens);
      const booked = run.getState().steps.find((s) => s.key === 'plan').costUsd;
      if (usd === undefined) assert.deepEqual([costUsd, booked], [undefined, undefined]);
      else {
        assert.ok(Math.abs(costUsd - usd) < 1e-12, `${costUsd} reported, ${usd} expected`);
        assert.ok(Math.abs(booked - step) <= 1e-4, `${booked} booked, ${step} expected`);
      }
    }
  } })));
  const usage = (input_tokens, output_tokens) => ({ type: 'result', usage: { input_tokens, output_tokens } });
  const helper = await helperCall({ engine: 'codex', model: 'gpt-5.5', profile: 'none', cwd: tmpDir('worca-engine-cost-'), systemPrompt: 'x', prompt: 'x', timeoutMs: 10_000 }, {
    engines: ['codex'], gate: async () => null, brokerRefusal: () => null,
    run: async ({ onEvent }) => { onEvent(usage(1000, 100)); onEvent(usage(2000, 0)); return { text: 'done' }; },
  });
  assert.deepEqual([Math.round(helper.costUsd * 1e9), helper.costKind, helper.inputTokens, helper.outputTokens], [Math.round(codexUsd(3000, 0, 100) * 1e9), 'estimated', 3000, 100]);
});
