import { readConfigPorts, paramValueError, MIN_TIMEOUT_MS } from './script-meta.mjs';
import { isObj } from '../is.mjs';

export const CASES_VERSION = 1;
export const MAX_CASES = 32;
export const MAX_CASE_NAME = 80;
export const MAX_CASE_INPUT_BYTES = 262144;
export const CASE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const EXPECT_VERDICTS = Object.freeze(['clean', 'blocking', 'error']);

const byteLength = (s) => new TextEncoder().encode(String(s)).length;

export function casePortSet(meta, kase) {
  const verdict = meta && meta.verdict ? meta.verdict : null;
  if (!meta || meta.ports !== 'config') {
    return {
      inputs: Array.isArray(meta && meta.inputs) ? meta.inputs : [],
      outputs: Array.isArray(meta && meta.outputs) ? meta.outputs : [],
      verdict,
    };
  }
  const raw = kase && kase.ports !== undefined && kase.ports !== null ? kase.ports : meta.defaultPorts;
  const { ports, errors } = readConfigPorts(raw, { hasVerdict: !!verdict });
  if (!ports) return { errors };
  return { inputs: ports.inputs, outputs: ports.outputs, verdict };
}

export function normalizeCases(raw, meta, { shipped = false, lenient = false } = {}) {
  const errors = [];
  const cases = [];
  if (raw === undefined || raw === null) return { cases, errors };
  if (!isObj(raw)) {
    errors.push('cases file must be an object { version: 1, cases: [...] }');
    return { cases, errors };
  }
  if (raw.version !== CASES_VERSION) errors.push(`cases file requires version ${CASES_VERSION}`);
  if (!Array.isArray(raw.cases)) {
    errors.push('cases must be an array');
    return { cases, errors };
  }
  if (raw.cases.length > MAX_CASES) errors.push(`at most ${MAX_CASES} cases (got ${raw.cases.length})`);
  const key = typeof (meta && meta.key) === 'string' ? meta.key : '';
  const declared = new Map((Array.isArray(meta && meta.params) ? meta.params : []).filter(Boolean).map((p) => [p.id, p]));
  const seen = new Set();

  for (let i = 0; i < raw.cases.length && cases.length < MAX_CASES; i += 1) {
    const kase = raw.cases[i];
    if (!isObj(kase)) { errors.push(`cases[${i}]: each case must be an object`); continue; }
    const id = typeof kase.id === 'string' ? kase.id.trim() : '';
    if (!CASE_ID_RE.test(id)) { errors.push(`cases[${i}]: bad case id "${id}"`); continue; }
    if (seen.has(id)) { errors.push(`cases[${i}]: duplicate case id "${id}"`); continue; }
    seen.add(id);
    const before = errors.length;
    const bad = (msg) => errors.push(`case "${id}": ${msg}`);

    let name = id;
    if (kase.name !== undefined && kase.name !== null) {
      if (typeof kase.name !== 'string') bad('name must be a string');
      else if (kase.name.trim().length > MAX_CASE_NAME) bad(`name must be ${MAX_CASE_NAME} characters or fewer`);
      else name = kase.name.trim() || id;
    }

    let ownPorts = null;
    if (meta && meta.ports === 'config') {
      if (kase.ports !== undefined && kase.ports !== null && !isObj(kase.ports)) {
        bad('ports must be an object { inputs: [...], outputs: [...] }');
      } else if (isObj(kase.ports)) ownPorts = kase.ports;
    } else if (kase.ports !== undefined && kase.ports !== null && !lenient) {
      bad('ports is only legal for a script that declares ports: "config"');
    }
    let set = casePortSet(meta, { ports: ownPorts });
    if (set.errors && lenient && ownPorts) set = casePortSet(meta, {});
    if (set.errors) for (const e of set.errors) bad(e);
    const inPorts = new Map((set.inputs || [])
      .filter((p) => p && !p.synthetic && p.id !== 'await').map((p) => [p.id, p]));
    const outIds = new Set((set.outputs || []).map((p) => p && p.id).filter(Boolean));

    const params = {};
    if (kase.params !== undefined && kase.params !== null) {
      if (!isObj(kase.params)) bad('params must be an object');
      else {
        for (const [pid, value] of Object.entries(kase.params)) {
          const d = declared.get(pid);
          if (!d) {
            if (lenient) continue;
            bad(`unknown param "${pid}"; script "${key}" declares ${declared.size ? [...declared.keys()].join(', ') : 'no params'}`);
            continue;
          }
          const why = paramValueError(d, value);
          if (why) { if (!lenient) bad(`param "${pid}" ${why}`); }
          else params[pid] = value;
        }
      }
    }

    const inputs = {};
    if (kase.inputs !== undefined && kase.inputs !== null) {
      if (!isObj(kase.inputs)) bad('inputs must be an object keyed by input port id');
      else {
        for (const [pid, spec] of Object.entries(kase.inputs)) {
          const port = inPorts.get(pid);
          if (!port) { if (!lenient) bad(`"${pid}" is not an input port of script "${key}"`); continue; }
          if (!isObj(spec)) { bad(`input "${pid}" must be { text } or { fired: true }`); continue; }
          if (port.type === 'void') {
            if (spec.fired !== true) { if (!lenient) bad(`input "${pid}" is a void port; use { fired: true }`); }
            else inputs[pid] = { fired: true };
            continue;
          }
          if (typeof spec.text !== 'string') { if (!lenient) bad(`input "${pid}" must be { text }`); continue; }
          if (byteLength(spec.text) > MAX_CASE_INPUT_BYTES) { bad(`input "${pid}" is over ${MAX_CASE_INPUT_BYTES} bytes`); continue; }
          if (port.type === 'json') {
            try { JSON.parse(spec.text); } catch { if (!lenient) bad(`input "${pid}" is not valid JSON`); continue; }
          }
          inputs[pid] = { text: spec.text };
        }
      }
    }

    let cwd = { kind: 'scratch' };
    if (kase.cwd !== undefined && kase.cwd !== null) {
      if (!isObj(kase.cwd) || (kase.cwd.kind !== 'scratch' && kase.cwd.kind !== 'project')) {
        bad('cwd must be { kind: "scratch" } or { kind: "project", projectKey }');
      } else if (kase.cwd.kind === 'project') {
        const pk = typeof kase.cwd.projectKey === 'string' ? kase.cwd.projectKey.trim() : '';
        if (!pk) bad('cwd: a project folder needs a projectKey');
        else if (shipped) bad('a shipped case must run in the scratch folder');
        else cwd = { kind: 'project', projectKey: pk };
      }
    }

    let timeoutMs = null;
    if (kase.timeoutMs !== undefined && kase.timeoutMs !== null) {
      if (!Number.isInteger(kase.timeoutMs) || kase.timeoutMs < MIN_TIMEOUT_MS) {
        bad(`timeoutMs must be an integer >= ${MIN_TIMEOUT_MS}`);
      } else timeoutMs = kase.timeoutMs;
    }

    let expect = null;
    if (kase.expect !== undefined && kase.expect !== null) {
      if (!isObj(kase.expect)) bad('expect must be an object { verdict?, fired?, summaryIncludes? }');
      else {
        const e = {};
        if (kase.expect.verdict !== undefined) {
          if (!EXPECT_VERDICTS.includes(kase.expect.verdict)) bad(`expect.verdict must be one of ${EXPECT_VERDICTS.join(', ')}`);
          else e.verdict = kase.expect.verdict;
        }
        if (kase.expect.fired !== undefined) {
          const list = Array.isArray(kase.expect.fired) && kase.expect.fired.every((x) => typeof x === 'string')
            ? kase.expect.fired : null;
          if (!list) bad('expect.fired must be a list of output port ids');
          else {
            const kept = lenient ? list.filter((x) => outIds.has(x)) : list;
            const unknown = kept.filter((x) => !outIds.has(x));
            if (unknown.length) bad(`expect.fired names ${unknown.join(', ')}, which is not an output port`);
            else if (kept.length || kept.length === list.length) e.fired = [...kept];
          }
        }
        if (kase.expect.summaryIncludes !== undefined) {
          if (typeof kase.expect.summaryIncludes !== 'string' || !kase.expect.summaryIncludes) {
            bad('expect.summaryIncludes must be a non-empty string');
          } else e.summaryIncludes = kase.expect.summaryIncludes;
        }
        if (Object.keys(e).length) expect = e;
      }
    }

    if (errors.length !== before) continue;
    cases.push({
      id,
      name,
      params,
      ports: meta && meta.ports === 'config' ? { inputs: set.inputs, outputs: set.outputs } : null,
      inputs,
      cwd,
      timeoutMs,
      expect,
    });
  }
  return { cases, errors };
}

export function evaluateExpect(expect, result) {
  if (!isObj(expect)) return null;
  const diffs = [];
  const status = result && typeof result.status === 'string' ? result.status : 'nothing';
  if (expect.verdict !== undefined && expect.verdict !== status) diffs.push(`expected ${expect.verdict}, got ${status}`);
  if (Array.isArray(expect.fired)) {
    const want = [...new Set(expect.fired)].sort();
    const got = [...new Set(Array.isArray(result && result.fired) ? result.fired : [])].sort();
    if (want.length !== got.length || want.some((x, n) => x !== got[n])) {
      diffs.push(`expected fired ${want.join(', ') || '(none)'}, got ${got.join(', ') || '(none)'}`);
    }
  }
  if (typeof expect.summaryIncludes === 'string' && expect.summaryIncludes) {
    const summary = String((result && result.summary) || '');
    if (!summary.includes(expect.summaryIncludes)) diffs.push(`expected the summary to contain "${expect.summaryIncludes}"`);
  }
  return { pass: diffs.length === 0, diffs };
}
