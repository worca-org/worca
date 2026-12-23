// src/cli/metrics.mjs — `worca metrics push|pr-workflow|migrate-actors` (docs/team-metrics.md).
import { resolve } from 'node:path';
import process from 'node:process';
import { argsWith } from './shared.mjs';

export const METRICS_HELP = `worca metrics: team metrics (git-backed, team-wide run records)

Usage:
  worca metrics push [--project <path>]   Flush pending run records to their worca-metrics branch.
                                          Without --project, every outbox on this machine is flushed.
  worca metrics pr-workflow [--project <path>] [--force] [--print]
                                          Add the GitHub Action that records pull-request events
                                          (opened, merged, closed) on worca-metrics, so the Team
                                          metrics Timeline knows when work shipped without gh.
                                          Commit and push the file afterwards. --print writes it
                                          to stdout instead.
  worca metrics migrate-actors [--project <path>] [--name <value>]... [--dry-run]
                                          Rewrite old records whose actor is a known sign-in name or address
                                          to the one-way key (HASH@shared) on the worca-metrics branch.
  worca metrics help

Exit codes: 0 all pushed (or nothing pending) · 1 at least one outbox could not be pushed.
`;

export async function cmdMetrics(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  if (!verb || verb === 'help') { process.stdout.write(METRICS_HELP); return 0; }
  const sync = await import('../core/metrics/sync.mjs');
  try {
    switch (verb) {
      case 'push': {
        const a = pluginArgs(rest, ['--project'], []);
        if (a._.length) fail(`unexpected argument "${a._[0]}"; see: worca metrics help`);
        // CLI-only machines have no hourly loop: refresh stale discovery caches (TTL-respecting) so a
        // branch a teammate enabled is seen here too. Best-effort; offline keeps the cached verdicts.
        await sync.discoverAll().catch(() => {});
        const results = a.project ? [await sync.flushProject(resolve(a.project))] : await sync.flushAll();
        if (!results.length) { out('worca metrics push: nothing pending'); return 0; }
        let failed = 0;
        for (const r of results) {
          if (r.ok) {
            out(`${c('green', '✓')} ${r.slug}: ${r.pushed ? `pushed ${r.pushed} run(s)` : 'nothing pending'}`);
          } else {
            failed += 1;
            out(`${c('red', '✗')} ${r.slug ?? '(project)'}: ${r.code}${r.pending ? `, ${r.pending} run(s) still pending` : ''}`);
            if (r.stderr) process.stderr.write(r.stderr.endsWith('\n') ? r.stderr : `${r.stderr}\n`);
            if (r.hint) out(`  hint: ${r.hint}`);
          }
        }
        return failed ? 1 : 0;
      }
      case 'pr-workflow': {
        const a = pluginArgs(rest, ['--project'], ['--force', '--print']);
        if (a._.length) fail(`unexpected argument "${a._[0]}"; see: worca metrics help`);
        const prs = await import('../core/metrics/prs.mjs');
        if (a.print) { process.stdout.write(await prs.prWorkflowText()); return 0; }
        const dir = resolve(a.project || process.cwd());
        const r = await prs.installPrWorkflow(dir, { force: !!a.force });
        const rel = prs.PR_WORKFLOW_PATH;
        if (r.status === 'differs') {
          process.stderr.write(`worca metrics pr-workflow: ${rel} already exists and differs; re-run with --force to replace it\n`);
          return 1;
        }
        out(r.status === 'unchanged' ? `${c('green', '✓')} ${rel} is up to date` : `${c('green', '✓')} ${r.status} ${rel}`);
        if (r.status !== 'unchanged') out(`  Commit and push it to the default branch. Run it once from the Actions tab ("Run workflow") to backfill recent pull requests.`);
        return 0;
      }
      case 'migrate-actors': {
        const a = pluginArgs(rest, ['--project'], ['--dry-run'], ['--name']);
        if (a._.length) fail(`unexpected argument "${a._[0]}" — see: worca metrics help`);
        const { migrateSharedActors } = await import('../core/metrics/shared-actors.mjs');
        const r = await migrateSharedActors(resolve(a.project || process.cwd()), { names: a.name || [], dryRun: !!a['dry-run'] });
        if (!r.ok) {
          out(`${c('red', '✗')} ${r.slug ?? '(project)'}: ${r.code} — ${r.message}`);
          if (r.stderr) process.stderr.write(r.stderr.endsWith('\n') ? r.stderr : `${r.stderr}\n`);
          if (r.hint) out(`  hint: ${r.hint}`);
          return 1;
        }
        if (r.dryRun) out(`${c('green', '✓')} ${r.slug}: would rewrite ${r.changed} record(s) (${r.names} known name(s))`);
        else if (r.pushed) out(`${c('green', '✓')} ${r.slug}: rewrote ${r.changed} record(s) (pushed)`);
        else out(`${c('green', '✓')} ${r.slug}: nothing to rewrite`);
        return 0;
      }
      default:
        fail(`unknown metrics verb "${verb}"; see: worca metrics help`);
    }
  } catch (err) {
    process.stderr.write(`worca metrics ${verb}: ${err?.message || err}\n`);
    return 1;
  }
}
