#!/usr/bin/env node
// Usage: the app starts this in place of Claude Code, because it comes first on the PATH.
// It plays the stories beside it: no account and no network, but real files, commands and tools.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const argv = process.argv.slice(2);
const after = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const say = (line) => process.stdout.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const json = (text, otherwise) => { try { return JSON.parse(text); } catch { return otherwise; } };

if (argv[0] === 'auth') { say({ loggedIn: true, authMethod: 'sample' }); process.exit(0); }

const setup = json(read(join(HERE, 'setup.json')), {});
const given = after('-p');
const prompt = given && !given.startsWith('--') ? given : readFileSync(0, 'utf8');
const system = after('--append-system-prompt') ?? after('--system-prompt') ?? read(after('--append-system-prompt-file') ?? after('--system-prompt-file') ?? '');
const model = after('--model') ?? 'claude-opus-5-6';
const streamed = argv.includes('--include-partial-messages');
const session = after('--resume') ?? randomUUID();
const sessionFile = join(HERE, 'sessions', `${session}.json`);
const pause = (seconds) => wait(seconds * 1000 * (setup.pace ?? 1));
const base = { parent_tool_use_id: null, session_id: session };
const ids = { message: 0 };
const spent = { out: 0, usd: 0 };
const usage = () => ({ input_tokens: 4, cache_creation_input_tokens: 1240, cache_read_input_tokens: 38200 + spent.out, output_tokens: Math.ceil(spent.out / 4) });
let last = '';

function frame(content) {
  spent.out += JSON.stringify(content).length;
  say({ type: 'assistant', message: { id: `msg_${session.slice(0, 8)}_${ids.message}`, type: 'message', role: 'assistant', model, content: [content], usage: usage() }, ...base });
}
const event = (e) => { if (streamed) say({ type: 'stream_event', event: e, ...base }); };
async function message(block, body) {
  ids.message += 1;
  event({ type: 'message_start', message: { id: `msg_${session.slice(0, 8)}_${ids.message}`, type: 'message', role: 'assistant', model, content: [], usage: usage() } });
  event({ type: 'content_block_start', index: 0, content_block: block });
  await body();
  event({ type: 'content_block_stop', index: 0 });
  event({ type: 'message_delta', delta: { stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: usage() });
  event({ type: 'message_stop' });
}
async function text(said, seconds = 0.05) {
  last = said;
  await message({ type: 'text', text: '' }, async () => {
    for (const part of streamed ? said.match(/[\s\S]{1,24}/g) ?? [] : []) {
      event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } });
      await pause(seconds);
    }
    frame({ type: 'text', text: said });
  });
}
async function tool(name, input, work, seconds = 1.2) {
  const id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  await message({ type: 'tool_use', id, name, input: {} }, async () => {
    event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    frame({ type: 'tool_use', id, name, input, caller: { type: 'direct' } });
  });
  await pause(seconds);
  let content;
  let failed = false;
  try { content = await work(); } catch (e) { content = String(e.message); failed = true; }
  say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] }, ...base });
  return failed ? null : content;
}
const open = (path) => tool('Read', { file_path: path }, () => readFileSync(path, 'utf8').split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n'), 0.8);
const write = (path, content) => tool('Write', { file_path: path, content }, () => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return `File created successfully at: ${path}`;
}, 2);
const command = (line, about) => tool('Bash', { command: line, description: about }, () => {
  try { return execFileSync('sh', ['-c', `${line} 2>&1`], { encoding: 'utf8', timeout: 60_000 }); } catch (e) { throw new Error(`Exit code ${e.status}\n${e.stdout}`); }
});
const start = () => say({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: session, tools: (after('--tools') ?? '').split(','), mcp_servers: after('--mcp-config') ? [{ name: 'worca', status: 'connected' }] : [], model, permissionMode: after('--permission-mode'), claude_code_version: '2.1.333' });
function end(usd = 0.02) {
  const total = Math.round(((json(read(sessionFile), {}).usd ?? 0) + usd) * 1e6) / 1e6;
  mkdirSync(dirname(sessionFile), { recursive: true });
  writeFileSync(sessionFile, JSON.stringify({ usd: total }));
  const u = usage();
  say({ type: 'result', subtype: 'success', is_error: false, num_turns: ids.message, duration_ms: 1000, duration_api_ms: 900, stop_reason: 'end_turn', session_id: session, total_cost_usd: total, usage: u,
    modelUsage: { [model]: { inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheReadInputTokens: u.cache_read_input_tokens, cacheCreationInputTokens: u.cache_creation_input_tokens, costUSD: total, contextWindow: 200000 } },
    permission_denials: [], terminal_reason: 'completed', result: last });
}

