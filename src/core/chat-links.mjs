import { spawn } from 'node:child_process';
import { open, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanRel, openFolderFile, statInFolder, ToolFolderError, TOOL_FOLDER_LIMITS } from './tool-folder.mjs';
import { readAtMost } from './regular-file.mjs';
import { listMemberFiles } from './workspace-map/files.mjs';
import { runGitCapture, ASK_GIT_ENV } from './worktree.mjs';
import { guardedGitEnv } from './git-guard.mjs';
import { gitAvailable } from './git-available.mjs';
import { credentialReason } from './ask/show-files.mjs';
import { mapLimit } from './async-util.mjs';
import { normalizeLinkPath, LINE_MAX } from '../shared/file-refs.mjs';

export const CHAT_LINK_LIMITS = Object.freeze({
  scanBytes: 2 * 1024 * 1024,
  listMax: 50_000,
  listTreeBytes: 16 * 1024 * 1024,
  cacheMs: 30_000,
  blobMax: 25 * 1024 * 1024,
  gitTimeoutMs: 20_000,
  resolveConcurrency: 8,
});
const SHA_RE = /^[0-9a-f]{40,64}$/;
const WORCA_OWN = ['.claude/rules/worca', '.claude/skills/readiness-rubric'];
const LINK_SECRET_RE = /(^|\/)(\.claude\/\.credentials\.json|\.claude\/settings\.local\.json|\.htpasswd|[^/]*service[-_]?account[^/]*\.json)$/;

export class ChatLinkError extends Error {
  constructor(code, message) { super(message); this.name = 'ChatLinkError'; this.code = code; }
}

export function linkRefusal(rel) {
  const low = String(rel || '').toLowerCase();
  if (WORCA_OWN.some((p) => low === p || low.startsWith(`${p}/`))) return "worca's own files are not opened from a chat";
  if (LINK_SECRET_RE.test(low)) return 'looks like a credential file';
  return credentialReason(low);
}

const countLines = (buf) => {
  if (!buf.length) return 0;
  let n = 0;
  for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, i + 1)) n += 1;
  return buf[buf.length - 1] === 10 ? n : n + 1;
};
const isBinary = (buf) => buf.subarray(0, TOOL_FOLDER_LIMITS.sniffBytes).includes(0);

export { mapLimit };

// Why: runGitCapture decodes stdout as text, which corrupts a binary file. Without the
// guarded env, git config that an agent wrote could make git run a program.
async function readBlobHead(repoDir, sha, max, timeoutMs) {
  const gone = () => new ChatLinkError('NOT_FOUND', 'That file cannot be read from the branch.');
  if (!gitAvailable() || !SHA_RE.test(sha)) throw gone();
  let env;
  try { env = await guardedGitEnv(repoDir, { timeout: timeoutMs, env: { ...process.env, ...ASK_GIT_ENV } }); }
  catch { throw gone(); }
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', 'blob', sha], { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    let n = 0;
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(Buffer.concat(chunks, n));
    };
    const timer = setTimeout(() => { child.kill(); finish(gone()); }, timeoutMs);
    child.stdout?.on('data', (c) => {
      const room = max - n;
      if (room <= 0) return;
      const b = c.subarray(0, room);
      chunks.push(b);
      n += b.length;
      if (n >= max) { child.kill(); finish(null); }
    });
    child.on('error', () => finish(gone()));
    child.on('close', (code) => finish(code === 0 || n >= max ? null : gone()));
  });
}

function parseTree(stdout) {
  const out = [];
  for (const rec of String(stdout || '').split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha, size] = rec.slice(0, tab).trim().split(/\s+/);
    out.push({ mode, type, sha, size: size === '-' ? null : Number(size), path: rec.slice(tab + 1) });
  }
  return out;
}
const byName = (a, z) => a.localeCompare(z, undefined, { sensitivity: 'base', numeric: true });
const isGitName = (name) => String(name).toLowerCase() === '.git';

