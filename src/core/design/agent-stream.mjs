import { createToolInputReader } from './tool-input.mjs';
import { classifyDraftPath, toWorkRel } from './draft.mjs';

const WRITE_TOOLS = new Set(['Write', 'Edit']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const SECTION_FILES = ['index.html', 'style.css', 'script.js'];
const LEAD_FILES = ['tokens.css', 'global.css'];
const SUMMARY_MAX = 200;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v ? v : null);
const statusFor = (name) => (WRITE_TOOLS.has(name) ? 'writing' : READ_TOOLS.has(name) ? 'reading' : null);
const inputPath = (input) => (isObj(input) ? (typeof input.file_path === 'string' ? input.file_path : input.path) : undefined);

function lastLine(text) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.length <= SUMMARY_MAX) return line;
    const c = line.charCodeAt(SUMMARY_MAX - 1);
    return line.slice(0, c >= 0xd800 && c <= 0xdbff ? SUMMARY_MAX - 1 : SUMMARY_MAX);
  }
  return '';
}

export function createAgentStream({ agentId, role, sectionId = null, cwd, workDir, realWorkDir, live, drafts, meter, readDisk, on = {} }) {
  const watched = live === 'watch';
  const readers = new Map();
  const tools = new Map();
  const touched = new Set();
  let status = null;
  let summary = '';
  let sawResult = false;
  let subtype = null;

  const call = (name, ...args) => {
    const fn = on[name];
    if (typeof fn !== 'function') return;
    try { fn(...args); } catch {}
  };
  const read = (path) => {
    try { const text = readDisk(path); return typeof text === 'string' ? text : null; } catch { return null; }
  };
  const setStatus = (s) => { if (s && s !== status) { status = s; call('status', s); } };
  const draws = (path) => {
    const c = classifyDraftPath(path);
    return !!c && (role !== 'builder' || c.sectionId === sectionId);
  };

  function land(path, text) {
    const t = typeof text === 'string' ? text : '';
    const rev = drafts.landed(path, t);
    call('file', path, t, rev);
  }

  function report(toolUseId, name, filePath) {
    const path = toWorkRel(filePath, { workDir, realWorkDir, cwd });
    if (toolUseId) tools.set(toolUseId, { name, path });
    call('tool', { name, path });
    if (!WRITE_TOOLS.has(name) || !classifyDraftPath(path)) return null;
    touched.add(path);
    return draws(path) ? path : null;
  }

  function toolInput(evt) {
    const id = str(evt.toolUseId);
    if (evt.phase === 'start') {
      setStatus(statusFor(evt.name));
      if (!id || !WRITE_TOOLS.has(evt.name) || readers.has(id) || tools.has(id)) return;
      const name = evt.name;
      readers.set(id, createToolInputReader({
        onField({ field, chunk, done }) {
          if (field !== 'file_path') { drafts.field({ toolUseId: id, field, chunk, done }); return; }
          const path = report(id, name, chunk);
          if (path) drafts.startTool({ toolUseId: id, agentId, name, path });
        },
      }));
      return;
    }
    const reader = id ? readers.get(id) : undefined;
    if (!reader) return;
    if (evt.phase === 'delta') reader.feed(evt.partialJson);
    else if (evt.phase === 'stop') { reader.end(); readers.delete(id); }
  }

  function wholeTool(c) {
    if (!isObj(c) || typeof c.name !== 'string') return;
    setStatus(statusFor(c.name));
    const id = str(c.toolUseId);
    if (id && tools.has(id)) return;
    const path = report(id, c.name, inputPath(c.input));
    if (path && !watched) drafts.applyWhole({ toolUseId: id, agentId, name: c.name, path, input: c.input });
  }

  function toolResult(evt) {
    for (const r of watched || !Array.isArray(evt.results) ? [] : evt.results) {
      const t = isObj(r) && str(r.toolUseId) ? tools.get(r.toolUseId) : undefined;
      if (t && WRITE_TOOLS.has(t.name) && draws(t.path)) land(t.path, read(t.path));
    }
    setStatus('thinking');
    call('tool', null);
  }

  return {
    onEvent(evt) {
      if (!isObj(evt) || evt.parentId != null) return;
      switch (evt.type) {
        case 'toolInput': if (!watched) toolInput(evt); return;
        case 'tool': for (const c of Array.isArray(evt.calls) ? evt.calls : []) wholeTool(c); return;
        case 'toolResult': toolResult(evt); return;
        case 'text':
          if (evt.from === 'assistant' && evt.delta !== true && typeof evt.text === 'string') {
            const line = lastLine(evt.text);
            if (line) summary = line;
          }
          return;
        case 'usage':
          meter.observe(evt);
          if (status === null || status === 'retrying') setStatus('thinking');
          call('usage');
          return;
        case 'retry': setStatus('retrying'); return;
        case 'session':
          meter.observe(evt);
          if (str(evt.sessionId)) call('session', evt.sessionId);
          return;
        case 'result': {
          sawResult = true;
          subtype = str(evt.subtype);
          const usd = meter.observe(evt);
          call('book', usd ?? null);
          return;
        }
        default:
      }
    },
    finish() {
      if (watched) return;
      const expected = role === 'lead' ? LEAD_FILES : SECTION_FILES.map((f) => `sections/${sectionId}/${f}`);
      for (const path of new Set([...expected, ...touched])) {
        if (!draws(path)) continue;
        const text = read(path);
        if (text === null && !touched.has(path)) continue;
        land(path, text);
      }
    },
    summary: () => summary,
    sawResult: () => sawResult,
    resultSubtype: () => subtype,
  };
}
