import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createAskCommands, terminalEventPrompt, plainOutput } from '../src/core/ask/commands.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { createThread } from '../src/core/ask/store.mjs';
import { createServerContext, provide } from '../ui/server/context.mjs';
import { createToolPanel } from '../ui/server/tool-panel.mjs';

useTempHome(after);

function fakeTerminals() {
  const t = new EventEmitter();
  let n = 0; const sessions = new Map(); const blocks = new Map();
  Object.assign(t, {
    opened: [], typed: [], stopped: [], closed: [], kind: 'bash',
    shell: () => ({ file: `/bin/${t.kind}`, kind: t.kind }),
    async open(o) { const id = `t-${String(++n).padStart(10, '0')}`; sessions.set(id, { id, status: 'running', shellKind: t.kind, ...o, seq: 0, live: null }); t.opened.push(o); return { id, ...o }; },
    get: (id) => sessions.get(id) || null,
    free: (id) => !!sessions.get(id) && sessions.get(id).status === 'running' && !sessions.get(id).retired && !sessions.get(id).live,
    isRetired: (id) => sessions.get(id)?.status === 'running' && !!sessions.get(id).retired,
    cwdOf: (id) => sessions.get(id)?.cwdNow ?? sessions.get(id)?.cwd ?? null,
    async runCommand(id, command, opts) {
      const s = sessions.get(id);
      if (opts.cwd && (s.cwdNow ?? s.cwd) !== opts.cwd) throw Object.assign(new Error('moved'), { code: 'MOVED' });
      s.seq += 1; s.live = { seq: s.seq, command, out: '', source: 'ask', runBy: opts.by };
      t.typed.push({ id, command, ...opts });
      const rec = { sessionId: id, seq: s.seq, command, status: 'running', source: 'ask', runBy: opts.by };
      blocks.set(`${id}:${s.seq}`, rec); t.emit('block', rec);
      return { seq: s.seq };
    },
    liveBlock: (id) => { const s = sessions.get(id); return s && s.live ? { sessionId: id, ...s.live, bytes: s.live.out.length, truncated: false } : null; },
    interrupt(id, by) { t.stopped.push({ id, by }); return { blockSeq: sessions.get(id)?.live?.seq ?? null }; },
    async close(id, by, reason) { t.closed.push({ id, by, reason }); sessions.get(id).status = 'closed'; return true; },
    person(id, command) {
      const s = sessions.get(id); s.seq += 1; s.live = { seq: s.seq, command, out: '', source: 'person', runBy: 'local' };
      const rec = { sessionId: id, seq: s.seq, command, status: 'running', source: 'person', runBy: 'local' };
      blocks.set(`${id}:${s.seq}`, rec); t.emit('block', rec);
    },
    input(id) { t.emit('input', { sessionId: id, by: 'local' }); },
    finish(id, exitCode, out = '') {
      const s = sessions.get(id); const rec = { ...blocks.get(`${id}:${s.live.seq}`), status: 'done', exitCode };
      blocks.set(`${id}:${s.live.seq}`, { ...rec, output: out }); s.live = null; t.emit('block', rec);
    },
    blocks,
  });
  return t;
}
const fakeStore = (t) => ({ getBlock: (sid, seq) => t.blocks.get(`${sid}:${seq}`) || null, listRecentBlocks: () => [...t.blocks.values()] });
const TARGET = { cwd: '/w/p', scope: 'project', label: 'p · main', projectKey: 'p', branch: 'main', runId: null, warning: null };
const tmp = tmpDir('worca-ask-cmd-out-');

function make(over = {}) {
  const terminals = fakeTerminals();
  const finished = []; const updates = []; const opened = [];
  const svc = createAskCommands({ terminals, store: fakeStore(terminals), resolveTarget: async () => TARGET,
    onFinish: (tid, b) => finished.push({ tid, b }), onUpdate: (tid, v) => updates.push({ tid, v }),
    onOpen: (tid, target) => opened.push({ tid, target }), threadTitle: () => 'Fix tests', hostPid: 1, serverPort: () => 4317,
    home: '/h/.worca-cc', setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {}, outDirFor: (t) => join(tmp, t, 'out'), ...over });
  return { svc, terminals, finished, updates, opened };
}