export function createChatLinks({ now = () => Date.now(), limits = CHAT_LINK_LIMITS, trace = null } = {}) {
  const lists = new Map();

  async function git(root, args, maxBytes) {
    const r = await runGitCapture(root.repoDir, args, { maxBytes, timeoutMs: limits.gitTimeoutMs });
    if (!r.ok && !r.truncated) throw new ChatLinkError('NOT_FOUND', "That is not in the run's branch.");
    return r;
  }

  async function statBranch(root, rel) {
    if (!rel) return { path: '', type: 'dir', size: 0, sha: null };
    const r = await git(root, ['ls-tree', '-z', '--long', root.ref, '--', rel], 256 * 1024);
    const hit = parseTree(r.stdout).find((e) => e.path === rel);
    if (!hit) throw new ChatLinkError('NOT_FOUND', `${rel} is not in the run's branch.`);
    if (hit.mode === '120000') throw new ChatLinkError('REFUSED', `${rel} is a link: links are not followed in a branch.`);
    if (hit.type === 'tree') return { path: rel, type: 'dir', size: 0, sha: hit.sha };
    if (hit.type === 'blob') return { path: rel, type: 'file', size: hit.size ?? 0, sha: hit.sha };
    return { path: rel, type: 'other', size: 0, sha: null };
  }

  async function statRel(root, relIn) {
    let rel;
    try { rel = cleanRel(relIn); } catch { throw new ChatLinkError('REFUSED', 'That path is not inside this project.'); }
    if (!rel) throw new ChatLinkError('BAD_PATH', 'Give a path inside the project.');
    if (linkRefusal(rel)) throw new ChatLinkError('REFUSED', `${rel}: ${linkRefusal(rel)}`);
    if (root.kind === 'branch') {
      const s = await statBranch(root, rel);
      if (s.type !== 'file' || s.size > limits.scanBytes) return { ...s, lines: null, binary: false };
      const buf = await readBlobHead(root.repoDir, s.sha, limits.scanBytes + 1, limits.gitTimeoutMs);
      const binary = isBinary(buf);
      return { ...s, binary, lines: binary ? null : countLines(buf) };
    }
    let s;
    try { s = await statInFolder(root.dir, rel); }
    catch (e) {
      if (e instanceof ToolFolderError && e.code === 'BAD_PATH') throw new ChatLinkError('REFUSED', 'That link leads outside this project.');
      throw new ChatLinkError('NOT_FOUND', `${rel} is not there.`);
    }
    if (linkRefusal(s.realRel)) throw new ChatLinkError('REFUSED', `${rel}: ${linkRefusal(s.realRel)}`);
    if (s.type !== 'file' || s.size > limits.scanBytes) return { path: s.path, type: s.type, size: s.size, lines: null, binary: false };
    let fh;
    try { fh = await openFolderFile(root.dir, rel); } catch { throw new ChatLinkError('NOT_FOUND', `${rel} is not there.`); }
    try {
      const got = await readAtMost(fh, s.size);
      const binary = isBinary(got);
      return { path: s.path, type: 'file', size: s.size, binary, lines: binary ? null : countLines(got) };
    } finally { await fh.close().catch(() => {}); }
  }

  function fileList(root) {
    const key = root.kind === 'branch' ? `b:${root.repoDir}:${root.ref}` : `d:${root.dir}`;
    const hit = lists.get(key);
    if (hit && now() - hit.at < limits.cacheMs) return hit.promise;
    const promise = (async () => {
      if (root.kind === 'branch') {
        const r = await runGitCapture(root.repoDir, ['ls-tree', '-r', '-z', '--name-only', root.ref], { maxBytes: limits.listTreeBytes, timeoutMs: limits.gitTimeoutMs });
        if (!r.ok && !r.truncated) return { files: [], truncated: true };
        const files = String(r.stdout).split('\0').filter(Boolean);
        return { files, truncated: !!r.truncated || files.length > limits.listMax };
      }
      const r = await listMemberFiles(root.dir, { maxFiles: limits.listMax });
      return { files: r.files || [], truncated: !!r.truncated };
    })().catch(() => ({ files: [], truncated: true }));
    lists.set(key, { at: now(), promise });
    if (lists.size > 64) lists.delete(lists.keys().next().value);
    return promise;
  }

  async function findBare(root, name) {
    const { files, truncated } = await fileList(root);
    if (truncated) return null;
    let hit = null;
    for (const f of files) {
      if (f === name || f.endsWith(`/${name}`)) { if (hit) return null; hit = f; }
    }
    return hit;
  }

  return {
    linkRefusal,
    async resolve(roots, raws) {
      const out = {};
      await mapLimit(raws, limits.resolveConcurrency ?? CHAT_LINK_LIMITS.resolveConcurrency, async (raw) => {
        out[raw] = { ok: false };
        const n = normalizeLinkPath(raw);
        if (!n) return;
        trace?.('start');
        try {
          const bare = !n.dir && !n.path.includes('/');
          for (const root of roots) {
            try {
              const rel = bare ? await findBare(root, n.path) : n.path;
              if (!rel) continue;
              const s = await statRel(root, rel);
              if (s.type === 'other' || (n.dir && s.type !== 'dir')) continue;
              out[raw] = { ok: true, path: s.path, type: s.type, ...(s.lines != null ? { lines: s.lines } : {}),
                ...(root.member ? { member: root.member } : {}) };
              return;
            } catch {}
          }
        } finally { trace?.('end'); }
      });
      return out;
    },
    async target(roots, input = {}) {
      const n = normalizeLinkPath(input.path);
      if (!n) throw new ChatLinkError('BAD_PATH', 'path must be a path from the project\'s top folder, like src/app.js: never absolute, never with ..');
      const line = input.line ?? null;
      const endLine = input.endLine ?? null;
      if (line != null && !(Number.isInteger(line) && line >= 1 && line <= LINE_MAX)) throw new ChatLinkError('BAD_LINE', 'line must be a whole number from 1');
      if (endLine != null && (line == null || !Number.isInteger(endLine) || endLine < line || endLine > LINE_MAX)) {
        throw new ChatLinkError('BAD_LINE', 'endLine needs a line and must not come before it');
      }
      for (const root of roots) {
        let s = null;
        try { s = await statRel(root, n.path); }
        catch (e) {
          if (e.code !== 'NOT_FOUND') throw e;
          if (!n.dir && !n.path.includes('/')) {
            const rel = await findBare(root, n.path);
            if (rel) s = await statRel(root, rel);
          }
        }
        if (!s || s.type === 'other' || (n.dir && s.type !== 'dir')) continue;
        if (line != null && s.type === 'dir') throw new ChatLinkError('BAD_LINE', `${s.path} is a folder: a line needs a file`);
        if (line != null && s.binary) throw new ChatLinkError('BAD_LINE', `${s.path} is not a text file: it has no lines`);
        if (line != null && s.lines != null && (line > s.lines || (endLine ?? 0) > s.lines)) {
          throw new ChatLinkError('BAD_LINE', `${s.path} has ${s.lines} line${s.lines === 1 ? '' : 's'}`);
        }
        return { path: s.path, type: s.type, ...(line != null ? { line } : {}), ...(endLine != null ? { endLine } : {}),
          root: root.root || null, ...(root.member ? { member: root.member } : {}) };
      }
      throw new ChatLinkError('NOT_FOUND', `${n.path} is not in ${roots[0]?.label || "this chat's project"}`);
    },
    async list(root, relIn = '') {
      const rel = cleanRel(relIn);
      if (rel) {
        const s = await statBranch(root, rel);
        if (s.type !== 'dir') throw new ToolFolderError('NOT_A_FOLDER', 'That is a file, not a folder.');
      }
      const r = await git(root, ['ls-tree', '-z', '--long', root.ref, ...(rel ? ['--', `${rel}/`] : [])], 8 * 1024 * 1024);
      const all = parseTree(r.stdout).map((e) => ({ ...e, name: e.path.slice(rel ? rel.length + 1 : 0) }))
        .filter((e) => e.name && !e.name.includes('/') && !isGitName(e.name))
        .sort((a, z) => ((a.type === 'tree') === (z.type === 'tree') ? byName(a.name, z.name) : a.type === 'tree' ? -1 : 1));
      const entries = all.slice(0, TOOL_FOLDER_LIMITS.maxEntries).map((e) => (e.mode === '120000' ? { name: e.name, type: 'link', target: null }
        : e.type === 'tree' ? { name: e.name, type: 'dir' } : e.type === 'blob' ? { name: e.name, type: 'file', size: e.size } : { name: e.name, type: 'other' }));
      return { path: rel, entries, truncated: !!r.truncated || all.length > TOOL_FOLDER_LIMITS.maxEntries };
    },
    async read(root, relIn) {
      const rel = cleanRel(relIn);
      if (!rel) throw new ToolFolderError('NOT_A_FILE', 'Pick a file.');
      if (linkRefusal(rel)) throw new ChatLinkError('REFUSED', `${rel}: ${linkRefusal(rel)}`);
      const s = await statBranch(root, rel);
      if (s.type !== 'file') throw new ToolFolderError('NOT_A_FILE', 'That is not a file.');
      const bytes = await readBlobHead(root.repoDir, s.sha, Math.min(s.size, TOOL_FOLDER_LIMITS.maxFileBytes), limits.gitTimeoutMs);
      const binary = isBinary(bytes);
      const text = binary ? '' : new TextDecoder('utf-8').decode(bytes, { stream: s.size > bytes.length });
      return { path: rel, size: s.size, shown: bytes.length, truncated: s.size > bytes.length, binary, text };
    },
    async openRaw(root, relIn) {
      const rel = cleanRel(relIn);
      if (!rel) throw new ToolFolderError('NOT_A_FILE', 'Pick a file.');
      if (linkRefusal(rel)) throw new ChatLinkError('REFUSED', `${rel}: ${linkRefusal(rel)}`);
      const s = await statBranch(root, rel);
      if (s.type !== 'file') throw new ToolFolderError('NOT_A_FILE', 'That is not a file.');
      if (s.size > limits.blobMax) throw new ChatLinkError('TOO_LARGE', 'This file is too large to show from the branch.');
      const buf = await readBlobHead(root.repoDir, s.sha, s.size, limits.gitTimeoutMs);
      const dir = await mkdtemp(join(tmpdir(), 'worca-blob-'));
      const cleanup = () => { rm(dir, { recursive: true, force: true }).catch(() => {}); };
      let fh;
      try {
        const file = join(dir, 'blob');
        await writeFile(file, buf, { mode: 0o600 });
        fh = await open(file, 'r');
      } catch (e) { cleanup(); throw e; }
      // Why: Windows cannot remove an open file: there the copy goes once its handle is closed.
      if (process.platform !== 'win32') cleanup(); else fh.once('close', cleanup);
      return { fh, cleanup };
    },
  };
}
