import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createAskCommands } from '../src/core/ask/commands.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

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

