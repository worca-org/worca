import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomicSync } from '../fs-atomic.mjs';
import { MarkerParser } from './markers.mjs';
import { pickShell, shellLaunch, ensureZshDir, noBlocksMessage } from './shell.mjs';
import { spawnTerminal, loadPty, killDescendants, descendantPids, signalPids, signalDescendants,
  killTree, winShellPid, killWinCommands } from './pty.mjs';
import { terminalEnv } from './context.mjs';
import * as store from './store.mjs';
import { sameDir } from './same-dir.mjs';

export const MAX_SESSIONS = 16;
export const REPLAY_CHARS = 512 * 1024;
export const BLOCK_OUTPUT_CAP = 256 * 1024;
const MAX_INPUT = 64 * 1024;
const FLUSH_MS = 16;
const FLUSH_CHARS = 64 * 1024;
const STOP_ESCALATE_MS = 3000;
const CLOSE_GRACE_MS = 1000;
const WIN_SHELL_WAIT_MS = 5000;
const FOLDER_CHECK_MS = 5000;
const ENDED_KEEP = 20;
const READY_MS = 20000;
const ACK_MS = 20000;
const SETTLE_MS = 1000;
const RECOVER_MS = 3000;

const iso = (ms) => new Date(ms).toISOString();
const clamp = (n, lo, hi, dflt) => { const v = Math.round(Number(n)); return Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : dflt; };
const codeError = (code, message) => Object.assign(new Error(message), { code });

function snapshot(s) {
  const b = s.block;
  return { ...s.snap, currentBlock: b ? { seq: b.seq, command: b.command, startedAt: iso(b.startedAt), runBy: b.runBy } : null };
}

export class TerminalManager extends EventEmitter {
  constructor({ pidFile = null, zshDir = null, spawnImpl = spawnTerminal, ptyInfo = () => loadPty(), shell = () => pickShell(),
    runLive = () => false, now = Date.now, platform = process.platform, settleMs = SETTLE_MS } = {}) {
    super();
    this.pidFile = pidFile;
    this.zshDir = zshDir;
    Object.assign(this, { spawnImpl, ptyInfo, shell, runLive, now, platform, settleMs });
    this.sessions = new Map();
    this.ptyError = null;
    this._folderTimer = null;
  }

  ptyStatus() {
    if (this.ptyError) return { available: false, reason: this.ptyError };
    const { pty, reason } = this.ptyInfo();
    return { available: !!pty, reason: pty ? null : (reason || null) };
  }
  get(id) { const s = this.sessions.get(id); return s ? snapshot(s) : null; }
  list() { return [...this.sessions.values()].map(snapshot).sort((a, z) => z.createdAt.localeCompare(a.createdAt)); }
  live() { return [...this.sessions.values()].filter((s) => s.snap.status === 'running'); }
  busyRunIds() { return new Set(this.live().map((s) => s.snap.runId).filter(Boolean)); }
  busyDirs() { return new Set(this.live().map((s) => s.snap.cwd)); }

  replay(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    this._flush(s);
    const segments = [];
    for (const c of s.chunks) {
      const last = segments.at(-1);
      if (last && last.cols === c.cols && last.rows === c.rows) last.data += c.data;
      else segments.push({ cols: c.cols, rows: c.rows, data: c.data });
    }
    return { data: s.chunks.map((c) => c.data).join(''), seq: s.seq, segments };
  }

