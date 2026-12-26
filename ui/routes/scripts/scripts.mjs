import { probePython, pythonRuntimeState } from '../../../src/core/graph/python-probe.mjs';
import { SCRIPT_KEY_RE, createScript, deleteScript, duplicateScript, listScripts, readScript, updateScript, writeCases } from '../../../src/core/script-store.mjs';
import { openRegularFile } from '../../../src/core/regular-file.mjs';
import { streamHandle } from '../../../src/core/stream-handle.mjs';
import { PORT_ID_RE } from '../../../src/shared/graph/constants.mjs';
import process from 'node:process';
import { badRequest } from '../http.mjs';

const STORE_ERROR_CODES = new Set(['NOT_FOUND', 'BAD_REQUEST', 'PLUGIN', 'BUILTIN', 'DUPLICATE', 'REFERENCED', 'JSON_UNREADABLE']);

export function register(app, ctx) {
async function stampRuntimeMissing(list) {
  if (!list.some((m) => m.runtime === 'python')) return list;
  const probe = await probePython();
  if (probe.ok) return list;
  return list.map((m) => (m.runtime === 'python' ? { ...m, runtimeMissing: true } : m));
}

app.get('/api/scripts', async (req, res) => {
  res.json({ scripts: await stampRuntimeMissing(await listScripts()) });
});

app.get('/api/scripts/runtimes', async (req, res) => {
  res.json({
    node: { ok: true, version: process.version },
    shell: { ok: true, path: process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh' },
    python: pythonRuntimeState(await probePython()),
  });
});

app.post('/api/scripts/bench', (req, res) => {
  const body = req.body || {};
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  res.json({ benchId: ctx.startScriptBench({ ...body, key }) });
});

app.post('/api/scripts/bench/stop', (req, res) => {
  const benchId = req.body && typeof req.body.benchId === 'string' ? req.body.benchId : '';
  const entry = benchId ? ctx.runs.get(benchId) : null;
  if (entry && entry.kind === 'scriptbench' && entry.orch && typeof entry.orch.stop === 'function') {
    try { entry.orch.stop(); } catch {}
    entry.status = 'stopped';
  }
  res.json({ ok: true });
});

app.get('/api/scripts/bench/:benchId/output/:port', async (req, res) => {
  const entry = ctx.runs.get(req.params.benchId);
  if (!entry || entry.kind !== 'scriptbench' || !entry.result) return res.status(404).json({ error: 'bench not found' });
  if (!PORT_ID_RE.test(req.params.port)) return res.status(404).json({ error: 'output not found' });
  const caseId = typeof req.query.caseId === 'string' ? req.query.caseId : '';
  const result = Array.isArray(entry.result.cases)
    ? (entry.result.cases.find((c) => c.caseId === caseId) || {}).result
    : entry.result;
  const out = result && result.outputs && Object.hasOwn(result.outputs, req.params.port) ? result.outputs[req.params.port] : null;
  if (!out || !out.path) return res.status(404).json({ error: 'output not found' });
  let fh;
  try { fh = await openRegularFile(out.path); } catch { return res.status(404).json({ error: 'output not found' }); }
  let size = 0;
  try { ({ size } = await fh.stat()); } finally { if (!size) await fh.close().catch(() => {}); }
  res.type('text/plain; charset=utf-8');
  if (!size) return res.send('');
  res.set('Content-Length', String(size));
  streamHandle(fh, res, { start: 0, end: size - 1 });
});


app.get('/api/scripts/:key', async (req, res) => {
  const key = req.params.key;
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  const data = await readScript(key);
  if (!data) return res.status(404).json({ error: 'script not found' });
  res.json({
    ...data.meta,
    source: data.source,
    sourceWin32: data.sourceWin32,
    sourcePath: data.sourcePath,
    sourceTruncated: data.sourceTruncated,
    cases: data.cases,
    userCases: data.userCases,
    casesWritable: data.casesWritable,
  });
});
const scriptError = (res, err) => {
  const code = err && err.code;
  return res
    .status(ctx.agentErrorStatus(code))
    .json({ error: STORE_ERROR_CODES.has(code) && err.message ? err.message : `the script store failed (${code || 'unknown error'})` });
};

app.post('/api/scripts', async (req, res) => {
  const body = req.body || {};
  try {
    const created = await createScript({ meta: body.meta, source: body.source, sourceWin32: body.sourceWin32, by: 'ui' });
    ctx.emitChanged('scripts-changed', 'created');
    res.status(201).json(created);
  } catch (err) {
    scriptError(res, err);
  }
});

app.put('/api/scripts/:key', async (req, res) => {
  const key = req.params.key;
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  const body = req.body || {};
  try {
    const updated = await updateScript(key, { meta: body.meta, source: body.source, sourceWin32: body.sourceWin32, by: 'ui' });
    ctx.emitChanged('scripts-changed', 'updated');
    res.json(updated);
  } catch (err) {
    scriptError(res, err);
  }
});

app.delete('/api/scripts/:key', async (req, res) => {
  const key = req.params.key;
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  try {
    const r = await deleteScript(key);
    ctx.emitChanged('scripts-changed', 'deleted');
    res.json(r);
  } catch (err) {
    scriptError(res, err);
  }
});

app.post('/api/scripts/:key/duplicate', async (req, res) => {
  const key = req.params.key;
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  const newKey = req.body && typeof req.body.newKey === 'string' ? req.body.newKey.trim() : '';
  if (!newKey) return badRequest(res, 'newKey is required');
  try {
    const copy = await duplicateScript(key, newKey, 'ui');
    ctx.emitChanged('scripts-changed', 'created');
    res.status(201).json(copy);
  } catch (err) {
    scriptError(res, err);
  }
});

app.put('/api/scripts/:key/cases', async (req, res) => {
  const key = req.params.key;
  if (!SCRIPT_KEY_RE.test(key)) return res.status(404).json({ error: 'script not found' });
  const cases = req.body && Array.isArray(req.body.cases) ? req.body.cases : null;
  if (!cases) return badRequest(res, 'cases must be an array');
  try {
    const r = await writeCases(key, cases);
    ctx.emitChanged('scripts-changed', 'cases');
    res.json(r);
  } catch (err) {
    scriptError(res, err);
  }
});
}
