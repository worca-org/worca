// src/cli/workflow.mjs — `worca workflow list|export|import` (docs/workflows.md).
import { resolve } from 'node:path';
import process from 'node:process';
import { argsWith } from './shared.mjs';

const WORKFLOW_HELP = `worca workflow: export a saved workflow (as a Claude Code skill, as
shareable JSON, or as a Worca plugin) and import one shared as JSON

Usage:
  worca workflow list                                List workflows (id, name, domain)
  worca workflow export <id> [options]               Export a workflow (see --format)
  worca workflow import <file> [--name <name>] [--accept-scripts]   Import a JSON export into your library ('-' = stdin); --accept-scripts confirms script commands

Export formats (--format):
  claude (default)         A runnable Claude Code skill tree under <dest>/.claude/
  json                     The shareable v2 graph, to stdout (or --out <file>)
  plugin                   A Worca plugin folder (--target <dir>) bundling the workflow,
                           your own agents it uses and the skills they require; the
                           recipient runs: worca plugin link <dir>

Options (claude):
  --global                 Export to the home dir (~/.claude), not a project
  --target <dir>           Export into <dir>/.claude (default: cwd)
  --slug <name>            Skill slug (default: slugified workflow name)
  --dry-run                Show the classification (create/update/no-op/conflict); write nothing
  --on-conflict <mode>     skip (default) | overwrite | namespace conflicting files
Options (json):
  --out <file>             Write to <file> instead of stdout
Options (plugin):
  --target <dir>           The plugin folder (created, or updated in place)
  --marketplace <id>       Instead of a folder: open a pull request that adds (or updates) the plugin
                           in a registered GitHub / Azure DevOps marketplace (see: worca marketplace list).
                           One branch per plugin (worca/plugin/<name>), one commit; forks when you
                           cannot push. A changed re-export bumps the patch version.
  --draft                  With --marketplace: open the pull request as a draft
  --name <plugin>          Plugin name (default: an existing manifest's name, else the folder name)
  --keep-version           Do not patch-bump the manifest version on an update
  --dry-run                Show the classification; write nothing (with --marketplace: also the
                           index change and the PR body; nothing is pushed)

Import: the id is minted from the name; a name already in use gets a " (2)" suffix;
nothing is ever overwritten. A workflow that needs agents you do not have is refused;
ask its author for the plugin export instead.

Export always prints the plan first, then applies (unless --dry-run). A re-export
of an unchanged workflow is an all-no-op. Exit codes: 0 ok, 1 failure, 2 usage/validation errors.
`;

/** `worca workflow export --marketplace`: the file rows (repo-relative), the index change, then the
 *  PR — or why there is none. Dry run prints the PR title + body instead of a link. */
function printMarketplaceExport(r, { out, c }) {
  for (const p of r.files.created) out(`${c('green', 'create')}\t${p}`);
  for (const p of r.files.updated) out(`${c('cyan', 'update')}\t${p}`);
  for (const p of r.files.noop) out(`${c('gray', 'no-op')}\t${p}`);
  for (const s of r.files.skipped) out(`${c('gray', 'skip')}\t${s.path}\t(${s.reason})`);
  if (r.index.added) out(`${c('cyan', 'index')}\tworca-cc-marketplace.json\t+ "${r.subdir}"`);
  for (const w of r.warnings) out(`${c('yellow', 'warn')}\t${w}`);
  if (r.status === 'unchanged') {
    out(`\nNo changes: ${r.marketplace.name} (${r.base}) already has plugin "${r.name}" (${r.versionText}); no pull request opened`);
    return;
  }
  const via = r.pushTo === 'fork' ? (r.fork ? ` from ${r.fork.repo}` : ' from your fork') : '';
  out(`\nplugin "${r.name}" (${r.versionText}) → ${r.marketplace.repo}: ${r.branch} → ${r.base}${via}`);
  if (r.status === 'dry-run') {
    out(`validation: lint ${r.validation.lint}; script cases: ${r.validation.cases}; discovery ${r.validation.discovery}`);
    out(`\n--- pull request: ${r.title}${r.draft ? ' (draft)' : ''}\n${r.body}\n---\ndry run: nothing pushed`);
    return;
  }
  const verb = { opened: 'opened', updated: 'updated (pushed to its branch)', 'up-to-date': 'already up to date' }[r.status];
  out(`pull request ${verb}${r.draft ? ' (draft)' : ''}: ${r.prUrl}`);
}