  async open({ cwd, scope, label = null, runId = null, member = null, projectKey = null, branch = null, workspace = false,
    runLive = false, by = 'local', cols = 100, rows = 30, actionSnaps = [], baseEnv = process.env, agent = false, chatId = null }) {
    if (this.live().length >= MAX_SESSIONS) throw codeError('TOO_MANY_SESSIONS', `At most ${MAX_SESSIONS} terminals can be open at once. Close one first.`);
    let ino;
    try { const st = statSync(cwd); if (!st.isDirectory()) throw new Error('not a folder'); ino = st.ino; }
    catch { throw codeError('NO_FOLDER', 'The folder for this terminal does not exist.'); }
    const id = `t-${randomBytes(5).toString('hex')}`;
    // Why: Not the session id: commands see that in their env and could forge command marks and audit rows.
    const nonce = randomBytes(8).toString('hex');
    const shell = this.shell();
    const zshDir = shell.kind === 'zsh' && this.zshDir ? ensureZshDir(this.zshDir) : null;
    const launch = shellLaunch(shell, { env: baseEnv, zshDir, nonce });
    const size = { cols: clamp(cols, 2, 500, 100), rows: clamp(rows, 1, 300, 30) };
    const spawnAs = (pty) => this.spawnImpl({ file: shell.file, args: launch.args, cwd, ...size, platform: this.platform, pty,
      env: terminalEnv({ base: baseEnv, sessionId: id, mode: pty ? 'pty' : 'pipes', runId, member, projectKey, branch, cwd, workspace,
        actionSnaps, shellEnv: launch.env, agent }) });
    const pty = this.ptyError ? null : this.ptyInfo().pty;
    let proc;
    try {
      proc = spawnAs(pty);
    } catch (e) {
      if (!pty) throw e;
      this.ptyError = `node-pty could not start a shell on this server (${String(e?.message || e).slice(0, 120)})`;
      console.warn(`[worca] terminal: ${this.ptyError}; using pipes`);
      proc = spawnAs(null);
    }
    const mode = proc.mode;
    const at = this.now();
    const s = {
      snap: { id, scope, label, runId, member, projectKey, branch, cwd, ...(chatId ? { chatId } : {}), shell: shell.file, shellKind: shell.kind, mode, integration: false,
        status: 'running', exitCode: null, pid: proc.pid ?? null, createdBy: by, createdAt: iso(at), endedAt: null, closedBy: null,
        runLive: !!runLive, folder: 'ok', commands: 0, ...size },
      proc, parser: new MarkerParser({ nonce }), chunks: [], chunkChars: 0, seq: 0, pendingOut: '', flushTimer: null,
      block: null, blockSeq: 0, lastInputBy: by, cwdNow: cwd, ino, stopTimer: null, closing: null, exitWaiters: [],
      atPrompt: false, promptsDue: 0, lateDue: 0, promptSeen: false, settleTimer: null, retired: false, pendingRun: null, readyWaiters: [], startWaiters: [], winShellLookup: null,
    };
    try {
      store.insertSession(s.snap);
    } catch (e) {
      if (proc.pid) { if (this.platform === 'win32') killTree(proc.pid); else killDescendants(proc.pid, this.platform); }
      proc.signal('SIGKILL');
      throw e;
    }
    this.sessions.set(id, s);
    // Why: Looked up now: at server exit there is no time to find Git Bash's shell and end its commands.
    if (this.platform === 'win32' && shell.kind === 'bash' && proc.pid) this._winShell(s).catch(() => {});
    store.recordAudit({ sessionId: id, runId, actor: by, action: 'open', detail: cwd, now: at });
    proc.onData((d) => this._onData(s, d));
    proc.onExit((e) => this._onExit(s, e));
    this.writePidFile();
    this._watchFolders();
    this.emit('status', snapshot(s));
    return snapshot(s);
  }

  write(id, data, by = 'local') {
    const s = this.sessions.get(id);
    if (!s || s.snap.status !== 'running' || typeof data !== 'string') return false;
    const text = data.slice(0, MAX_INPUT);
    if (/[\r\n]/.test(text)) {
      s.lastInputBy = by;
      if (!s.snap.integration && s.snap.commands++ === 0) this.emit('status', snapshot(s));
    }
    // Why: A typed Ctrl+C brings a prompt mark too: uncounted, Ask's next line reads as not run and runs twice.
    const due = (s.snap.mode === 'pty' ? text.match(/[\r\n\x03]/g) : text.match(/\r\n?|\n/g))?.length ?? 0;
    if (due) {
      s.atPrompt = false;
      this._answersDue(s, due);
    }
    s.proc.write(text);
    this.emit('input', { sessionId: id, by });
    return true;
  }

  free(id) {
    const s = this.sessions.get(id);
    return !!s && s.snap.status === 'running' && !s.retired && !s.block && !s.pendingRun;
  }

