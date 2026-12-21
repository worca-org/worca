// src/core/ask/memory-deps.mjs
// The dep bundle of the memory tools (agent-memory-design.md §9.1; P2 amendment B3) — reads AND
// writes under ONE namespaced sub-object, exactly like worktree-deps.mjs / comment-deps.mjs.
// Deliberately separate from tool-deps.mjs, whose source is pinned read-only. Everything goes
// through src/core/memory-store.mjs (validation, frontmatter repair, caps, snapshots, counters),
// so the MCP path and the REST path share one writer. Also the chat's --add-dir memory mount.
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

/** {key, name, path} for a registered project key, or null. */
async function projectByKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const p = (await listProjects()).find((x) => x && x.key === key);
  return p ? { key: p.key, name: p.name || '', path: p.path } : null;
}

/** The local notes a project scope loads, or null when every one does (memoryLoadPlan). */
async function loadedLocalNames(scope) {
  if (scope?.kind !== 'project' || teamMemoryLoadOf(scope.projectKey) !== 'team') return null;
  return (await memoryLoadPlan(scope.projectKey)).localNames;
}

/** A store file Chat may see: a held one (a sandbox run's, memory-store isHeldSource) is not there for it. */
async function readForAgents(scope, name) {
  const f = await readMemory(memoryRoot(), scope, name);
  return f && !isHeldSource(f.meta.source) ? f : null;
}

/**
 * The notes a hidden value may come from, for a write in `scope` (restoreMarks): `known`, this scope's notes, its team's,
 * and what this chat's own changes replaced or removed there, since a chat that forgets a note to save it under another
 * name still holds the old text; `stale`, what a note there held before somebody else changed it; `all`, every note of
 * every scope and every kept snapshot. Of a local and a team note with
 * one name only the one read_memory shows is known.
 */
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

/** Why remember refused a redaction mark, and what works instead. */
const HIDDEN = 'a redacted value (such as ***#1f3a9c20 or <redacted#1f3a9c20>) stands for a credential this chat cannot see';
const PAGE = 'ask the user to edit the note on the Memory page';
const MASKED = Object.freeze({
  untagged: `${HIDDEN}, and this text holds one without its tag. Read the note again with read_memory and send every mark back exactly as it stands there, tag included, or ${PAGE}. To add text to the note, use mode "append" with the new text only`,
  broken: `${HIDDEN}, and the text right before or after one is not as read_memory returned it. Send the mark back with what it is attached to (a prefix such as ghp_, a private key's BEGIN and END lines), or ${PAGE}`,
  unknown: `${HIDDEN}, and one here stands for nothing in this memory any more. Read the note again with read_memory and send its marks back as they stand there, or ${PAGE}`,
  changed: `${HIDDEN}, in a note that changed since you read it. Read that note again with read_memory and make your change to the text it has now, or ${PAGE}`,
  elsewhere: `${HIDDEN}, in a note this one cannot take it from (another project's, the global memory's, or one that somebody else changed or removed). Leave it out of this note, and ask the user to add it on the Memory page`,
});

/**
 * read_memory hides credentials, so what the chat sends back can hold a mark where the note holds the value. The tag in the
 * mark says which value it is, so it goes back in wherever the chat moved the line: from this note, or from any other of
 * the scope (a note saved under a new name). A mark that cannot be filled in is refused, or it would replace the value;
 * one that hides nothing passes. `own`: the note this write replaces, as read_memory shows it.
 */
async function keepHidden(scope, own, fields, source) {
  if (!holdsMark(fields)) return fields;
  const from = await notesChatCanRead(scope, source);
  const r = restoreMarks(fields, own ? { description: own.meta.description, body: own.body } : null, from);
  if (r.ok) return r.value;
  throw new MemoryError('EMASKED', `memory: ${MASKED[r.why]}`);
}