test('run: opens an Ask session in the target, types the line, returns the block id', async () => {
  const { svc, terminals, opened } = make();
  const r = await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.equal(r.blockId, `${r.sessionId}:1`);
  assert.equal(terminals.opened[0].by, 'ask:ask_0000aaaa');
  assert.equal(terminals.opened[0].agent, true);
  assert.match(terminals.opened[0].label, /^Ask · Fix tests · p · main$/);
  assert.equal(terminals.typed[0].source, 'ask');
  assert.equal(opened.length, 1);
  await svc.run('ask_0000aaaa', { command: 'ls' }).catch(() => {});
  assert.equal(opened.length, 2);
});

test('run: refuses a blocked command before opening anything', async () => {
  const { svc, terminals } = make();
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'git push --force' }), /blocked/);
  assert.equal(terminals.opened.length, 0);
});

test('run: at most 3 at once per chat; a finished one frees a slot and its idle session is reused', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'sleep 1' });
  await svc.run('ask_0000aaaa', { command: 'sleep 2' });
  await svc.run('ask_0000aaaa', { command: 'sleep 3' });
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'ls' }), /3 commands/);
  terminals.finish(a.sessionId, 0);
  const d = await svc.run('ask_0000aaaa', { command: 'ls' });
  assert.equal(d.sessionId, a.sessionId);
  assert.equal(terminals.opened.length, 3);
});

test('#948 s2: running(threadId) counts the chat\'s running commands, 0 after they end and for another chat', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'sleep 1' });
  assert.equal(svc.running('ask_0000aaaa'), 1);
  assert.equal(svc.running('ask_0000bbbb'), 0);
  terminals.finish(a.sessionId, 0);
  assert.equal(svc.running('ask_0000aaaa'), 0);
});

test('a shell cd-ed within the project is kept: the check and runCommand use its real folder', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cd packages/x' });
  terminals.get(a.sessionId).cwdNow = '/w/p/packages/x';
  terminals.finish(a.sessionId, 0);
  const b = await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.equal(b.sessionId, a.sessionId);
  assert.equal(b.cwd, '/w/p/packages/x');
  assert.equal(terminals.typed.at(-1).cwd, '/w/p/packages/x');
  terminals.finish(b.sessionId, 0);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'rm -rf /w/p/build' }), /outside the session folder/);
  assert.equal(terminals.opened.length, 1);
});

test('a shell cd-ed outside the project is left alone: a fresh one opens in the project folder', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cd /tmp' });
  terminals.get(a.sessionId).cwdNow = '/tmp';
  terminals.finish(a.sessionId, 0);
  for (const cwd of ['/w/pother', '/w']) {
    terminals.get(a.sessionId).cwdNow = cwd;
    const b = await svc.run('ask_0000aaaa', { command: 'ls' });
    assert.notEqual(b.sessionId, a.sessionId);
    assert.equal(b.cwd, '/w/p');
    terminals.finish(b.sessionId, 0);
    terminals.get(b.sessionId).cwdNow = '/elsewhere';
  }
  assert.ok(!terminals.closed.some((x) => x.id === a.sessionId));
});

test('a shell that left the project through a link inside it gets no command of the chat', { skip: process.platform === 'win32' }, async () => {
  const [cwd, elsewhere] = [tmpDir('worca-ask-cmd-in-'), tmpDir('worca-ask-cmd-away-')];
  mkdirSync(join(cwd, 'sub'));
  symlinkSync(elsewhere, join(cwd, 'link'));
  const { svc, terminals } = make({ resolveTarget: async () => ({ ...TARGET, cwd }) });
  const a = await svc.run('ask_0000aaaa', { command: 'cd sub' });
  terminals.finish(a.sessionId, 0);
  const sessionAfter = async (now) => {
    terminals.get(a.sessionId).cwdNow = now;
    const b = await svc.run('ask_0000aaaa', { command: 'ls' });
    terminals.finish(b.sessionId, 0);
    return b.sessionId;
  };
  assert.equal(await sessionAfter(join(cwd, 'sub')), a.sessionId);
  assert.notEqual(await sessionAfter(join(cwd, 'link')), a.sessionId);
});

test('a move the pick could not see yet (MOVED): the pick runs again with the new folder; the shell stays open', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cd sub' });
  terminals.finish(a.sessionId, 0);
  terminals.get(a.sessionId).cwdNow = '/w/p/sub';
  const realCwdOf = terminals.cwdOf;
  let stale = true;
  terminals.cwdOf = (id) => (id === a.sessionId && stale ? (stale = false, '/w/p') : realCwdOf(id));
  const b = await svc.run('ask_0000aaaa', { command: 'ls' });
  assert.equal(b.sessionId, a.sessionId);
  assert.equal(b.cwd, '/w/p/sub');
  assert.equal(terminals.typed.at(-1).cwd, '/w/p/sub');
  assert.deepEqual(terminals.closed, []);
});