  isRetired(id) {
    const s = this.sessions.get(id);
    return !!s && s.snap.status === 'running' && s.retired;
  }

  cwdOf(id) {
    const s = this.sessions.get(id);
    return s ? s.cwdNow : null;
  }

  liveBlock(id) {
    const s = this.sessions.get(id);
    const b = s && s.block;
    return b ? { sessionId: id, seq: b.seq, command: b.command, startedAt: iso(b.startedAt), out: b.out, bytes: b.bytes,
      truncated: b.truncated, runBy: b.runBy, source: b.source } : null;
  }

  async runCommand(id, command, { by, source = 'ask', cwd = null, readyMs = READY_MS, ackMs = ACK_MS, recoverMs = RECOVER_MS } = {}) {
    const s = this.sessions.get(id);
    if (!s || s.snap.status !== 'running') throw codeError('NO_SESSION', 'That terminal is not running.');
    if (s.snap.shellKind === 'other') throw codeError('NO_BLOCKS', noBlocksMessage(this.platform));
    if (s.retired) throw codeError('SHELL_RETIRED', 'That terminal stopped responding and was set aside; a new one is used for the next command.');
    if (s.block || s.pendingRun) throw codeError('BUSY', 'A command is already running in this terminal.');
    // Why: While this waits another caller can start a command, so busy is checked again after it.
    if (!s.atPrompt) {
      try { await this._waitFor(s.readyWaiters, readyMs, 'NOT_READY', `The shell did not reach its prompt within ${Math.max(1, Math.round(readyMs / 1000))}s (the machine may be overloaded). It was set aside; the next command gets a fresh shell.`); }
      catch (e) { if (e.code === 'NOT_READY') { s.retired = true; e.retired = true; } throw e; }
    }
    if (s.block || s.pendingRun) throw codeError('BUSY', 'A command is already running in this terminal.');
    if (cwd && !sameDir(s.cwdNow, cwd)) throw codeError('MOVED', 'The shell is in another folder.');
    s.pendingRun = { by, source };
    const started = this._waitFor(s.startWaiters, ackMs, 'ACK_TIMEOUT', '')
      .catch((e) => (e.code === 'ACK_TIMEOUT' ? this._unanswered(s, ackMs, recoverMs) : Promise.reject(e)))
      .finally(() => { s.pendingRun = null; });
    s.proc.write(s.snap.mode === 'pty' ? `\x15${command}\r` : `${command}\n`);
    return started;
  }

  async _unanswered(s, ackMs, recoverMs) {
    const sec = Math.max(1, Math.round(ackMs / 1000));
    if (s.proc.mode !== 'pty') return this._setAside(sec, s, false);
    const seq = s.blockSeq;
    s.proc.write('\x03');
    let prompted = true;
    try { await this._waitFor(s.readyWaiters, recoverMs, 'NOT_READY', ''); }
    catch (e) { if (e.code !== 'NOT_READY') throw e; prompted = false; }
    if (s.blockSeq !== seq) return { seq: s.blockSeq };
    if (!prompted) return this._setAside(sec, s, true);
    throw codeError('NOT_STARTED', `The shell did not start the command within ${sec}s: the line looked incomplete (an unclosed quote, or a line ending in &&, | or \\), or the shell was too slow to read it. It was cleared with Ctrl+C and the shell is kept. Send the whole command on one line, or try again.`);
  }

  _setAside(sec, s, cleared) {
    s.retired = true;
    const tail = cleared ? 'The line was cleared with Ctrl+C.' : 'The command may still run there later.';
    throw Object.assign(codeError('NOT_STARTED', `The shell did not start the command within ${sec}s and is no longer responding (the machine may be overloaded, or the shell is stuck). It was set aside and left open for the user. ${tail} The next command gets a fresh shell.`), { retired: true });
  }

  resize(id, cols, rows) {
    const s = this.sessions.get(id);
    if (!s || s.snap.status !== 'running') return;
    this._flush(s);
    s.snap.cols = clamp(cols, 2, 500, 100);
    s.snap.rows = clamp(rows, 1, 300, 30);
    s.proc.resize(s.snap.cols, s.snap.rows);
  }

