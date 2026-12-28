import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { cmdMarketplace } from './marketplace.mjs';
import { argsWith, benchStopper, confirmPlugin, flushed } from './shared.mjs';

const PLUGIN_HELP = `worca plugin: manage worca-cc plugins (task sources, agents, skills, workflows)

Usage:
  worca plugin add <repo-url>                     Register a plugin marketplace (alias of: worca marketplace add)
  worca plugin install <name> [--repo <url>] [--marketplace <id>] [--ref <sha>] [--yes]
  worca plugin list                               Installed plugins (from plugins.lock.json)
  worca plugin update <name> [--yes] [--diff]     Preview commits, diffstat + manifest delta (--diff: full diff), then update
  worca plugin remove <name> [--purge]            Uninstall (--purge also deletes data/)
  worca plugin purge <name>                       Remove with data/, or delete a removed plugin's leftover data/
  worca plugin storage [--json]                   What plugins and marketplaces keep on disk, by category
  worca plugin clean [--leftovers] [--yes] [--dry-run]
                                                  Delete unused marketplace downloads and old versions
                                                  (--leftovers: also the settings and secrets of removed
                                                  plugins; they cannot be recovered)
  worca plugin enable <name> | disable <name>     Toggle without removing files
  worca plugin doctor [name] [--fix]              Health checks (--fix re-runs deterministic setup on failure)
  worca plugin prune [--purge] [--yes] [--include-orphans]
                                                  Remove plugins their marketplace no longer lists
                                                  (data/ is kept unless --purge; plugins whose marketplace
                                                  was removed only with --include-orphans)
  worca plugin link <dir>                         Dev mode: use a local dir as "current"
  worca plugin reimport <name>                    Re-read the plugin's pipeline templates (a linked dir is live-edited)
  worca plugin init <name> [--dir <D>] [--with task-source,agents,skills,workflows]
  worca plugin new-script <key> [--runtime <runtime>] [--dir <plugin dir>]
                                                  Scaffold scripts/<key>: sidecar, source and one
                                                  sample case (runtimes: worca script help)
  worca plugin validate <dir> [--strict] [--run-cases]   Lint a plugin dir (--strict: unknown fields error;
                                                  --run-cases: run every shipped script case)
  worca plugin exec <name> <sourceId> <op> [--args '<json>'] [--profile <id>] [--inspect]   Debug one connector op
  worca plugin channel <name> <channelId> [--check] [--inspect]            Run a chat channel worker in the
                                                  foreground (typed lines = simulated inbound); --check runs
                                                  the module's validateConfig once and exits

Exit codes: 0 ok, 1 failure, 2 usage/validation errors.
`;

function contribSummary(x) {
  const n = (v) => (Array.isArray(v) ? v.length : Number.isFinite(v) ? v : 0);
  const b = x || {};
  const parts = [
    [n(b.taskSources), 'source', 'sources'],
    [n(b.chatChannels), 'chat channel', 'chat channels'],
    [n(b.agents), 'agent', 'agents'],
    [n(b.scripts), 'script', 'scripts'],
    [n(b.skills), 'skill', 'skills'],
    [n(b.workflows), 'workflow', 'workflows'],
    [n(b.mcpServers), 'MCP server', 'MCP servers'],
  ]
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  return parts.length ? parts.join(', ') : 'no contributions';
}

async function printInventory(inv, { out, c }) {
  const i = inv || {};
  for (const s of i.taskSources || []) {
    out(`  task source: ${s.id} (${s.displayName})${s.secrets?.length ? `, secrets: ${s.secrets.join(', ')}` : ''}`);
  }
  for (const ch of i.chatChannels || []) {
    const dirs = [ch.inbound && 'inbound', ch.outbound && 'outbound'].filter(Boolean).join('+');
    out(`  chat channel: ${ch.id} (${ch.platform}, ${dirs}, persistent worker)${ch.secrets?.length ? `, secrets: ${ch.secrets.join(', ')}` : ''}`);
    if (ch.inbound) out('    WARNING: inbound chat can pause/stop/approve runs; bot token or allowed-chat membership controls worca-cc');
  }
  for (const a of i.agents || []) {
    out(`  agent: ${a.key}${a.tools?.length ? ` (tools: ${a.tools.join(', ')})` : ''}`);
    const forms = Array.isArray(a.forms) ? a.forms : [];
    if (forms.length) {
      const types = Array.isArray(a.fileTypes) ? a.fileTypes : [];
      out(`    ${forms.length} form${forms.length === 1 ? '' : 's'}: ${forms.join(', ')}`
        + (types.length ? `, may display ${types.join(', ')} from the run folder` : ''));
    }
  }
  for (const s of i.scripts || []) {
    out(`  script: ${s.key} (${s.runtime}${s.command ? `, ${s.command}` : s.file ? `, ${s.file}` : ''})`);
  }
  const { scriptsSummary, pythonNoticeFor } = await import('../core/plugin-store.mjs');
  const summary = scriptsSummary(i.scripts);
  if (summary) out(`  ${summary}`);
  const notice = await pythonNoticeFor(i.scripts);
  if (notice) out(c('yellow', `  ${notice}`));
  for (const s of i.mcpServers || []) out(`  MCP server: ${s.name} (${s.type}): ${s.command || s.url}`);
  for (const s of i.skills || []) out(`  skill: ${s}`);
  for (const w of i.workflows || []) out(`  workflow: ${w}`);
  if (i.depCount != null) out(`  npm dependencies: ${i.depCount}`);
  for (const cmd of i.setupCommands || []) out(`  setup: ${cmd}`);
}