test('the user mid-command in Ask\'s tab: Ask runs in another slot, never fails BUSY', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  terminals.finish(a.sessionId, 0);
  terminals.person(a.sessionId, 'npm run dev');
  const b = await svc.run('ask_0000aaaa', { command: 'git status' });
  assert.notEqual(b.sessionId, a.sessionId);
  assert.equal(terminals.opened.length, 2);
  terminals.finish(b.sessionId, 0);
  const realRun = terminals.runCommand.bind(terminals);
  let raced = false;
  terminals.runCommand = async (id, command, opts) => {
    if (!raced) { raced = true; terminals.person(id, 'vim'); throw Object.assign(new Error('busy'), { code: 'BUSY' }); }
    return realRun(id, command, opts);
  };
  const c = await svc.run('ask_0000aaaa', { command: 'git log' });
  assert.ok(![a.sessionId, b.sessionId].includes(c.sessionId));
});

test('all slots taken by the user (busy, or moved out of the project): a clear refusal, nothing closed', async () => {
  const { svc, terminals } = make();
  const ids = [];
  for (let i = 0; i < 3; i += 1) { const r = await svc.run('ask_0000aaaa', { command: 'ls' }); ids.push(r.sessionId); }
  for (const id of ids) terminals.finish(id, 0);
  terminals.person(ids[0], 'npm run dev');
  terminals.input(ids[1]); terminals.get(ids[1]).cwdNow = '/tmp';
  terminals.input(ids[2]); terminals.get(ids[2]).cwdNow = '/etc';
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'git status' }), (e) => e.code === 'NO_SLOT' && /in use/.test(e.message));
  assert.deepEqual(terminals.closed, []);
  assert.equal(terminals.opened.length, 3);
});

test('a slot the user never touched is recycled for another folder', async () => {
  const { svc, terminals } = make();
  const ids = [];
  for (let i = 0; i < 3; i += 1) { const r = await svc.run('ask_0000aaaa', { command: 'ls' }); ids.push(r.sessionId); }
  for (const id of ids) terminals.finish(id, 0);
  for (const id of ids) terminals.get(id).cwdNow = '/w/q';
  terminals.input(ids[0]); terminals.input(ids[2]);
  const r = await svc.run('ask_0000aaaa', { command: 'ls' });
  assert.deepEqual(terminals.closed.map((c) => c.id), [ids[1]]);
  assert.equal(r.cwd, '/w/p');
});

test('person input and commands in an Ask session reset its idle close', async () => {
  const timers = [];
  const { svc, terminals } = make({ setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.live = false; } });
  const idle = () => timers.filter((t) => t.ms === 10 * 60_000 && t.live);
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  terminals.finish(a.sessionId, 0);
  const first = idle()[0];
  terminals.input(a.sessionId);
  assert.equal(first.live, false);
  assert.equal(idle().length, 1);
  terminals.person(a.sessionId, 'make');
  terminals.finish(a.sessionId, 0);
  assert.equal(idle().length, 1);
  assert.notEqual(idle()[0], first);
  terminals.input('t-someone-else');
  assert.equal(idle().length, 1);
});

test('takePersonCommands: the user\'s commands in this chat\'s sessions since the last take, redacted, then cleared', async () => {
  const { svc, terminals, finished } = make();
  const secret = 'gho_abcdefghijklmnopqrstuvwxyz0123456789';
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  terminals.finish(a.sessionId, 0);
  terminals.person(a.sessionId, `export GH_TOKEN=${secret}`);
  terminals.finish(a.sessionId, 0);
  terminals.person(a.sessionId, 'npm test');
  terminals.finish(a.sessionId, 1);
  terminals.person(a.sessionId, 'npm run dev');
  terminals.emit('block', { sessionId: 't-0000000099', seq: 1, status: 'running', source: 'person', command: 'whoami' });
  assert.equal(finished.length, 1);
  const got = svc.takePersonCommands('ask_0000aaaa');
  assert.deepEqual(got.map((b) => [b.blockId, b.status, b.exitCode]),
    [[`${a.sessionId}:2`, 'done', 0], [`${a.sessionId}:3`, 'done', 1], [`${a.sessionId}:4`, 'running', null]]);
  assert.ok(!JSON.stringify(got).includes(secret));
  assert.equal(got[1].command, 'npm test');
  assert.deepEqual(svc.takePersonCommands('ask_0000aaaa'), []);
  assert.deepEqual(svc.takePersonCommands('ask_0000bbbb'), []);
});