function stopWith(message) {
  frame({ type: 'text', text: message });
  say({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, stop_reason: 'stop_sequence', session_id: session, total_cost_usd: 0.03, usage: usage(), permission_denials: [], terminal_reason: 'api_error', result: message });
  process.exitCode = 1;
}

function storyFrom(file) {
  const story = { parts: [] };
  for (const [, name, meta, body] of read(join(HERE, 'stories', file)).matchAll(/^=== (\w+) ?(.*)\n([\s\S]*?)(?=^=== |(?![\s\S]))/gm)) {
    if (name === 'story') Object.assign(story, JSON.parse(meta));
    else story.parts.push({ name, body, ...(meta ? { meta: JSON.parse(meta) } : {}) });
  }
  story.all = (name) => story.parts.filter((p) => p.name === name);
  return story;
}
const plain = (task) => ({
  title: task.split('\n')[0].slice(0, 120), usd: 0.35,
  parts: [
    { name: 'plan', body: `# Plan: ${task.split('\n')[0].slice(0, 120)}\n\n## Goal and scope\nThis is sample work: the task is written down in \`docs/tasks.md\`, and the code stays as it is.\n\n## Clarifications (Q&A)\n- No questions were needed.\n` },
    { name: 'change', body: `diff --git a/docs/tasks.md b/docs/tasks.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/tasks.md\n@@ -0,0 +1,3 @@\n+# Tasks\n+\n+- ${task.split('\n')[0].slice(0, 200)}\n` },
    { name: 'said', body: 'I wrote the task down in `docs/tasks.md`. The code is not changed.' },
    { name: 'review', body: '# Review\n\nVerdict: clean. Only a text was added.\n', meta: { issues: [], summary: 'Only a text was added.' } },
  ],
  all(name) { return this.parts.filter((p) => p.name === name); },
});
function storyOf(task) {
  const stories = readdirSync(join(HERE, 'stories')).map(storyFrom);
  const fits = (hay) => stories.find((s) => s.words.some((w) => hay.toLowerCase().includes(w)));
  return fits(task.split('\n').find((l) => l.trim()) ?? '') ?? fits(task);
}

function editsOf(patch) {
  return patch.split(/^diff --git .*\n/m).slice(1).map((file) => {
    const path = /^\+\+\+ b\/(.*)$/m.exec(file)[1];
    const hunks = file.split(/^@@ .*\n/m).slice(1).map((h) => h.split('\n').slice(0, h.endsWith('\n') ? -1 : undefined).filter((l) => !l.startsWith('\\')));
    // Why: one line around a change is enough to find it, and a story still fits when the lines further away differ.
    const near = (h) => h.slice(Math.max(0, h.findIndex((l) => l[0] !== ' ') - 1), h.findLastIndex((l) => l[0] !== ' ') + 2);
    const side = (h, not) => near(h).filter((l) => l[0] !== not).map((l) => l.slice(1)).join('\n');
    return { path, created: /^--- \/dev\/null$/m.test(file), hunks: hunks.map((h) => ({ from: side(h, '+'), to: side(h, '-') })) };
  });
}
async function make(patch) {
  let missing = 0;
  for (const { path, created, hunks } of editsOf(patch)) {
    const at = join(process.cwd(), path);
    if (created) { await write(at, `${hunks[0].to}\n`); continue; }
    await open(at);
    for (const { from, to } of hunks) {
      const done = await tool('Edit', { file_path: at, old_string: from, new_string: to }, () => {
        const now = readFileSync(at, 'utf8');
        if (!now.includes(from)) throw new Error('<tool_use_error>String to replace not found in file.</tool_use_error>');
        writeFileSync(at, now.replace(from, () => to));
        return `The file ${at} has been updated successfully.`;
      }, 2);
      missing += done === null ? 1 : 0;
    }
  }
  return missing;
}