  interrupt(id, by = 'local') {
    const s = this.sessions.get(id);
    if (!s || s.snap.status !== 'running') return null;
    const b = s.block;
    if (b) b.stopRequestedBy = by;
    store.recordAudit({ sessionId: id, blockSeq: b?.seq ?? null, runId: s.snap.runId, actor: by, action: 'stop', detail: b?.command ?? null, now: this.now() });
    if (s.proc.mode === 'pty') {
      if (!b) { s.atPrompt = false; this._answersDue(s, 1); }
      s.proc.write('\x03');
    } else signalDescendants(s.proc.pid, 'SIGINT', this.platform);
    clearTimeout(s.stopTimer);
    if (b) {
      s.stopTimer = setTimeout(() => {
        if (s.block !== b) return;
        if (this.platform !== 'win32') { killDescendants(s.proc.pid, this.platform); return; }
        this._winShell(s).then((sp) => { if (s.block === b) killWinCommands(sp, s.snap.shell); }).catch(() => {});
      }, STOP_ESCALATE_MS);
      s.stopTimer.unref?.();
    }
    return { blockSeq: b?.seq ?? null };
  }

  async close(id, by = 'local', reason = null) {
    const s = this.sessions.get(id);
    if (!s || s.snap.status !== 'running') return false;
    s.closing = { by, reason };
    const exited = new Promise((r) => s.exitWaiters.push(r));
    const wait = (ms) => Promise.race([exited, new Promise((r) => setTimeout(r, ms).unref?.())]);
    if (this.platform === 'win32') {
      if (s.proc.pid) {
        const sp = await Promise.race([this._winShell(s).catch(() => s.proc.pid), wait(WIN_SHELL_WAIT_MS).then(() => s.proc.pid)]);
        try { killWinCommands(sp, s.snap.shell); } catch {}
        // Why: Only the living Git Bash shell can list its commands, so they are ended before it.
        killTree(s.proc.pid);
      }
      await wait(CLOSE_GRACE_MS);
    } else {
      // Why: Once the shell exits, a job that ignores SIGHUP is no longer its descendant: list them now.
      const tree = descendantPids(s.proc.pid);
      s.proc.signal('SIGHUP');
      await wait(CLOSE_GRACE_MS);
      signalPids(new Set([...tree, ...descendantPids(s.proc.pid)]), 'SIGKILL', this.platform);
    }
    if (s.snap.status === 'running') {
      s.proc.signal('SIGKILL');
      await wait(2000);
    }
    // Why: A daemon started here can hold the shell's pipes open, and then no exit event ever comes.
    if (s.snap.status === 'running') this._onExit(s, { exitCode: null });
    return true;
  }

  closeWhere(pred, by = 'system', reason = null) {
    return Promise.allSettled(this.live().filter((s) => pred(snapshot(s))).map((s) => this.close(s.snap.id, by, reason)));
  }
  closeAll(by = 'system') { return this.closeWhere(() => true, by, 'worca stopped'); }

  checkFolders() {
    const live = this.live();
    if (!live.length) { clearInterval(this._folderTimer); this._folderTimer = null; return; }
    for (const s of live) {
      let folder = 'ok';
      try { if (statSync(s.snap.cwd).ino !== s.ino) folder = 'replaced'; } catch { folder = 'gone'; }
      const runLive = s.snap.runId ? !!this.runLive(s.snap.runId) : false;
      if (folder !== s.snap.folder || runLive !== s.snap.runLive) {
        s.snap.folder = folder;
        s.snap.runLive = runLive;
        this.emit('status', snapshot(s));
      }
    }
  }

  _onData(s, d) {
    const text = String(d);
    for (const ev of s.parser.push(text)) this._onMark(s, ev);
    s.pendingOut += text;
    if (s.pendingOut.length >= FLUSH_CHARS) { this._flush(s); return; }
    if (!s.flushTimer) { s.flushTimer = setTimeout(() => this._flush(s), FLUSH_MS); s.flushTimer.unref?.(); }
  }

