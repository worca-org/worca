// src/cli/memory.mjs — `worca memory proposals|team` (docs/memory.md).
import { resolve } from 'node:path';
import process from 'node:process';
import { listProjects } from '../core/projects.mjs';
import { projectKey } from '../core/store.mjs';
import { gitReasonLine } from '../shared/error-text.mjs';
import { argsWith } from './shared.mjs';

const MEMORY_HELP = `worca memory: agent memory

  worca memory proposals [--json]                       Notes from runs in a sandbox and from earlier runs, waiting for you
                                                        (a local run writes memory itself)
  worca memory proposals show <id>                      One proposal's text, and the note it replaces
  worca memory proposals approve <id>                   Write it to memory (shared with the team when team memory is on)
  worca memory proposals reject <id>                    Drop it
  worca memory team status [--project <path>] [--json]  The team layer: on/off, the branch, every note's state
  worca memory team on [--team-only] [--project <path>]
                                                        Share this project's NEW and CHANGED notes on its worca-memory branch;
                                                        runs and chats load local and team notes, or with --team-only only
                                                        the team's (your notes that are not shared stay here, unloaded).
                                                        Run again with or without --team-only to change what loads
  worca memory team off [--project <path>]              Stop: nothing is fetched, loaded or pushed; this machine's queue is dropped
  worca memory team sync [--project <path>] [--json]    Push the queue now and fetch the team's notes
  worca memory team rm <name> [--project <path>]        Remove a note from the team (git history keeps it)
  worca memory team resolve <name> [--keep-mine | --take-team] [--project <path>] [--json]
                                                        A note that differs from the team's (held, or a local note
                                                        with a team note's name): with no choice, show both versions;
                                                        --keep-mine shares yours over the team's, --take-team replaces
                                                        yours here with the team's (your text stays in History)

Team memory is off by default and set per project (the project setting memory.team). Switching it on uploads none
of the notes that already exist; notes written or changed afterwards are shared, each after a secret check.
Share existing notes from the project's Memory tab (Team view) in the web UI.
Exit codes: 0 ok · 1 failure · 2 usage.
`;

/** `worca memory proposals [show|approve|reject <id>]` (#943): the same store calls as the web UI's routes. */
async function cmdMemoryProposals(verb, rest, { out, c }) {
  const { listProposals, approveProposal, rejectProposal } = await import('../core/memory-proposals.mjs');
  const { memoryRoot } = await import('../core/memory-store.mjs');
  const root = memoryRoot();
  const all = await listProposals(root);
  if (!verb || verb === '--json') {
    if (verb === '--json' || rest.includes('--json')) { out(JSON.stringify(all.map(({ current: _c, ...p }) => p), null, 2)); return 0; }
    if (!all.length) { out('no proposed memory notes'); return 0; }
    for (const p of all) out(`${p.id}  ${p.kind === 'delete' ? 'remove' : p.baseHash ? 'update' : 'add   '}  ${p.scope}/${p.name}.md  run ${p.runId}${p.agentKey ? ` (${p.agentKey})` : ''}${p.stale ? c('yellow', '  changed since the run started') : ''}`);
    return 0;
  }
  if (!['show', 'approve', 'reject'].includes(verb) || !rest[0]) { process.stderr.write(MEMORY_HELP); return 2; }
  const item = all.find((p) => p.id === rest[0]);
  if (!item) { process.stderr.write(`worca memory proposals ${verb}: no proposal ${rest[0]}\n`); return 1; }
  if (verb === 'show') {
    out(c('bold', `${item.kind === 'delete' ? 'remove' : 'write'} ${item.scope}/${item.name}.md, proposed by run ${item.runId}${item.agentKey ? ` (${item.agentKey})` : ''}`));
    if (item.text) out(item.text.trimEnd());
    if (item.current) { out(c('gray', '--- the note in memory now ---')); out(c('gray', item.current.trimEnd())); }
    return 0;
  }
  if (verb === 'reject') { await rejectProposal(root, item.id); out(`rejected ${item.scope}/${item.name}.md`); return 0; }
  const { memoryCaps } = await import('../core/settings.mjs');
  await import('../core/settings-cascade.mjs');
  const project = item.scope.startsWith('projects/') ? (await listProjects()).find((p) => p.key === item.scope.slice('projects/'.length)) : null;
  if (item.scope !== 'global' && !project) { process.stderr.write(`worca memory proposals approve: the project of ${item.id} is no longer registered\n`); return 1; }
  const team = await import('../core/memory-team.mjs');
  await approveProposal(root, item.id, { caps: memoryCaps(project ? { projectDir: project.path } : null), prepare: team.teamClientText });
  if (project) await team.queueTeamChanges(project.key, [item.name], { source: `run:${item.runId}` }).catch(() => {});
  out(`${item.kind === 'delete' ? 'removed' : 'wrote'} ${item.scope}/${item.name}.md`);
  return 0;
}