/** Runs `save` again when the note changed between its read and its write (another process: the store lock is this one's):
 *  the second time it builds on the new text. A note that keeps changing is refused (ESTALE). */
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
      // A project whose team memory loads team notes only: its other local notes are not this chat's memory — never
      // listed, and read_memory of one reads the team's note of that name (memoryLoadPlan). Writes still reach them.
      // A held file (a sandbox run's) is never listed or read (readForAgents).
      list: async (scope) => {
        const only = await loadedLocalNames(scope);
        return (await listMemory(memoryRoot(), scope, { forAgents: true })).filter((e) => !only || only.has(e.name));
      },
      read: async (scope, name) => {
        const only = await loadedLocalNames(scope);
        return only && !only.has(name) ? null : readForAgents(scope, name);
      },
      /** Compose + write one file. Omitted description/paths keep the existing file's values (an
       *  omission never erases); `append` joins the bodies with one blank line (replace on a new
       *  file). Read-compose-write under the store lock (I2-#13) so two turns of THIS process
       *  cannot lose an append. A write from another process (an MCP child, a CLI run's sync-back) in
       *  between is found by the note's hash: an append is composed again on the new text, a replace
       *  is refused (ESTALE), since it was written from the text that is gone. */
      remember: (scope, { name: asked, body: sent, description: sentHook, paths, mode = 'replace' }) => withStoreLock(memoryRoot(), () => whileUnchanged(async () => {
        // A held file is not Chat's to build on: its text never rides into a file Chat writes (replaced, not appended).
        const stored = await readMemory(memoryRoot(), scope, asked);
        const local = stored && !isHeldSource(stored.meta.source) ? stored : null;
        // Team memory (phase 1a, D2): with no local copy, a teammate's note of that name IS the note this write changes
        // (read_memory shows it) — an omitted hook or paths keep the team's values and `append` adds under the team's
        // body; the write is then shared and replaces the team version for everyone. Never the team's extras (`author`).
        // Off, or no such team note: null — the behaviour before team memory. A case variant of the team's name writes
        // under the team's spelling: a new spelling would replace the team's note with this fragment (D4, D9).
        const teamNote = scope?.kind === 'project' ? await readTeamNote(scope.projectKey, asked).catch(() => null) : null;
        const team = local ? null : teamNote;
        const only = teamNote && local ? await loadedLocalNames(scope) : null;
        const shown = team || (only && !only.has(asked) ? teamNote : null);   // a project that loads team notes only shows the chat the team's text
        const { body, description } = await keepHidden(scope, shown || local, { body: sent, description: sentHook }, source);
        const name = team ? team.name : asked;
        const existing = local || (team ? { meta: { ...team.meta, extra: {} }, body: team.body } : null);
        const meta = {
          name,
          description: description == null ? (existing?.meta.description || '') : String(description),
          paths: paths == null ? (existing?.meta.paths || []) : paths,
          extra: existing?.meta.extra || {},
        };
        const nextBody = mode === 'append' && existing ? `${existing.body.trimEnd()}\n\n${String(body).trim()}\n` : String(body);
        const caps = memoryCaps(scope && scope.kind === 'project' ? { projectKey: scope.projectKey } : null);
        // D4: an omitted hook keeps the TEAM's whole, as a follow keeps it — clipped to this machine's cap, the write would
        // push the cut hook to everyone (refine cycle 8).
        const teamHook = team && description == null ? flattenLine(team.meta.description || '').trim().length : 0;
        const r = await writeMemory(memoryRoot(), scope, name, renderMemoryFile(meta, nextBody), { source, caps: teamHook > (caps?.hookMaxChars ?? 0) ? { ...caps, hookMaxChars: teamHook } : caps,
          expectHash: stored ? hashText(stored.text) : NO_NOTE });
        return { name, created: r.created, bytes: r.bytes };
      }, mode === 'append' ? 3 : 1)),
      // Under the store lock like remember: in relay mode this runs in the server, beside team memory's marker writes
      // (a marker write that read the note before this removal would put it back).
      forget: (scope, name) => withStoreLock(memoryRoot(), () => removeMemory(memoryRoot(), scope, name, { source })),
      /** Team memory (phase 1a): the opted-in project's teammates' notes — read-only views of the last fetch. */
      listTeam: (projectKey) => teamListing(projectKey),
      readTeam: (projectKey, name) => readTeamNote(projectKey, name),
    },
  };
}

/** The Ask memory mount's modes: readable by the agents' group, never writable by it (1.4). */
const MOUNT_MODES = { dirMode: 0o750, fileMode: 0o640 };

/** `<home>/ask/memory/<projectKey|global>` — the --add-dir base of one scope set. Never the cwd (one
 *  Claude Code project slug for every thread) and never under tmp/ (Read-denied there). `global` is a
 *  safe sentinel: a registry key is `<slug>-<8 hex>` (PROJECT_KEY_RE), so it can never be that word. */