  _flush(s) {
    clearTimeout(s.flushTimer);
    s.flushTimer = null;
    if (!s.pendingOut) return;
    const data = s.pendingOut;
    s.pendingOut = '';
    s.seq += 1;
    s.chunks.push({ seq: s.seq, data, cols: s.snap.cols, rows: s.snap.rows });
    s.chunkChars += data.length;
    while (s.chunkChars > REPLAY_CHARS) {
      const head = s.chunks[0];
      const over = s.chunkChars - REPLAY_CHARS;
      if (head.data.length <= over) { s.chunks.shift(); s.chunkChars -= head.data.length; continue; }
      const cut = /[\uDC00-\uDFFF]/.test(head.data[over] || '') ? over + 1 : over;
      head.data = head.data.slice(cut);
      s.chunkChars -= cut;
    }
    this.emit('data', { sessionId: s.snap.id, data, seq: s.seq });
  }

  _onMark(s, ev) {
    if (!s.snap.integration) {
      s.snap.integration = true;
      store.setSessionIntegration(s.snap.id);
      this.emit('status', snapshot(s));
    }
    if (ev.type === 'cwd') { s.cwdNow = ev.cwd; return; }
    if (ev.type === 'output') {
      const b = s.block;
      if (!b) return;
      b.bytes += Buffer.byteLength(ev.text);
      b.out += ev.text;
      if (b.out.length > BLOCK_OUTPUT_CAP) { b.out = b.out.slice(-BLOCK_OUTPUT_CAP); b.truncated = true; }
      return;
    }
    if (ev.type === 'end') { this._endBlock(s, 'done', ev.exitCode); return; }
    if (ev.type === 'prompt') {
      s.retired = false;
      const answering = s.promptsDue > 0 || s.lateDue > 0;
      if (s.promptsDue > 0) s.promptsDue -= 1;
      else if (s.lateDue > 0) s.lateDue -= 1;
      if (s.promptsDue > 0) { s.promptSeen = true; this._armSettle(s); return; }
      this._atPrompt(s, !answering);
      return;
    }
    if (ev.type === 'start') {
      const at = this.now();
      s.atPrompt = false;
      s.lateDue = s.pendingRun ? 0 : s.promptsDue;
      s.promptsDue = 0;
      clearTimeout(s.settleTimer);
      s.blockSeq += 1;
      s.snap.commands = s.blockSeq;
      const runBy = s.pendingRun ? s.pendingRun.by : s.lastInputBy;
      const source = s.pendingRun ? s.pendingRun.source : 'person';
      s.block = { seq: s.blockSeq, command: ev.command, startedAt: at, out: '', bytes: 0, truncated: false, runBy, source, stopRequestedBy: null };
      const rec = store.startBlock({ sessionId: s.snap.id, seq: s.blockSeq, command: ev.command, cwd: s.cwdNow,
        runId: s.snap.runId, member: s.snap.member, runBy, source, now: at });
      store.recordAudit({ sessionId: s.snap.id, blockSeq: s.blockSeq, runId: s.snap.runId, actor: runBy, action: 'command', detail: ev.command, now: at });
      for (const w of s.startWaiters.splice(0)) w.res({ seq: s.blockSeq });
      this.emit('block', rec);
      this.emit('status', snapshot(s));
    }
  }

  _atPrompt(s, unasked) {
    clearTimeout(s.settleTimer);
    s.promptsDue = 0;
    s.atPrompt = true;
    for (const w of s.readyWaiters.splice(0)) w.res();
    if (unasked) for (const w of s.startWaiters.splice(0)) w.rej(codeError('NOT_STARTED', 'The shell did not start the command: the line ran nothing (a comment, an empty line, or a line bash could not parse; check its syntax).'));
  }

  _answersDue(s, n) {
    if (s.block) return;
    s.promptsDue += n;
    s.promptSeen = false;
    this._armSettle(s);
  }

  _armSettle(s) {
    clearTimeout(s.settleTimer);
    s.settleTimer = setTimeout(() => {
      s.lateDue += s.promptsDue;
      s.promptsDue = 0;
      if (s.promptSeen && s.snap.status === 'running') this._atPrompt(s, false);
    }, this.settleMs);
    s.settleTimer.unref?.();
  }