test('finish: onFinish fires once per Ask block; seen() records an end a tool returned', async () => {
  const { svc, terminals, finished, updates } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'make' });
  terminals.finish(a.sessionId, 2, 'boom');
  assert.equal(finished.length, 1);
  assert.equal(finished[0].tid, 'ask_0000aaaa');
  assert.equal(svc.seen(a.blockId), false);
  assert.equal(updates.at(-1).v.tail, 'boom');
  const b = await svc.run('ask_0000aaaa', { command: 'make' });
  const w = svc.wait('ask_0000aaaa', { blockId: b.blockId, timeoutSec: 5, pollMs: 5 });
  terminals.finish(b.sessionId, 0);
  assert.equal((await w).status, 'done');
  assert.equal(finished.length, 2);
  assert.equal(svc.seen(b.blockId), true);
});

test('a person-run block never fires onFinish', async () => {
  const { terminals, finished } = make();
  terminals.emit('block', { sessionId: 't-x', seq: 1, status: 'done', exitCode: 1, source: 'person', runBy: 'local' });
  assert.equal(finished.length, 0);
});

test('the 30-minute cap stops the command as ask:cap', async () => {
  const timers = [];
  const { svc, terminals } = make({ setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  const a = await svc.run('ask_0000aaaa', { command: 'npm run dev' });
  const cap = timers.find((t) => t.ms === 30 * 60_000);
  cap.fn();
  assert.deepEqual(terminals.stopped, [{ id: a.sessionId, by: 'ask:cap' }]);
});

test('the cap of a command whose end was missed does not stop the later command in that shell', async () => {
  const timers = [];
  const { svc, terminals } = make({ setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  const a = await svc.run('ask_0000aaaa', { command: 'npm run dev' });
  terminals.get(a.sessionId).live = null;
  const b = await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.equal(b.sessionId, a.sessionId);
  const [first, second] = timers.filter((t) => t.ms === 30 * 60_000);
  first.fn();
  assert.deepEqual(terminals.stopped, []);
  second.fn();
  assert.equal(terminals.stopped.length, 1);
});

test('an onFinish that throws does not reach the terminal that reports the end', async () => {
  const { svc, terminals } = make({ onFinish: () => { throw new Error('the chat is gone'); } });
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  assert.doesNotThrow(() => terminals.finish(a.sessionId, 0));
});

test('a command whose start and end arrive in one chunk frees its slot and its cap timer', async () => {
  const timers = []; const cleared = [];
  const { svc, terminals, finished } = make({ setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (t) => cleared.push(t) });
  const realRun = terminals.runCommand.bind(terminals);
  terminals.runCommand = async (id, command, opts) => {
    const r = await realRun(id, command, opts);
    terminals.finish(id, 0);
    return r;
  };
  for (let i = 0; i < 4; i += 1) await svc.run('ask_0000aaaa', { command: 'true' });
  assert.equal(finished.length, 4);
  const caps = timers.filter((t) => t.ms === 30 * 60_000);
  assert.equal(caps.length, 4);
  assert.ok(caps.every((t) => cleared.includes(t)));
  caps[0].fn();
  assert.deepEqual(terminals.stopped, []);
});

test('wait: an output match returns early with the tail; a timeout returns running', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'npm run dev' });
  const s = terminals.get(a.sessionId);
  const w = svc.wait('ask_0000aaaa', { blockId: a.blockId, match: 'Listening on', timeoutSec: 5, pollMs: 5 });
  s.live.out = 'compiling\nListening on :3000\n';
  const r = await w;
  assert.equal(r.matched, true); assert.equal(r.status, 'running'); assert.match(r.tail, /Listening on/);
  const r2 = await svc.wait('ask_0000aaaa', { blockId: a.blockId, match: 'never', timeoutSec: 0.05, pollMs: 5 });
  assert.equal(r2.timedOut, true);
});

test('read: pages the stripped output by characters', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cat big' });
  terminals.get(a.sessionId).live.out = '\x1b[31mred\x1b[0m' + 'x'.repeat(100);
  const p1 = await svc.read('ask_0000aaaa', { blockId: a.blockId, offset: 0, maxChars: 10 });
  assert.equal(p1.text, 'redxxxxxxx'); assert.equal(p1.nextOffset, 10); assert.equal(p1.totalChars, 103);
});

