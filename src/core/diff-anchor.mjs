import { splitPatchSections, patchIndex, sectionKey, parseFileSection, MAX_FILE_SECTION_CODE_UNITS } from '../shared/diff-view.mjs';
import { isSecretPath as isProtectedBasename } from './secret-paths.mjs';
import { GUARDRAIL_PRESETS } from './guardrails.mjs';

// Why: Never the run's own set: a run on the permissive guardrails would then show secret files here.
export const SECURE_PROTECTED_PATHS = Object.freeze([...GUARDRAIL_PRESETS.secure.protectedPaths]);

export class AnchorError extends Error {
  constructor(message) { super(message); this.name = 'AnchorError'; }
}

export function patchMembers(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!/^# \S/.test(line)) continue;
    const key = line.slice(2).trim();
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

function pick(index, member, path) {
  return index.get(sectionKey(member || null, path)) || null;
}

function findSection(text, member, path) {
  return pick(patchIndex(splitPatchSections(text)), member, path);
}

const unreadablePath = (p) => typeof p === 'string' && p.startsWith('"');

export function resolveAnchor(patchText, {
  project = null, path, side, line, protectedPaths = SECURE_PROTECTED_PATHS,
} = {}) {
  const text = String(patchText ?? '');
  const wantPath = typeof path === 'string' ? path.trim() : '';
  if (!wantPath) throw new AnchorError('path is required');
  if (side !== 'old' && side !== 'new') throw new AnchorError('side must be "old" (a removed line) or "new" (an added or context line)');
  const lineNo = Number(line);
  if (!Number.isSafeInteger(lineNo) || lineNo < 1) throw new AnchorError('line must be a positive integer');

  const members = patchMembers(text);
  const member = typeof project === 'string' ? project.trim() : '';
  if (members.length) {
    if (!member) throw new AnchorError(`this is a workspace run; name the member project (one of: ${members.join(', ')})`);
    if (!members.includes(member)) throw new AnchorError(`unknown member project "${member}" (members: ${members.join(', ')})`);
  } else if (member) {
    throw new AnchorError('this run has a single project; do not name a member project');
  }
  const scope = members.length ? member : null;

  const index = patchIndex(splitPatchSections(text));
  const guarded = (p) => !!p && isProtectedBasename(p, protectedPaths);
  const blocked = (s) => unreadablePath(s.path) || unreadablePath(s.oldPath)
    || guarded(s.path) || guarded(s.oldPath);

  const section = pick(index, scope, wantPath);
  if (!section) {
    const holders = members.filter((m) => {
      if (m === member) return false;
      const s = pick(index, m, wantPath);
      return !!s && !blocked(s);
    });
    throw new AnchorError(holders.length
      ? `"${wantPath}" is not in ${member}'s diff (it is in: ${holders.join(', ')})`
      : `"${wantPath}" is not a file of this run's diff`);
  }
  if (unreadablePath(section.path) || unreadablePath(section.oldPath)) {
    throw new AnchorError(`"${wantPath}" has a git-quoted name this run's patch cannot resolve; it cannot be checked against the protected-path rules, so no comment is stored for it`);
  }
  if (guarded(section.path) || guarded(section.oldPath)) {
    throw new AnchorError(`"${wantPath}" is a protected path; comments are not stored for credential files`);
  }
  const parsed = parseFileSection(section.raw);
  if (parsed.binary || !parsed.hunks.length) throw new AnchorError(`"${wantPath}" has no textual diff to anchor to`);
  let lastNo = 0;
  for (const hunk of parsed.hunks) {
    for (const row of hunk.lines) {
      const no = side === 'old' ? row.oldNo : row.newNo;
      if (no === lineNo) {
        return { project: scope, path: wantPath, oldPath: section.oldPath ?? null, side, line: lineNo, lineText: row.text };
      }
      if (no != null && no > lastNo) lastNo = no;
    }
  }
  throw new AnchorError(parsed.truncated && lineNo > lastNo
    ? `"${wantPath}" has no ${side}-side line ${lineNo} in the first ${MAX_FILE_SECTION_CODE_UNITS} characters of its diff; that is as far as this file's section is read here (it stops at ${side}-side line ${lastNo}), so a line beyond the cap cannot be anchored even though get_run_diff can page to it`
    : `"${wantPath}" has no ${side}-side line ${lineNo} in this run's diff`);
}

export function protectedSectionKeys(patchText, protectedPaths = SECURE_PROTECTED_PATHS) {
  const guarded = (p) => !!p && isProtectedBasename(p, protectedPaths);
  const out = [];
  for (const s of splitPatchSections(String(patchText ?? ''))) {
    if (!s.path) continue;
    if (unreadablePath(s.path) || unreadablePath(s.oldPath) || guarded(s.path) || guarded(s.oldPath)) {
      out.push(sectionKey(s.project || null, s.path));
    }
  }
  return out;
}

// Why: These rows can hold secrets as they stand in the file: the caller has to redact them before a model reads them.
export function hunkContext(patchText, { project = null, path, side, line } = {}, radius = 3) {
  const text = String(patchText ?? '');
  const members = patchMembers(text);
  const section = findSection(text, members.length ? (project || '') : null, String(path ?? ''));
  if (!section) return [];
  const parsed = parseFileSection(section.raw);
  const lineNo = Math.trunc(Number(line));
  const sign = (kind) => (kind === 'add' ? '+' : kind === 'del' ? '-' : ' ');
  for (const hunk of parsed.hunks) {
    const at = hunk.lines.findIndex((r) => (side === 'old' ? r.oldNo : r.newNo) === lineNo);
    if (at < 0) continue;
    const from = Math.max(0, at - radius);
    const to = Math.min(hunk.lines.length, at + radius + 1);
    return hunk.lines.slice(from, to).map((r) => `${sign(r.kind)}${r.text}`);
  }
  return [];
}
