import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, cp, readdir } from 'node:fs/promises';
import { join, resolve, dirname, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWorkflow, resolveGraph } from './workflows.mjs';
import { exportGraphJson, exportContentOf, workflowFileSlug, summarizeUnknownAgents } from './workflow-share.mjs';
import { validatePluginDir, PLUGIN_NAME_RE } from './plugin-manifest.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { validateGraph, formatIssue } from '../shared/graph/validate.mjs';
import { EFFORTS as EFFORT_LIST } from './model-env.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { normalizeCases, CASES_VERSION } from '../shared/graph/script-cases.mjs';
import { slugify } from '../shared/slug.mjs';
import { readRegularText } from './regular-file.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { isValidSkillName, collectRequiredSkills, resolveSkill, pluginSkillDirs } from './skills.mjs';
import { normalizeProjectPath } from './projects.mjs';
import { defaultRoot } from './settings.mjs';
import { buildGraphManifest } from '../shared/graph/manifest.mjs';
import { withCommentRule } from './comment-rule.mjs';
import { OUTPUTS_WRITER_TOOLS } from './graph/agent-lockdown.mjs';
import { portsOf, findPort } from '../shared/graph/ports.mjs';
import { classifyLoops } from '../shared/graph/loops.mjs';

const FRONTMATTER_RE = /^---\s*\n([\s\S]*?)\n---\n?/;

function reviewJsonBasename(key) {
  const k = key || 'reviewer';
  const BESPOKE_BASE = {
    reviewer: 'impl-review',
    refiner: 'refine-review',
    manualWebUiTesting: 'webui-review',
    planReviewer: 'plan-review',
    workspaceReviewer: 'ws-review',
  };
  let base = BESPOKE_BASE[k] || `${k}-review`;
  if (!BESPOKE_BASE[k] && Object.values(BESPOKE_BASE).includes(base)) base = `${k}-agent-review`;
  return base;
}

const CHANNEL_FILE_BASENAMES = {
  checklist: 'manual-tests-checklist.md',
  decomposition: 'decomposition.json',
  clarify: 'clarify.json',
};

function customChannelBasename(channel, { cycle = 1, channelDefs } = {}) {
  const def = (channelDefs && channelDefs[channel]) || null;
  const ext = def?.kind === 'json' ? 'json' : 'md';
  const stem = String(def?.filename || `${channel}.${ext}`).replace(/\.(md|json)$/i, '');
  return Number(cycle) > 1 ? `${stem}-cycle${cycle}.${ext}` : `${stem}.${ext}`;
}

function collectChannelDefs() { return {}; }

const agentSteps = (steps) => steps.map((group) => group.filter((node) => !node.byHand));

export function distinctAgents(steps) {
  const seen = [];
  for (const col of steps) for (const node of col) if (!seen.includes(node.key)) seen.push(node.key);
  return seen;
}

function err(message, code) { return Object.assign(new Error(message), { code }); }

function yamlScalar(s) { return `'${String(s == null ? '' : s).replace(/'/g, "''")}'`; }

export const ON_CONFLICT_MODES = ['skip', 'overwrite', 'namespace'];
export const RESOLUTION_CHOICES = ['keep', 'overwrite', 'namespace', 'cancel'];

const STRIPPED_TOOLS = new Set([
  'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Workflow',
  'ScheduleWakeup', 'TaskOutput', 'WaitForMcpServers', 'EndConversation',
]);
const EFFORTS = new Set(EFFORT_LIST);

function resolveDest({ destination, projectDir }) {
  if (destination === 'global') return resolve(defaultRoot());
  if (destination === 'project') {
    const p = normalizeProjectPath(projectDir);
    if (!p) throw err('projectDir is required for a project export', 'BAD_REQUEST');
    return p;
  }
  throw err(`destination must be 'global' or 'project' (got ${JSON.stringify(destination)})`, 'BAD_REQUEST');
}

function safeJoin(dest, ...parts) {
  const full = resolve(dest, '.claude', ...parts);
  const root = resolve(dest, '.claude') + sep;
  if (!full.startsWith(root)) throw err(`refusing to write outside destination: ${full}`, 'BAD_REQUEST');
  return full;
}

function assertName(name, what) {
  if (!isValidSkillName(name)) throw err(`invalid ${what} "${name}" (allowed: letters, digits, . _ - ; not . or ..)`, 'BAD_REQUEST');
  return name;
}

const STAMP_RE = /<!--\s*worca-cc-export:\n([\s\S]*?)\n-->\n\n/;