test('a secret that a page border, the tail or the output cap runs through is redacted whole', async () => {
  const TOKEN = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2';
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cat log' });
  const live = terminals.get(a.sessionId).live;
  live.out = `${'x'.repeat(7989)} ${TOKEN} end`;
  const p1 = await svc.read('ask_0000aaaa', { blockId: a.blockId });
  const p2 = await svc.read('ask_0000aaaa', { blockId: a.blockId, offset: p1.nextOffset });
  assert.equal(p1.text + p2.text, `${'x'.repeat(7989)} ghp_<redacted> end`);
  assert.equal(p2.totalChars, (p1.text + p2.text).length, 'both pages count the same text');
  live.out = `${TOKEN} ${'y'.repeat(1990)}`;
  assert.doesNotMatch((await svc.wait('ask_0000aaaa', { blockId: a.blockId, timeoutSec: 0, pollMs: 1 })).tail, /9j0|K1l2/);
  assert.equal((await svc.wait('ask_0000aaaa', { blockId: a.blockId, match: TOKEN, timeoutSec: 1, pollMs: 1 })).matched, true, 'match reads what was printed');
  live.out = `${TOKEN} ${'y'.repeat(ASK_LIMITS.commandCardTailChars - 10)}`;
  assert.doesNotMatch(svc.view(a.blockId).tail, /9j0|K1l2/, 'the card');
  terminals.finish(a.sessionId, 0, `${TOKEN.slice(12)}\nnext line`);
  terminals.blocks.get(a.blockId).truncated = true;
  assert.equal((await svc.read('ask_0000aaaa', { blockId: a.blockId })).text, 'next line');
  assert.equal(svc.view(a.blockId).tail, 'next line');
});

test('a capped block whose first line is the output itself loses only the word the cap ran through', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'cat bundle.json' });
  const json = Array.from({ length: 4000 }, (_, i) => `"key${i}":${i}`).join(',');
  terminals.finish(a.sessionId, 0, `9j0K1l2",${json}}\nDone in 3s\n`);
  terminals.blocks.get(a.blockId).truncated = true;
  const p1 = await svc.read('ask_0000aaaa', { blockId: a.blockId });
  assert.equal(p1.text.slice(0, 20), `",${json}`.slice(0, 20), 'the first page is the output, less the cut word');
  assert.equal(p1.totalChars, `",${json}}\nDone in 3s\n`.length);
  const b = await svc.run('ask_0000aaaa', { command: 'cat one-run' });
  terminals.finish(b.sessionId, 0, `${'z'.repeat(50_000)}\nDone in 3s\n`);
  terminals.blocks.get(b.blockId).truncated = true;
  assert.ok((await svc.read('ask_0000aaaa', { blockId: b.blockId })).totalChars > 40_000);
});

test('command lines are redacted in read, list and the card view', async () => {
  const { svc, terminals, updates } = make();
  const secret = 'gho_abcdefghijklmnopqrstuvwxyz0123456789';
  const a = await svc.run('ask_0000aaaa', { command: `curl -H "Authorization: Bearer ${secret}" https://api.github.com` });
  terminals.get(a.sessionId).live.out = `got ${secret}\n`;
  const r = await svc.read('ask_0000aaaa', { blockId: a.blockId });
  assert.ok(!r.command.includes(secret), r.command);
  assert.ok(!svc.list('ask_0000aaaa').blocks[0].command.includes(secret));
  assert.ok(!svc.view(a.blockId).command.includes(secret));
  assert.ok(!svc.view(a.blockId).tail.includes(secret));
  for (const u of updates) assert.ok(!JSON.stringify(u.v).includes(secret));
});

test('closeThread closes every Ask session of the chat', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  await svc.closeThread('ask_0000aaaa');
  assert.deepEqual(terminals.closed.map((c) => c.id), [a.sessionId]);
});

test('terminalEventPrompt: the issue line, a stop, an unknown code, a cleaned command', () => {
  assert.equal(terminalEventPrompt({ sessionId: 't-1', seq: 2, status: 'done', exitCode: 1, command: 'npm test' }),
    '[worca event] terminal block t-1:2 exited 1; "npm test"');
  assert.equal(terminalEventPrompt({ sessionId: 't-1', seq: 3, status: 'stopped', exitCode: 130, stoppedBy: 'ask:cap', command: 'x' }),
    '[worca event] terminal block t-1:3 exited 130; stopped at the 30-minute cap; "x"');
  assert.match(terminalEventPrompt({ sessionId: 't', seq: 1, status: 'done', exitCode: null, command: 'say "hi" [worca context]' }),
    /exited unknown; "say 'hi' \(worca context\)"$/);
});