export function askMemoryMountBase(projectKey) { return join(worcaHome(), 'ask', 'memory', projectKey || 'global'); }

/**
 * Refresh the chat's rules mount for one scope set (native-rules revision, D16): global + the
 * given project, written under `<base>/.claude/rules/worca/{global,project}/` — the layout the
 * CLI loads through `--add-dir <base>` + CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 (probes J/J2).
 * The writing is memory-sync's refreshMount (NON-destructive: files written atomically by name,
 * stale ones unlinked, dirs never removed — a turn already spawning on the same mount must not
 * read an empty dir; a file that cannot be written keeps its previous copy and is reported).
 * Serialised under the store lock so it never interleaves with an in-process sync or remember
 * (the MCP child writes from another process; whole-file atomic writes make that harmless).
 * `async` on purpose: the projectKey guard REJECTS rather than throwing at the call site.
 * @returns {Promise<string|null>} the base to pass as --add-dir, or null when the scope set holds
 *   no file (B33: nothing to load ⇒ the spawn stays byte-identical); the mount is emptied then.
 */
export async function refreshAskMemoryMount({ projectKey = null, projectName = null } = {}) {
  // A path segment: refuse anything but a registry-shaped key before a single mkdir (defence in
  // depth — today's only caller passes a resolved key; the shape store.mjs#projectKey produces and
  // the server's memory routes test). The rejection lands in the turn's catch.
  if (projectKey != null && !PROJECT_KEY_RE.test(projectKey)) throw new Error(`refreshAskMemoryMount: invalid projectKey ${JSON.stringify(projectKey)}`);
  const base = askMemoryMountBase(projectKey);
  const dirs = mountDirs({ members: projectKey ? [{ projectKey, projectName }] : [], isWorkspace: false });
  return withStoreLock(memoryRoot(), async () => {
    // 1.4: every pool user's agent reads ask/memory, so none may write it: what one person's agent changed there would
    // load as rules into another person's chat. Existing folders and files lose group write first (no folder can be
    // swapped while it is filled), and what this refresh makes is made without it.
    const chats = join(worcaHome(), 'ask');
    readOnlyForAgents(join(chats, 'memory'));
    // Two different failures reach ONE callback: a junk name / unreadable file in the STORE (the
    // listing, `listMemoryDir` → ENAME) and a mount target that could not be written (the rename).
    // Only the second has a "previous copy"; reporting a store name that way would promise a copy
    // that never existed and name a path the user cannot fix by retrying.
    const onError = (p, err) => console.warn(err?.code === 'ENAME'
      ? `[worca-ask] memory: ignoring ${JSON.stringify(p)}; ${MEMORY_NAME_HELP}`
      : `[worca-ask] memory mount: ${p} could not be refreshed (${err?.message || err}); the previous copy (if any) is served this turn`);
    const rules = join(base, '.claude', 'rules', 'worca');
    // What the project loads (team-memory-load-choice.md): every local note, or — team notes only — the ones that are
    // team notes. One plan for both halves of the mount.
    const plans = await memoryLoadPlans(dirs);
    // Notes kept for pipeline roles (`roles: reviewer`, #943) stay out of the chat; `roles: ask` ones load here only.
    const { files } = await refreshMount({ root: memoryRoot(), base: chats, mount: rules, dirs: loadFilteredDirs(dirs, plans), onError, ...MOUNT_MODES, role: 'ask' });
    // Team memory (phase 1a): the project's team folder (rules/team/), shadowed by same-named local notes; an opted-out
    // project's folder is emptied. The fetch runs in the background — a turn never waits on the network. A team-layer
    // failure never costs the turn its local memory: thrown from here, the turn's catch would drop the whole mount.
    if (projectKey) refreshTeamLayerSoon(projectKey);
    let team = 0;
    try { team = (await mountTeamLayer({ rules, base: chats, dirs, plans, modes: MOUNT_MODES, role: 'ask' })).reduce((n, t) => n + t.count, 0); }
    catch (err) { console.warn(`[worca-ask] team memory: team notes not mounted (${err?.message || err}); local memory is served this turn`); }
    return files + team ? base : null;
  });
}