function sha256(text) { return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex'); }

function stampBlock(s) {
  return `<!-- worca-cc-export:\nkey: ${s.key}\nworkflow: ${s.workflow}\nversion: ${s.version}\n` +
    `updatedAt: ${s.updatedAt || ''}\ncontentHash: ${s.contentHash}\n-->`;
}
function parseStampBlock(text) {
  const m = text.match(STAMP_RE);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':'); if (i < 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function stampMarkdown(body, ident) {
  const contentHash = sha256(body);
  const block = stampBlock({ ...ident, contentHash }) + '\n\n';
  const fm = body.match(FRONTMATTER_RE);
  const withStamp = fm ? body.replace(FRONTMATTER_RE, () => fm[0] + block) : block + body;
  return { text: withStamp, contentHash };
}
function readMarkdownStamp(text) {
  const stripped = text.replace(STAMP_RE, '');
  return { stamp: parseStampBlock(text), currentHash: sha256(stripped) };
}

function stampJson(payload, ident) {
  const contentHash = sha256(JSON.stringify(payload));
  const obj = { ...payload, _worca: { ...ident, contentHash } };
  return { text: JSON.stringify(obj, null, 2) + '\n', contentHash };
}
function readJsonStamp(text) {
  let obj; try { obj = JSON.parse(text); } catch { return { stamp: null, currentHash: null }; }
  const { _worca, ...payload } = obj || {};
  return { stamp: _worca || null, currentHash: sha256(JSON.stringify(payload)) };
}

function classify(existing, incoming, { namespaceable }) {
  if (!existing.exists) return { action: 'create' };
  if (incoming.contentHash === existing.currentHash) return { action: 'noop' };
  const CONFLICT = (reason) => ({
    action: 'conflict', reason,
    options: RESOLUTION_CHOICES.filter((c) => c !== 'cancel' && (namespaceable || c !== 'namespace')),
  });
  if (!existing.stamp) return CONFLICT('unmanaged file (no worca-cc-export metadata)');
  if (existing.currentHash !== existing.stamp.contentHash) return CONFLICT('locally modified since last export');
  if (existing.stamp.workflow !== incoming.workflow) return CONFLICT('different workflow lineage, content differs');
  const vi = Number(incoming.version) || 0, ve = Number(existing.stamp.version) || 0;
  if (vi < ve) return CONFLICT('the exported copy is a newer version');
  if (vi > ve) return { action: 'update' };
  const ui = incoming.updatedAt || '', ue = existing.stamp.updatedAt || '';
  if (ui && ue && ui < ue) return CONFLICT('the exported copy has a newer updatedAt');
  return { action: 'update' };
}

async function inspect(path, kind) {
  if (!existsSync(path)) return { exists: false, stamp: null, currentHash: null };
  const text = await readRegularText(path, { follow: true });
  const r = kind === 'json' ? readJsonStamp(text) : readMarkdownStamp(text);
  return { exists: true, ...r };
}

function applyCapabilityLayer(node) {
  if (node.outputsOnly) return { ...node, consoleTools: [...OUTPUTS_WRITER_TOOLS], fanOut: false, effort: node.model && node.effort && EFFORTS.has(node.effort) ? node.effort : null, model: node.model || null, askQuestions: !!node.askQuestions };
  const consoleTools = new Set((Array.isArray(node.tools) ? node.tools : [])
    .filter((t) => !STRIPPED_TOOLS.has(t)));
  const fanOut = !!node.fanOut;
  if (fanOut) { consoleTools.add('Agent'); consoleTools.add('Task'); }
  const effort = node.model && node.effort && EFFORTS.has(node.effort) ? node.effort : null;
  return {
    ...node,
    consoleTools: [...consoleTools],
    fanOut,
    effort,
    model: node.model || null,
    askQuestions: !!node.askQuestions,
  };
}

function portArtifactKind(port) {
  if (port?.artifactKind) return port.artifactKind;
  const m = /^\{base\}-(.+)\.md$/.exec(port?.filename || '');
  return m ? m[1] : (port?.id || '');
}

function outputConsoleFile(nodeKey, port, cycle = 1, channelDefs) {
  if (!port || port.type === 'void') return undefined;
  if (port.when === 'blocking') return `${reviewJsonBasename(nodeKey)}-cycle${cycle}.json`;
  switch (portArtifactKind(port)) {
    case 'clarify':       return CHANNEL_FILE_BASENAMES.clarify;
    case 'plan':          return cycle > 1 ? `plan-cycle${cycle}.md` : 'plan.md';
    case 'decomposition': return CHANNEL_FILE_BASENAMES.decomposition;
    case 'checklist':     return CHANNEL_FILE_BASENAMES.checklist;
    default:
      return port.filename
        ? String(port.filename).replace(/\{base\}-?|\{vsuffix\}/g, '').replace(/\{cycle\}/g, String(cycle))
        : customChannelBasename(portArtifactKind(port), { cycle, channelDefs });
  }
}

function consumedConsoleFile(graph, node, inPort, cycle, channelDefs) {
  if (!inPort || inPort.synthetic) return undefined;
  if (inPort.type === 'void' || inPort.as === 'worktree') return null;
  if (inPort.id === 'answers' || inPort.as === 'answers') return 'clarify-answers.json';
  const wire = (graph.template.wires || []).find((w) => w?.to?.node === node.id && w?.to?.port === inPort.id);
  if (!wire) return undefined;
  return producerFileFor(graph, wire.from.node, wire.from.port, cycle, channelDefs, new Set());
}

function producerFileFor(graph, srcNodeId, srcPortId, cycle, channelDefs, seen) {
  if (seen.has(srcNodeId)) return undefined;
  seen.add(srcNodeId);
  const tnode = (graph.template.nodes || []).find((n) => n.id === srcNodeId);
  if (!tnode) return undefined;
  if (tnode.kind === 'task') return 'prompt.md';
  if (tnode.kind === 'end') return undefined;
  if (tnode.kind === 'agent' || tnode.kind === 'script') {
    const key = graph.nodes[srcNodeId]?.key || tnode.key;
    return outputConsoleFile(key, findPort(portsOf(graph.ports, tnode), srcPortId, 'out'), cycle, channelDefs);
  }
  for (const w of (graph.template.wires || []).filter((x) => x?.to?.node === srcNodeId)) {
    const f = producerFileFor(graph, w.from.node, w.from.port, cycle, channelDefs, seen);
    if (f !== undefined) return f;
  }
  return undefined;
}

function deriveNodeIo(graph, tnode, nodeKey, { cycle = 1, channelDefs } = {}) {
  const ports = portsOf(graph.ports, tnode);
  const uniq = (arr) => {
    const seen = new Set(); const out = [];
    for (const f of arr) { const k = f === null ? '\0worktree' : f; if (!seen.has(k)) { seen.add(k); out.push(f); } }
    return out;
  };
  const reads = uniq(ports.inputs
    .map((p) => consumedConsoleFile(graph, tnode, p, cycle, channelDefs))
    .filter((f) => f !== undefined));
  let writes = uniq(ports.outputs
    .map((p) => outputConsoleFile(nodeKey, p, cycle, channelDefs))
    .filter((f) => f !== undefined));
  if (!writes.length && graph.nodes[tnode.id]?.meta?.sideEffect === 'code') writes = [null];
  return { reads, writes };
}

function changedParams({ meta, params }) {
  return (meta.params || []).filter((p) => params[p.id] !== undefined && params[p.id] !== p.default)
    .map((p) => `${p.label || p.id}: \`${String(params[p.id]).replace(/\s+/g, ' ')}\``);
}

async function buildExportSet({ workflowId, destination, projectDir, slug, includeAgents = true, repoRoot, use = 'draft' }) {
  const row = await readWorkflow(workflowId);
  const tpl = exportContentOf(row, use);
  if (!tpl) throw err(`workflow not found: ${workflowId}`, 'NOT_FOUND');
  if (tpl.auto) throw err('the Auto entry has no graph to export; it is decided per run', 'UNSUPPORTED');

  const dest = resolveDest({ destination, projectDir });
  const finalSlug = assertName(slug || slugify(row.name).slice(0, 48) || 'workflow', 'slug');

  const registry = loadAgentRegistry();
  const channelDefs = collectChannelDefs(registry);

  const graph = await resolveGraph(destination === 'project' ? projectDir : null, workflowId, registry, undefined, { use });
  const { sccOf } = classifyLoops(graph.template, graph.ports);
  const inLoop = (id) => (graph.template.nodes || []).some((n) => n && n.id !== id && sccOf.get(n.id) === sccOf.get(id));
  const refused = (graph.template.nodes || []).filter((n) => n && n.kind === 'script')
    .filter((n) => !graph.nodes[n.id]?.meta?.byHand || graph.nodes[n.id].meta.verdict || inLoop(n.id));
  if (refused.length) {
    const names = refused.map((n) => `${graph.nodes[n.id]?.meta?.displayName || n.key} (${n.id})`);
    throw Object.assign(err(`export to Claude Code does not carry script cards yet: ${names.join(', ')}`, 'UNSUPPORTED'),
      { nodes: refused.map((n) => n.id) });
  }
  const manifest = buildGraphManifest(graph.template, graph.agentsByKey,
    { overlays: { nodes: graph.nodes, wires: graph.wires }, scripts: graph.scriptsByKey });
  const tnodeById = new Map((graph.template.nodes || []).map((n) => [n.id, n]));
  const offClaude = (rn) => typeof rn.engine === 'string' && rn.engine !== 'claude';
  const enrich = (cell) => {
    const rn = graph.nodes[cell.id] || {};
    const io = deriveNodeIo(graph, tnodeById.get(cell.id), rn.key, { channelDefs });
    if (rn.kind === 'script') return { nodeId: cell.id, uiPhase: cell.label, byHand: rn.meta.byHand, settings: changedParams(rn), ...io };
    return {
      nodeId: cell.id, key: rn.key, uiPhase: cell.uiPhase,
      tools: Array.isArray(rn.tools) ? rn.tools : [],
      model: rn.modelSource === 'worca-default' || offClaude(rn) ? null : (rn.model || null), effort: offClaude(rn) ? null : (rn.effort || null),
      fanOut: !!rn.fanOut, askQuestions: !!rn.askQuestions, outputsOnly: registry[rn.key]?.writes === 'outputs',
      reads: io.reads, writes: io.writes,
    };
  };
  const steps = manifest.steps
    .filter((c) => c.kind === 'agents')
    .map((c) => c.nodes.filter((cell) => cell.key).map(enrich))
    .filter((group) => group.length);
  const resolved = { id: tpl.id, name: tpl.name, steps, feedbacks: manifest.feedbacks };

  const warnings = [];

  for (const group of agentSteps(resolved.steps)) {
    for (const node of group) {
      if (registry[node.key]?.scope === 'workspace-only') {
        throw err(
          `node "${node.key}" (${node.nodeId}) requires a Worca multi-repo workspace ` +
          `(member checkouts + per-member diffs) and cannot run as a single-repo console skill.`,
          'UNSUPPORTED',
        );
      }
      const declared = Array.isArray(node.tools) ? node.tools : [];
      const stripped = declared.filter((t) => STRIPPED_TOOLS.has(t) && t !== 'AskUserQuestion');
      if (stripped.length) warnings.push(`node "${node.key}": dropped subagent-incompatible tool(s): ${stripped.join(', ')}`);
      if (node.outputsOnly) {
        const left = [...declared.filter((t) => !OUTPUTS_WRITER_TOOLS.includes(t)), ...(node.fanOut ? ['Agent', 'Task'] : [])];
        warnings.push(`node "${node.key}": its write restriction (writes "outputs") does not come along in an export; it keeps only Read, Write, Edit, MultiEdit, Grep, Glob and Skill`
          + (left.length ? `; left out: ${[...new Set(left)].join(', ')}` : ''));
      }
      const formIds = Object.keys((registry[node.key] && registry[node.key].ask && registry[node.key].ask.forms) || {});
      if (formIds.length) {
        warnings.push(`node "${node.key}": ask form(s) ${formIds.join(', ')} are not exported; `
          + 'a console subagent has no worca form host and falls back to generic questions.');
      }
    }
  }

  const nodes = resolved.steps.map((group) => group.map((node) => (node.byHand ? node : applyCapabilityLayer(node))));

  const nodeById = new Map();
  for (const g of resolved.steps) for (const n of g) nodeById.set(n.nodeId, n);
  const loops = resolved.feedbacks.map((fb) => {
    const fromNode = nodeById.get(fb.from);
    const toNode = nodeById.get(fb.to);
    if (!fromNode) warnings.push(`feedback ${fb.id}: unknown 'from' node ${fb.from}; defaulting gate to impl-review`);
    if (!toNode) warnings.push(`feedback ${fb.id}: unknown 'to' node ${fb.to}; the loop's fix target defaults to 'reviewer'`);
    const fromKey = fromNode ? fromNode.key : 'reviewer';
    return {
      ...fb, fromKey, toKey: toNode ? toNode.key : null,
      gateBasename: reviewJsonBasename(fromKey), selfLoop: fb.from === fb.to,
    };
  });

  const keys = distinctAgents(agentSteps(resolved.steps));
  const agents = keys.map((key) => {
    const meta = registry[key] || {};
    const stem = assertName(String(meta.agentFile || `${key}.md`).replace(/\.md$/, ''), 'agent name');
    return { key, meta, stem };
  });

  const depSkills = includeAgents ? resolveDepSkills(registry, graph.agentKeys, dest, destination, projectDir, repoRoot) : [];

  if (!includeAgents && agents.length) {
    warnings.push(
      `agents NOT exported (includeAgents=false): the skill dispatches ${agents.map((a) => a.stem).join(', ')}; ` +
      `those agents must already exist under the destination's .claude/agents or the skill will fail at dispatch.`,
    );
  }

  const ident = { workflow: tpl.id, version: tpl.version || 1, updatedAt: tpl.updatedAt || '' };

  return { tpl, title: row.name, template: graph.template, dest, slug: finalSlug, resolved, nodes, loops, agents, depSkills, ident, warnings, includeAgents, agentSrcCache: new Map() };
}

function instanceKey(resolved, instanceId) {
  for (const g of resolved.steps) for (const n of g) if (n.nodeId === instanceId) return n.key;
  return 'reviewer';
}

function makeSkillMd(set, nameFor) {
  const { title, slug, resolved, nodes, loops } = set;
  const desc = (
    `Run the "${title}" workflow (exported from Worca) end-to-end in this repo: ` +
    `${resolved.steps.map((g) => g.map((n) => n.uiPhase).join('+')).join(' → ')}. ` +
    `Clarify asks you real questions; feedback loops iterate on critical/major issues.`
  ).replace(/\n+/g, ' ');

  const L = [];
  L.push('---', `name: ${slug}`, `description: ${yamlScalar(desc)}`, '---', '');
  L.push(`# ${title} — exported pipeline`, '');
  L.push('Run this pipeline yourself (you are the runner). Recommended: launch Claude Code with',
         '`--permission-mode acceptEdits` so subagent edits do not block on prompts.', '');

  L.push('## Invariants (never violate)', '',
    '1. Run every step below in the given order. Never skip, merge, or reorder a step.',
    '2. Nodes under the same step are dispatched IN PARALLEL — one message, multiple Task calls.',
    '3. One node = one subagent (`subagent_type`). Never combine two nodes into one dispatch.',
    '4. A loop gate is blocking ONLY for severity `critical` or `major`; any other/unknown severity is non-blocking.',
    '5. The current cycle for a gate is the highest N present on disk (`ls`); start at 1.',
    '6. Never exceed a loop\'s max cycles. At the cap with blocking issues open, STOP and ask the user.',
    '7. Pass each subagent the EXACT absolute paths given here; artifacts flow only through those files.',
    '8. Do all work on the run branch created in Setup; never switch back to or edit the user\'s original branch.',
    '9. Never `git add`, `git commit`, or `git push`. The run leaves working-tree edits and `$RUN_DIR` artifacts on disk, uncommitted, for the user to review.', '');

  L.push('## Setup', '',
    'Isolate this run on its own git branch and keep every change **uncommitted** — this',
    'pipeline writes files (working-tree edits + `$RUN_DIR` artifacts) but never runs `git add`,',
    '`git commit`, or `git push`. You review and commit yourself afterward.', '',
    '```bash',
    '# 1. Branch: reuse the branch the user named for this run, else cut a fresh one.',
    '#    Set BRANCH to the user-specified branch; leave it empty to auto-create.',
    '#    (Skips cleanly when the destination is not a git repository.)',
    'BRANCH=""',
    'if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
    '  [ -n "$BRANCH" ] || BRANCH="worca/' + slug + '-$(date +%Y%m%d-%H%M%S)"',
    '  git switch "$BRANCH" 2>/dev/null || git switch -c "$BRANCH"',
    '  # keep run artifacts local-only (never staged/committed) via the repo-local exclude file',
    '  grep -qxF "ai-artifacts/" .git/info/exclude 2>/dev/null || echo "ai-artifacts/" >> .git/info/exclude',
    'fi',
    '',
    '# 2. Run-local artifacts: saved on disk, never committed.',
    'RUN_DIR="ai-artifacts/pipelines/$(date +%Y-%m-%d)-' + slug + '"',
    'mkdir -p "$RUN_DIR"',
    ...(nodes.flat().some((n) => n.byHand) ? ['',
      '# 3. What was there before this run, for a later step.',
      '{ git rev-parse HEAD && git status --porcelain -uall; } > "$RUN_DIR/before.txt" 2>/dev/null ||',
      '  find . \\( -name .git -o -name ai-artifacts \\) -prune -o \\( -type f -o -type l \\) -print > "$RUN_DIR/before.txt"'] : []),
    '```',
    'All `$RUN_DIR/...` paths below are absolute once `$RUN_DIR` is resolved. Write the user prompt to `$RUN_DIR/prompt.md` first.', '');

  const isAfterLoop = (i) => loops.some((fb) => resolved.steps.slice(0, i).flat().some((n) => n.nodeId === fb.from));
  resolved.steps.forEach((group, i) => {
    const [agents, own] = [agentSteps([nodes[i]])[0], nodes[i].filter((n) => n.byHand)];
    const render = (f) => (f ? `\`$RUN_DIR/${f}\`` : 'the working tree');
    L.push(`## Step ${i + 1}${agents.length > 1 ? ' (dispatch all nodes in parallel)' : ''}`, '');
    agents.forEach((n) => {
      const dispatch = nameFor(n.key);
      const readsLine = (n.reads || []).map(render).join(', ') || '(the user prompt)';
      const writesLine = (n.writes || []).map(render).join(', ') || '(none)';
      L.push(`### Dispatch \`${dispatch}\``);
      L.push(`- Consumes: ${readsLine}`);
      L.push(`- Produces: ${writesLine} (review/plan filenames shown at cycle 1; use the current cycle N at runtime)`);
      if (n.model) L.push(`- Model: dispatch with \`model: ${n.model}\`.`);
      if (n.effort) L.push(`- Effort: instruct the subagent to work at **${n.effort}** effort.`);
      if (n.fanOut) L.push('- Fan-out: this subagent MAY dispatch parallel READ-ONLY research subagents (it has `Agent`). Skip for trivial single-file work.');
      if (n.askQuestions) {
        L.push('- Ask-user (hoisted): this subagent CANNOT ask you directly. It writes its questions as JSON',
          `  to \`$RUN_DIR/${CHANNEL_FILE_BASENAMES.clarify}\` in AskUserQuestion's schema`,
          '  `{"questions":[{"question","header","options","multiSelect"}]}`. After it returns, **YOU** call',
          '  `AskUserQuestion` with those questions, then write the answers to `$RUN_DIR/clarify-answers.json`',
          '  and pass that path into every later node that consumes `clarify`.');
      }
      L.push('');
    });
    own.forEach((n) => {
      L.push(`### ${n.uiPhase}`,
        `- Do this step yourself, in this session, without a subagent${agents.length ? ', once every subagent of this step is done' : ''}.`,
        `- Consumes: ${n.reads.map(render).join(', ') || '(nothing)'}`,
        `- Produces: ${n.writes.map(render).join(', ') || '(none)'}`,
        ...(isAfterLoop(i) ? ['- Do it once, when every feedback loop among the steps above has ended.'] : []),
        '- What was there before this run is in `$RUN_DIR/before.txt`: its commit and the files not committed yet, or every file when there is no git.',
        ...n.settings.map((s) => `- ${s}`), '', n.byHand, '');
    });
  });

  loops.forEach((fb) => {
    const gate = `$RUN_DIR/${fb.gateBasename}-cycle<N>.json`;
    const fromName = nameFor(fb.fromKey);
    const target = fb.selfLoop ? 'itself' : nameFor(instanceKey(resolved, fb.to));
    L.push(`## Feedback loop: ${fromName} → ${fb.selfLoop ? 'itself' : target} (max ${fb.maxCycles} cycles)`, '',
      `1. After \`${fromName}\` writes \`${gate}\`, read that file (highest N on disk).`,
      '2. Parse `{issues:[{severity,...}],summary}`. It is **blocking** if any issue severity (lower-cased) is `critical` or `major`.',
      fb.selfLoop
        ? `3. If blocking and N < ${fb.maxCycles}: re-dispatch \`${fromName}\` at cycle N+1 (it writes a fresh gate + updated artifact). Repeat.`
        : `3. If blocking and N < ${fb.maxCycles}: dispatch \`${target}\` in FIX mode with the review path, then re-dispatch \`${fromName}\` at cycle N+1. Repeat.`,
      '4. If NOT blocking: the loop is satisfied; continue.',
      `5. If N reaches ${fb.maxCycles} with blocking issues still open: STOP, show the open critical/major issues, and ask the user whether to continue or accept.`, '');
  });

  return L.join('\n');
}

async function readAgentSource(meta, cache) {
  const path = meta.agentPath;
  if (!path || !existsSync(path)) throw err(`agent source not found for "${meta.key}"`, 'NOT_FOUND');
  if (cache && cache.has(path)) return cache.get(path);
  const src = await readRegularText(path, { follow: true });
  if (cache) cache.set(path, src);
  return src;
}
function bodyAfterFrontmatter(src) {
  const m = src.match(FRONTMATTER_RE);
  return m ? src.slice(m[0].length) : src;
}

async function makeAgentMd(agent, node, finalName, srcCache) {
  const src = await readAgentSource(agent.meta, srcCache);
  let body = withCommentRule(bodyAfterFrontmatter(src), agent.meta)
    .replace(/^MOCK_[A-Z_]+:.*$/gm, '')
    .trimStart();

  const declared = Array.isArray(node.tools) ? node.tools : [];
  const hasAskHoist = declared.includes('AskUserQuestion');
  const declaredCount = declared.filter((t) => t !== 'AskUserQuestion').length;
  if (!node.consoleTools.length && declaredCount && !hasAskHoist) {
    throw err(`node "${node.key}" declared only subagent-incompatible tool(s) (all stripped); ` +
      `an empty "tools:" list would make the exported agent inherit ALL tools. ` +
      `Give it at least one console-compatible tool.`, 'BAD_REQUEST');
  }
  const agentDesc = (agent.meta.description || node.uiPhase + ' node exported from Worca').replace(/\n+/g, ' ');
  const fm = ['---', `name: ${finalName}`, `description: ${yamlScalar(agentDesc)}`];
  if (node.consoleTools.length) fm.push(`tools: ${node.consoleTools.join(', ')}`);
  if (node.model) fm.push(`model: ${node.model}`);
  fm.push('---');

  const preamble = [
    '', '## Console adaptation (read first)',
    'You run as a dispatched Claude Code subagent — there is NO Worca orchestrator, SQLite store, or run channel.',
    'Ignore any text below that names a Worca orchestrator, database, MOCK markers, or specific minted filenames.',
    '**The absolute file paths in your dispatch prompt are authoritative** — read your inputs from and write your',
    'outputs to exactly those paths, and nothing else.',
  ];
  if (node.fanOut) {
    preamble.push('', 'You MAY dispatch parallel READ-ONLY research subagents (you have the `Agent` tool) to investigate',
      'multiple areas at once; synthesize their findings yourself. Skip this for trivial single-file work.');
  }
  if (node.askQuestions) {
    preamble.push('', 'You CANNOT ask the user directly (no `AskUserQuestion`). When you need a decision, write your',
      'questions as JSON to the clarify path in your dispatch prompt, shaped',
      '`{"questions":[{"question","header","options","multiSelect"}]}`; the runner asks and returns the answers.');
  }
  if (node.effort) preamble.push('', `Work at **${node.effort}** effort.`);

  return `${fm.join('\n')}\n${preamble.join('\n')}\n\n${body}`.trimEnd() + '\n';
}

function makeWorkflowJson(set) {
  const { tpl, template, slug, ident } = set;
  const payload = {
    name: tpl.name, domain: tpl.domain || 'general', version: 2,
    nodes: template?.nodes ?? tpl.nodes ?? [], wires: template?.wires ?? tpl.wires ?? [],
  };
  return stampJson(payload, {
    key: `skill:${slug}`, workflow: ident.workflow, version: ident.version, updatedAt: ident.updatedAt,
  });
}

export function resolveDepSkills(registry, agentKeys, dest, destination, projectDir, repoRootOverride, opts = {}) {
  const layout = opts.layout === 'plugin' ? 'plugin' : 'claude';
  const skipSources = new Set(Array.isArray(opts.skipSources) ? opts.skipSources : []);
  const required = collectRequiredSkills(registry, agentKeys);
  const repoRoot = repoRootOverride || resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const ctx = {
    repoRoot,
    projectDir: destination === 'project' ? projectDir : dest,
    homeDir: defaultRoot(),
    pluginDirs: pluginSkillDirs(),
  };
  const out = [];
  const missing = [];
  for (const r of required) {
    if (!isValidSkillName(r.skill)) { missing.push({ ...r, searched: [] }); continue; }
    const destSkillMd = layout === 'plugin'
      ? join(dest, 'skills', r.skill, 'SKILL.md')
      : join(dest, '.claude', 'skills', r.skill, 'SKILL.md');
    if (existsSync(destSkillMd)) {
      out.push({ ...r, resolvedFrom: 'destination', srcDir: dirname(destSkillMd), fill: false });
      continue;
    }
    const hit = resolveSkill(r.skill, { ...ctx, origin: r.origin ?? null });
    if (hit.source && skipSources.has(hit.source)) {
      out.push({ ...r, resolvedFrom: hit.source, srcDir: hit.path, fill: false, skipped: true });
      continue;
    }
    if (hit.source) { out.push({ ...r, resolvedFrom: hit.source, srcDir: hit.path, fill: true }); continue; }
    missing.push({ ...r, searched: hit.searched });
  }
  if (missing.length) {
    const lines = missing.map((m) =>
      `  - skill "${m.skill}" (required by ${m.requiredBy.join(', ')}) not found. Searched:\n` +
      (m.searched || []).map((p) => `      ${p}`).join('\n'));
    throw err(`Export failed: ${missing.length} required skill(s) unavailable:\n${lines.join('\n')}`, 'MISSING_SKILL');
  }
  return out;
}

function makeNameResolver(set, nsKeys = new Set()) {
  const stemByKey = new Map(set.agents.map((a) => [a.key, a.stem]));
  return (key) => {
    const stem = stemByKey.get(key) || key;
    return nsKeys.has(key) ? `${set.slug}-${stem}` : stem;
  };
}

function namespacedKeys(set, resolutions, blanket, conflictedAgentKeys = new Set()) {
  const ns = new Set();
  for (const a of set.agents) {
    const defPath = safeJoin(set.dest, 'agents', `${a.stem}.md`);
    if (resolutions[defPath] === 'namespace') ns.add(a.key);
  }
  if (blanket === 'namespace') for (const k of conflictedAgentKeys) ns.add(k);
  return ns;
}

async function classifyTargets(set, nameFor, { agentsOnly = false } = {}) {
  const targets = [];
  if (!agentsOnly) {
    {
      const body = makeSkillMd(set, nameFor);
      const { text, contentHash } = stampMarkdown(body, { ...set.ident, key: `skill:${set.slug}` });
      const path = safeJoin(set.dest, 'skills', set.slug, 'SKILL.md');
      const action = classify(await inspect(path, 'md'), { contentHash, ...set.ident, workflow: set.ident.workflow }, { namespaceable: false });
      targets.push({ path, text, kind: 'md', role: 'skill', ...action });
    }
    {
      const { text, contentHash } = makeWorkflowJson(set);
      const path = safeJoin(set.dest, 'skills', set.slug, 'workflow.json');
      const action = classify(await inspect(path, 'json'), { contentHash, ...set.ident }, { namespaceable: false });
      targets.push({ path, text, kind: 'json', ...action });
    }
  }
  if (set.includeAgents) {
    const nodeByKey = new Map();
    for (const g of agentSteps(set.nodes)) for (const n of g) if (!nodeByKey.has(n.key)) nodeByKey.set(n.key, n);
    for (const a of set.agents) {
      const finalName = nameFor(a.key);
      const body = await makeAgentMd(a, nodeByKey.get(a.key), finalName, set.agentSrcCache);
      const { text, contentHash } = stampMarkdown(body, { ...set.ident, key: a.stem });
      const path = safeJoin(set.dest, 'agents', `${finalName}.md`);
      const action = classify(await inspect(path, 'md'), { contentHash, ...set.ident, key: a.stem }, { namespaceable: true });
      targets.push({ path, text, kind: 'md', agentKey: a.key, ...action });
    }
    if (!agentsOnly) for (const d of set.depSkills.filter((x) => x.fill)) {
      targets.push({ path: safeJoin(set.dest, 'skills', d.skill, 'SKILL.md'), copyFrom: join(d.srcDir, 'SKILL.md'),
        kind: 'md', action: 'create', dep: d });
    }
  }
  return targets;
}

export async function planExport(opts) {
  const set = await buildExportSet(opts);
  const targets = await classifyTargets(set, makeNameResolver(set));
  const bucket = { created: [], noop: [], updated: [], conflicts: [], warnings: set.warnings };
  for (const t of targets) {
    if (t.action === 'create') bucket.created.push(t.path);
    else if (t.action === 'noop') bucket.noop.push(t.path);
    else if (t.action === 'update') bucket.updated.push(t.path);
    else bucket.conflicts.push({ path: t.path, reason: t.reason, options: t.options });
  }
  bucket.orphans = await findOrphans(set, makeNameResolver(set));
  return bucket;
}

export async function applyExport(opts) {
  const set = await buildExportSet(opts);
  const resolutions = opts.resolutions || {};
  const blanket = opts.onConflict || 'skip';

  const cancelled = Object.keys(resolutions).filter((p) => resolutions[p] === 'cancel');
  if (cancelled.length) {
    throw err(`export cancelled at ${cancelled.length} conflict(s); nothing was written:\n` +
      cancelled.map((p) => `  - ${p}`).join('\n'), 'CANCELLED');
  }

  let conflictedAgentKeys = new Set();
  if (blanket === 'namespace') {
    const firstPass = await classifyTargets(set, makeNameResolver(set), { agentsOnly: true });
    conflictedAgentKeys = new Set(
      firstPass.filter((t) => t.agentKey && t.action === 'conflict').map((t) => t.agentKey),
    );
  }

  const nsKeys = namespacedKeys(set, resolutions, blanket, conflictedAgentKeys);
  const nameFor = makeNameResolver(set, nsKeys);

  const targets = await classifyTargets(set, nameFor);

  for (const t of targets) {
    const choice = resolutions[t.path];
    if (choice && RESOLUTION_CHOICES.includes(choice) && t.action === 'conflict' &&
        Array.isArray(t.options) && !t.options.includes(choice)) {
      throw err(`resolution '${choice}' is not valid for ${t.path} (offered: ${t.options.join(', ')}); ` +
        `a non-namespaceable file cannot be namespaced; choose 'overwrite', or a different --slug.`, 'BAD_REQUEST');
    }
  }

  const decisionFor = (t) => t.action === 'conflict'
    ? (resolutions[t.path] || (blanket === 'overwrite' ? 'overwrite' : 'keep'))
    : t.action;
  const writes = (d) => d === 'create' || d === 'update' || d === 'overwrite';

  if (blanket === 'namespace') {
    const unresolved = targets.filter((t) => t.action === 'conflict' && !resolutions[t.path]);
    if (unresolved.length) {
      throw err(`--on-conflict=namespace cannot resolve ${unresolved.length} conflict(s) by renaming ` +
        `(a slug/skill collision is not fixable by namespacing agents). Choose a different --slug, or ` +
        `resolve per-path:\n` + unresolved.map((t) => `  - ${t.path} (${t.reason})`).join('\n'), 'CONFLICT');
    }
  }

  if (nsKeys.size) {
    const skillTarget = targets.find((t) => t.role === 'skill');
    if (skillTarget) {
      const d = decisionFor(skillTarget);
      if (d !== 'noop' && !writes(d)) {
        throw err(`refusing a broken export: ${nsKeys.size} agent(s) would be namespaced (dispatched as ` +
          `<slug>-<stem>), but SKILL.md (${skillTarget.path}) would be ${d === 'keep' ? 'kept' : 'skipped'}; ` +
          `the on-disk skill would still dispatch the old plain names, orphaning the namespaced agents. ` +
          `Resolve the SKILL.md conflict with 'overwrite', or choose a different --slug.`, 'CONFLICT');
      }
    }
  }

  const written = [], skipped = [];
  for (const t of targets) {
    const decision = decisionFor(t);
    if (!writes(decision)) { skipped.push(t.path); continue; }
    await mkdir(dirname(t.path), { recursive: true });
    if (t.copyFrom) await cp(dirname(t.copyFrom), dirname(t.path), { recursive: true, force: false, errorOnExist: false });
    else await writeFileAtomic(t.path, t.text);
    written.push(t.path);
  }
  const plan = { created: [], updated: [], noop: [], conflicts: [] };
  for (const t of targets) {
    if (t.action === 'create') plan.created.push(t.path);
    else if (t.action === 'update') plan.updated.push(t.path);
    else if (t.action === 'noop') plan.noop.push(t.path);
    else if (t.action === 'conflict') {
      const choice = resolutions[t.path];
      const resolved = choice === 'keep' || choice === 'overwrite' || choice === 'namespace' || blanket === 'overwrite';
      if (!resolved) plan.conflicts.push({ path: t.path, reason: t.reason, options: t.options });
    }
  }
  return { ...plan, written, skipped, warnings: set.warnings, orphans: await findOrphans(set, nameFor) };
}

export function exportWorkflow(opts) {
  return opts && opts.dryRun ? planExport(opts) : applyExport(opts);
}

async function findOrphans(set, nameFor) {
  const dir = safeJoin(set.dest, 'agents');
  if (!existsSync(dir)) return [];
  const currentFileByStem = new Map(set.agents.map((a) => [a.stem, `${nameFor(a.key)}.md`]));
  const orphans = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.md')) continue;
    const { stamp } = readMarkdownStamp(await readRegularText(join(dir, name), { follow: true }));
    if (!stamp || stamp.workflow !== set.ident.workflow) continue;
    const current = currentFileByStem.get(stamp.key);
    if (!current || current !== name) {
      orphans.push(join(dir, name));
    }
  }
  return orphans;
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function bumpPatch(version) {
  const m = SEMVER_RE.exec(String(version || ''));
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : null;
}

async function readTextOrNull(path) {
  try { return await readRegularText(path, { follow: true }); } catch { return null; }
}

export async function exportWorkflowPlugin({ workflowId, targetDir, pluginName, keepVersion = false, dryRun = false, repoRoot, use = 'draft' } = {}) {
  if (!workflowId || typeof workflowId !== 'string') throw err('workflowId is required', 'BAD_REQUEST');
  if (!targetDir || typeof targetDir !== 'string' || !targetDir.trim()) throw err('a target plugin folder is required', 'BAD_REQUEST');
  const dir = resolve(targetDir);
  const tpl = await readWorkflow(workflowId);
  if (!exportContentOf(tpl, use)) throw err(`workflow not found: ${workflowId}`, 'NOT_FOUND');
  const payload = await exportGraphJson(workflowId, { use });
  const slug = workflowFileSlug(tpl.id);
  const warnings = [];

  const manifestPath = join(dir, 'worca-cc-plugin.json');
  let existing = null;
  const existingText = await readTextOrNull(manifestPath);
  if (existingText !== null) {
    try { existing = JSON.parse(existingText); } catch (e) { throw err(`${manifestPath}: invalid JSON (${e.message})`, 'BAD_REQUEST'); }
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw err(`${manifestPath}: not a JSON object`, 'BAD_REQUEST');
  }
  const askedName = typeof pluginName === 'string' && pluginName.trim() ? pluginName.trim() : '';
  const name = askedName || (existing && typeof existing.name === 'string' && existing.name.trim()) || basename(dir);
  if (!PLUGIN_NAME_RE.test(name) || name.length > 64) {
    throw err(`plugin name must be kebab-case: lowercase letters, digits and hyphens (got "${name}")`, 'BAD_REQUEST');
  }
  if (existing && askedName && existing.name !== askedName) {
    throw err(`${dir} is plugin "${existing.name}"; pass --name ${existing.name} to update it, or choose another folder`, 'CONFLICT');
  }

  const registry = loadAgentRegistry();
  const scripts = loadScriptRegistry({ agentKeys: Object.keys(registry) });
  const { errors } = validateGraph({ ...payload, id: tpl.id }, registryPortsFn(registry, scripts));
  if (errors.length) {
    const summary = summarizeUnknownAgents(errors);
    throw Object.assign(
      err(`workflow ${tpl.id} cannot be exported: ${summary || errors.map(formatIssue).join('; ')}`, 'INVALID_GRAPH'),
      { errors, summary });
  }

  const agentNodes = payload.nodes.filter((n) => n && n.kind === 'agent' && n.key);
  const keys = distinctAgents([agentNodes]);
  const userAgents = [];
  const foreign = [];
  const builtins = [];
  for (const key of keys) {
    const meta = registry[key];
    if (!meta) continue;
    const origin = String(meta.origin || '');
    if (origin === 'builtin') builtins.push(key);
    else if (origin.startsWith('plugin:')) foreign.push({ key, plugin: origin.slice('plugin:'.length) });
    else userAgents.push({ key, meta });
  }
  if (foreign.length) {
    const list = foreign.map((f) => `"${f.key}" (owned by plugin "${f.plugin}")`).join(', ');
    throw err(`cannot bundle ${list}; a shared workflow bundles only your own agents; ` +
      'the recipient installs that plugin alongside, or you duplicate the agent under your own name', 'UNSUPPORTED');
  }
  if (builtins.length) warnings.push(`built-in agent(s) not bundled (present on every Worca host): ${builtins.join(', ')}`);

  const scriptKeys = [...new Set(payload.nodes.filter((n) => n && n.kind === 'script' && n.key).map((n) => n.key))].sort();
  const userScripts = [];
  const foreignScripts = [];
  const builtinScripts = [];
  for (const key of scriptKeys) {
    const meta = scripts[key];
    if (!meta) continue;
    const origin = String(meta.origin || '');
    if (origin === 'builtin') builtinScripts.push(key);
    else if (origin.startsWith('plugin:')) foreignScripts.push({ key, plugin: origin.slice('plugin:'.length) });
    else userScripts.push({ key, meta });
  }
  if (foreignScripts.length) {
    const list = foreignScripts.map((f) => `"${f.key}" (owned by plugin "${f.plugin}")`).join(', ');
    throw err(`cannot bundle ${list}; a shared workflow bundles only your own scripts; `
      + 'the recipient installs that plugin alongside, or you duplicate the script under your own name', 'UNSUPPORTED');
  }
  if (builtinScripts.length) warnings.push(`built-in script(s) not bundled (present on every worca host): ${builtinScripts.join(', ')}`);

  const depSkills = resolveDepSkills(registry, userAgents.map((a) => a.key), dir, 'plugin', null, repoRoot,
    { layout: 'plugin', skipSources: ['bundle'] });

  const targets = [];
  const skipped = [];
  const noop = [];
  targets.push({ path: join(dir, 'workflows', `${slug}.json`), text: JSON.stringify(payload, null, 2) + '\n' });
  for (const { key, meta } of userAgents) {
    const mdPath = meta.agentPath || null;
    if (!mdPath || !existsSync(mdPath)) throw err(`agent source not found for "${key}"`, 'NOT_FOUND');
    const sidecarPath = join(dirname(mdPath), `${key}.meta.json`);
    if (!existsSync(sidecarPath)) throw err(`agent sidecar not found for "${key}" (${sidecarPath})`, 'NOT_FOUND');
    targets.push({ path: join(dir, 'agents', `${key}.md`), text: await readRegularText(mdPath, { follow: true }) });
    targets.push({ path: join(dir, 'agents', `${key}.meta.json`), text: await readRegularText(sidecarPath, { follow: true }) });
  }
  const bundledScripts = [];
  for (const { key, meta } of userScripts) {
    const srcDir = meta.scriptsDir || (meta.scriptPath ? dirname(meta.scriptPath) : null);
    const sidecar = srcDir ? join(srcDir, `${key}.meta.json`) : null;
    if (!sidecar || !existsSync(sidecar)) throw err(`script sidecar not found for "${key}" (${sidecar || key})`, 'NOT_FOUND');
    targets.push({ path: join(dir, 'scripts', `${key}.meta.json`), text: await readRegularText(sidecar, { follow: true }) });
    const rels = [...new Set((typeof meta.file === 'string' ? [meta.file] : Object.values(meta.file || {})).filter(Boolean))];
    for (const rel of rels) {
      const from = join(srcDir, rel);
      if (!existsSync(from)) throw err(`script source not found for "${key}" (${from})`, 'NOT_FOUND');
      targets.push({ path: join(dir, 'scripts', rel), text: await readRegularText(from, { follow: true }) });
    }
    const casesPath = join(srcDir, `${key}.tests.json`);
    const casesTarget = join(dir, 'scripts', `${key}.tests.json`);
    let scratchCases = [];
    if (existsSync(casesPath)) {
      let raw = null;
      try { raw = JSON.parse(await readRegularText(casesPath, { follow: true })); }
      catch (e) { warnings.push(`script "${key}" cases: ${e.message}`); }
      const { cases, errors } = normalizeCases(raw, meta);
      for (const e of errors) warnings.push(`script "${key}" cases: ${e}`);
      scratchCases = cases.filter((k) => k.cwd && k.cwd.kind === 'scratch');
      const dropped = cases.length - scratchCases.length;
      if (dropped) {
        warnings.push(`script "${key}": ${dropped} test case(s) that run in a project folder were not bundled`
          + '; a shared case runs in a scratch folder');
      }
    }
    if (scratchCases.length || existsSync(casesTarget)) {
      targets.push({
        path: casesTarget,
        text: JSON.stringify({ version: CASES_VERSION, cases: scratchCases }, null, 2) + '\n',
      });
    }
    bundledScripts.push({ key, runtime: meta.runtime, files: [`${key}.meta.json`, ...rels] });
  }
  for (const s of depSkills) {
    const skillMd = join(dir, 'skills', s.skill, 'SKILL.md');
    if (s.skipped) skipped.push({ path: skillMd, reason: `skill "${s.skill}" ships with Worca (${s.resolvedFrom}); not bundled` });
    else if (!s.fill) noop.push(skillMd);
    else targets.push({ path: skillMd, copyFrom: join(s.srcDir, 'SKILL.md') });
  }

  const created = [];
  const updated = [];
  for (const t of targets) {
    if (t.copyFrom) { t.action = 'create'; created.push(t.path); continue; }
    const cur = await readTextOrNull(t.path);
    if (cur === null) { t.action = 'create'; created.push(t.path); }
    else if (cur === t.text) { t.action = 'noop'; noop.push(t.path); }
    else { t.action = 'update'; updated.push(t.path); }
  }

  const changed = created.length + updated.length > 0;
  const manifest = existing ? { ...existing } : {
    name, version: '0.1.0',
    description: `Workflows shared from Worca: ${tpl.name}`,
    engines: { 'worca-cc-api': '>=4 <5' },
  };
  if (!manifest.name) manifest.name = name;
  let version = typeof manifest.version === 'string' ? manifest.version : '';
  if (existing && changed && !keepVersion) {
    const next = bumpPatch(version);
    if (next) version = next;
    else warnings.push(`manifest version "${version}" is not plain x.y.z; left unchanged (bump it yourself before publishing)`);
  }
  if (version) manifest.version = version;
  const prevWorca = existing && existing.worca && typeof existing.worca === 'object' && !Array.isArray(existing.worca) ? existing.worca : {};
  const prevExports = prevWorca.exports && typeof prevWorca.exports === 'object' && !Array.isArray(prevWorca.exports) ? prevWorca.exports : {};
  manifest.worca = {
    ...prevWorca,
    exports: { ...prevExports, [slug]: { workflowId: tpl.id, name: tpl.name, updatedAt: tpl.updatedAt || null } },
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  const manifestTarget = { path: manifestPath, text: manifestText };
  if (existingText === null) { manifestTarget.action = 'create'; created.push(manifestPath); }
  else if (existingText === manifestText) { manifestTarget.action = 'noop'; noop.push(manifestPath); }
  else { manifestTarget.action = 'update'; updated.push(manifestPath); }
  targets.push(manifestTarget);

  const plan = {
    dir, name, slug, version: manifest.version || null,
    created, updated, noop, skipped, conflicts: [], warnings, orphans: [], written: [],
    scripts: bundledScripts, validation: null,
    builtins: { agents: builtins, scripts: builtinScripts },
  };
  if (dryRun) return plan;

  for (const t of targets) {
    if (t.action === 'noop') continue;
    await mkdir(dirname(t.path), { recursive: true });
    if (t.copyFrom) await cp(dirname(t.copyFrom), dirname(t.path), { recursive: true, force: false, errorOnExist: false });
    else await writeFileAtomic(t.path, t.text);
    plan.written.push(t.path);
  }
  const v = validatePluginDir(dir);
  plan.validation = { ok: v.ok, problems: v.problems };
  for (const p of v.problems) warnings.push(`plugin validation ${p.level}: ${p.message}`);
  return plan;
}
