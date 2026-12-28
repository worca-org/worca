import { lstatSync, readdirSync, watch } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { classifyDraftPath } from './draft.mjs';
import { isSectionId } from './ids.mjs';
import { errText } from '../../shared/error-text.mjs';

const LEAD_FILES = Object.freeze(['tokens.css', 'global.css']);
const SECTION_FILES = Object.freeze(['index.html', 'style.css', 'script.js']);

const fingerprint = (st) => `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
const sectionFiles = (id) => SECTION_FILES.map((f) => `sections/${id}/${f}`);

export function createWorkWatcher({ workDir, onLand, debounceMs = 150, maxWaitMs = 1000, watchImpl = watch, log = console.warn } = {}) {
  const folders = new Map();
  const seen = new Map();
  const pending = new Map();
  let rescanTimer = null;
  let started = false;
  let closed = false;
  let running = null;
  let followUp = null;

  const abs = (rel) => (rel ? join(workDir, ...rel.split('/')) : workDir);

  function land(rel, gone) {
    try {
      onLand(rel, { gone });
    } catch (err) {
      log(`[design] watch: landing ${rel} failed: ${errText(err)}`);
    }
  }

  function closeHandle(entry) {
    const h = entry.handle;
    entry.handle = null;
    try { h?.close(); } catch {}
  }

  function degrade(dirRel, entry, err) {
    if (folders.get(dirRel) !== entry) return;
    entry.degraded = true;
    closeHandle(entry);
    if (entry.logged) return;
    entry.logged = true;
    log(`[design] watch: ${dirRel || 'work'}/ is not watched (${err?.code ?? errText(err)}); rescans cover it`);
  }

  function watchFolder(dirRel, ino) {
    const had = folders.get(dirRel);
    if (had && had.ino === ino) return;
    if (had) closeHandle(had);
    const entry = { handle: null, ino, degraded: false, logged: false };
    folders.set(dirRel, entry);
    try {
      // Why: Never recursive: on Linux Node throws ENOSPC or EACCES where nothing catches it: the server ends.
      const handle = watchImpl(abs(dirRel), { persistent: false }, (_type, name) => onEvent(dirRel, entry, name));
      entry.handle = handle;
      handle.on('error', (err) => degrade(dirRel, entry, err));
    } catch (err) {
      degrade(dirRel, entry, err);
    }
  }

  function forget(dirRel) {
    const had = folders.get(dirRel);
    if (!had) return;
    closeHandle(had);
    folders.delete(dirRel);
  }

  function followFolder(dirRel) {
    let st;
    try {
      st = lstatSync(abs(dirRel));
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') forget(dirRel);
      return;
    }
    if (st.isDirectory()) watchFolder(dirRel, st.ino);
    else forget(dirRel);
  }

  function onEvent(dirRel, entry, name) {
    if (closed || folders.get(dirRel) !== entry) return;
    if (name == null || name === '') { scheduleRescan(); return; }
    const sub = String(name).replace(/\\/g, '/');
    const segs = sub.split('/');
    if (segs.some((s) => !s || s.startsWith('.'))) return;
    const rel = dirRel ? `${dirRel}/${sub}` : sub;
    if (rel === 'sections' || (dirRel === 'sections' && segs.length === 1 && isSectionId(sub))) {
      followFolder(rel);
      scheduleRescan();
      return;
    }
    if (classifyDraftPath(rel)) schedule(rel);
  }

  function scheduleRescan() {
    if (rescanTimer || closed) return;
    rescanTimer = setTimeout(() => { rescanTimer = null; void rescan(); }, debounceMs);
  }

  function schedule(rel) {
    let p = pending.get(rel);
    if (!p) {
      p = { trail: null, hard: setTimeout(() => fire(rel), maxWaitMs) };
      pending.set(rel, p);
    }
    clearTimeout(p.trail);
    p.trail = setTimeout(() => fire(rel), debounceMs);
  }

  function unschedule(rel) {
    const p = pending.get(rel);
    if (!p) return;
    clearTimeout(p.trail);
    clearTimeout(p.hard);
    pending.delete(rel);
  }

  function fire(rel) {
    if (!pending.has(rel)) return;
    unschedule(rel);
    void check(rel);
  }

  async function check(rel) {
    let st = null;
    try {
      st = await lstat(abs(rel));
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return 0;
    }
    if (closed) return 0;
    if (!st) {
      if (!seen.has(rel)) return 0;
      seen.delete(rel);
      land(rel, true);
      return 1;
    }
    if (!st.isFile()) return 0;
    const fp = fingerprint(st);
    if (seen.get(rel) === fp) return 0;
    seen.set(rel, fp);
    land(rel, false);
    return 1;
  }

  async function scanAll() {
    if (closed) return 0;
    const paths = new Set(LEAD_FILES);
    let names = null;
    try {
      names = (await readdir(abs('sections'))).sort();
    } catch {}
    if (closed) return 0;
    if (names) followFolder('sections');
    else names = [];
    const present = new Set();
    for (const name of names) {
      if (!isSectionId(name)) continue;
      const dirRel = `sections/${name}`;
      let st;
      try { st = await lstat(abs(dirRel)); } catch { continue; }
      if (closed) return 0;
      if (!st.isDirectory()) continue;
      present.add(dirRel);
      watchFolder(dirRel, st.ino);
      for (const rel of sectionFiles(name)) paths.add(rel);
    }
    for (const dirRel of [...folders.keys()]) {
      if (dirRel.startsWith('sections/') && !present.has(dirRel)) forget(dirRel);
    }
    for (const rel of seen.keys()) paths.add(rel);
    let n = 0;
    for (const rel of paths) n += await check(rel);
    return n;
  }

  function scanOnce() {
    const p = scanAll().catch((err) => {
      log(`[design] watch: rescan failed: ${errText(err)}`);
      return 0;
    });
    running = p;
    p.then(() => { if (running === p) running = null; });
    return p;
  }

  function rescan() {
    if (closed) return Promise.resolve(0);
    if (followUp) return followUp;
    if (running) {
      followUp = running.then(() => {
        followUp = null;
        return scanOnce();
      });
      return followUp;
    }
    return scanOnce();
  }

  function baseline(ids) {
    for (const rel of [...LEAD_FILES, ...ids.flatMap(sectionFiles)]) {
      try {
        const st = lstatSync(abs(rel));
        if (st.isFile()) seen.set(rel, fingerprint(st));
      } catch {}
    }
  }

  function sectionIds() {
    let names = [];
    try { names = readdirSync(abs('sections')).sort(); } catch { return []; }
    return names.filter((name) => {
      if (!isSectionId(name)) return false;
      try { return lstatSync(abs(`sections/${name}`)).isDirectory(); } catch { return false; }
    });
  }

  return {
    start() {
      if (started || closed) return;
      started = true;
      const ids = sectionIds();
      baseline(ids);
      followFolder('');
      followFolder('sections');
      for (const id of ids) followFolder(`sections/${id}`);
    },
    rescan,
    drop(sectionId) {
      forget(`sections/${sectionId}`);
      for (const rel of sectionFiles(sectionId)) {
        unschedule(rel);
        seen.delete(rel);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(rescanTimer);
      rescanTimer = null;
      for (const rel of [...pending.keys()]) unschedule(rel);
      for (const entry of folders.values()) closeHandle(entry);
      folders.clear();
    },
    get degraded() {
      for (const entry of folders.values()) if (entry.degraded) return true;
      return false;
    },
  };
}
