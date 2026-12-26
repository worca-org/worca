import { lstatSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readMcpStore, withMcpLock, assignBases, removeServerEverywhere, migrateServerFields, removeSkillEverywhere, mcpDir, McpStoreError } from './store.mjs';
import { canonicalJson } from './definitions.mjs';
import { inspectSkillDir, isValidSkillFolderName } from '../skills-registry/inspect.mjs';

function membershipsOf(snap, match) {
  const out = [];
  for (const [setId, set] of Object.entries(snap.sets)) {
    for (const m of set.members) if (match(m.server)) out.push({ setId, name: set.name, server: m.server, values: m.values || {} });
  }
  for (const t of Object.values(snap.teams)) {
    for (const [server, m] of Object.entries(t.members)) if (match(server)) out.push({ setId: t.id, name: t.name, server, values: m.values || {} });
  }
  return out;
}

export function mcpFootprint(snap, match) {
  const ms = membershipsOf(snap, match);
  return { ids: [...new Set(ms.map((m) => m.server))].sort(), sets: [...new Set(ms.map((m) => m.name))].sort() };
}

export async function assignPluginBases(plugin, mcpServers) {
  const ids = Object.keys(mcpServers).map((n) => `plugin:${plugin}/${n}`);
  if (!ids.length) return;
  try { await assignBases(ids); } catch (err) {
    console.warn(`[plugin-store] ${plugin}: MCP server names not saved (${err?.message || err}); the next reconcile retries`);
  }
}

export async function checkMcpStoreWritable(plugin) {
  const file = join(mcpDir(), 'sets.json');
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err?.code === 'ENOENT' && !lstatSync(file, { throwIfNoEntry: false })) return;
    throw new McpStoreError(409, `MCP registry file mcp/sets.json cannot be read (${err?.code || err}); fix it or remove it`);
  }
  if (!text.includes(`plugin:${plugin}`) && !text.includes('\\')) return;
  if ((await readMcpStore()).newer) return;
  await withMcpLock(async () => {});
}

export async function removePluginServers(plugin) {
  const prefix = `plugin:${plugin}/`;
  for (const id of mcpFootprint(await readMcpStore(), (id) => id.startsWith(prefix)).ids) {
    await removeServerEverywhere(id);
  }
}

const redKey = (d) => canonicalJson({
  type: d.type, start: [d.command ?? null, d.args ?? [], d.url ?? null, d.headers ?? {}, d.env ?? {}],
  fields: [...d.fields].sort((a, b) => (a.key < b.key ? -1 : 1)).map((f) => [f.key, f.default ?? null, f.secret, f.required]),
});

export function mcpServerDelta(pin, cand) {
  return {
    newMcpServers: Object.keys(cand).filter((n) => !Object.hasOwn(pin, n)).sort(),
    removedMcpServers: Object.keys(pin).filter((n) => !Object.hasOwn(cand, n)).sort(),
    changedMcpServers: Object.keys(cand).filter((n) => Object.hasOwn(pin, n) && redKey(pin[n]) !== redKey(cand[n])).sort(),
  };
}

function mcpUpdateLines(plugin, pin, cand, delta, snap) {
  const id = (n) => `plugin:${plugin}/${n}`;
  const names = (ms) => ms.map((m) => m.name).sort().join(', ');
  const secretsOf = (setId, sid) => (Object.hasOwn(snap.secrets, setId) && Object.hasOwn(snap.secrets[setId], sid)
    ? snap.secrets[setId][sid] : {});
  const lines = delta.newMcpServers.map((n) => ({ red: false, text: `new MCP server: ${n}` }));
  for (const n of delta.removedMcpServers) {
    const ms = membershipsOf(snap, (x) => x === id(n));
    lines.push(ms.length
      ? { red: true, text: `MCP SERVER REMOVED: ${n}; leaves ${names(ms)} with its values, secrets and test results` }
      : { red: false, text: `removed MCP server: ${n}` });
  }
  for (const n of delta.changedMcpServers) {
    const ms = membershipsOf(snap, (x) => x === id(n));
    const old = Object.fromEntries(pin[n].fields.map((f) => [f.key, f]));
    const moved = cand[n].fields.filter((f) => !f.secret && Object.hasOwn(old, f.key)
      && (old[f.key].default ?? null) !== (f.default ?? null)).map((f) => f.key);
    const holders = ms.filter((m) => Object.keys(secretsOf(m.setId, id(n))).length);
    const followers = ms.filter((m) => moved.some((k) => !Object.hasOwn(m.values, k)));
    lines.push({ red: true, text: `MCP SERVER CHANGED: ${n}`
      + (holders.length ? `; secrets held in ${names(holders)}` : '')
      + (followers.length ? `; follows the new default in ${names(followers)}` : '') });
    for (const f of cand[n].fields) {
      if (!f.required || f.default !== undefined) continue;
      const o = Object.hasOwn(old, f.key) && old[f.key].secret === f.secret ? old[f.key] : null;
      if (o && o.required && o.default === undefined) continue;
      const kept = (m) => !!o && Object.hasOwn(f.secret ? secretsOf(m.setId, id(n)) : m.values, f.key);
      const skipped = ms.filter((m) => !kept(m));
      if (skipped.length) lines.push({ red: true, text: `${n}: new required field ${f.label}; skipped in ${names(skipped)} until filled` });
    }
  }
  return lines;
}