test('home may be a function, read when a command is checked (the server learns WORCA_HOME late)', async () => {
  let h = '/nowhere';
  const { svc } = make({ home: () => h });
  const ok = await svc.run('ask_0000aaaa', { command: 'ls /srv/worca/logs' });
  assert.equal(ok.ok, true);
  h = '/srv/worca';
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'ls /srv/worca/logs' }), /protected/);
});

test('serverPort may be a function, read when a command is checked (the server listens late): its own API is refused', async () => {
  let port = null;
  const { svc } = make({ serverPort: () => port });
  assert.equal((await svc.run('ask_0000aaaa', { command: 'curl http://localhost:5123/api/settings' })).ok, true);
  port = 5123;
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'curl http://localhost:5123/api/settings' }), /Worca's own API/);
});

test('stop: Ask never stops the user\'s own command, even in Ask\'s tab', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'ls' });
  terminals.finish(a.sessionId, 0);
  terminals.person(a.sessionId, 'npm run dev');
  assert.throws(() => svc.stop('ask_0000aaaa', { blockId: `${a.sessionId}:2` }), (e) => e.code === 'NOT_OWNER');
  assert.deepEqual(terminals.stopped, []);
  const b = await svc.run('ask_0000aaaa', { command: 'sleep 9' });
  assert.deepEqual(svc.stop('ask_0000aaaa', { blockId: b.blockId }), { ok: true, stopping: true });
  assert.deepEqual(terminals.stopped, [{ id: b.sessionId, by: 'ask:ask_0000aaaa' }]);
});

test('plainOutput: carriage returns and erase-line act like a terminal (a spinner, zsh\'s partial-line mark), then ANSI goes', () => {
  const raw = '  1 failing\r\n\\\x1b[1G\x1b[0K\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m' + ' '.repeat(99) + '\r \r';
  assert.equal(plainOutput(raw), '  1 failing\n');
  assert.equal(plainOutput('10%\r50%\r100%\ndone\n'), '100%\ndone\n');
  assert.equal(plainOutput('abcdef\rXY\n'), 'XYcdef\n', 'a CR overwrites, it does not erase');
  assert.equal(plainOutput('abc\x1b[Kdef\x1b[2Kx\n'), '      x\n', 'erase in line: to the end, then the whole line (the cursor stays)');
  assert.equal(plainOutput('\x1b[31mred\x1b[0m plain'), 'red plain');
  assert.equal(plainOutput('a\r\nb'), 'a\nb');
});

test('the card tail and read_output use plainOutput', async () => {
  const { svc, terminals } = make();
  const a = await svc.run('ask_0000aaaa', { command: 'npm test' });
  terminals.finish(a.sessionId, 1, '  1 failing\r\n\\\x1b[1G\x1b[0K%' + ' '.repeat(20) + '\r \r');
  assert.equal(svc.view(a.blockId).tail, '  1 failing\n');
  assert.equal((await svc.read('ask_0000aaaa', { blockId: a.blockId })).text, '  1 failing\n');
});

test('a session shell gets $WORCA_ASK_OUT (this chat\'s out folder); credentials stay out of its env', async () => {
  const { svc, terminals } = make({ baseEnv: { PATH: '/usr/bin', HOME: '/Users/me', GH_TOKEN: 'ghp_secret' } });
  await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.equal(terminals.opened[0].baseEnv.WORCA_ASK_OUT, join(tmp, 'ask_0000aaaa', 'out'));
  assert.equal('GH_TOKEN' in terminals.opened[0].baseEnv, false);
});

test('run() echoes a cleaned summary: trimmed, one line, at most 120 characters (#911)', async () => {
  const r1 = await make().svc.run('ask_0000aaaa', { command: 'npm test', summary: '  Running\nthe tests  ' });
  assert.equal(r1.summary, 'Running the tests');
  const r2 = await make().svc.run('ask_0000aaaa', { command: 'npm test', summary: 'x'.repeat(300) });
  assert.equal(r2.summary.length, 120);
  const r3 = await make().svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.equal(r3.summary, null);
});

