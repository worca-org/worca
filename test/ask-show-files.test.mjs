import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, realpathSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { showFiles } from '../src/core/ask/show-files.mjs';
import { createChatLinks } from '../src/core/chat-links.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from([0, 0, 2, 128, 0, 0, 1, 224]), Buffer.alloc(16)]);
const L = ASK_LIMITS.showFiles;

function fixture({ withPinned = false, limits = L } = {}) {
  const top = realpathSync(tmpDir('sf-'));
  const [out, wt, proj, run, member, outside, attDir] = ['out', 'wt', 'proj', 'run', 'member', 'outside', 'att'].map((d) => join(top, d));
  for (const d of [out, wt, proj, run, member, outside, attDir]) mkdirSync(d, { recursive: true });
  const stored = [];
  const deps = {
    platform: process.platform, limits, redact: (s) => s.replace(/sk-ant-\w+/g, 'sk-ant-<redacted>'),
    outDir: () => out, worktreesDir: () => wt, pinnedProjectDir: async () => (withPinned ? proj : null),
    projectDir: async (k) => (k === 'p1' ? proj : null),
    runDirsOf: async () => [{ dir: run }, { dir: member, projectKey: 'app' }],
    artifactFileOf: async (row, rel) => {
      if (rel === 'boom.png') throw new Error('index unreadable');
      return rel.startsWith('missing') ? null : { file: join(run, rel), base: run };
    },
    listAttachments: () => stored,
    getAttachment: (id) => stored.find((a) => a.id === id) || null,
    attachmentPath: (id) => (stored.some((a) => a.id === id) && existsSync(join(attDir, id)) ? join(attDir, id) : null),
    addAttachment: (b) => {
      const id = `att_${String(stored.length).padStart(8, '0')}`;
      const body = b.data ?? Buffer.from(b.text);
      writeFileSync(join(attDir, id), body);
      const a = { id, messageId: null, name: b.name, kind: b.kind, mime: b.mime, bytes: body.length, text: b.text, sourcePath: b.sourcePath ?? null, sourceOrigin: b.sourceOrigin ?? null, hasSource: !!b.sourcePath };
      stored.push(a);
      return a;
    },
  };
  const rowFor = async (id) => { if (id !== 'r1') throw new Error('show_files: run not found'); return { id }; };
  return { top, out, wt, proj, run, member, outside, deps, rowFor, stored };
}

test('show_files refusals: outside every root, symlink escape, credential names and folders, unknown run, bad shape', async () => {
  const f = fixture();
  writeFileSync(join(f.outside, 'x.png'), PNG);
  symlinkSync(join(f.outside, 'x.png'), join(f.out, 'link.png'));
  writeFileSync(join(f.proj, '.env.local'), 'TOKEN=1');
  mkdirSync(join(f.proj, '.ssh')); writeFileSync(join(f.proj, '.ssh', 'notes.txt'), 'x');
  writeFileSync(join(f.out, 'ok.txt'), 'fine');
  const r = await showFiles({ rowFor: f.rowFor, files: [
    { path: join(f.outside, 'x.png') },
    { path: '$WORCA_ASK_OUT/link.png' },
    { path: '.env.local', projectKey: 'p1' },
    { path: '.ssh/notes.txt', projectKey: 'p1' },
    { path: 'a.png', runId: 'nope' },
    { path: 'ok.txt', projectKey: 'nope' },
    { path: '../ok.txt' },
    { path: '\\\\host\\share\\x.png' },
    { path: '"$WORCA_ASK_OUT/ok.txt"' },
  ] }, f.deps);
  assert.deepEqual(r.items.map((i) => i.name), ['ok.txt'], 'the quoted spelling is unwrapped');
  assert.equal(r.refused.length, 8, JSON.stringify(r.refused));
  symlinkSync(join(f.proj, '.env.local'), join(f.proj, 'notes.txt'));
  for (const path of ['.env.local', 'notes.txt']) {
    await assert.rejects(createChatLinks().target([{ kind: 'dir', dir: f.proj }], { path }), { code: 'REFUSED' }, `${path}: a link in a chat opens no credential file either`);
  }
});
