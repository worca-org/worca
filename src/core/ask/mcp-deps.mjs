import { viewContext, buildCatalogView, buildSetsView, buildSetView, manualNameTaken } from '../mcp/views.mjs';
import { addManualServer, addManualServers, editManualServer, removeServerEverywhere } from '../mcp/store.mjs';
import { retestServers } from '../mcp/test.mjs';
import { getEngine } from '../engines/index.mjs';
import { describeUnattachableMcp } from '../engines/capabilities.mjs';
import { ENGINE_NAMES, engineLabel } from '../../shared/engine-switch.mjs';
import { createMcpChangeValidator, describeForChat, keepMasked, MCP_PAGE } from './mcp-proposal.mjs';
import { discoverMcpConfigs, homeConfigsAllowed } from '../mcp/discover.mjs';
import { listProjects } from '../projects.mjs';
import { listWorkspaces } from '../workspaces.mjs';
import { projectKey as projectKeyOf } from '../store.mjs';
import { createMcpImportValidator, discoveryView, MCP_IMPORT_UI_ERRORS } from './mcp-import.mjs';
import { createHash } from 'node:crypto';

export function enginesFor(name, def, io = {}) {
  const engineOf = io.getEngine ?? getEngine;
  // An API server runs as a local (stdio) copy: the API bridge (registry.mjs materializeCopy).
  const probe = { [name]: def.type === 'stdio' || def.type === 'api' ? { command: 'x' } : { url: 'https://x.invalid/' } };
  const on = []; const off = [];
  for (const e of ENGINE_NAMES) {
    const fn = engineOf(e)?.unattachableMcp;
    const problems = typeof fn === 'function' ? fn(probe) : [];
    if (problems.length) off.push({ engine: engineLabel(e), reason: describeUnattachableMcp(e, problems) });
    else on.push(engineLabel(e));
  }
  return { on, off };
}

function catalogEntries(ctx) {
  const byId = new Map(ctx.catalog.map((e) => [e.id, e]));
  return buildCatalogView({ ...ctx, claudeNames: [] }).servers.filter((s) => byId.has(s.id)).map((s) => ({
    id: s.id, source: s.source, name: byId.get(s.id).name, base: s.base, sourceLabel: s.sourceLabel,
    def: byId.get(s.id).def, inSets: s.inSets.map((x) => x.name), tools: s.tools,
    retired: s.retired, pluginDisabled: s.pluginDisabled,
  }));
}

function membership(ctx) {
  const out = new Map();
  for (const s of buildSetsView(ctx).sets) {
    const view = buildSetView(ctx, s.id);
    if (!view) continue;
    for (const m of view.members) {
      const secrets = {};
      for (const f of m.fields || []) {
        if (f.secret) secrets[f.label || f.key] = f.state?.set ? (f.state.env ? `$${f.state.env}` : 'set') : 'not set';
      }
      if (!out.has(m.serverId)) out.set(m.serverId, []);
      out.get(m.serverId).push({ set: s.name, enabled: !!m.enabled, ...(Object.keys(secrets).length ? { secrets } : {}) });
    }
  }
  return out;
}

export async function listMcpServers(io = {}) {
  const ctx = await (io.viewContext ?? viewContext)();
  const sets = membership(ctx);
  return {
    servers: catalogEntries(ctx).map((e) => ({
      id: e.id, name: e.base, origin: e.sourceLabel, source: e.source === 'policy' ? 'team' : e.source, editable: e.source === 'manual',
      ...describeForChat(e.def),
      sets: sets.get(e.id) || [],
      engines: enginesFor(e.base, e.def, io),
      tools: e.tools,
      ...(e.retired ? { retired: e.retired } : {}),
      ...(e.pluginDisabled ? { pluginDisabled: true } : {}),
    })),
    howTo: `A server reaches chats and runs only as an enabled member of a set (General, or a set assigned to a project). Secrets are filled in per set on ${MCP_PAGE}.`,
  };
}

export async function pinnedProjects(pin, io = {}) {
  if (!pin || typeof pin !== 'object') return [];
  const projects = ((await (io.listProjects ?? listProjects)()) || []).filter((p) => p && typeof p.key === 'string' && typeof p.path === 'string');
  if (pin.projectKey) return projects.filter((p) => p.key === pin.projectKey).map((p) => ({ key: p.key, path: p.path }));
  if (pin.workspaceId) {
    const ws = ((await (io.listWorkspaces ?? listWorkspaces)()) || []).find((w) => w && w.id === pin.workspaceId);
    const keys = new Set((ws?.projectPaths || []).map((p) => projectKeyOf(p)));
    return projects.filter((p) => keys.has(p.key)).map((p) => ({ key: p.key, path: p.path }));
  }
  return [];
}

async function discoverRaw(pin, io = {}) {
  return (io.discover ?? discoverMcpConfigs)({ projects: await pinnedProjects(pin, io), homeScope: homeConfigsAllowed(io.env ?? process.env) });
}

export async function discoverMcpServers({ pin = null } = {}, io = {}) {
  const [disc, ctx] = await Promise.all([discoverRaw(pin, io), (io.viewContext ?? viewContext)()]);
  return discoveryView(disc, catalogEntries(ctx));
}

const registry = {
  catalog: async () => catalogEntries(await viewContext()),
  nameTaken: async (name) => manualNameTaken(await viewContext(), name),
  engines: (name, def) => enginesFor(name, def),
};

export const validateMcpChange = createMcpChangeValidator({
  ...registry,
  importChange: createMcpImportValidator({ ...registry, discover: ({ pin }) => discoverRaw(pin) }),
});

