// src/cli/marketplace.mjs — `worca marketplace add|list|refresh|remove` (docs/plugins.md).
import process from 'node:process';
import { argsWith, confirmPlugin } from './shared.mjs';

const MARKETPLACE_HELP = `worca marketplace: manage plugin marketplaces (repos whose plugins show up as installable)

Usage:
  worca marketplace add <repo-url|owner/repo|path>   Register + sync a marketplace
  worca marketplace list                             Registered marketplaces + their plugins
  worca marketplace refresh [id]                     Re-sync one marketplace (or all)
  worca marketplace remove <id> [--yes]              Unregister (installed plugins remain)

Removing a marketplace only removes discovery; already-installed plugins keep
working, including updates (install provenance lives in plugins.lock.json).
Exit codes: 0 ok, 1 failure, 2 usage/validation errors.
`;

/** `worca marketplace <verb> …` — dispatch. Seeds the builtin marketplace
 *  lazily (a no-op file write after the first time; never any git work). */
export async function cmdMarketplace(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  if (!verb || verb === 'help') {
    process.stdout.write(MARKETPLACE_HELP);
    return 0;
  }
  const mkt = await import('../core/marketplaces.mjs');
  try { mkt.seedBuiltinMarketplace(); } catch { /* registry unwritable: go on without the builtin */ }
  try {
    switch (verb) {
      case 'add': {
        const a = pluginArgs(rest);
        const url = a._[0];
        if (!url) fail('Usage: worca marketplace add <repo-url|owner/repo|path>');
        const entry = await mkt.addMarketplace(url);
        out(`added marketplace ${entry.name}\t${entry.id}\t@ ${entry.lastSync.sha.slice(0, 7)}`);
        for (const p of entry.plugins) out(`  ${p.name}\t${p.version || (entry.lastSync ? entry.lastSync.sha.slice(0, 7) : '')}\t${p.description || ''}`);
        for (const w of entry.warnings) out(c('yellow', `  warning: ${w}`));
        out(`install with: worca plugin install <name>`);
        return 0;
      }
      case 'list': {
        const entries = mkt.listMarketplaces();
        if (!entries.length) {
          mkt.readMarketplaces({ toChange: true });   // a damaged list lists nothing: say that
          out('No marketplaces registered. Add one with `worca marketplace add <repo-url>`.');
          return 0;
        }
        for (const m of entries) {
          const sync = m.lastSync ? `${m.lastSync.sha.slice(0, 7)} (${m.plugins.length} plugins)` : 'never synced';
          out(`${m.name}\t${m.id}\t${m.url}\t${sync}${m.builtin ? '\tbuilt-in' : ''}${mkt.marketplaceNeedsGit(m.url) ? '\tneeds git' : ''}`);
          for (const w of m.warnings || []) out(c('yellow', `  warning: ${w}`));
        }
        return 0;
      }
      case 'refresh': {
        const a = pluginArgs(rest);
        const entries = a._[0] ? [await mkt.syncMarketplace(a._[0])] : await mkt.refreshAllMarketplaces();
        for (const m of entries) {
          const sync = m.lastSync ? `${m.lastSync.sha.slice(0, 7)} (${m.plugins.length} plugins)` : 'never synced';
          out(`${m.name}\t${sync}${mkt.marketplaceNeedsGit(m.url) ? '\tneeds git' : ''}`);   // kept as stored until git is back
          for (const w of m.warnings || []) out(c('yellow', `  warning: ${w}`));
        }
        return 0;
      }
      case 'remove': {
        const a = pluginArgs(rest, [], ['--yes']);
        const id = a._[0];
        if (!id) fail('Usage: worca marketplace remove <id> [--yes]');
        if (!(await confirmPlugin(`Remove marketplace "${id}"? Installed plugins remain.`, !!a.yes, { out, c }))) {
          out('aborted');
          return 1;
        }
        mkt.removeMarketplace(id);
        out(`removed marketplace ${id}; installed plugins remain (managed via worca plugin …)`);
        return 0;
      }
      default:
        fail(`unknown marketplace verb "${verb}"; see: worca marketplace help`);
    }
  } catch (err) {
    const kind = err?.kind ? `[${err.kind}] ` : '';
    process.stderr.write(`worca marketplace ${verb}: ${kind}${err?.message || err}\n`);
    for (const ref of err?.references || []) {
      process.stderr.write(`  referenced by: ${typeof ref === 'string' ? ref : JSON.stringify(ref)}\n`);
    }
    return 1;
  }
}
