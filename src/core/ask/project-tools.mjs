// src/core/ask/project-tools.mjs
// The chat's project and workspace cards: clone a project, add or change one, change a workspace. Each never changes anything
// itself; the user applies its card.
// No imports: the checks come in through deps.clones, deps.projectChanges and deps.workspaceChanges, one per tool, so each
// tool is there with its own.

/** The project and workspace cards, each with its own check. */
export function projectToolFamily({ deps, SCHEMA, str, pinnedScope, withPin, scopeError }) {
  const OFF = { propose_clone_project: 'cloning is unavailable', propose_project_change: 'adding projects is unavailable',
    propose_workspace_change: 'workspace changes are unavailable' };

  const defs = [
    { name: 'propose_clone_project',
      description: 'Propose adding a project by cloning a repository into worca\'s projects folder, for the user to confirm — it never clones anything itself; the user sees a card with the URL, branch, target folder and how the code host is reached, and applies or declines it. url: an https:// repository URL (https://github.com/owner/repo, https://dev.azure.com/org/project/_git/repo or https://bitbucket.org/workspace/repo), no credentials in it. branch: optional (default: the repository\'s default branch). name: optional folder and project name (default: the repository name). Returns {ok:true, card} or {ok:false, errors} — fix the input and call again.',
      inputSchema: SCHEMA.obj({ url: SCHEMA.s('https:// repository URL, e.g. https://github.com/acme/api or https://dev.azure.com/acme/shop/_git/api'),
        branch: SCHEMA.s('branch to check out (default: the repository default)'),
        name: SCHEMA.s('folder and project name (default: the repository name)'),
        note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }, ['url']), when: () => !!deps.clones },
    { name: 'propose_project_change',
      description: 'Propose adding a project, or changing a project\'s sandbox settings, for the user to confirm — it never changes anything itself; the user sees a card and applies or declines it. kind "create": a new, empty folder named after the project in worca\'s projects folder. kind "add": a folder that already exists on this machine (path); refused in the hardened box, where a project is cloned (propose_clone_project). useGit: true only when the user asks for git (worca runs git init once; a folder that already has git is a Git project either way). Applying create or add also switches this chat to the new project. kind "sandbox": one git project\'s settings for one backend (e2b | docker): network "open" | "allow" (allow reaches only the hosts the operator listed), and its template (e2b) or image (docker) field, null to clear (get_project_environment shows them). Returns {ok:true, card} or {ok:false, errors} — fix the input and call again.',
      inputSchema: SCHEMA.obj({ kind: SCHEMA.s('create | add | sandbox'), name: SCHEMA.s('the project name (create: also the new folder name; add: default the folder name)'), path: SCHEMA.s('add: the existing folder, absolute or ~'), useGit: SCHEMA.b('true only when the user asks for git: worca runs git init once'),
        projectKey: SCHEMA.s('sandbox: the project (default: the pinned project)'), backend: SCHEMA.s('sandbox: e2b | docker'),
        network: { type: ['string', 'null'], description: 'sandbox: open | allow' }, template: { type: ['string', 'null'], description: 'sandbox, e2b: the E2B template (null: the default)' },
        image: { type: ['string', 'null'], description: 'sandbox, docker: the Docker image reference (null: the default)' },
        note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }, ['kind']), when: () => !!deps.projectChanges },
    { name: 'propose_workspace_change',
      description: 'Propose a workspace change for the user to confirm — it never changes anything itself; the user sees a card and applies or declines it. kind: "create" (name + projectKeys: two or more registered projects from list_projects), "add_members" (workspaceId + projectKeys to add), "remove_member" (workspaceId + projectKey of one member; at least two stay), "rename" (workspaceId + name). "remove_member" returns card.recommendation {level, reason}: the re-scan worca recommends (none: keep the pruned map; partial: one agent rewrites the overview and notes; full: re-scan every member) — relay it in one or two sentences; the user picks on the card. workspaceId defaults to the pinned workspace (not for create). The workspace keeps its id; runs already started keep their members. Returns {ok:true, card} (card.warnings: a live run, a new member off the metrics / policy home, a removed home, schedules naming members; card.followUps: what to offer once applied) or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens.',
      inputSchema: SCHEMA.obj({ kind: SCHEMA.s('create | add_members | remove_member | rename'),
        workspaceId: SCHEMA.s('add_members / remove_member / rename: the workspace (default: the pinned one)'),
        name: SCHEMA.s('create / rename: the workspace name'),
        projectKeys: { type: 'array', items: { type: 'string' }, description: 'create: the member projects; add_members: the projects to add (keys from list_projects)' },
        projectKey: SCHEMA.s('remove_member: the member to remove'),
        rescan: SCHEMA.s('remove_member: none | partial | full — only when the user asked for one; the card preselects worca\'s recommendation otherwise'),
        note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }, ['kind']), when: () => !!deps.workspaceChanges },
  ];

  const handlers = {
    async propose_clone_project(input) {
      return deps.clones.validateChange(input);
    },
    async propose_project_change(input) {
      // kind "sandbox" acts on an existing project: the chat's scope (the pin when none is named), as every project tool.
      if (str(input.kind) === 'sandbox') {
        const key = str(input.projectKey) || ((pinnedScope() || {}).projectKey || '');
        // Why: Unchecked, a chat could propose sandbox network changes for a project outside its scope.
        const err = key ? await scopeError({ projectKey: key }) : null;
        if (err) return { ok: false, errors: [err] };
        return deps.projectChanges.validateChange({ ...input, projectKey: key });
      }
      return deps.projectChanges.validateChange(input);
    },
    async propose_workspace_change(input) {
      if (str(input.kind) !== 'create' && str(input.workspaceId)) {
        // Why: projectKey names a member here: checking it instead lets a change to another workspace through.
        const err = await scopeError({ workspaceId: str(input.workspaceId) });   // P4: projectKey here is a member, not a target
        if (err) return { ok: false, errors: [err] };
      }
      return deps.workspaceChanges.validateChange(withPin('workspace', input));
    },
  };

  return {
    when: () => true,
    off: (tool) => `${tool}: ${OFF[tool]}`,
    defs, handlers,
  };
}
