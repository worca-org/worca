import { join } from 'node:path';
import {
  memoryRoot, listMemory, readMemory, writeMemory, removeMemory, renderMemoryFile, MEMORY_NAME_HELP, flattenLine, isHeldSource,
  GLOBAL_SCOPE, projectScope, scopeKey, MemoryError, parseMemoryFile, readPastNotes, hashText, NO_NOTE,
} from '../memory-store.mjs';
import { mountDirs, withStoreLock, refreshMount } from '../memory-sync.mjs';
import { memoryCaps } from '../settings.mjs';
import { listProjects, worcaHome } from '../projects.mjs';
import { PROJECT_KEY_RE } from '../store.mjs';
import { readOnlyForAgents } from '../agent-user.mjs';
import { holdsMark, restoreMarks } from './mask-guard.mjs';
import { mountTeamLayer, refreshTeamLayerSoon, teamListing, readTeamNote, readTeamSnapshot, isTeamMemoryOn, teamMemoryLoadOf, memoryLoadPlan, memoryLoadPlans, loadFilteredDirs } from '../memory-team.mjs';

async function projectByKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const p = (await listProjects()).find((x) => x && x.key === key);
  return p ? { key: p.key, name: p.name || '', path: p.path } : null;
}

async function loadedLocalNames(scope) {
  if (scope?.kind !== 'project' || teamMemoryLoadOf(scope.projectKey) !== 'team') return null;
  return (await memoryLoadPlan(scope.projectKey)).localNames;
}

async function readForAgents(scope, name) {
  const f = await readMemory(memoryRoot(), scope, name);
  return f && !isHeldSource(f.meta.source) ? f : null;
}

async function notesChatCanRead(scope, source) {
  const text = ({ meta, body }) => ({ description: meta.description, body });
  const known = [];
  const all = [];
  const stale = [];
  for (const sc of [GLOBAL_SCOPE, ...(await listProjects()).filter((p) => p?.key).map((p) => projectScope(p.key))]) {
    const loaded = await loadedLocalNames(sc);
    const local = new Map();
    for (const { name } of await listMemory(memoryRoot(), sc, { forAgents: true })) {
      const f = await readForAgents(sc, name);
      if (f) local.set(name, text(f));
    }
    const past = await readPastNotes(memoryRoot(), sc, { source });
    const team = sc.kind === 'project' && isTeamMemoryOn(sc.projectKey)
      ? Object.entries((await readTeamSnapshot(sc.projectKey))?.notes || {}).map(([name, n]) => [name.toLowerCase(), text(parseMemoryFile(n.text))]) : [];
    all.push(...local.values(), ...past.map(text), ...team.map(([, t]) => t));
    if (scopeKey(sc) !== scopeKey(scope)) continue;
    const seen = [...local].filter(([name]) => !loaded || loaded.has(name));
    const names = new Set(seen.map(([name]) => name.toLowerCase()));
    stale.push(...past.filter((n) => !n.by && local.has(n.name)).map(text));
    known.push(...seen.map(([, t]) => t), ...past.filter((n) => n.by).map(text), ...team.filter(([name]) => !names.has(name)).map(([, t]) => t));
  }
  return { known, all, stale };
}

const HIDDEN = 'a redacted value (such as ***#1f3a9c20 or <redacted#1f3a9c20>) stands for a credential this chat cannot see';
const PAGE = 'ask the user to edit the note on the Memory page';
const MASKED = Object.freeze({
  untagged: `${HIDDEN}, and this text holds one without its tag. Read the note again with read_memory and send every mark back exactly as it stands there, tag included, or ${PAGE}. To add text to the note, use mode "append" with the new text only`,
  broken: `${HIDDEN}, and the text right before or after one is not as read_memory returned it. Send the mark back with what it is attached to (a prefix such as ghp_, a private key's BEGIN and END lines), or ${PAGE}`,
  unknown: `${HIDDEN}, and one here stands for nothing in this memory any more. Read the note again with read_memory and send its marks back as they stand there, or ${PAGE}`,
  changed: `${HIDDEN}, in a note that changed since you read it. Read that note again with read_memory and make your change to the text it has now, or ${PAGE}`,
  elsewhere: `${HIDDEN}, in a note this one cannot take it from (another project's, the global memory's, or one that somebody else changed or removed). Leave it out of this note, and ask the user to add it on the Memory page`,
});

async function keepHidden(scope, own, fields, source) {
  if (!holdsMark(fields)) return fields;
  const from = await notesChatCanRead(scope, source);
  const r = restoreMarks(fields, own ? { description: own.meta.description, body: own.body } : null, from);
  if (r.ok) return r.value;
  throw new MemoryError('EMASKED', `memory: ${MASKED[r.why]}`);
}

async function whileUnchanged(save, tries = 3) {
  for (let left = tries - 1; ; left--) {
    try { return await save(); } catch (err) { if (err?.code !== 'ESTALE' || !left) throw err; }
  }
}