export async function cmdMemory(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const [group, verb, ...rest] = argv;
  if (!group || group === 'help' || (group === 'team' && (!verb || verb === 'help'))) { process.stdout.write(MEMORY_HELP); return 0; }
  if (group === 'proposals') return cmdMemoryProposals(verb, rest, { out, c });
  if (group !== 'team' || !['status', 'on', 'off', 'sync', 'rm', 'resolve'].includes(verb)) { process.stderr.write(MEMORY_HELP); return 2; }
  const team = await import('../core/memory-team.mjs');
  const { writeProjectSettings } = await import('../core/settings-cascade.mjs');
  const a = pluginArgs(rest, ['--project'], ['--json', '--keep-mine', '--take-team', '--team-only']);
  const projectDir = resolve(a.project || process.cwd());
  const key = projectKey(projectDir);
  const project = (await listProjects()).find((p) => p.key === key);
  if (!project) { process.stderr.write(`worca memory team ${verb}: ${projectDir} is not a registered project; run \`worca add\` first\n`); return 1; }
  try {
    if (verb === 'status') {
      const st = await team.teamMemoryStatus(key);
      if (a.json) { out(JSON.stringify(st, null, 2)); return 0; }
      out(c('bold', `team memory for ${project.name}: ${st.enabled ? `on; runs and chats load ${st.load === 'team' ? 'team notes only' : 'local and team notes'}` : 'off'}`));
      if (!st.enabled) return 0;
      out(`  branch ${st.branch}: ${st.remote.exists === false ? 'not on origin yet' : (st.remote.headSha || '').slice(0, 7) || 'not fetched yet'}${st.remote.lastError ? c('yellow', ` · last push failed: ${gitReasonLine(st.remote.lastError)}`) : ''}`);
      out(`  ${Object.entries(st.counts).map(([k, n]) => `${n} ${k}`).join(' · ') || 'no notes'}`);
      for (const n of st.notes.filter((x) => x.state === 'blocked')) out(c('yellow', `  ! ${n.name}: ${n.reason}`));
      for (const n of st.notes.filter((x) => x.state === 'held')) out(c('yellow', `  ~ ${n.name}: differs from the team's version; held until you keep yours or take theirs (\`worca memory team resolve ${n.name}\`)`));
      return 0;
    }
    if (verb === 'on') {
      const value = a['team-only'] ? 'only' : true;
      const loads = a['team-only'] ? 'team notes only' : 'local and team notes';
      // Already on: only what loads changes (team-memory-load-choice.md) — no switch-on, no fetch.
      if (team.isTeamMemoryOn(key)) {
        writeProjectSettings({ projectDir: project.path }, { 'memory.team': value });
        out(`team memory is on for ${project.name}; runs and chats load ${loads}`);
        return 0;
      }
      await team.switchTeamMemoryOn(key, project.path, () => writeProjectSettings({ projectDir: project.path }, { 'memory.team': value }));
      // On from here: a first fetch that fails is retried by every run start, chat turn and the server's tick.
      const r = await team.teamMemorySettingChanged(key, project.path).catch((err) => ({ error: err }));
      if (r?.error) out(c('yellow', `team memory is on for ${project.name}; the first fetch failed (${r.error.message || r.error}); it is retried on the next run`));
      else out(`team memory is on for ${project.name}${r?.snapshot && !r.snapshot.missing ? `, ${Object.keys(r.snapshot.notes).length} team note(s)` : '; the first note shared starts the worca-memory branch'}`);
      if ((await team.readSeedOffer(key)) === 'pending') out(c('gray', '  notes that exist stay on this machine; pick the ones to share in the web UI: the project\'s Memory tab › Team'));
      return 0;
    }
    if (verb === 'off') {
      writeProjectSettings({ projectDir: project.path }, { 'memory.team': null });
      await team.teamMemorySettingChanged(key, project.path);
      out(`team memory is off for ${project.name}: nothing is fetched, loaded or pushed`);
      return 0;
    }
    if (!team.isTeamMemoryOn(key)) { process.stderr.write(`worca memory team ${verb}: team memory is off for ${project.name}; \`worca memory team on\` first\n`); return 1; }
    if (verb === 'resolve') return await resolveTeamNote(team, { key, project, name: a._[0], a }, { out, c });
    if (verb === 'rm') {
      const name = a._[0];
      if (!name) { process.stderr.write(MEMORY_HELP); return 2; }
      await team.deleteTeamNote(key, name, { flush: false });   // flushed just below, in this process
    }
    const flush = await team.flushTeamMemory(key, { projectDir: project.path });
    const refresh = await team.refreshTeamLayer(key, { projectDir: project.path, maxAgeMs: 0 });
    // The fetch half fails on its own (offline, nothing queued): say so — `sync` did not do what it says.
    const fetchError = refresh?.error || null;
    if (a.json) out(JSON.stringify({ flush, followed: refresh?.followed || [], removed: refresh?.removed || [], untracked: refresh?.untracked || [], ...(fetchError ? { fetchError } : {}) }, null, 2));
    else {
      out(flush.ok ? `pushed ${flush.pushed} change(s)` : c('red', `push failed (${flush.code}): ${gitReasonLine(flush.stderr)}${flush.hint ? `\nhint: ${flush.hint}` : ''}`));
      if (fetchError) out(c('yellow', `could not fetch the team's notes (${fetchError}); the last fetched ones stay in use`));
    }
    return flush.ok && !(verb === 'sync' && fetchError) ? 0 : 1;
  } catch (err) {
    // A refused switch names its code (NO_GIT, FOLDER_PROJECT, NO_ORIGIN) after the reason.
    process.stderr.write(`worca memory team ${verb}: ${err?.message || err}${err?.status === 400 && typeof err.code === 'string' ? ` (${err.code})` : ''}${err?.stderr ? `\n${String(err.stderr).trim()}` : ''}${err?.hint ? `\nhint: ${err.hint}` : ''}\n`);
    return err?.code === 'ENAME' ? 2 : 1;   // `rm 'my note'`: a usage error
  }
}