function printIgnored(ignored, { out, c }) {
  const list = Array.isArray(ignored) ? ignored : [];
  if (!list.length) return;
  out(c('yellow', `  ${list.length} contribution${list.length > 1 ? 's' : ''} ignored:`));
  for (const i of list) out(c('yellow', `    ${i.file}: ${i.reason}`));
}

function camelizePluginName(name) {
  return name.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

const INIT_PARTS = ['task-source', 'agents', 'skills', 'workflows'];

async function pluginInit(rest, { out, fail }) {
  const pluginArgs = argsWith(fail);
  const a = pluginArgs(rest, ['--dir', '--with'], []);
  const name = a._[0];
  if (!name) fail('Usage: worca plugin init <name> [--dir <D>] [--with task-source,agents,skills,workflows]');
  if (!/^[a-z][a-z0-9-]*$/.test(name)) fail(`plugin name must be kebab-case (got "${name}")`);
  const withParts = a.with ? a.with.split(',').map((s) => s.trim()).filter(Boolean) : INIT_PARTS;
  for (const part of withParts) {
    if (!INIT_PARTS.includes(part)) fail(`unknown --with part "${part}" (known: ${INIT_PARTS.join(', ')})`);
  }
  const target = resolve(process.cwd(), a.dir || name);
  const { mkdir, writeFile, chmod, readdir } = await import('node:fs/promises');
  try {
    if ((await readdir(target)).length) {
      process.stderr.write(`target dir ${target} exists and is not empty\n`);
      return 1;
    }
  } catch {}

  const agentKey = camelizePluginName(name) + 'Helper';
  const files = new Map();

  const manifestObj = {
    name,
    version: '0.1.0',
    description: 'Scaffolded worca plugin: edit me',
    engines: { 'worca-cc-api': '>=4 <5' },
  };
  if (withParts.includes('task-source')) {
    manifestObj.taskSources = [{
      id: 'main',
      displayName: name,
      module: './connector/index.mjs',
      configSchema: [
        { key: 'token', type: 'text', secret: true, required: false, label: 'API token', help: 'Optional. Use {"$env":"MY_TOKEN"} to read it from the environment.' },
      ],
      inputs: [
        { key: 'filter', type: 'text', label: 'Filter', default: '' },
        { key: 'task', type: 'task-browser', label: 'Task' },
      ],
    }];
    files.set('connector/index.mjs', [
      'const TASKS = [',
      "  { id: 'DEMO-1', title: 'First demo task', url: 'https://example.invalid/demo/1', state: 'open', labels: ['demo'], updatedAt: '2026-01-01T00:00:00.000Z' },",
      "  { id: 'DEMO-2', title: 'Second demo task', url: 'https://example.invalid/demo/2', state: 'open', labels: [], updatedAt: '2026-01-02T00:00:00.000Z' },",
      '];',
      '',
      'export default function createTaskSource(ctx) {',
      '  return {',
      '    async validateConfig() {',
      '      return { ok: true };',
      '    },',
      '    async listTasks({ search } = {}) {',
      "      const needle = String(search || '').trim().toLowerCase();",
      '      const tasks = needle ? TASKS.filter((t) => t.title.toLowerCase().includes(needle)) : TASKS;',
      '      return { tasks };',
      '    },',
      '    async getTask(id) {',
      '      const t = TASKS.find((x) => x.id === id);',
      '      if (!t) return null;',
      "      return { ...t, body: ['## Goal', '', 'Replace this connector with real API calls.'].join('\\n'), meta: { source: 'scaffold' } };",
      '    },',
      '    async reportResult(id, r) {',
      "      await ctx.state.set('lastReport', JSON.stringify({ id, status: r.status, summary: r.summary, links: r.links || [] }));",
      '    },',
      '    capabilities() {',
      '      return { writeBack: true, incrementalSync: false };',
      '    },',
      '  };',
      '}',
      '',
    ].join('\n'));
  }
  if (withParts.includes('agents')) {
    files.set(`agents/${agentKey}.meta.json`, JSON.stringify({
      metaVersion: 2,
      key: agentKey,
      displayName: 'Example Helper',
      description: `Example agent installed by the ${name} plugin`,
      color: 'amber',
      agentFile: `${agentKey}.md`,
      runnerType: 'producer',
      inputs: [{ id: 'task', type: 'md', required: true }],
      outputs: [{ id: 'notes', type: 'md', filename: 'notes.md', store: 'run' }],
      ...(withParts.includes('skills') ? { requiresSkills: ['example-skill'] } : {}),
      order: 900,
    }, null, 2) + '\n');
    files.set(`agents/${agentKey}.md`, [
      '---',
      `name: ${agentKey}`,
      'description: Example plugin agent. Replace with real instructions.',
      'tools: Read, Grep, Glob',
      'model: inherit',
      '---',
      '',
      `You are an example agent shipped by the "${name}" worca plugin.`,
      'Acknowledge the task you were given and describe what a real agent would do here.',
      '',
    ].join('\n'));
  }
  if (withParts.includes('skills')) {
    files.set('skills/example-skill/SKILL.md', [
      '---',
      'name: example-skill',
      `description: Example helper skill shipped by the ${name} plugin. Agents run helper.sh via Bash.`,
      '---',
      '',
      '# example-skill',
      '',
      'Run ./helper.sh (relative to this skill directory) to print a deterministic marker line.',
      '',
    ].join('\n'));
    files.set('skills/example-skill/helper.sh', '#!/bin/sh\necho "example-skill helper ok"\n');
  }
  if (withParts.includes('workflows')) {
    const withAgent = withParts.includes('agents');
    const key = withAgent ? agentKey : 'planner';
    const outPort = withAgent ? 'notes' : 'plan';
    files.set('workflows/example-flow.json', JSON.stringify({
      name: `${name} example flow`,
      version: 2,
      domain: 'general',
      nodes: [
        { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
        { id: 'n_helper', kind: 'agent', key, x: 320, y: 200, config: {} },
        { id: 'n_end', kind: 'end', x: 600, y: 200, config: {} },
      ],
      wires: [
        { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_helper', port: 'task' } },
        { id: 'w2', from: { node: 'n_helper', port: outPort }, to: { node: 'n_end', port: 'result' } },
      ],
    }, null, 2) + '\n');
  }
  files.set('worca-cc-plugin.json', JSON.stringify(manifestObj, null, 2) + '\n');

  for (const [rel, content] of files) {
    const dest = join(target, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, content, 'utf8');
  }
  if (files.has('skills/example-skill/helper.sh')) {
    await chmod(join(target, 'skills/example-skill/helper.sh'), 0o755);
  }

  const { validatePluginDir } = await import('../core/plugin-manifest.mjs');
  const v = validatePluginDir(target, { strict: true });
  if (!v.ok) {
    for (const p of v.problems) process.stderr.write(`${p.level}: ${p.message}\n`);
    return 1;
  }
  out(`scaffolded ${name} at ${target}`);
  out('next steps:');
  if (withParts.includes('task-source')) out(`  replace the demo tasks in ${join(target, 'connector', 'index.mjs')} with real API calls`);
  out(`  worca plugin link ${target}`);
  if (withParts.includes('task-source')) out(`  WORCA_MOCK=1 worca plugin exec ${name} main listTasks`);
  return 0;
}

async function pluginNewScript(rest, { out, fail }) {
  const pluginArgs = argsWith(fail);
  const { SCRIPT_RUNTIMES, validateScriptMetaV2, normalizeScriptMeta } = await import('../shared/graph/script-meta.mjs');
  const a = pluginArgs(rest, ['--runtime', '--dir'], []);
  const key = a._[0];
  if (!key) fail(`Usage: worca plugin new-script <key> [--runtime ${SCRIPT_RUNTIMES.join('|')}] [--dir <plugin dir>]`);
  const runtime = a.runtime || 'node';
  if (!SCRIPT_RUNTIMES.includes(runtime)) fail(`--runtime must be one of ${SCRIPT_RUNTIMES.join(', ')} (got ${runtime})`);

  const target = resolve(process.cwd(), a.dir || '.');
  const { existsSync } = await import('node:fs');
  if (!existsSync(join(target, 'worca-cc-plugin.json'))) {
    process.stderr.write(`worca plugin new-script: ${target} is not a plugin folder (no worca-cc-plugin.json); `
      + 'scaffold one with: worca plugin init <name>\n');
    return 2;
  }

  const tpl = await import('../shared/graph/script-templates.mjs');
  const { programText } = await import('../core/script-store.mjs');
  const meta = tpl.scriptMetaTemplate(key, runtime);
  const { errors } = validateScriptMetaV2(meta);
  if (errors.length) {
    for (const e of errors) process.stderr.write(`worca plugin new-script: ${e}\n`);
    return 2;
  }

  const { assertKeyAllowed } = await import('../core/script-store.mjs');
  try { assertKeyAllowed(key); } catch (e) {
    process.stderr.write(`worca plugin new-script: ${e.message}\n`);
    return 2;
  }
  const { loadScriptRegistry } = await import('../core/script-registry.mjs');
  const { loadAgentRegistry } = await import('../core/agent-registry.mjs');
  const lower = key.toLowerCase();
  const heldBy = (reg) => Object.keys(reg).find((k) => k.toLowerCase() === lower);
  const builtinScript = heldBy(loadScriptRegistry({ userScriptsDir: null, includePlugins: false, agentKeys: null }));
  const builtinAgent = heldBy(loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false }));
  if (builtinScript || builtinAgent) {
    process.stderr.write(`worca plugin new-script: "${key}" is taken by the built-in ${builtinScript ? 'script' : 'agent'} `
      + `"${builtinScript || builtinAgent}"; a plugin script with that key is never loaded; pick another key\n`);
    return 2;
  }
  if (existsSync(join(target, 'agents', `${key}.meta.json`))) {
    process.stderr.write(`worca plugin new-script: this plugin already ships an agent "${key}"; `
      + 'scripts and agents share one namespace, so pick another key\n');
    return 2;
  }

  const files = new Map();
  files.set(`${key}.meta.json`, JSON.stringify(meta, null, 2) + '\n');
  if (runtime === 'shell') {
    files.set(`${key}.sh`, programText('shell', tpl.scriptSourceTemplate(runtime)));
    files.set(`${key}.cmd`, programText('shell', tpl.scriptSourceTemplate(runtime, { win32: true }), { win32: true }));
  } else {
    files.set(`${key}.${runtime === 'python' ? 'py' : 'mjs'}`, tpl.scriptSourceTemplate(runtime));
  }
  files.set(`${key}.tests.json`, JSON.stringify(tpl.sampleCasesTemplate(normalizeScriptMeta(meta).meta), null, 2) + '\n');

  const dir = join(target, 'scripts');
  for (const name of files.keys()) {
    if (existsSync(join(dir, name))) {
      process.stderr.write(`worca plugin new-script: scripts/${name} already exists in ${target}\n`);
      return 1;
    }
  }
  const { mkdir, writeFile, chmod } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  for (const [name, text] of files) {
    await writeFile(join(dir, name), text, 'utf8');
    out(`created\t${join(dir, name)}`);
  }
  if (runtime === 'shell') {
    try { await chmod(join(dir, `${key}.sh`), 0o755); } catch {}
  }

  const { validatePluginDir } = await import('../core/plugin-manifest.mjs');
  const v = validatePluginDir(target);
  for (const p of v.problems) process.stderr.write(`${p.level}: ${p.message}\n`);
  if (!v.ok) return 1;
  out(`next: worca plugin validate ${target} --run-cases`);
  return 0;
}

export async function cmdPlugin(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  if (!verb || verb === 'help') {
    process.stdout.write(PLUGIN_HELP);
    return 0;
  }

  const store = await import('../core/plugin-store.mjs');
  const { pluginsLockToChange } = await import('../core/plugins-lock.mjs');
  const repoMod = await import('../core/plugin-repo.mjs');
  const manifestMod = await import('../core/plugin-manifest.mjs');
  try {
    await (await import('../core/mcp/catalog.mjs')).reconcileMcpStore();
  } catch (err) {
    process.stderr.write(`warning: MCP registry reconcile skipped: ${err?.message || err}\n`);
  }

  try {
    switch (verb) {
      case 'add': {
        const a = pluginArgs(rest);
        const url = a._[0];
        if (!url) fail('Usage: worca plugin add <repo-url>  (alias of: worca marketplace add)');
        out('note: `worca plugin add` now registers a marketplace (persisted); same as `worca marketplace add`');
        return cmdMarketplace(['add', url], { out, c, fail });
      }

      case 'install': {
        const a = pluginArgs(rest, ['--repo', '--ref', '--marketplace'], ['--yes']);
        const name = a._[0];
        if (!name) fail('Usage: worca plugin install <name> [--repo <url>] [--marketplace <id>] [--ref <sha>] [--yes]');
        const mkt = await import('../core/marketplaces.mjs');
        try { mkt.seedBuiltinMarketplace(); } catch {}
        let repoUrl = a.repo;
        let marketplace = a.marketplace || null;
        if (!repoUrl && marketplace) {
          const m = Object.values(mkt.readMarketplaces({ toChange: true }).marketplaces).find((x) => x.id === marketplace);
          if (!m) fail(`unknown marketplace "${marketplace}"; see: worca marketplace list`);
          repoUrl = m.url;
        }
        if (!repoUrl) {
          let hit = mkt.resolveInstallSource(name, {});
          if (!hit && mkt.listMarketplaces().some((m) => !m.lastSync)) {
            for (const m of mkt.listMarketplaces()) { if (!m.lastSync) { try { await mkt.syncMarketplace(m.id); } catch {} } }
            hit = mkt.resolveInstallSource(name, {});
          }
          if (hit && hit.candidates) {
            process.stderr.write(`plugin "${name}" exists in ${hit.candidates.length} marketplaces; pass --repo <url> or --marketplace <id>:\n`);
            for (const cnd of hit.candidates) process.stderr.write(`  --marketplace ${cnd.marketplace}\t${cnd.repoUrl}\n`);
            return 1;
          }
          if (hit) {
            repoUrl = hit.repoUrl;
            marketplace = marketplace ?? hit.marketplace;
          }
        }
        if (!repoUrl) fail(`plugin "${name}" not found in the lock or any marketplace; pass --repo <url> (or add a marketplace first)`);
        const followed = marketplace ? mkt.listMarketplaces().find((x) => x.id === marketplace)?.ref : null;
        const found = await repoMod.addPluginRepo(repoUrl, followed ? { ref: followed } : {});
        const entry = found.discovered.find((d) => d.name === name);
        if (!entry) {
          process.stderr.write(`plugin "${name}" not found in ${repoUrl} (discovered: ${found.discovered.map((d) => d.name).join(', ') || 'none'})\n`);
          return 1;
        }
        const sha = a.ref || found.sha;
        const m = entry.manifest;
        out(`will install ${m.name} ${m.version || ''} @ ${sha.slice(0, 7)} from ${repoUrl}`);
        if (m.description) out(`  ${m.description}`);
        for (const s of m.taskSources || []) {
          const secrets = (s.configSchema || []).filter((f) => f.secret).map((f) => f.key);
          out(`  task source: ${s.id} (${s.displayName})${secrets.length ? `, requests secrets: ${secrets.join(', ')}` : ''}`);
        }
        for (const n of Object.keys(m.mcpServers || {}).sort()) {
          const s = store.mcpInventoryRow(n, m.mcpServers[n]);
          out(`  MCP server: ${s.name} (${s.type}): ${s.command || s.url}`);
        }
        if (m.setup?.node) out('  setup: npm ci --prefix <versionDir> --ignore-scripts --omit=dev');
        if (m.setup?.python) out('  setup: uv sync --project <versionDir>');
        if (!(await confirmPlugin('Install?', !!a.yes, { out, c }))) {
          out('aborted (nothing installed)');
          return 1;
        }
        const res = await store.installPlugin({ repoUrl, subdir: entry.subdir, name, sha, ...(marketplace ? { marketplace } : {}) });
        out('installed:');
        await printInventory(res.inventory, { out, c });
        printIgnored(res.ignored, { out, c });
        return 0;
      }

      case 'list': {
        const { marketplacesOrNull } = await import('../core/marketplaces.mjs');
        const { marketplaceStateText } = await import('../core/plugin-listing.mjs');
        const plugins = store.listInstalledPlugins({ registry: marketplacesOrNull() });
        if (!plugins.length) {
          pluginsLockToChange();
          out('No plugins installed. Browse marketplaces with `worca marketplace list` or add one with `worca marketplace add <repo-url>`.');
          return 0;
        }
        for (const p of plugins) {
          const version = p.linked ? 'linked' : p.version || (p.pinnedSha || '').slice(0, 7);
          const flags = [p.enabled ? 'enabled' : 'disabled', ...(p.linked ? ['linked'] : [])].join(', ');
          const flagged = p.marketplaceState ? `\t${marketplaceStateText(p.marketplaceState)}` : '';
          out(`${p.name}\t${version}\t${flags}\t${contribSummary(p.contributions)}${flagged}`);
          if (p.apiMismatch) out(c('yellow', `  ${p.apiMismatch.message}`));
          printIgnored(p.ignored, { out, c });
        }
        return 0;
      }

      case 'update': {
        const a = pluginArgs(rest, [], ['--yes', '--diff']);
        const name = a._[0];
        if (!name) fail('Usage: worca plugin update <name> [--yes] [--diff]');
        const cand = await repoMod.fetchCandidate(name, { fullDiff: !!a.diff });
        if (cand.candidateSha === cand.pinnedSha) {
          out(`${name} is already up to date (${cand.pinnedSha.slice(0, 7)})`);
          return 0;
        }
        out(`${name}: ${cand.pinnedSha.slice(0, 7)} -> ${cand.candidateSha.slice(0, 7)}`);
        for (const commit of cand.commits) out(`  ${commit.sha.slice(0, 7)} ${commit.subject}`);
        if (cand.diffstat) out(cand.diffstat);
        const delta = cand.manifestDelta || {};
        for (const k of delta.newSecrets || []) out(c('red', `  NEW SECRET requested: ${k}`));
        for (const k of delta.newChannelSecrets || []) out(c('red', `  NEW CHAT SECRET requested: ${k}`));
        for (const s of delta.newTaskSources || []) out(c('yellow', `  new task source: ${s}`));
        for (const s of delta.newChatChannels || []) out(c('yellow', `  new chat channel: ${s}`));
        for (const ag of delta.newAgents || []) out(c('yellow', `  new agent: ${ag}`));
        if (delta.setupChanged) out(c('yellow', '  setup commands changed'));
        for (const m of delta.envChangedModels || []) out(c('red', `  MODEL ENV CHANGED (check its base URL): ${m}`));
        for (const k of delta.newModelSecrets || []) out(c('red', `  NEW MODEL SECRET requested: ${k}`));
        for (const m of delta.newModels || []) out(c('yellow', `  new model: ${m}`));
        for (const m of delta.removedModels || []) out(c('yellow', `  removed model: ${m}`));
        for (const l of delta.mcpLines || []) out(c(l.red ? 'red' : 'yellow', `  ${l.text}`));
        for (const l of delta.skillLines || []) out(c(l.red ? 'red' : 'yellow', `  ${l.text}`));
        if (a.diff && cand.diffFull) out(cand.diffFull);
        if (!(await confirmPlugin('Update?', !!a.yes, { out, c }))) {
          out('aborted (still pinned)');
          return 1;
        }
        await store.updatePlugin(name, { expectSha: cand.candidateSha });
        out(`updated ${name} to ${cand.candidateSha.slice(0, 7)}`);
        return 0;
      }

      case 'remove':
      case 'purge': {
        const a = pluginArgs(rest, [], ['--purge']);
        const name = a._[0];
        if (!name) fail(`Usage: worca plugin ${verb} <name>${verb === 'remove' ? ' [--purge]' : ''}`);
        if (verb === 'purge' && !Object.hasOwn(pluginsLockToChange(), name)) {
          await store.purgePluginData(name);
          out(`purged ${name}: data/ deleted (config, secrets, state)`);
          return 0;
        }
        const purge = verb === 'purge' || !!a.purge;
        await store.uninstallPlugin(name, { purge });
        out(`removed ${name}`);
        out(purge ? 'data/ purged (config, secrets, state)' : `data/ kept; remove it with: worca plugin purge ${name}`);
        return 0;
      }

      case 'storage': {
        const a = pluginArgs(rest, [], ['--json']);
        const { scanPluginStorage } = await import('../core/plugin-storage.mjs');
        const { sizeLabel } = await import('../shared/size-label.mjs');
        const rep = await scanPluginStorage();
        if (a.json) { process.stdout.write(`${JSON.stringify(rep, null, 2)}\n`); return 0; }
        const size = (b) => (b == null ? 'too large to count' : sizeLabel(b));
        out('Marketplace downloads');
        if (!rep.caches.length) out('  none');
        for (const x of rep.caches) out(`  ${x.label}\t${size(x.bytes)}\t${x.inUse ? `in use (${x.usedBy.join(', ')})` : 'unused'}${x.reason && !x.inUse ? ` — ${x.reason}` : ''}`);
        out('Old versions');
        if (!rep.versions.length) out('  none');
        for (const x of rep.versions) out(`  ${x.id}\t${size(x.bytes)}\t${x.deletable ? 'unused' : `kept — ${x.reason}`}`);
        out('Removed plugins (settings and secrets left behind)');
        if (!rep.leftovers.length) out('  none');
        for (const x of rep.leftovers) out(`  ${x.plugin}\t${size(x.bytes)}\t${x.secrets} secret${x.secrets === 1 ? '' : 's'}, ${x.profiles} profile${x.profiles === 1 ? '' : 's'}${x.hasConfig ? ', config' : ''}`);
        if (rep.vault.state === 'unavailable') out('Saved secrets could not be counted: the vault is locked.');
        out(`Total ${sizeLabel(rep.totals.bytes)}; cleanable ${sizeLabel(rep.totals.cleanableBytes)}; leftovers ${sizeLabel(rep.totals.leftoverBytes)}`);
        return 0;
      }

      case 'clean': {
        const a = pluginArgs(rest, [], ['--leftovers', '--yes', '--dry-run']);
        if (a._.length) fail('Usage: worca plugin clean [--leftovers] [--yes] [--dry-run]');
        const { scanPluginStorage, cleanPluginStorage } = await import('../core/plugin-storage.mjs');
        const { sizeLabel } = await import('../shared/size-label.mjs');
        const opts = { caches: true, versions: true, leftovers: !!a.leftovers };
        const plan = await cleanPluginStorage({ ...opts, dryRun: true });
        if (!plan.deleted.length) { out('Nothing to clean.'); return 0; }
        const rep = await scanPluginStorage();
        const nameOf = (d) => (d.kind === 'cache' ? rep.caches.find((c) => c.id === d.id)?.label : d.id);
        for (const d of plan.deleted) out(`  ${d.kind}\t${nameOf(d)}\t${d.bytes == null ? '' : sizeLabel(d.bytes)}`);
        out(`${a['dry-run'] ? 'Would free' : 'This frees'} ${sizeLabel(plan.freedBytes)}.`);
        if (a['dry-run']) return 0;
        if (a.leftovers && plan.deleted.some((d) => d.kind === 'leftover')) out('These hold settings and secrets of removed plugins. They cannot be recovered.');
        if (!(await confirmPlugin('Clean up?', !!a.yes, { out, c }))) { out('aborted'); return 1; }
        const listed = plan.deleted.filter((d) => d.kind === 'leftover').map((d) => ({ kind: 'leftover', id: d.id }));
        const res = await cleanPluginStorage({ caches: true, versions: true, ...(listed.length ? { items: listed } : {}) });
        out(`Freed ${sizeLabel(res.freedBytes)}.`);
        for (const f of res.failed) process.stderr.write(`${f.kind} ${f.id}: ${f.error}\n`);
        return res.failed.length ? 1 : 0;
      }

      case 'prune': {
        const a = pluginArgs(rest, [], ['--purge', '--yes', '--include-orphans']);
        if (a._.length) fail('Usage: worca plugin prune [--purge] [--yes] [--include-orphans]');
        const { flaggedPlugins, marketplaceStateText } = await import('../core/plugin-listing.mjs');
        const flagged = flaggedPlugins({ includeOrphans: !!a['include-orphans'] });
        if (!flagged.length) {
          out('Nothing to prune: every plugin is still listed by its marketplace.');
          if (!a['include-orphans']) {
            const orphans = flaggedPlugins({ includeOrphans: true }).filter((f) => f.state.state === 'marketplace-removed');
            if (orphans.length) out(`${orphans.map((o) => o.name).join(', ')} came from a removed marketplace; add --include-orphans to remove ${orphans.length === 1 ? 'it' : 'them'}.`);
          }
          return 0;
        }
        out('Plugins their marketplace no longer lists:');
        for (const f of flagged) out(`  ${f.name}\t${f.version ?? ''}\t${marketplaceStateText(f.state)}`);
        out(a.purge ? 'Their data/ (config, secrets, state) will be deleted.' : 'Their data/ is kept; add --purge to delete it.');
        if (!(await confirmPlugin(`Remove ${flagged.length} plugin${flagged.length === 1 ? '' : 's'}?`, !!a.yes, { out, c }))) {
          out('aborted');
          return 1;
        }
        let failed = 0;
        for (const f of flagged) {
          if (!flaggedPlugins({ includeOrphans: !!a['include-orphans'] }).some((x) => x.name === f.name)) { out(`skipped ${f.name}: no longer flagged`); continue; }
          try {
            await store.uninstallPlugin(f.name, { purge: !!a.purge });
            out(`removed ${f.name}`);
          } catch (err) {
            failed++;
            process.stderr.write(`${f.name}: ${err?.message || err}\n`);
            for (const r of err?.references || []) process.stderr.write(`  referenced by ${r.name || r.label || r.id}\n`);
          }
        }
        return failed ? 1 : 0;
      }

      case 'enable':
      case 'disable': {
        const a = pluginArgs(rest);
        const name = a._[0];
        if (!name) fail(`Usage: worca plugin ${verb} <name>`);
        store.setPluginEnabled(name, verb === 'enable');
        out(`${verb}d ${name}`);
        return 0;
      }

      case 'doctor': {
        const a = pluginArgs(rest, [], ['--fix']);
        const names = a._[0] ? [a._[0]] : store.listInstalledPlugins().map((p) => p.name);
        if (!names.length) {
          pluginsLockToChange();
          out('No plugins installed.');
          return 0;
        }
        const { marketplacesOrNull } = await import('../core/marketplaces.mjs');
        const { marketplaceStateOf, marketplaceStateText } = await import('../core/plugin-listing.mjs');
        const { readPluginsLock: lockNow } = await import('../core/plugins-lock.mjs');
        const registryNow = marketplacesOrNull();
        let allOk = true;
        for (const name of names) {
          const report = await store.doctorPlugin(name);
          const note = marketplaceStateText(marketplaceStateOf(name, lockNow()[name], registryNow));
          out(`${report.ok ? c('green', 'OK  ') : c('red', 'FAIL')} ${name}${note ? `  ${c('yellow', `(${note})`)}` : ''}`);
          for (const check of report.checks) {
            out(`  ${check.ok ? c('green', '✓') : c('red', '✗')} ${check.id}${check.detail ? c('gray', `: ${check.detail}`) : ''}`);
          }
          if (!report.ok) allOk = false;
        }
        if (!allOk && a.fix) {
          const { readFileSync } = await import('node:fs');
          const { pluginCurrentDir } = await import('../core/plugins-lock.mjs');
          for (const name of names) {
            try {
              const cur = pluginCurrentDir(name);
              const norm = manifestMod.normalizeManifest(
                JSON.parse(readFileSync(join(cur, 'worca-cc-plugin.json'), 'utf8')), { dir: cur });
              if (norm.ok) {
                await store.runSetup(cur, norm.manifest);
                out(`re-ran setup for ${name}`);
              }
            } catch (err) {
              process.stderr.write(`fix ${name}: ${err?.message || err}\n`);
            }
          }
          return 0;
        }
        return allOk ? 0 : 1;
      }

      case 'link': {
        const a = pluginArgs(rest);
        const dir = a._[0];
        if (!dir) fail('Usage: worca plugin link <dir>');
        const abs = resolve(process.cwd(), dir);
        const v = manifestMod.validatePluginDir(abs);
        for (const p of v.problems) process.stderr.write(`${p.level}: ${p.message}\n`);
        if (!v.ok) return 2;
        const linked = await store.linkPlugin(v.manifest.name, abs);
        out(`linked ${v.manifest.name} -> ${abs} (dev mode; doctor will warn)`);
        const n = linked.workflows.imported.length;
        if (n) out(`  imported ${n} pipeline template${n === 1 ? '' : 's'}; edits to them need: worca plugin reimport ${v.manifest.name}`);
        printIgnored(store.ignoredContributions(v.manifest.name, abs, { workflowSkips: linked.workflows.skipped }), { out, c });
        return 0;
      }

      case 'reimport': {
        const a = pluginArgs(rest);
        const name = a._[0];
        if (!name) fail('Usage: worca plugin reimport <name>');
        const r = await store.reimportPlugin(name);
        const n = r.workflows.imported.length;
        out(`reimported ${name}: ${n} pipeline template${n === 1 ? '' : 's'}`);
        printIgnored(r.ignored, { out, c });
        return 0;
      }

      case 'init':
        return await pluginInit(rest, { out, fail });

      case 'new-script':
        return await pluginNewScript(rest, { out, fail });

      case 'validate': {
        const a = pluginArgs(rest, [], ['--strict', '--run-cases']);
        const dir = a._[0];
        if (!dir) fail('Usage: worca plugin validate <dir> [--strict] [--run-cases]');
        const abs = resolve(process.cwd(), dir);
        const v = manifestMod.validatePluginDir(abs, { strict: !!a.strict });
        for (const p of v.problems) {
          out(`${p.level === 'error' ? c('red', 'error') : c('yellow', 'warn ')}: ${p.message}`);
        }
        if (!v.ok) return 2;
        const warns = v.problems.length;
        out(`OK: ${v.manifest.name}${warns ? ` (${warns} warning${warns === 1 ? '' : 's'})` : ''}`);
        if (!a['run-cases']) return 0;

        const { runPluginScriptCases } = await import('../core/plugin-script-cases.mjs');
        return await flushed((async () => {
          const stopper = benchStopper();
          let r;
          try {
            r = await runPluginScriptCases(abs, {
              onBench: stopper.onBench,
              stopRequested: stopper.requested,
              onLine: (ev) => process.stderr.write(`[${ev.key}/${ev.caseId}] ${String(ev.text || '').replace(/\n$/, '')}\n`),
            });
          } finally {
            stopper.release();
          }
          for (const p of r.problems) out(`${c('yellow', 'warn ')}: ${p}`);
          for (const s of r.scripts) {
            for (const k of s.cases) {
              out(`${k.pass ? c('green', '✓') : c('red', '✗')} ${s.key}/${k.caseId}`
                + `\t${k.status}\t${(k.durationMs / 1000).toFixed(1)}s${k.checked ? '' : '\tno expectation'}`);
              for (const d of k.diffs) out(`    ${d}`);
            }
          }
          const total = r.passed + r.failed + r.unchecked;
          out(total ? `${r.passed} passed, ${r.failed} failed, ${r.unchecked} unchecked` : 'no shipped cases');
          if (r.stopped) {
            process.stderr.write('worca plugin validate: stopped: the remaining cases did not run\n');
            return 2;
          }
          return r.failed ? 1 : 0;
        })());
      }

      case 'exec': {
        const a = pluginArgs(rest, ['--args', '--profile'], ['--inspect']);
        const [name, sourceId, op] = a._;
        if (!name || !sourceId || !op) fail("Usage: worca plugin exec <name> <sourceId> <op> [--args '<json>'] [--profile <id>] [--inspect]");
        if (a.inspect) process.env.WORCA_PLUGIN_INSPECT = '1';
        let args = {};
        if (a.args) {
          try {
            args = JSON.parse(a.args);
          } catch {
            fail('--args must be valid JSON');
          }
        }
        const { callSource } = await import('../core/plugin-shim.mjs');

        const result = await callSource({ plugin: name, sourceId, op, args, profile: a.profile || undefined });
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
        return 0;
      }

      case 'channel': {
        const a = pluginArgs(rest, [], ['--check', '--inspect']);
        const [name, channelId] = a._;
        if (!name || !channelId) fail('Usage: worca plugin channel <name> <channelId> [--check] [--inspect]');
        if (a.inspect) process.env.WORCA_PLUGIN_INSPECT = '1';
        const { createChannelHost } = await import('../core/chat/channel-host.mjs');
        if (a.check) {
          const host = createChannelHost({ logger: () => {} });
          const result = await host.checkChannel(name, channelId);
          process.stdout.write(JSON.stringify(result, null, 2) + '\n');
          return result && result.ok ? 0 : 1;
        }
        const host = createChannelHost({
          logger: (level, msg) => process.stderr.write(`${level}: ${msg}\n`),
          onInbound: (ev) => process.stderr.write(`inbound: ${JSON.stringify(ev.msg)}\n`),
          onStatus: (ev) => process.stderr.write(`status: ${ev.state}${ev.detail ? ` (${ev.detail})` : ''}\n`),
        });
        host.start({ plugin: name, channelId });
        const row = host.status().find((r) => r.plugin === name && r.channelId === channelId);
        if (!row) { await host.stop(); fail(`no chat channel "${name}/${channelId}"; is the plugin installed and enabled?`); }
        process.stderr.write(`worker for ${name}/${channelId} running; type text to simulate inbound, Ctrl-C to exit\n`);
        process.stderr.write('note: while this runs, chat commands go HERE, not to the worca UI server. Stop the server first, or use it only for a quick check.\n');
        const { createInterface } = await import('node:readline');
        const rl = createInterface({ input: process.stdin });
        rl.on('line', (line) => {
          if (!line.trim()) return;
          try { host.injectInboundMessage(name, channelId, { chatId: 'CLI', userId: 'cli', text: line.trim(), meta: {} }); }
          catch (err) { process.stderr.write(`inject failed: ${err?.message || err}\n`); }
        });
        await new Promise((resolve) => {
          process.on('SIGINT', resolve);
          rl.on('close', resolve);
        });
        await host.stop();
        return 0;
      }

      default:
        fail(`Unknown plugin subcommand: ${verb}\n\n${PLUGIN_HELP}`);
    }
  } catch (err) {
    const kind = err?.kind ? `[${err.kind}] ` : '';
    process.stderr.write(`worca plugin ${verb}: ${kind}${err?.message || err}\n`);
    for (const ref of err?.references || []) {
      process.stderr.write(`  referenced by: ${typeof ref === 'string' ? ref : JSON.stringify(ref)}\n`);
    }
    return 1;
  }
}