export function defaultMemoryDeps({ threadId }) {
  const source = `ask:${threadId || 'unknown'}`;
  return {
    memory: {
      projectByKey,
      list: async (scope) => {
        const only = await loadedLocalNames(scope);
        return (await listMemory(memoryRoot(), scope, { forAgents: true })).filter((e) => !only || only.has(e.name));
      },
      read: async (scope, name) => {
        const only = await loadedLocalNames(scope);
        return only && !only.has(name) ? null : readForAgents(scope, name);
      },
      remember: (scope, { name: asked, body: sent, description: sentHook, paths, mode = 'replace' }) => withStoreLock(memoryRoot(), () => whileUnchanged(async () => {
        const stored = await readMemory(memoryRoot(), scope, asked);
        const local = stored && !isHeldSource(stored.meta.source) ? stored : null;
        const teamNote = scope?.kind === 'project' ? await readTeamNote(scope.projectKey, asked).catch(() => null) : null;
        const team = local ? null : teamNote;
        const only = teamNote && local ? await loadedLocalNames(scope) : null;
        const shown = team || (only && !only.has(asked) ? teamNote : null);
        const { body, description } = await keepHidden(scope, shown || local, { body: sent, description: sentHook }, source);
        const name = team ? team.name : asked;
        // Never the team's transport extras (`author`, `teamFormat`), but its `roles`: they are the note's, and without
        // them the share would unscope it.
        const existing = local || (team ? { meta: { ...team.meta, extra: team.meta.extra?.roles ? { roles: team.meta.extra.roles } : {} }, body: team.body } : null);
        const meta = {
          name,
          description: description == null ? (existing?.meta.description || '') : String(description),
          paths: paths == null ? (existing?.meta.paths || []) : paths,
          extra: existing?.meta.extra || {},
        };
        const nextBody = mode === 'append' && existing ? `${existing.body.trimEnd()}\n\n${String(body).trim()}\n` : String(body);
        const caps = memoryCaps(scope && scope.kind === 'project' ? { projectKey: scope.projectKey } : null);
        const teamHook = team && description == null ? flattenLine(team.meta.description || '').trim().length : 0;
        const r = await writeMemory(memoryRoot(), scope, name, renderMemoryFile(meta, nextBody), { source, caps: teamHook > (caps?.hookMaxChars ?? 0) ? { ...caps, hookMaxChars: teamHook } : caps,
          expectHash: stored ? hashText(stored.text) : NO_NOTE });
        return { name, created: r.created, bytes: r.bytes };
      }, mode === 'append' ? 3 : 1)),
      forget: (scope, name) => withStoreLock(memoryRoot(), () => removeMemory(memoryRoot(), scope, name, { source })),
      listTeam: (projectKey) => teamListing(projectKey),
      readTeam: (projectKey, name) => readTeamNote(projectKey, name),
    },
  };
}

const MOUNT_MODES = { dirMode: 0o750, fileMode: 0o640 };

export function askMemoryMountBase(projectKey) { return join(worcaHome(), 'ask', 'memory', projectKey || 'global'); }

export async function refreshAskMemoryMount({ projectKey = null, projectName = null } = {}) {
  if (projectKey != null && !PROJECT_KEY_RE.test(projectKey)) throw new Error(`refreshAskMemoryMount: invalid projectKey ${JSON.stringify(projectKey)}`);
  const base = askMemoryMountBase(projectKey);
  const dirs = mountDirs({ members: projectKey ? [{ projectKey, projectName }] : [], isWorkspace: false });
  return withStoreLock(memoryRoot(), async () => {
    const chats = join(worcaHome(), 'ask');
    readOnlyForAgents(join(chats, 'memory'));
    const onError = (p, err) => console.warn(err?.code === 'ENAME'
      ? `[worca-ask] memory: ignoring ${JSON.stringify(p)}; ${MEMORY_NAME_HELP}`
      : `[worca-ask] memory mount: ${p} could not be refreshed (${err?.message || err}); the previous copy (if any) is served this turn`);
    const rules = join(base, '.claude', 'rules', 'worca');
    const plans = await memoryLoadPlans(dirs);
    const { files } = await refreshMount({ root: memoryRoot(), base: chats, mount: rules, dirs: loadFilteredDirs(dirs, plans), onError, ...MOUNT_MODES, role: 'ask' });
    // Why: A throw from here costs the turn its whole memory mount, the local notes too.
    if (projectKey) refreshTeamLayerSoon(projectKey);
    let team = 0;
    try { team = (await mountTeamLayer({ rules, base: chats, dirs, plans, modes: MOUNT_MODES, role: 'ask' })).reduce((n, t) => n + t.count, 0); }
    catch (err) { console.warn(`[worca-ask] team memory: team notes not mounted (${err?.message || err}); local memory is served this turn`); }
    return files + team ? base : null;
  });
}
