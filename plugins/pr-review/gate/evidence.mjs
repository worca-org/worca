import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { EVIDENCE_MAX_BYTES, evidenceSummary, parseEvidenceText } from '../ci/evidence/format.mjs';

export function readBounded(path, max = EVIDENCE_MAX_BYTES + 1) {
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
    throw e;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function readEvidence({ dir, head, required = false, criteriaDir = '', readFile = readBounded, log = () => {} }) {
  const opts = { required, criteriaDir };
  if (!dir) return { evidence: null, summary: evidenceSummary(null, { ...opts, available: false }) };
  let text;
  try {
    text = readFile(join(dir, 'evidence.json'));
  } catch (e) {
    log('warn', `evidence refused: ${e?.code ?? e?.message ?? 'unreadable'}`);
    const bad = { status: 'error', reason: 'invalid-evidence', checks: [] };
    return { evidence: null, summary: evidenceSummary(bad, { ...opts, available: true }) };
  }
  if (text === null || text === undefined) {
    return { evidence: null, summary: evidenceSummary(null, { ...opts, available: true }) };
  }
  const parsed = parseEvidenceText(text, { head });
  if (!parsed.ok) {
    log('warn', `evidence refused: ${parsed.error}`);
    const bad = { status: 'error', reason: 'invalid-evidence', checks: [] };
    return { evidence: null, summary: evidenceSummary(bad, { ...opts, available: true }) };
  }
  return { evidence: parsed.evidence, summary: evidenceSummary(parsed.evidence, { ...opts, available: true }) };
}

export const NOT_FULLY_CHECKED_REASONS = ['evidence', 'diff', 'result', 'held'];

export function notFullyCheckedOf({ liveRequired, summary, diffCut, held }) {
  const reasons = [];
  if ((liveRequired === true && !['passed', 'failed'].includes(summary?.status)) || summary?.counts?.notRun > 0 || summary?.counts?.notCompared > 0) reasons.push('evidence');
  if (diffCut?.count > 0) reasons.push('diff');
  if (held === true) reasons.push('held');
  return { notFullyChecked: reasons.length > 0, reasons };
}

export function checkedFrom(v) {
  const r = v?.reasons;
  const ok = typeof v?.notFullyChecked === 'boolean' && Array.isArray(r)
    && r.every((x) => NOT_FULLY_CHECKED_REASONS.includes(x)) && new Set(r).size === r.length && v.notFullyChecked === r.length > 0;
  return ok ? { notFullyChecked: v.notFullyChecked, reasons: [...r] } : { notFullyChecked: true, reasons: ['result'] };
}
