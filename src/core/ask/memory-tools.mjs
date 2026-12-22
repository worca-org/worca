export function memoryToolFamily({ deps, SCHEMA, str, AskToolError, hasChat, pinnedScope, scopeError, scopeRefusalText, tagged, MARKS_NOTE }) {
  const MEMORY_SCOPES = ['global', 'project'];
  const memoryError = (tool, err) => (err && err.name === 'MemoryError' ? new AskToolError(`${tool}: ${String(err.message).replace(/^memory: /, '')}`) : err);
  const memoryOf = () => { if (!deps.memory) throw new AskToolError('memory tools are unavailable'); return deps.memory; };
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
        const err = await scopeError({ projectKey: explicit });
        if (err) throw new AskToolError(`${tool}: ${err}`);
      }
      const p = await memoryOf().projectByKey(explicit);
      if (!p) throw new AskToolError(`${tool}: unknown projectKey "${explicit}" — use list_projects`);
      return project(p.key);
    }
    const pin = pinnedScope();
    if (pin && pin.projectKey) return project(await memoryRegistered(tool, pin.projectKey));
    if (pin && pin.workspaceId) throw new AskToolError(`${tool}: the pinned scope is a workspace — pass projectKey for the member project this belongs to`);
    if (WRITE && hasChat) throw new AskToolError(`${tool}: ${scopeRefusalText(null)}`);
    throw new AskToolError(`${tool}: which project? pass projectKey (see list_projects) or pin a project for this chat`);
  }
  // `roles`: the agent keys a note loads for (`ask` = this chat), [] = every agent — memory-store's rolesOf, kept here
  // because this module imports nothing.
  const rolesOfMeta = (meta) => String(meta?.extra?.roles ?? '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
  const taggedRoles = (roles) => (Array.isArray(roles) ? roles : []).map((r) => tagged(r));
  const shapeMemoryFile = (e) => ({ name: e.name, description: tagged(e.description), paths: e.paths, roles: taggedRoles(e.roles), source: e.source, updated: e.updated, bytes: e.bytes });
  const teamRowsOf = async (projectKey) => {
    let rows = null;
    try { rows = typeof memoryOf().listTeam === 'function' ? await memoryOf().listTeam(projectKey) : null; } catch { rows = null; }
    return Array.isArray(rows) ? { team: rows.map((e) => ({ name: e.name, description: tagged(e.description), paths: e.paths, roles: taggedRoles(e.roles), updated: e.updated, author: e.author, shadowed: e.shadowed })) } : {};
  };
  const teamNoteOf = async (r, name) => (r.scope === 'project' && typeof memoryOf().readTeam === 'function' ? memoryOf().readTeam(r.projectKey, name) : null);
  const normalizePaths = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '')) : String(v ?? '').split(',')).map((s2) => s2.trim()).filter(Boolean);

  const defs = [
    { name: 'list_memory',
      description: 'List worca\'s memory files — the durable rules and preferences agents and this chat keep — for scope "global" and/or the resolved project: name, hook (description), paths, roles (the agent keys a note loads for, "ask" = this chat; [] = every agent), source, updated, bytes. Omit scope for both. On a project whose team memory is on, `team` lists the notes teammates share (read-only), with their roles.',
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('"global" | "project" (default: both)'), projectKey: SCHEMA.s('the project for scope "project" (default: the chat\'s project)') }) },
    { name: 'read_memory',
      description: 'Read one memory file: its hook, paths, roles (the agent keys it loads for; [] = every agent), provenance and markdown body. scope is "global" or "project". A project name with no local file reads the teammates\' shared note of that name. ' + MARKS_NOTE,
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
        catch (err) { if (which === 'project') throw err; }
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
        if (t) return { scope: r.scope, projectKey: r.projectKey, name: t.name || name, layer: 'team', readOnly: true, description: tagged(t.meta.description), paths: t.meta.paths, roles: taggedRoles(rolesOfMeta(t.meta)), author: t.author ?? null, updated: t.meta.updated, body: tagged(t.body) };
        throw new AskToolError(`read_memory: no memory file "${name}" in ${r.scope}`);
      }
      return { scope: r.scope, projectKey: r.projectKey, name, description: tagged(f.meta.description), paths: f.meta.paths, roles: taggedRoles(rolesOfMeta(f.meta)), source: f.meta.source, updated: f.meta.updated, body: tagged(f.body) };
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
        description: input.description == null ? undefined : str(input.description),
        paths: input.paths == null ? undefined : normalizePaths(input.paths),
      };
      let w;
      try { w = await memoryOf().remember(r.scopeObj, fields); } catch (err) { throw memoryError('remember', err); }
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