// Why: while the data is made, the same change is not tested twice, so the app starts sooner.
const tests = () => tool('Bash', { command: 'npm test', description: 'Run the tests' }, () => {
  const file = join(HERE, 'sessions', `${createHash('sha1').update(process.cwd() + execFileSync('git', ['diff', 'HEAD'])).digest('hex')}.txt`);
  const seen = setup.pace === 0 ? json(read(file), null) : null;
  const r = seen ?? (({ status, stdout }) => ({ status, stdout }))(spawnSync('node', ['--test'], { encoding: 'utf8' }));
  if (setup.pace === 0 && !seen) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(r)); }
  if (r.status) throw new Error(`Exit code ${r.status}\n${r.stdout}`);
  return r.stdout;
});

async function step() {
  const mark = (name) => new RegExp(`^${name}: (.*)$`, 'm').exec(prompt)?.[1];
  const role = mark('MOCK_ROLE');
  const round = Number(mark('MOCK_CYCLE') ?? 1);
  const folder = /^Pipeline directory \(shared artifacts\): (.*)$/m.exec(prompt)?.[1] ?? '.';
  const task = read(join(folder, 'task.md')) || (/## Original request\n+([\s\S]*?)\n## /.exec(prompt)?.[1] ?? prompt);
  const story = storyOf(task) ?? plain(task.trim());
  const out = mark('MOCK_OUT');
  const part = (name) => story.all(name)[Math.min(round, story.all(name).length) - 1];
  const [asks] = story.all('question');
  const usd = (share) => Math.round(story.usd * share * 100) / 100;
  if (role === 'clarify') {
    await command('git ls-files', 'See which files there are');
    await open(join(process.cwd(), 'README.md'));
    const questions = asks && !Number(mark('MOCK_PRIOR')) ? [{ id: 'q1', question: asks.meta.question, why: asks.meta.why, options: asks.meta.options, allowFreeText: true }] : [];
    await write(out, `${JSON.stringify({ questions }, null, 2)}\n`);
    await text(questions.length ? 'One thing has to be decided before the plan.' : 'I wrote 0 questions. The task and the code settle everything I would have asked.');
    return end(usd(0.08));
  }
  if (role === 'planner-plan') {
    await command('git log --oneline | head -20; git ls-files', 'See the history and the files');
    for (const { path, created } of editsOf(part('change').body).slice(0, 4)) if (!created) await open(join(process.cwd(), path));
    const answered = /## Clarifications already answered\n+([\s\S]*?)(?=\n+(?:MOCK_|## )|$)/.exec(prompt)?.[1]?.trim();
    await pause(4);
    await write(out, `${part('plan').body.trim()}\n${asks ? `\n## Clarifications (Q&A)\n${answered || '- No questions were needed.'}\n` : ''}`);
    await text(`I wrote the plan: ${story.title}.`);
    return end(usd(0.3));
  }
  if (role === 'implementer') {
    const again = round > 1 && story.all('fix').length > 0;
    await command('git status --short', 'See what is changed so far');
    const decided = read(mark('MOCK_IN') ?? '').split('## Clarifications (Q&A)').pop();
    const swap = asks?.meta.swaps.find((x, i) => x && decided.includes(asks.meta.options[i]));
    const [breaks] = story.all('breaks');
    const broke = join(HERE, 'sessions', `${folder.split('/').pop()}.broke`);
    if (breaks && !existsSync(broke)) {
      mkdirSync(dirname(broke), { recursive: true });
      writeFileSync(broke, '');
      await pause(5);
      return stopWith(breaks.meta.message);
    }
    const missing = await make(again ? part('fix').body : swap ? part('change').body.replace(...swap) : part('change').body);
    await tests();
    await text(missing ? `${missing} places look different from what the plan expects, so they stay as they are. The rest is done.` : again ? story.all('fixed')[0].body.trim() : part('said').body.trim());
    return end(usd(0.42));
  }
  if (['reviewer', 'generic-verifier', 'code-review'].includes(role)) {
    const target = (name, otherwise) => new RegExp(`\\*\\*${name}\\*\\*.*? to: (.*)$`, 'm').exec(prompt)?.[1] ?? otherwise;
    await command('git diff HEAD', 'Read the change');
    await tests();
    await pause(3);
    const r = part('review');
    await write(target('review', out), r.body);
    await write(target('verdict', mark('MOCK_JSON')), JSON.stringify(r.meta));
    await text(r.meta.summary);
    return end(usd(0.2));
  }
  return borrowed({ prompt, systemPrompt: system });
}

async function borrowed({ prompt: words, systemPrompt }) {
  const { runMock } = await import(pathToFileURL(join(setup.app, 'src/core/engines/mock.mjs')).href);
  process.env.WORCA_MOCK_DESIGN_MS ??= String(Math.round(40 * (setup.pace ?? 1)));
  const tidy = (line) => (setup.tidy ?? []).reduce((t, [from, to]) => t.replace(new RegExp(from, 'g'), () => JSON.stringify(to).slice(1, -1)), line);
  const raw = [];
  try {
    await runMock({ cwd: process.cwd(), prompt: words, systemPrompt, permissionMode: after('--permission-mode'), onEvent: (e) => {
      const m = e?.raw;
      if (!m?.type || m.mock) return;
      raw.push(m);
      say(tidy(JSON.stringify({ ...m, session_id: session, ...(m.type === 'system' ? { model } : {}) })));
    } });
  } catch (e) {
    console.error(e.message.replace(/^claude exited with code 1: /, ''));
    process.exitCode = 1;
  }
  if (!raw.some((m) => m.type === 'result')) end();
}

async function useWorca(calls) {
  const { mcpServers } = json(read(after('--mcp-config')), { mcpServers: {} });
  const server = mcpServers.worca;
  const child = spawn(server.command, server.args ?? [], { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (l) => { const m = json(l, {}); waiting.get(m.id)?.(m); });
  let n = 0;
  const send = (method, params) => new Promise((r) => { n += 1; waiting.set(n, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); });
  await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sample', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  await calls((name, input) => tool(`mcp__worca__${name}`, input, async () => {
    const { result, error } = await send('tools/call', { name, arguments: input });
    if (error || result.isError) throw new Error(error?.message ?? result.content[0].text);
    return result.content;
  }));
  child.kill();
}

