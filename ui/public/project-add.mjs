import { folderNote } from '../../src/shared/cli-finding.mjs';

export const PROBE_DEBOUNCE_MS = 150;

export function defaultAddMode({ asked = null, path = '', git = true } = {}) {
  if (asked === 'new' || asked === 'folder') return asked;
  if (asked === 'clone') return git ? 'clone' : 'new';
  return path ? 'folder' : 'new';
}

export function filesLabel(n, capped) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '';
  if (capped) return `${n}+ files`;
  return n === 1 ? '1 file' : `${n} files`;
}

const lastSegment = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p);

function rootAction(probe) {
  if (probe.partOf) return { kind: 'open', name: probe.partOf, label: `Open ${probe.partOf}` };
  if (probe.repoRoot) return { kind: 'add-root', path: probe.repoRoot, label: `Add ${lastSegment(probe.repoRoot)}` };
  return null;
}
const withAction = (m, a) => (a ? { ...m, action: a } : m);

function baseModel(probe, { git = true } = {}) {
  if (!probe || typeof probe !== 'object' || typeof probe.exists !== 'boolean') return { chips: [], refused: false, useGit: false };
  if (!probe.exists) return { chips: [{ text: 'Not found', tone: 'warn' }], refused: true, useGit: false };
  if (!probe.isDir) return { chips: [{ text: 'Not a folder', tone: 'warn' }], refused: true, useGit: false };
  if (probe.insideRepo) {
    const why = probe.partOf ? `Part of ${probe.partOf}` : 'Inside a git repository';
    return withAction({ chips: [{ kind: 'git', text: 'Git', tone: '' }, { text: why, tone: 'warn' }], refused: true, useGit: false }, rootAction(probe));
  }
  if (probe.nestedHint) {
    return withAction({ chips: [{ kind: 'git', text: 'Git', tone: '' }, { text: 'Nested repository', tone: 'warn' }],
      refused: false, useGit: false, note: probe.nestedHint }, rootAction(probe));
  }
  if (probe.vcs === 'git') return { chips: [{ kind: 'git', text: 'Git', tone: '' }], refused: false, useGit: false };
  const chips = [{ kind: 'folder', text: 'Folder', tone: '' }];
  if (git) chips.push({ text: 'No git', tone: '' });
  const files = filesLabel(probe.files, probe.filesCapped);
  if (files) chips.push({ text: files, tone: 'files' });
  return { chips, refused: false, useGit: !!git };
}

export function detectModel(probe, opts) {
  const model = baseModel(probe, opts);
  if (model.refused || !probe?.otherSide) return model;
  const note = [model.note, folderNote(probe.otherSide)].filter(Boolean).join(' ');
  return note ? { ...model, note } : model;
}
