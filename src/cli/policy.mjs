// src/cli/policy.mjs — `worca policy show|pull|init|setup` (docs/team-policy.md).
// Lazy imports like metrics.mjs; the effective table is the same fold the Team policy page shows.
import { resolve } from 'node:path';
import process from 'node:process';
import { argsWith } from './shared.mjs';

const POLICY_HELP = `worca policy: team policy (git-backed, read from the worca-policy branch)

Usage:
  worca policy show [--project <path>] [--json]        The effective policy for a project: team value, yours, what applies.
  worca policy pull [--project <path>]                 Fetch the worca-policy branch now (a CLI-only machine has no hourly loop).
  worca policy init --here | --follow <slug> [--project <path>] [--title <text>]
                                                       Create the branch with an empty policy, or a marker that follows another project.
  worca policy setup [--project <path>] [--install]    The setup checklist: marketplaces to add, plugins to install or update.
                                                       --install runs it; each install names its source first. Never automatic otherwise.
  worca policy help

Run flags: worca ... --past-team-cap [--reason "<why>"]   Continue past a soft team cap; the team sees it in Team metrics.

Exit codes: 0 ok · 1 failure · 2 usage.
`;

export async function cmdPolicy(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  if (!verb || verb === 'help') { process.stdout.write(POLICY_HELP); return 0; }
  const sync = await import('../core/policy/sync.mjs');
  const { effectiveRows } = await import('../core/policy/effective.mjs');
  const { localSnapshot, withMcpLocal, pluginRequirements, marketplaceSeedCandidates, seedPolicyMarketplaces } = await import('../core/policy/local.mjs');
  try {
    switch (verb) {
      case 'show': {
        const a = pluginArgs(rest, ['--project'], ['--json']);
        const projectDir = resolve(a.project || process.cwd());
        const r = await sync.resolveProjectPolicy(projectDir);
        if (!r.ok) {
          if (a.json) out(JSON.stringify({ policy: null, reason: r.reason, detail: r.detail ?? null }));
          else out(`no team policy for ${projectDir}: ${r.detail || r.reason}`);
          return r.reason === 'not-enabled' || r.reason === 'no-origin' ? 0 : 1;
        }
        const rows = effectiveRows({ doc: r.doc, workspaceRun: false, local: await withMcpLocal(localSnapshot(projectDir), { slug: r.home, sha: r.sha, doc: r.doc }) });
        if (a.json) { out(JSON.stringify({ home: r.home, sha: r.sha, delegated: r.delegated, from: r.from, doc: r.doc, rows }, null, 2)); return 0; }
        out(c('bold', `team policy ${r.home}${r.sha ? ` @ ${String(r.sha).slice(0, 7)}` : ''}${r.delegated ? ` (followed by ${r.from})` : ''}`));
        if (r.doc.title) out(`  ${r.doc.title}${r.doc.updatedBy ? ` · updated by ${r.doc.updatedBy}` : ''}${r.doc.updatedAt ? ` · ${r.doc.updatedAt}` : ''}`);
        for (const w of r.warnings) out(c('yellow', `  ! ${w}`));
        const shown = rows.filter((x) => x.shown);
        if (!shown.length) out('  (the policy sets no fields yet)');
        for (const row of shown) {
          out(`  ${row.label.padEnd(30)} team ${row.team.display} (${row.team.kind})${row.local && row.local.set ? ` · yours ${row.local.display}` : ''} → ${row.effective.display} [${row.effective.source}]${row.note ? `: ${row.note}` : ''}`);
        }
        for (const q of pluginRequirements([{ slug: r.home, doc: r.doc }]).filter((x) => x.state !== 'ok')) {
          out(c('yellow', `  plugin ${q.name}: ${q.state}${q.minVersion ? ` (expects ≥ ${q.minVersion})` : ''}; see: worca policy setup`));
        }
        return 0;
      }
      case 'pull': {
        const a = pluginArgs(rest, ['--project'], []);
        const projectDir = resolve(a.project || process.cwd());
        const prefs = await sync.discoverPolicy(projectDir, { force: true });
        if (!prefs) { out('could not read this repository'); return 1; }
        if (prefs.lastDiscoveryError) { out(`${c('red', '✗')} ${prefs.slug}: ${prefs.lastDiscoveryError}`); return 1; }
        out(`${c('green', '✓')} ${prefs.slug}: ${prefs.present ? (prefs.delegateTo ? `follows ${prefs.delegateTo}` : `policy @ ${String(prefs.headSha || '').slice(0, 7)}`) : `no ${sync.POLICY_BRANCH} branch`}`);
        return 0;
      }
      case 'init': {
        const a = pluginArgs(rest, ['--project', '--follow', '--title'], ['--here']);
        const projectDir = resolve(a.project || process.cwd());
        if (!a.here && !a.follow) fail('init needs --here or --follow <slug>; see: worca policy help');
        const r = await sync.enableTeamPolicy(projectDir, a.follow ? { mode: 'follow', delegateTo: a.follow } : { mode: 'here', title: a.title || '' });
        out(`${c('green', '✓')} ${r.slug}: ${r.action}${a.follow ? ` (follows ${a.follow})` : ''}`);
        if (r.action === 'created' && !a.follow) out(`  protect the ${sync.POLICY_BRANCH} branch on your git host so only maintainers can push; edit it from the Team policy page`);
        return 0;
      }
      case 'setup': {
        const a = pluginArgs(rest, ['--project'], ['--install']);
        const projectDir = resolve(a.project || process.cwd());
        const r = await sync.resolveProjectPolicy(projectDir);
        if (!r.ok) { out(`no team policy for ${projectDir}: ${r.detail || r.reason}`); return 0; }
        const homes = [{ slug: r.home, doc: r.doc }];
        const seeds = marketplaceSeedCandidates(homes);
        for (const s of seeds) out(`marketplace ${s.url}: to add`);
        const reqs = pluginRequirements(homes);
        for (const q of reqs) out(`plugin ${q.name}${q.minVersion ? ` ≥ ${q.minVersion}` : ''}: ${q.state}${q.installed?.version ? ` (installed ${q.installed.version})` : ''}`);
        if (!seeds.length && reqs.every((q) => q.state === 'ok')) { out(`${c('green', '✓')} nothing to do; this machine meets ${r.home}'s policy`); return 0; }
        if (!a.install) { out('run again with --install to add the marketplaces and install or update the plugins above'); return 0; }
        const seeded = await seedPolicyMarketplaces(homes);
        for (const s of seeded) out(`${s.added ? c('green', '✓') : c('red', '✗')} marketplace ${s.url}${s.error ? `: ${s.error}` : ''}`);
        const { resolveInstallSource } = await import('../core/marketplaces.mjs');
        const { installPlugin, updatePlugin } = await import('../core/plugin-store.mjs');
        let failed = 0;
        for (const q of reqs) {
          if (q.state === 'ok' || q.state === 'disabled') continue;
          try {
            if (q.state === 'missing') {
              const src = resolveInstallSource(q.name, {});
              if (!src || src.candidates) { out(`${c('red', '✗')} ${q.name}: ${src?.candidates ? 'found in several marketplaces; install it by hand: worca plugin install ' + q.name + ' --repo <url>' : 'not found in any marketplace'}`); failed++; continue; }
              out(`installing ${q.name} from ${src.repoUrl}${src.sha ? ` @ ${String(src.sha).slice(0, 7)}` : ''}`);
              await installPlugin({ repoUrl: src.repoUrl, subdir: src.subdir || '', name: q.name, sha: src.sha || undefined, marketplace: src.marketplace || undefined });
              out(`${c('green', '✓')} ${q.name} installed`);
            } else if (q.state === 'outdated') {
              out(`updating ${q.name} (installed ${q.installed?.version}, expects ≥ ${q.minVersion})`);
              await updatePlugin(q.name);
              out(`${c('green', '✓')} ${q.name} updated`);
            }
          } catch (err) { failed++; out(`${c('red', '✗')} ${q.name}: ${err?.message || err}`); }
        }
        return failed ? 1 : 0;
      }
      default:
        fail(`unknown policy verb "${verb}"; see: worca policy help`);
    }
  } catch (err) {
    process.stderr.write(`worca policy ${verb}: ${err?.message || err}${err?.stderr ? `\n${String(err.stderr).trim()}` : ''}${err?.hint ? `\nhint: ${err.hint}` : ''}\n`);
    return 1;
  }
}