const BORROWED = /\bschedul|\bpolicy\b|\bmetrics\b|\bworkflow\b|\bllama\b|\bMOCK_|^\[worca event\] (?!run )/i;
const goalOf = (story) => /## Goal and scope\n([\s\S]*?)(?:\nOut of scope|\n\n)/.exec(story.all('plan')[0].body)?.[1] ?? 'Keep it small, and say what you changed.';
async function chat() {
  const projectKey = /^project: .*\(key ([^)\s]+)\)/m.exec(prompt)?.[1];
  const words = prompt.replace(/^\s*\[worca [\w -]+\][\s\S]*?\[\/worca [\w -]+\]\s*/gm, '').trim();
  if (BORROWED.test(words) || prompt.includes('[design chat]')) {
    return borrowed({ prompt, systemPrompt: `MOCK_ROLE: ask\nMOCK_ASK_CARD: ${JSON.stringify({ projectKey, brief: words, title: words.slice(0, 60) })}\n` });
  }
  start();
  if (/^\[worca event\] run /.test(words)) {
    await text(/ asks the person: /.test(words) ? 'The run has one question. It waits until you pick an answer on the card above.' : / ended: /.test(words) ? 'The run has ended. The card above opens its page, with the change, the review and the cost.' : 'The run has news. The card above shows where it stands.');
    return end(0.01);
  }
  const known = (setup.answers ?? []).find((a) => words === a.match || (a.looks && /^where\b.*\bvoucher/i.test(words)));
  const story = storyOf(words);
  if (/\b(start|make|propose|begin)\b.*\brun\b/i.test(words) && projectKey) {
    let card;
    let workflow = { id: 'wf_lean_build', name: 'Lean' };
    await useWorca(async (call) => {
      if (story?.workflow) workflow = [json((await call('list_workflows', {}))?.[0]?.text, {})].flatMap((l) => l.workflows ?? l).find((w) => w.name === story.workflow) ?? workflow;
      card = await call('propose_run', {
        projectKey, workflowId: workflow.id, title: story?.title ?? words.slice(0, 60),
        brief: story?.all('brief')[0]?.body.trim() ?? (story ? `${story.title}.\n\n${goalOf(story)}` : words),
        size: { parts: 1, areas: 2, unknowns: 'none', risk: 'low' },
      });
    });
    const chose = `I chose the workflow **${workflow.name}**${workflow.name === 'Lean' ? ': it asks when something is open, plans, builds and reviews.' : ': it plans, builds and runs the tests.'}`;
    const starts = json(card?.[0]?.text, {}).start !== 'card';
    await text(!card ? 'The run could not be prepared. The step above says why.' : starts ? `The run starts now. ${chose} The card above follows it.`
      : known?.answer ?? `The run is not started yet. The card above says what it does: read the brief, change it if you like, and press Start.\n\n${chose}`);
    return end(0.05);
  }
  if (known && !(known.looks && projectKey)) { await text(known.answer); return end(known.usd); }
  if (projectKey) {
    let where;
    await useWorca(async (call) => { where = json((await call('open_worktree', { projectKey, ref: 'HEAD' }))?.[0]?.text, {}).path; });
    const file = where && ['src/cart.mjs', 'src/notes.mjs'].map((f) => join(where, f)).find((f) => existsSync(f));
    if (file) await open(file);
    if (known) { await text(known.answer); return end(known.usd); }
    await text(`${file ? `I looked at \`${relative(where, file)}\`. ` : ''}${story ? `This is about "${story.title}". ${goalOf(story)}\n\nSay "start a run" when it should be built.` : 'This is a sample answer: it does not know more about your question. Ask about the voucher, the stock or the new prices, or say "start a run" for one of them.'}`);
    return end(0.03);
  }
  await text('This is a sample answer: it does not know more about your question. Choose the project sample-shop below the text field, and I look into its code.');
  return end(0.01);
}

const FEATURE = /<feature[^>]*>([^<]*)<\/feature>/;
const TASK = /^Write the title for this task:\s*<task>([\s\S]*?)<\/task>/;
async function named(task) {
  start();
  await text(JSON.stringify({ title: storyOf(task)?.title ?? task.trim().split(/[.\n?!]/)[0].split(' ').slice(0, 5).join(' ') }));
  end(0.01);
}

async function short() {
  start();
  if (/^The user wrote:/.test(prompt)) {
    const story = storyOf(prompt.split('\nThe assistant replied:')[0]);
    await text(story && !/The run starts now|has ended/.test(prompt) ? `Start a run for ${story.words[0]}` : 'NONE');
    return end(0.01);
  }
  const title = FEATURE.exec(prompt)?.[1];
  const round = Number(/^This is round (\d+) of/m.exec(prompt)?.[1] ?? 0);
  if (title && /<thread>/.test(prompt)) {
    const first = round === 1;
    last = JSON.stringify({
      spec: { goal: { text: `${title}: a customer can do it alone, without writing to the shop.`, measure: 'One order in ten uses it after three months' }, actors: ['Customer', 'Friend who gets it'], flow: ['The customer chooses an amount and pays', 'The friend gets a code by mail', 'The friend types the code into the cart'], openQuestions: first ? ['How long is it valid?'] : [] },
      criteria: [{ id: null, text: 'A code works once, and the second time the page says that it is used up' }, ...(first ? [] : [{ id: null, text: 'The amount comes off the items, never off the delivery' }])],
      assumptions: first ? [] : [{ id: null, text: 'Money that is left on a voucher stays on it' }],
      questions: first ? [
        { id: 'amount', question: 'Which amounts can a customer choose?', options: ['10, 25 and 50 €', 'Any amount from 5 €'], recommended: '10, 25 and 50 €', why: 'Three amounts need no check, and they fit on a phone.' },
        { id: 'valid', question: 'How long is a voucher valid?', options: ['Three years', 'One year', 'Without an end'], recommended: 'Three years', why: 'The shop has to keep the money ready for as long.' },
      ] : [],
      done: !first, note: first ? 'Two questions to start.' : 'Nothing is open any more.',
    });
  } else if (title) last = JSON.stringify({ summary: 'src/cart.mjs adds up a cart in one place, and src/orders.mjs keeps each order with its sum. Nothing knows vouchers yet.', files: ['src/cart.mjs', 'src/orders.mjs', 'public/app.js'], area: 'Cart' });
  else if (/json/i.test(system + prompt)) last = '{}';
  else last = 'This is sample text.';
  await text(last, 0.01);
  end(0.01);
}

if (TASK.test(prompt)) await named(TASK.exec(prompt)[1]);
else if (/^MOCK_ROLE: /m.test(prompt)) { start(); await step(); }
else if (/^(Plan|Round|Integration|Question) file: /m.test(prompt)) await borrowed({ prompt, systemPrompt: `MOCK_ROLE: ${/^Integration file: /m.test(prompt) ? 'design-integrate' : /^(Plan|Round) file: /m.test(prompt) ? 'design-lead' : 'design-builder'}\n${system}` });
else if (after('--permission-mode') === 'dontAsk') await chat();
else await short();