function skillMembershipsOf(snap, match) {
  const out = [];
  for (const set of Object.values(snap.sets)) for (const m of set.skills ?? []) if (match(m.skill)) out.push({ name: set.name, skill: m.skill });
  for (const t of Object.values(snap.teams)) for (const id of Object.keys(t.skills ?? {})) if (match(id)) out.push({ name: t.name, skill: id });
  return out;
}

export function skillFootprint(snap, match) {
  const ms = skillMembershipsOf(snap, match);
  return { ids: [...new Set(ms.map((m) => m.skill))].sort(), sets: [...new Set(ms.map((m) => m.name))].sort() };
}

function shippedSkills(versionDir) {
  const out = new Map();
  const dir = join(versionDir, 'skills');
  let ents;
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    if (!isValidSkillFolderName(d.name)) continue;
    if (d.isDirectory() && existsSync(join(dir, d.name, 'SKILL.md'))) out.set(d.name, join(dir, d.name));
  }
  return out;
}

export function skillDelta(pinDir, candDir) {
  const pin = shippedSkills(pinDir);
  const cand = shippedSkills(candDir);
  const changedSkills = [];
  const addedScripts = {};
  for (const [n, dir] of cand) {
    if (!pin.has(n)) continue;
    const a = inspectSkillDir(pin.get(n), { name: n });
    const b = inspectSkillDir(dir, { name: n });
    if (a.hash === b.hash && (a.problems.length === 0) === (b.problems.length === 0)) continue;
    changedSkills.push(n);
    const more = b.scripts.filter((x) => !a.scripts.includes(x)).length;
    if (more) addedScripts[n] = more;
  }
  return {
    newSkills: [...cand.keys()].filter((n) => !pin.has(n)).sort(),
    removedSkills: [...pin.keys()].filter((n) => !cand.has(n)).sort(),
    changedSkills: changedSkills.sort(),
    addedScripts,
  };
}

export function skillUpdateLines(plugin, delta, snap) {
  const sets = (n) => skillFootprint(snap, (x) => x === `skill:plugin:${plugin}/${n}`).sets.join(', ');
  const plus = (n) => { const k = Object.hasOwn(delta.addedScripts ?? {}, n) ? delta.addedScripts[n] : 0; return k ? ` (+${k} script${k === 1 ? '' : 's'})` : ''; };
  const lines = delta.newSkills.map((n) => ({ red: false, text: `new skill: ${n}` }));
  for (const n of delta.removedSkills) {
    const held = sets(n);
    lines.push(held ? { red: true, text: `SKILL REMOVED: ${n}; leaves ${held}` } : { red: false, text: `removed skill: ${n}` });
  }
  for (const n of delta.changedSkills) {
    const held = sets(n);
    lines.push(held ? { red: true, text: `SKILL CHANGED: ${n}; in ${held}${plus(n)}` } : { red: false, text: `changed skill: ${n}${plus(n)}` });
  }
  return lines;
}

export async function removePluginSkills(plugin) {
  const prefix = `skill:plugin:${plugin}/`;
  for (const id of skillFootprint(await readMcpStore(), (id) => id.startsWith(prefix)).ids) await removeSkillEverywhere(id);
}

export async function mcpUpdatePreview(plugin, pin, cand, { pinDir = null, candDir = null } = {}) {
  const delta = mcpServerDelta(pin, cand);
  const snap = await readMcpStore();
  const skills = pinDir && candDir ? skillDelta(pinDir, candDir) : { newSkills: [], removedSkills: [], changedSkills: [], addedScripts: {} };
  return {
    ...delta, mcpLines: mcpUpdateLines(plugin, pin, cand, delta, snap),
    newSkills: skills.newSkills, removedSkills: skills.removedSkills, changedSkills: skills.changedSkills,
    skillLines: skillUpdateLines(plugin, skills, snap),
  };
}

// Why: updatePlugin deletes the version it just put live when this throws, so a failure only warns.
export async function applyMcpUpdate(plugin, pin, cand, { removedSkills = [] } = {}) {
  const delta = mcpServerDelta(pin, cand);
  try {
    for (const n of delta.removedMcpServers) await removeServerEverywhere(`plugin:${plugin}/${n}`);
    for (const n of delta.changedMcpServers) await migrateServerFields(`plugin:${plugin}/${n}`, pin[n], cand[n]);
  } catch (err) {
    console.warn(`[plugin-store] ${plugin}: MCP registry not updated (${err?.message || err})`);
  }
  // Why: Apart from the block above: a failed MCP write must not leave the removed skills in the sets.
  if (removedSkills.length) {
    try {
      const held = new Set(skillFootprint(await readMcpStore(), (id) => id.startsWith(`skill:plugin:${plugin}/`)).ids);
      for (const n of removedSkills) if (held.has(`skill:plugin:${plugin}/${n}`)) await removeSkillEverywhere(`skill:plugin:${plugin}/${n}`);
    } catch (err) {
      console.warn(`[plugin-store] ${plugin}: skills not removed from sets (${err?.message || err})`);
    }
  }
  await assignPluginBases(plugin, cand);
}