/** `worca memory team resolve <name>`: the Team view's Compare for one note. With no choice it shows both versions;
 *  with one it applies it against the versions it just fetched (a teammate's push meanwhile is STALE, nothing written). */
async function resolveTeamNote(team, { key, project, name, a }, { out, c }) {
  if (!name || (a['keep-mine'] && a['take-team'])) { process.stderr.write(MEMORY_HELP); return 2; }
  const action = a['keep-mine'] ? 'share' : a['take-team'] ? 'take-team' : null;
  const preview = await team.previewTeamSeed(key, { projectDir: project.path, name });
  const note = preview.notes.find((n) => n.name === name) || null;
  const refuse = (msg) => { process.stderr.write(`worca memory team resolve: ${msg}\n`); return 1; };
  if (!note) return refuse(`${name} is not a local note of ${project.name} that differs from the team's; \`worca memory team status\` lists the notes`);
  if (!note.team) return refuse(`the team holds no note named ${name}: there is nothing to resolve`);
  if (note.state === 'blocked') return refuse(`${name} is blocked (${note.blocked?.reason || 'the secret check'}); edit it first`);
  if (!action) {
    if (a.json) { out(JSON.stringify({ name, state: note.state, fetchError: preview.fetchError, mine: { hash: note.hash, text: note.text }, team: note.team }, null, 2)); return 0; }
    if (preview.fetchError) out(c('yellow', `could not fetch the team's notes (${preview.fetchError}); showing the last fetched version`));
    if (note.team.same) { out(`${name}: your version and the team's are the same; nothing to resolve`); return 0; }
    out(c('bold', `── yours (${name}${note.state === 'held' ? ', held' : ''})`));
    out(String(note.text || '').trimEnd());
    out(c('bold', `── the team's (${note.team.name}${note.team.author ? `, ${note.team.author}` : ''}${note.team.updated ? `, ${note.team.updated}` : ''})`));
    out(String(note.team.text || '').trimEnd());
    out(c('gray', `\nkeep yours: worca memory team resolve ${name} --keep-mine · take theirs: worca memory team resolve ${name} --take-team`));
    return 0;
  }
  if (action === 'share' && note.blocked) return refuse(`your ${name} fails the secret check (${note.blocked.reason}); edit it first`);
  if (action === 'take-team' && note.team.tooBig) return refuse(`the team's ${note.team.name} is over this machine's per-file cap`);
  const r = await team.resolveTeamClash(key, { name, action, hash: note.hash, teamHash: note.team.hash }, { projectDir: project.path });
  if (a.json) { out(JSON.stringify(r, null, 2)); return r.flush && r.flush.ok === false ? 1 : 0; }
  if (r.tookTeam.length) out(`${name}: took the team's version; your text stays in the project's Memory History`);
  for (const b of r.blocked) out(c('yellow', `${b.name}: not shared: ${b.reason}`));
  if (r.shared.length) {
    if (r.flush?.ok === false) { out(c('red', `${name}: queued, but the push failed (${r.flush.code}): ${gitReasonLine(r.flush.stderr)}; it is retried later`)); return 1; }
    out(`${name}: shared; your version replaces the team's`);
  }
  return r.blocked.length ? 1 : 0;
}
