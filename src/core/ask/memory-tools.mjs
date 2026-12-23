// src/core/ask/memory-tools.mjs
// The chat's memory tools: list and read the durable rules agents and chats keep, save one, remove one.
// No imports: the store comes in through deps.memory (memory-deps.mjs).

/** The memory tools. Listed in every chat; without deps.memory each says it is unavailable. */
export function memoryToolFamily({ deps, SCHEMA, str, AskToolError, hasChat, pinnedScope, scopeError, scopeRefusalText, tagged, MARKS_NOTE }) {
  // Agent memory (§9.1): one scope resolver for the four memory tools. Order: an explicit
  // projectKey (a write's must be in the chat scope, P4) → the chat's PROJECT (a workspace scope
  // is not a project) → a pointed error. `scopeObj` is the store's scope object; `key` its store key.
  const MEMORY_SCOPES = ['global', 'project'];
  const memoryError = (tool, err) => (err && err.name === 'MemoryError' ? new AskToolError(`${tool}: ${String(err.message).replace(/^memory: /, '')}`) : err);
  const memoryOf = () => { if (!deps.memory) throw new AskToolError('memory tools are unavailable'); return deps.memory; };
  /** A pinned or page-following key is whatever the thread row stored: a project unregistered
   *  since then must not get a memory scope of its own (I2-#6). */
  const memoryRegistered = async (tool, key) => {
    const p = await memoryOf().projectByKey(key);
    if (!p) throw new AskToolError(`${tool}: project "${key}" is no longer registered — use list_projects`);
    return p.key;
  };
  async function memoryScopeOf(tool, input) {
    const WRITE = tool === 'remember' || tool === 'forget';
    const scope = str(input.scope);
    if (!MEMORY_SCOPES.includes(scope)) throw new AskToolError(`${tool}: scope must be "global" or "project"`);
    if (scope === 'global') return { scope, scopeObj: { kind: 'global' }, projectKey: null, key: 'global' };
    const project = (projectKey) => ({ scope, scopeObj: { kind: 'project', projectKey }, projectKey, key: `projects/${projectKey}` });
    const explicit = str(input.projectKey);
    if (explicit) {
      if (WRITE) {
        const err = await scopeError({ projectKey: explicit });   // P4: a write acts only in the chat scope; reads stay open
        if (err) throw new AskToolError(`${tool}: ${err}`);
      }
      const p = await memoryOf().projectByKey(explicit);
      if (!p) throw new AskToolError(`${tool}: unknown projectKey "${explicit}" — use list_projects`);
      return project(p.key);
    }
    const pin = pinnedScope();
    if (pin && pin.projectKey) return project(await memoryRegistered(tool, pin.projectKey));
    if (pin && pin.workspaceId) throw new AskToolError(`${tool}: the pinned scope is a workspace — pass projectKey for the member project this belongs to`);
    if (WRITE && hasChat) throw new AskToolError(`${tool}: ${scopeRefusalText(null)}`);   // P4: No project has no project memory
    throw new AskToolError(`${tool}: which project? pass projectKey (see list_projects) or pin a project for this chat`);
  }
  const shapeMemoryFile = (e) => ({ name: e.name, description: tagged(e.description), paths: e.paths, source: e.source, updated: e.updated, bytes: e.bytes });
  // Team memory (phase 1a): an opted-in project's teammates' notes, read-only here. deps.memory.listTeam / readTeam are
  // optional; absent — or null, the project is off — the results keep exactly their earlier shape.
  const teamRowsOf = async (projectKey) => {
    // A broken team snapshot never costs list_memory its local half: no team rows, as when the project is off.
    let rows = null;
    try { rows = typeof memoryOf().listTeam === 'function' ? await memoryOf().listTeam(projectKey) : null; } catch { rows = null; }
    return Array.isArray(rows) ? { team: rows.map((e) => ({ name: e.name, description: tagged(e.description), paths: e.paths, updated: e.updated, author: e.author, shadowed: e.shadowed })) } : {};
  };
  const teamNoteOf = async (r, name) => (r.scope === 'project' && typeof memoryOf().readTeam === 'function' ? memoryOf().readTeam(r.projectKey, name) : null);
  const normalizePaths = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '')) : String(v ?? '').split(',')).map((s2) => s2.trim()).filter(Boolean);

  const defs = [
    { name: 'list_memory',
      description: 'List worca\'s memory files — the durable rules and preferences agents and this chat keep — for scope "global" and/or the resolved project: name, hook (description), paths, source, updated, bytes. Omit scope for both. On a project whose team memory is on, `team` lists the notes teammates share (read-only).',
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('"global" | "project" (default: both)'), projectKey: SCHEMA.s('the project for scope "project" (default: the chat\'s project)') }) },
    { name: 'read_memory',
      description: 'Read one memory file: its hook, paths, provenance and markdown body. scope is "global" or "project". A project name with no local file reads the teammates\' shared note of that name. ' + MARKS_NOTE,
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('"global" | "project"'), name: SCHEMA.s('file name without .md'), projectKey: SCHEMA.s('the project for scope "project"') }, ['scope', 'name']) },
    { name: 'remember',
      description: 'Save a durable rule or preference into worca\'s memory — one topic per file; global for how the user works, project for facts about one repository. mode "replace" (default) writes the body, "append" adds it under the existing body. description is the one-line hook shown in every index and paths a comma-separated glob list; both keep their current values when omitted. A hidden value read_memory marked goes back in only by its mark, tag included. Never store secrets, credentials or run-specific progress.',
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('"global" | "project"'), name: SCHEMA.s('file name without .md: letters, digits, ".", "_", "-"'), body: SCHEMA.s('the markdown body'),
        description: SCHEMA.s('one-line hook (≤ 160 chars): WHEN this file is worth reading'), paths: SCHEMA.s('comma-separated globs the rule applies to'),
        mode: SCHEMA.s('"replace" (default) | "append"'), projectKey: SCHEMA.s('the project for scope "project"') }, ['scope', 'name', 'body']) },
    { name: 'forget',
      description: 'Remove one memory file (worca keeps a snapshot in the scope\'s history). Only when the user asks.',
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('"global" | "project"'), name: SCHEMA.s('file name without .md'), projectKey: SCHEMA.s('the project for scope "project"') }, ['scope', 'name']) },
  ];

  const handlers = {
    async list_memory(input) {
      const which = str(input.scope);
      if (which && !MEMORY_SCOPES.includes(which)) throw new AskToolError('list_memory: scope must be "global" or "project"');
      const out = {};
      if (!which || which === 'global') out.global = (await memoryOf().list({ kind: 'global' })).map(shapeMemoryFile);
      if (!which || which === 'project') {
        let r = null;
        try { r = await memoryScopeOf('list_memory', { ...input, scope: 'project' }); }
        catch (err) { if (which === 'project') throw err; }                 // "both" with no project: project is null, never an error
        out.project = r ? { projectKey: r.projectKey, files: (await memoryOf().list(r.scopeObj)).map(shapeMemoryFile), ...(await teamRowsOf(r.projectKey)) } : null;
      }
      return out;
    },
    async read_memory(input) {
      const r = await memoryScopeOf('read_memory', input);
      const name = str(input.name);
      if (!name) throw new AskToolError('read_memory: name is required');
      let f;
      try { f = await memoryOf().read(r.scopeObj, name); } catch (err) { throw memoryError('read_memory', err); }
      if (!f) {
        const t = await teamNoteOf(r, name);
        if (t) return { scope: r.scope, projectKey: r.projectKey, name: t.name || name, layer: 'team', readOnly: true, description: tagged(t.meta.description), paths: t.meta.paths, author: t.author ?? null, updated: t.meta.updated, body: tagged(t.body) };
        throw new AskToolError(`read_memory: no memory file "${name}" in ${r.scope}`);
      }
      // B24: the parsed meta + the body, redacted — no `text`: the fence would be a second copy
      // of what the meta already spells out (the REST route keeps it for the editor).
      return { scope: r.scope, projectKey: r.projectKey, name, description: tagged(f.meta.description), paths: f.meta.paths, source: f.meta.source, updated: f.meta.updated, body: tagged(f.body) };
    },
    async remember(input) {
      const r = await memoryScopeOf('remember', input);
      const name = str(input.name);
      if (!name) throw new AskToolError('remember: name is required');
      const mode = str(input.mode) || 'replace';
      if (mode !== 'replace' && mode !== 'append') throw new AskToolError('remember: mode must be "replace" or "append"');
      const body = typeof input.body === 'string' ? input.body : '';
      if (!body.trim()) throw new AskToolError('remember: body is required');
      const fields = {
        name, body, mode,
        // null is "omitted" (models send JSON null for optionals): only a real value replaces meta.
        description: input.description == null ? undefined : str(input.description),
        paths: input.paths == null ? undefined : normalizePaths(input.paths),
      };
      let w;
      try { w = await memoryOf().remember(r.scopeObj, fields); } catch (err) { throw memoryError('remember', err); }
      // w.name: the team's spelling when this changed a teammate's note under a case variant of its name.
      return { scope: r.scope, projectKey: r.projectKey, scopeKey: r.key, name: w.name || name, bytes: w.bytes, created: w.created, mode };
    },
    async forget(input) {
      const r = await memoryScopeOf('forget', input);
      const name = str(input.name);
      if (!name) throw new AskToolError('forget: name is required');
      let removed;
      try { removed = await memoryOf().forget(r.scopeObj, name); } catch (err) { throw memoryError('forget', err); }
      if (!removed) {
        const t = await teamNoteOf(r, name).catch(() => null);
        throw new AskToolError(t ? `forget: "${t.name || name}" is a teammate's shared note with no copy on this machine — it is read-only here` : `forget: no memory file "${name}" in ${r.scope}`);
      }
      return { scope: r.scope, projectKey: r.projectKey, scopeKey: r.key, name, removed: true };
    },
  };

  return { when: () => true, defs, handlers };
}