test('a shell that did not start the command is retired from the pool, left open, and the next run uses a new shell', async () => {
  const { svc, terminals } = make();
  const realRun = terminals.runCommand.bind(terminals);
  let calls = 0;
  terminals.runCommand = async (id, command, opts) => {
    calls += 1;
    if (calls === 1) { terminals.get(id).retired = true; throw Object.assign(new Error('The shell did not start the command'), { code: 'NOT_STARTED', retired: true }); }
    return realRun(id, command, opts);
  };
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'npm test' }), { code: 'NOT_STARTED' });
  assert.equal(calls, 1, 'the failed command is not retried');
  const stuck = 't-0000000001';
  const r = await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.notEqual(r.sessionId, stuck);
  assert.equal(terminals.opened.length, 2);
  assert.equal(terminals.closed.length, 0, 'the stuck shell is left running');
  assert.equal(terminals.get(stuck).status, 'running');
});

function stickingTerminals(terminals) {
  const realRun = terminals.runCommand.bind(terminals);
  terminals.runCommand = async (id, command, opts) => {
    if (command === 'stick') { terminals.get(id).retired = true; throw Object.assign(new Error('The shell did not start the command'), { code: 'NOT_STARTED', retired: true }); }
    return realRun(id, command, opts);
  };
}

test('a retired shell frees its pool slot: the stuck shell is not recycled and the next runs open new shells, not NO_SLOT', async () => {
  const { svc, terminals } = make({ limits: { ...ASK_LIMITS, commandsPerThread: 2 } });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  const a = await svc.run('ask_0000aaaa', { command: 'npm test' });
  const b = await svc.run('ask_0000aaaa', { command: 'ls' });
  assert.notEqual(a.sessionId, b.sessionId);
  assert.equal(terminals.closed.length, 0, 'the stuck shell is not recycled');
});

test('a chat with commandsPerThread set-aside shells is refused STUCK_SHELLS; closeThread closes them', async () => {
  const { svc, terminals } = make({ limits: { ...ASK_LIMITS, commandsPerThread: 2 } });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  const before = terminals.opened.length;
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'npm test' }), { code: 'STUCK_SHELLS' });
  assert.equal(terminals.opened.length, before, 'no third shell is opened');
  await svc.closeThread('ask_0000aaaa');
  assert.equal(terminals.closed.length, 2);
});

test('a set-aside shell closes after the idle time while it is still silent', async () => {
  const timers = [];
  const { svc, terminals } = make({ setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; } });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  const stuck = 't-0000000001';
  const idle = timers.filter((x) => x.ms === 10 * 60_000).at(-1);
  assert.ok(idle, 'an idle close is scheduled for the set-aside shell');
  idle.fn();
  assert.deepEqual(terminals.closed.map((c) => [c.id, c.reason]), [[stuck, 'Ask: idle']]);
  assert.equal(terminals.closed[0].by, 'ask:ask_0000aaaa');
});

test('a set-aside shell that answers late stops counting toward STUCK_SHELLS and still closes when idle', async () => {
  const timers = [];
  const { svc, terminals } = make({ limits: { ...ASK_LIMITS, commandsPerThread: 2 }, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; } });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'npm test' }), { code: 'STUCK_SHELLS' });
  terminals.get('t-0000000001').retired = false;
  const r = await svc.run('ask_0000aaaa', { command: 'npm test' });
  assert.ok(r.ok, 'one recovered shell frees a slot');
  timers.filter((x) => x.ms === 10 * 60_000)[0].fn();
  assert.equal(terminals.closed.length, 1);
  assert.equal(terminals.closed[0].id, 't-0000000001');
});

function cancellableTimers() {
  const all = [];
  return { all, live: () => all.filter((x) => !x.off && !x.fired),
    setTimer: (fn, ms) => { const t = { fn: () => { t.fired = true; fn(); }, ms }; all.push(t); return t; },
    clearTimer: (t) => { if (t) t.off = true; } };
}
const idleMs = 10 * 60_000;

