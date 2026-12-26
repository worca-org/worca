import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readJsonFile } from './json-file.mjs';
import { isObj } from '../shared/is.mjs';

export function briefMarker(text, name) {
  const prefix = `<!-- worca:${name}=`;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(prefix) && line.endsWith('-->')) return line.slice(prefix.length, -3).trim() || null;
  }
  return null;
}

async function readText(path) {
  try { return await readFile(path, 'utf8'); } catch { return ''; }
}

async function writeJson(path, doc) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
}

function surveyMember(status, role) {
  return { status, role, aliases: [], provides: [], 'consumes': [], notes: '' };
}

export async function writeMockSurvey({ briefPath, outPath }) {
  const extract = await readJsonFile(briefMarker(await readText(briefPath), 'extract'), null);
  const members = isObj(extract?.members) ? extract.members : {};
  const doc = { version: 1, members: {} };
  let investigated = 0;
  for (const key of Object.keys(members).sort()) {
    const needs = Array.isArray(members[key]?.needs) ? members[key].needs : [];
    if (needs.length) {
      investigated += 1;
      doc.members[key] = surveyMember('investigated', `Mock role for ${key}`);
    } else {
      doc.members[key] = surveyMember('skipped', '');
    }
  }
  await writeJson(outPath, doc);
  return { doc, investigated, skipped: Object.keys(doc.members).length - investigated };
}

export async function writeMockUsage({ briefPath, outPath }) {
  const catalog = await readJsonFile(briefMarker(await readText(briefPath), 'catalog'), null);
  const keys = isObj(catalog?.members) ? Object.keys(catalog.members).sort() : [];
  const candidates = isObj(catalog?.candidates) ? catalog.candidates : {};
  const doc = { version: 1, members: {} };
  let uses = 0;
  for (const key of keys) {
    const list = (Array.isArray(candidates[key]) ? candidates[key] : []).filter((c) => isObj(c)
      && typeof c.entry === 'string' && typeof c.file === 'string' && Number.isInteger(c.line) && typeof c.match === 'string');
    doc.members[key] = {
      status: 'investigated',
      uses: list.map((c) => ({ entry: c.entry, file: c.file, line: c.line, match: c.match })),
      rejected: [],
      other: [],
    };
    uses += list.length;
  }
  await writeJson(outPath, doc);
  return { doc, uses };
}

export async function writeMockSynthesis({ briefPath, outPath }) {
  const map = await readJsonFile(briefMarker(await readText(briefPath), 'map'), null);
  const members = (Array.isArray(map?.members) ? map.members : []).filter((m) => isObj(m) && typeof m.key === 'string' && m.key);
  const roles = {};
  for (const m of members) if (!(typeof m.role === 'string' && m.role.trim())) roles[m.key] = `Mock role for ${m.key}`;
  const doc = { version: 1, overview: `Mock overview of ${members.length} projects.`, roles, coordination: [], orderNotes: '' };
  await writeJson(outPath, doc);
  return { doc };
}