  async _winShell(s) {
    const pid = s.proc.pid;
    if (s.snap.shellKind !== 'bash' || !pid) return pid;
    if (s.proc.winShellPid && s.proc.winShellPid !== pid) return s.proc.winShellPid;
    s.winShellLookup ??= winShellPid(pid).finally(() => { s.winShellLookup = null; });
    const sp = await s.winShellLookup;
    // Why: Kept on the handle: the exit handler reads it there, or Git Bash commands outlive the server.
    if (sp && sp !== pid) s.proc.winShellPid = sp;
    return sp || pid;
  }

  _waitFor(list, ms, code, message) {
    return new Promise((res, rej) => {
      const w = { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } };
      const t = setTimeout(() => { const i = list.indexOf(w); if (i >= 0) list.splice(i, 1); rej(codeError(code, message)); }, ms);
      t.unref?.();
      list.push(w);
    });
  }

  _endBlock(s, status, exitCode) {
    const b = s.block;
    if (!b) return;
    s.block = null;
    clearTimeout(s.stopTimer);
    const final = b.stopRequestedBy ? 'stopped' : status;
    const rec = store.finishBlock({ sessionId: s.snap.id, seq: b.seq, status: final, exitCode, output: b.out, outputBytes: b.bytes,
      truncated: b.truncated, stoppedBy: b.stopRequestedBy, now: this.now() });
    this.emit('block', rec);
    this.emit('status', snapshot(s));
  }

  _onExit(s, { exitCode = null } = {}) {
    if (s.snap.status !== 'running') return;
    this._flush(s);
    clearTimeout(s.stopTimer);
    clearTimeout(s.settleTimer);
    if (s.block) {
      if (s.closing && !s.block.stopRequestedBy) s.block.stopRequestedBy = s.closing.by;
      this._endBlock(s, 'done', exitCode);
    }
    const at = this.now();
    const status = s.closing ? 'closed' : 'exited';
    Object.assign(s.snap, { status, exitCode, endedAt: iso(at), closedBy: s.closing?.by ?? null });
    store.endSession(s.snap.id, { status, exitCode, closedBy: s.snap.closedBy, now: at });
    store.recordAudit({ sessionId: s.snap.id, runId: s.snap.runId, actor: s.closing?.by ?? null, action: s.closing ? 'close' : 'exit',
      detail: s.closing?.reason ?? (exitCode == null ? null : `exit ${exitCode}`), now: at });
    this.writePidFile();
    this._evictEnded();
    this.emit('status', snapshot(s));
    for (const w of s.exitWaiters.splice(0)) w();
    for (const w of [...s.readyWaiters.splice(0), ...s.startWaiters.splice(0)]) w.rej(codeError('NO_SESSION', 'That terminal is not running.'));
  }

  _evictEnded() {
    const ended = [...this.sessions.values()].filter((s) => s.snap.status !== 'running')
      .sort((a, z) => (a.snap.endedAt || '').localeCompare(z.snap.endedAt || ''));
    for (const s of ended.slice(0, Math.max(0, ended.length - ENDED_KEEP))) this.sessions.delete(s.snap.id);
  }

  writePidFile() {
    const file = this.pidFile;
    if (!file) return;
    const rows = this.live().filter((s) => s.proc.pid).map((s) => ({ pid: s.proc.pid, ownerPid: process.pid, sessionId: s.snap.id,
      ...(s.snap.runId ? { instanceId: `term:${s.snap.runId}:${s.snap.id}` } : {}),
      ...(this.platform === 'win32' ? { shell: s.snap.shell } : {}) }));
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileAtomicSync(file, JSON.stringify(rows));
    // Why: A full disk throws here, and thrown from a shell exit event it would end the server.
    } catch {}
  }

  _watchFolders() {
    if (this._folderTimer) return;
    this._folderTimer = setInterval(() => this.checkFolders(), FOLDER_CHECK_MS);
    this._folderTimer.unref?.();
  }
}