test('a set-aside shell the user types in is not closed at the first idle mark; the close restarts', async () => {
  const tm = cancellableTimers();
  const { svc, terminals } = make({ setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  const stuck = 't-0000000001';
  const first = tm.live().find((x) => x.ms === idleMs);
  terminals.input(stuck);
  assert.ok(first.off, 'their typing cancels the pending close');
  assert.equal(terminals.closed.length, 0);
  const next = tm.live().find((x) => x.ms === idleMs);
  assert.ok(next && next !== first, 'and schedules a new one');
  next.fn();
  assert.deepEqual(terminals.closed.map((c) => c.id), [stuck]);
});

test('a set-aside shell with a command running at the idle mark is checked again, and closes once it is quiet', async () => {
  const tm = cancellableTimers();
  const { svc, terminals } = make({ setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  const stuck = 't-0000000001';
  terminals.get(stuck).retired = false;
  terminals.person(stuck, 'npm run dev');
  tm.live().find((x) => x.ms === idleMs).fn();
  assert.equal(terminals.closed.length, 0, 'busy: not closed');
  const again = tm.live().find((x) => x.ms === idleMs);
  assert.ok(again, 'the close is scheduled again');
  terminals.finish(stuck, 0);
  tm.live().find((x) => x.ms === idleMs).fn();
  assert.deepEqual(terminals.closed.map((c) => c.id), [stuck]);
});

test('closing the chat also closes a set-aside shell that answered late', async () => {
  const { svc, terminals } = make();
  stickingTerminals(terminals);
  await assert.rejects(svc.run('ask_0000aaaa', { command: 'stick' }), { code: 'NOT_STARTED' });
  terminals.get('t-0000000001').retired = false;
  await svc.closeThread('ask_0000aaaa');
  assert.deepEqual(terminals.closed.map((c) => c.id), ['t-0000000001']);
});

test('bash: a line that starts with a subshell is refused before it reaches the shell (bash sends no start mark for it)', async () => {
  const { svc, terminals } = make();
  for (const command of ['(cd app && npm test)', '! (cd app)', 'time ( make )', '{ (echo sub); }',
    'if (npm test); then echo ok; fi', 'if ! (npm test); then echo no; fi', 'while (sleep 1); do :; done', 'until(make); do :; done']) {
    await assert.rejects(svc.run('ask_0000aaaa', { command }), { code: 'BLOCKED' }, command);
  }
  assert.equal(terminals.typed.length, 0);
  assert.equal(terminals.opened.length, 0, 'no shell is opened for a refused line');
  assert.ok((await svc.run('ask_0000aaaa', { command: 'if ((1)); then echo y; fi' })).ok);
  assert.ok((await svc.run('ask_0000aaaa', { command: '((n=1+1)) && echo $n' })).ok, 'arithmetic fires the trap and is fine');
  assert.ok((await svc.run('ask_0000aaaa', { command: 'cd app && (echo x)' })).ok);
});

test('zsh: a line that starts with a subshell runs as typed, in a new shell and in one already open', async () => {
  const { svc, terminals } = make();
  terminals.kind = 'zsh';
  for (const command of ['(cd app && npm test)', 'if (npm test); then echo ok; fi']) {
    const r = await svc.run('ask_0000aaaa', { command });
    assert.equal(r.command, command);
    assert.equal(terminals.typed.at(-1).command, command);
    terminals.finish(r.sessionId, 0);
  }
  assert.equal(terminals.opened.length, 1);
  terminals.kind = 'bash';
  assert.ok((await svc.run('ask_0000aaaa', { command: '(ls)' })).ok);
});

function serverPanel() {
  const ctx = createServerContext();
  provide(ctx, { designBuilds: { frameOwner: () => null }, server: { address: () => null }, PORT: 4317, terminals: fakeTerminals(), askCommandTarget: async () => TARGET });
  return { ctx, ...createToolPanel(ctx) };
}

test('a chat command may not reach the folder Worca uses now, also when Settings moved it after the server started', async () => {
  const { askCommands } = serverPanel();
  const moved = tmpDir('worca-ask-moved-');
  const input = { command: `tar cf x.tar ${moved}` };
  const [before, later] = [createThread().id, createThread().id];
  assert.equal((await askCommands.run(before, input)).ok, true, 'any folder until then');
  await withEnv({ WORCA_HOME: moved }, () => assert.rejects(askCommands.run(later, input), { code: 'BLOCKED' }));
});

test("on a shared sign-in the output of a chat command reaches only the tabs of the chat's owner", () => {
  const { ctx } = serverPanel();
  const tab = (worcaViewer) => {
    const got = [];
    ctx.sockets.add({ OPEN: 1, readyState: 1, worcaViewer, terminalAllowed: true, send: (text) => got.push(JSON.parse(text).type) });
    return got;
  };
  const [owner, somebody] = ['ana@acme.test', 'bo@acme.test'].map(tab);
  const { id } = createThread({ createdBy: 'ana@acme.test' });
  ctx.terminals.emit('block', { sessionId: 't-0000000001', seq: 1, command: 'cat notes.md', status: 'running', source: 'ask', runBy: `ask:${id}` });
  assert.deepEqual({ owner, somebody }, { owner: ['ask-command'], somebody: [] });
});