function registryFor(io = {}) {
  const ctx = () => (io.viewContext ?? viewContext)();
  return {
    catalog: async () => catalogEntries(await ctx()),
    nameTaken: async (name) => manualNameTaken(await ctx(), name),
    engines: (name, def) => enginesFor(name, def, io),
  };
}

export async function discoverForSettings({ projects = [] } = {}, io = {}) {
  const homeConfigs = homeConfigsAllowed(io.env ?? process.env);
  const [disc, ctx] = await Promise.all([(io.discover ?? discoverMcpConfigs)({ projects, homeScope: homeConfigs }), (io.viewContext ?? viewContext)()]);
  const { howTo: _howTo, ...view } = discoveryView(disc, catalogEntries(ctx));
  return { ...view, homeConfigs };
}

const importDigest = (card) => createHash('sha256')
  .update(JSON.stringify({ servers: card.change.servers, warnings: card.warnings, alreadyPresent: card.alreadyPresent })).digest('hex');

export async function previewMcpImport({ projects = [], servers }, io = {}) {
  const validate = createMcpImportValidator({ ...registryFor(io), errors: MCP_IMPORT_UI_ERRORS,
    discover: () => (io.discover ?? discoverMcpConfigs)({ projects, homeScope: homeConfigsAllowed(io.env ?? process.env) }) });
  const r = await validate({ servers });
  const alreadyPresent = r.alreadyPresent || []; const skipped = r.skipped || [];
  if (!r.ok) {
    const nothing = r.errors.length === 1 && r.errors[0] === MCP_IMPORT_UI_ERRORS.nothing;
    return { ok: false, code: nothing ? 'NOTHING_TO_IMPORT' : 'IMPORT_INVALID', errors: r.errors, alreadyPresent, skipped };
  }
  const { card } = r;
  return {
    ok: true, digest: importDigest(card),
    review: { summary: card.summary, names: card.change.servers.map((s) => s.name), changes: card.changes, warnings: card.warnings,
      effects: card.effects, alreadyPresent: card.alreadyPresent, skipped },
    card,
  };
}

export async function importMcpServers({ projects = [], servers, digest }, io = {}) {
  const preview = await previewMcpImport({ projects, servers }, io);
  if (!preview.ok) return preview;
  if (digest !== preview.digest) {
    return { ok: false, code: 'IMPORT_CHANGED', errors: ['the other tools’ files or worca’s servers changed since the review; review the import again'],
      alreadyPresent: preview.review.alreadyPresent, skipped: preview.review.skipped };
  }
  const ctx = await (io.viewContext ?? viewContext)();
  const list = preview.card.change.servers.map((s) => ({ name: s.name, def: s.def }));
  await (io.addMany ?? addManualServers)(list, { catalogNames: ctx.catalog.map((e) => e.name) });
  return { ok: true, names: preview.review.names, alreadyPresent: preview.card.alreadyPresent, detail: importDetail(list.map((s) => s.name), preview.card) };
}

function importDetail(added, card) {
  const one = added.length === 1;
  const have = Array.isArray(card.alreadyPresent) ? card.alreadyPresent.length : 0;
  return `Added ${added.join(', ')}. ${one ? 'It is' : 'They are'} in no set yet: turn ${one ? 'it' : 'them'} on in a set on ${MCP_PAGE}${have ? ` · ${have} already in worca, not added again` : ''}`;
}

export async function applyMcpChange(card, io = {}) {
  const c = card.change || {};
  const ctx = await (io.viewContext ?? viewContext)();
  if (card.kind === 'import') {
    const list = Array.isArray(c.servers) ? c.servers : [];
    if (!list.length) throw new Error('nothing to import');
    const catalogNames = ctx.catalog.map((e) => e.name);
    const added = [];
    for (const s of list) {
      try { await (io.add ?? addManualServer)(s.name, s.def, { catalogNames }); }
      catch (err) {
        if (!added.length) throw err;
        throw Object.assign(new Error(`Added ${added.join(', ')}, then could not add ${s.name}: ${err?.message || err}`), { code: err?.code });
      }
      added.push(s.name);
    }
    return { ok: true, serverId: `manual:${added[0]}`, detail: importDetail(added, card) };
  }
  if (card.kind === 'add') {
    await (io.add ?? addManualServer)(c.name, c.def, { catalogNames: ctx.catalog.map((e) => e.name) });
    return { ok: true, serverId: `manual:${c.name}`, detail: `Added ${c.name}. It is in no set yet: turn it on in a set on ${MCP_PAGE}` };
  }
  const entry = ctx.catalog.find((e) => e.id === c.serverId);
  if (!entry || entry.source !== 'manual') throw new Error(`no Manual MCP server "${c.name}" any more`);
  if (card.kind === 'edit') {
    const def = keepMasked(c.def || {}, entry.def);
    if (!def) throw new Error(`${c.name} changed since this card was made; ask the chat again`);
    await (io.edit ?? editManualServer)(c.name, def, { expect: c.expect });
    void (io.retest ?? retestServers)((s) => s === c.serverId);
    return { ok: true, serverId: c.serverId, detail: `Saved ${c.name} · re-testing its sets` };
  }
  if (card.kind === 'remove') {
    await (io.remove ?? removeServerEverywhere)(c.serverId, { expect: c.expect });
    return { ok: true, serverId: c.serverId, detail: `Removed ${c.name}` };
  }
  throw new Error(`unknown MCP change kind "${card.kind}"`);
}

export function defaultMcpServerDeps() {
  return { mcpServers: { list: () => listMcpServers(), discover: (o) => discoverMcpServers(o), validateChange: (inp, o) => validateMcpChange(inp, o) } };
}
