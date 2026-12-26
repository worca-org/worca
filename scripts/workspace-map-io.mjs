import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { checkerCommand } from '../src/core/workspace-map/check-cli.mjs';

export function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function noBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export async function readJsonInput(input) {
  const path = input && typeof input.path === 'string' ? input.path : '';
  if (!path) return null;
  try {
    return JSON.parse(noBom(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

export async function writeText(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, 'utf8');
}

export async function writeJson(path, value) {
  await writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function outPath(outputs, id) {
  const path = outputs && outputs[id] && outputs[id].path;
  if (typeof path !== 'string' || !path) throw new Error(`output "${id}" has no path`);
  return path;
}

export function workspaceOf(ctx) {
  const ws = ctx && ctx.workspace;
  if (!isObj(ws) || !Array.isArray(ws.members)) return null;
  const str = (v) => (typeof v === 'string' && v ? v : '');
  const members = ws.members
    .filter((m) => isObj(m) && str(m.key) && (str(m.dir) || str(m.projectDir)))
    .map((m) => ({ key: m.key, name: str(m.name) || m.key, dir: str(m.dir) || m.projectDir, projectDir: str(m.projectDir) || m.dir,
      ...(m.workMode === 'folder' ? { workMode: 'folder' } : {}) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { id: str(ws.id) || null, name: str(ws.name) || null, members };
}

export function withDeadline(promise, ms, onTimeout = null) {
  let timer;
  const deadline = new Promise((res) => { timer = setTimeout(() => res(onTimeout), ms); });
  return Promise.race([Promise.resolve(promise), deadline]).finally(() => clearTimeout(timer));
}

export function checkerFor(kind, ref) {
  try {
    return String(checkerCommand(kind, { ref }));
  } catch {
    return '';
  }
}

export function briefHead(title, marker, ref, checker) {
  return `# ${title}\n<!-- worca:${marker}=${ref} -->\n<!-- worca:check=${checker} -->\n`;
}