export async function cmdWorkflow(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  if (!verb || verb === 'help') { process.stdout.write(WORKFLOW_HELP); return 0; }
  const wf = await import('../core/workflows.mjs');
  const xp = await import('../core/workflow-export.mjs');
  const share = await import('../core/workflow-share.mjs');
  const { formatIssue } = await import('../shared/graph/validate.mjs');
  try {
    switch (verb) {
      case 'list': {
        // The built-ins (Default, Lean, Memory defragment) are not in the user store, so
        // prepend them — mirrors the server/UI, which always show them first.
        const items = [wf.GRAPH_DEFAULT_WORKFLOW, wf.GRAPH_LEAN_WORKFLOW, wf.GRAPH_MEMORY_DEFRAG_WORKFLOW, ...(await wf.listWorkflows())];
        for (const w of items) out(`${w.id}\t${w.name}\t${(w.domain || 'general')}`);
        return 0;
      }
      case 'import': {
        const a = pluginArgs(rest, ['--name'], ['--accept-scripts']);
        const file = a._[0];
        if (!file) fail('Usage: worca workflow import <file> [--name <name>]');
        const { readFile } = await import('node:fs/promises');
        let text;
        try {
          text = file === '-'
            ? await new Promise((res, rej) => { let s = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => (s += c)); process.stdin.on('end', () => res(s)); process.stdin.on('error', rej); })
            : await readFile(resolve(process.cwd(), file), 'utf8');
        } catch (e) { process.stderr.write(`worca workflow import: cannot read ${file}: ${e.message}\n`); return 1; }
        let obj;
        try { obj = JSON.parse(text); } catch (e) { process.stderr.write(`worca workflow import: ${file} is not valid JSON (${e.message})\n`); return 2; }
        try {
          // D18: a shared workflow may carry commands that run with worca's privileges — show them once.
          const dry = await share.importGraphWorkflow(obj, { name: a.name, dryRun: true });
          if (dry.scriptNodes.length && !a['accept-scripts']) {
            process.stderr.write(share.formatScriptNodes(dry.scriptNodes));
            process.stderr.write('worca workflow import: re-run with --accept-scripts to import a workflow that runs these commands\n');
            return 2;
          }
          // Reaching here means: no script commands, or the user passed the flag after seeing them above.
          const r = await share.importGraphWorkflow(obj, { name: a.name, acceptScripts: a['accept-scripts'] === true });
          out(`imported\t${r.workflow.id}\t${r.workflow.name}`);
          if (r.renamed) out(c('yellow', `renamed: "${r.requestedName}" was already taken; saved as "${r.workflow.name}"`));
          for (const w of r.warnings || []) out(`${c('yellow', 'warn')}\t${formatIssue(w)}`);
          return 0;
        } catch (e) {
          if (e && e.code === 'INVALID_GRAPH') {
            process.stderr.write(`worca workflow import: ${e.summary || 'invalid graph'}\n`);
            for (const issue of e.errors || []) process.stderr.write(`  - ${formatIssue(issue)}\n`);
            return 2;
          }
          if (e && (e.code === 'BAD_REQUEST' || e.code === 'RESERVED_NAME')) { process.stderr.write(`worca workflow import: ${e.message}\n`); return 2; }
          throw e;
        }
      }
      case 'export': {
        const a = pluginArgs(rest, ['--target', '--slug', '--on-conflict', '--format', '--out', '--name', '--marketplace'], ['--global', '--dry-run', '--keep-version', '--draft']);
        const id = a._[0];
        if (!id) fail('Usage: worca workflow export <id> [--format claude|json|plugin] [--global | --target <dir> | --marketplace <id>] [--slug <name>] [--out <file>] [--name <plugin>] [--keep-version] [--draft] [--dry-run] [--on-conflict=skip|overwrite|namespace]');
        const format = a.format || 'claude';
        if (!['claude', 'json', 'plugin'].includes(format)) fail(`--format must be claude|json|plugin (got ${format})`);
        if ((a.marketplace || a.draft) && format !== 'plugin') fail('--marketplace and --draft apply only to --format plugin');

        if (format === 'json') {
          const payload = await share.exportGraphJson(id);
          const text = JSON.stringify(payload, null, 2) + '\n';
          if (a.out) {
            const { writeFile } = await import('node:fs/promises');
            const dest = resolve(process.cwd(), a.out);
            await writeFile(dest, text, 'utf8');
            out(`${c('green', 'wrote')}\t${dest}`);
          } else {
            process.stdout.write(text);
          }
          return 0;
        }

        if (format === 'plugin') {
          if (a.marketplace) {
            if (a.target) fail('--target and --marketplace are mutually exclusive');
            if (a.global) fail('--global does not apply to --format plugin');
            if (a['keep-version']) fail('--keep-version does not apply to --marketplace (a changed export always bumps the patch version)');
            const mkt = await import('../core/marketplaces.mjs');
            try { mkt.seedBuiltinMarketplace(); } catch { /* registry unwritable: go on without the builtin */ }
            const mp = await import('../core/marketplace-publish.mjs');
            const r = await mp.exportWorkflowToMarketplace({
              workflowId: id, marketplaceId: a.marketplace, pluginName: a.name,
              draft: !!a.draft, dryRun: !!a['dry-run'],
            });
            printMarketplaceExport(r, { out, c });
            return 0;
          }
          if (a.draft) fail('--draft applies only to --marketplace');
          if (!a.target) fail('--format plugin requires --target <dir> (the plugin folder) or --marketplace <id>');
          if (a.global) fail('--global does not apply to --format plugin');
          const r = await xp.exportWorkflowPlugin({
            workflowId: id, targetDir: resolve(process.cwd(), a.target), pluginName: a.name,
            keepVersion: !!a['keep-version'], dryRun: !!a['dry-run'],
          });
          for (const p of r.created) out(`${c('green', 'create')}\t${p}`);
          for (const p of r.updated) out(`${c('cyan', 'update')}\t${p}`);
          for (const p of r.noop) out(`${c('gray', 'no-op')}\t${p}`);
          for (const s of r.skipped) out(`${c('gray', 'skip')}\t${s.path}\t(${s.reason})`);
          for (const s of r.scripts || []) out(`${c('cyan', 'script')}\t${s.key}\t${s.runtime}`);
          for (const w of r.warnings || []) out(`${c('yellow', 'warn')}\t${w}`);
          for (const p of r.written) out(`${c('green', 'wrote')}\t${p}`);
          if (r.validation && !r.validation.ok) {
            out(c('yellow', `\nthe plugin folder does not validate; fix the errors above before sharing it`));
            return 1;
          }
          if (!a['dry-run']) {
            out(`\nplugin "${r.name}" v${r.version} at ${r.dir}`);
            out(`share the folder; the recipient runs: worca plugin link ${r.dir}`);
          }
          return 0;
        }

        if (a.global && a.target) fail('--global and --target are mutually exclusive');
        const onConflict = a['on-conflict'] || 'skip';
        if (!xp.ON_CONFLICT_MODES.includes(onConflict)) fail(`--on-conflict must be ${xp.ON_CONFLICT_MODES.join('|')} (got ${onConflict})`);
        const destination = a.global ? 'global' : 'project';
        const projectDir = a.global ? undefined : (a.target || process.cwd());
        const common = { workflowId: id, destination, projectDir, slug: a.slug };

        // Always show the classification first. A dry-run stops at planExport (writes nothing);
        // an apply reuses the buckets applyExport already computes, so the full resolve+classify
        // pipeline runs ONCE, not twice.
        const printPlan = (p) => {
          for (const path of p.created) out(`${c('green', 'create')}\t${path}`);
          for (const path of p.updated) out(`${c('cyan', 'update')}\t${path}`);
          for (const path of p.noop) out(`${c('gray', 'no-op')}\t${path}`);
          for (const cf of p.conflicts) out(`${c('yellow', 'conflict')}\t${cf.path}\t(${cf.reason})`);
          for (const w of p.warnings || []) out(`${c('yellow', 'warn')}\t${w}`);
          for (const o of p.orphans || []) out(`${c('gray', 'orphan')}\t${o}`);
        };

        if (a['dry-run']) { printPlan(await xp.planExport(common)); return 0; }

        const applied = await xp.applyExport({ ...common, onConflict });
        printPlan(applied);
        for (const p of applied.written) out(`${c('green', 'wrote')}\t${p}`);
        for (const p of applied.skipped) out(`${c('gray', 'skip')}\t${p}`);
        if (applied.conflicts.length) {
          // A partial export (conflicts skipped) can leave a non-runnable skill on disk. Warn AND
          // exit non-zero so a CI/script that only checks the exit code does not treat it as success.
          out(c('yellow', `\n${applied.conflicts.length} conflict(s) left unresolved (--on-conflict=${onConflict}). Re-run with --on-conflict=overwrite|namespace.`));
          return 1;
        }
        return 0;
      }
      default: fail(`unknown workflow verb "${verb}"; see: worca workflow help`);
    }
  } catch (err) {
    process.stderr.write(`worca workflow ${verb}: ${err && err.message ? err.message : err}\n`);
    return 1;
  }
}
