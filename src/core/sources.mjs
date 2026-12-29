import { join } from 'node:path';
import { callSource } from './plugin-shim.mjs';
import { enabledPlugins } from './plugins-lock.mjs';
import { listProfiles, DEFAULT_PROFILE } from './plugin-config.mjs';
import { pluginManifest } from './plugin-manifest-read.mjs';
import { getDb } from './db.mjs';
import { runDirForRow, readStoreMeta } from './runs/run-rows.mjs';
import { readPromptFile } from './runs/run-create.mjs';
import { appendAuditById } from './runs/run-record.mjs';
import { RESULTS_FILE } from './results.mjs';
import { anyPrHost, findPrForBranch } from './git-info.mjs';
import { liveFeature } from './workspace-prs.mjs';
import { moveFor } from './ticket-updates.mjs';
import { readRegularText } from './regular-file.mjs';
import { proseHead, redactHead } from './ask/redact.mjs';

function safeProfiles(name) {
  try { return listProfiles(name); } catch { return []; }
}

function isMultiProfileSource(plugin, sourceId) {
  const { manifest } = pluginManifest(plugin);
  return !!manifest && manifest.taskSources.some((s) => s.id === sourceId && s.multiProfile === true);
}

export function listTaskSources() {
  const sources = [
    { type: 'prompt', displayName: 'Prompt' },
    { type: 'markdown', displayName: 'Markdown' },
  ];
  for (const name of enabledPlugins({ blank: true })) {
    const { manifest } = pluginManifest(name);
    if (!manifest) continue;
    for (const ts of manifest.taskSources) {
      sources.push({
        type: 'plugin',
        plugin: name,
        sourceId: ts.id,
        displayName: ts.displayName || `${name}/${ts.id}`,
        inputs: ts.inputs || [],
        multiProfile: ts.multiProfile === true,
        profiles: ts.multiProfile === true ? safeProfiles(name) : [],
      });
    }
  }
  return sources;
}

function taskPromptText(task) {
  let text = `# ${task.title || task.id}\n\n${task.body || ''}`;
  if (task.meta && typeof task.meta === 'object' && Object.keys(task.meta).length > 0) {
    text += `\n\n\`\`\`json meta\n${JSON.stringify(task.meta, null, 2)}\n\`\`\``;
  }
  return text;
}

function converted(convert, v, fallback) {
  try { return convert(v); } catch { return fallback; }
}

export function taskAttachments(task) {
  if (!Array.isArray(task?.attachments)) return [];
  return task.attachments.filter((a) => a && typeof a === 'object').map((a) => ({
    id: (typeof a.id === 'string' && a.id) || Number.isFinite(a.id) ? String(a.id) : null,
    name: converted(String, a.name ?? '', ''),
    mime: typeof a.mime === 'string' ? a.mime : '',
    bytes: Math.max(0, converted(Number, a.bytes, 0) || 0),
  }));
}

export function sourcePlaceholderTitle(source) {
  return `${source.plugin}: ${source.taskId}`;
}

export function ticketRunTitle(meta) {
  const title = String(meta?.title || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const ref = String(meta?.taskId || '').trim().split('/').pop();
  const full = ref ? `[${ref}] ${title}` : title;
  return full.length > 120 ? `${proseHead(full, 119).trimEnd()}…` : full;
}

export async function resolveTaskInput(source, { projectDir } = {}) {
  const src = source && typeof source === 'object' ? source : { type: 'prompt', prompt: '' };
  const type = src.type || 'prompt';

  if (type === 'prompt') {
    return { promptText: typeof src.prompt === 'string' ? src.prompt : '', promptFile: null, sourceMeta: null };
  }

  if (type === 'markdown') {
    if (src.promptFile) {
      const promptText = await readPromptFile(projectDir, src.promptFile);
      return { promptText, promptFile: src.promptFile, sourceMeta: null };
    }
    return { promptText: typeof src.promptText === 'string' ? src.promptText : '', promptFile: null, sourceMeta: null };
  }

  if (type === 'github' || type === 'azure') {
    const az = type === 'azure' ? /^dev\.azure\.com\/([^/]+)\/([^/]+)\//i.exec(String(src.repo || '')) : null;
    const taskId = src.number == null ? null : az ? `${az[1]}/${az[2]}#${src.number}` : `${src.repo}#${src.number}`;
    return {
      promptText: typeof src.prompt === 'string' ? src.prompt : '',
      promptFile: null,
      sourceMeta: { forge: type, kind: src.kind === 'pr' ? 'pr' : 'issue', repo: src.repo || null, number: src.number ?? null,
        taskId, url: src.url || null, title: src.title || null },
    };
  }

  if (type === 'plugin') {
    const task = await callSource({
      plugin: src.plugin, sourceId: src.sourceId, op: 'getTask',
      args: { id: src.taskId }, profile: src.profile,
    });
    if (!task) {
      throw new Error(`task-source ${src.plugin}/${src.sourceId}: task "${src.taskId}" not found`);
    }
    return {
      promptText: taskPromptText(task),
      promptFile: null,
      sourceMeta: {
        plugin: src.plugin,
        sourceId: src.sourceId,
        taskId: src.taskId,
        profile: src.profile || null,
        inputs: src.inputs && typeof src.inputs === 'object' ? src.inputs : null,
        url: task.url ?? null,
        title: task.title ?? null,
        ...(typeof task.meta?.project === 'string' && task.meta.project.trim() ? { project: task.meta.project.trim() } : {}),
      },
      attachments: taskAttachments(task),
    };
  }

  throw new Error(`unknown task source type "${type}"`);
}

function eventForStatus(status) {
  if (status === 'done') return 'completed';
  if (status === 'error' || status === 'stopped') return 'failed';
  return 'paused';
}

function wireStatus(event) {
  if (event === 'paused') return 'needs-human';
  return event;
}

function buildResultSummary(row, bundle, event) {
  const header = event === 'started' ? 'started'
    : event === 'completed' ? 'completed'
      : event === 'pr-opened' ? 'PR opened'
        : row.status;
  const lines = [`### Worca CC run \`${row.id}\`: ${header}`];
  if (row.title) lines.push('', `**${row.title}**`);
  if (event === 'started') {
    lines.push('', 'Worca CC started working on this ticket.');
    return lines.join('\n');
  }
  if (event === 'pr-opened') {
    const member = pluginTextLine(bundle?.memberName);
    lines.push('', `Pull request opened: ${bundle?.prUrl || ''}${bundle?.draft ? ' (draft)' : ''}${member ? ` in \`${member}\`` : ''}`);
    if (bundle?.branch) lines.push(`- Branch: \`${bundle.branch}\``);
    return lines.join('\n');
  }
  if (event === 'completed') {
    lines.push('', bundle?.prUrl ? `**Completed, PR opened:** ${bundle.prUrl}` : '**Completed, no PR opened yet.**');
  }
  const s = bundle?.results?.summary;
  if (s) {
    lines.push('', `- Diffstat: ${s.filesChanged ?? 0} changed, ${s.filesNew ?? 0} new, ${s.filesDeleted ?? 0} deleted, +${s.linesAdded ?? 0} / -${s.linesRemoved ?? 0}`);
    lines.push(`- Review: ${s.blockingIssues ?? 0} blocking, ${s.nitpicks ?? 0} nitpicks`);
  }
  if (bundle?.branch) lines.push(`- Branch: \`${bundle.branch}\``);
  const checks = Array.isArray(bundle?.results?.keyThingsToCheck) ? bundle.results.keyThingsToCheck : [];
  if (checks.length) {
    lines.push('', 'Key things to check:');
    for (const c of checks.slice(0, 5)) lines.push(`- [${c.severity}] ${c.title}${c.file ? ` (\`${c.file}\`)` : ''}`);
  }
  return lines.join('\n');
}

const CONTROL_RE = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g;
const INVISIBLE_RE = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;

export function pluginTextLine(v) {
  let s;
  try { s = String(v ?? ''); } catch { return ''; }
  return redactHead(s.replace(CONTROL_RE, ' ').replace(INVISIBLE_RE, ''), 2000)
    .replace(/</g, '‹').replace(/>/g, '›').replace(/`/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ').trim().slice(0, 300).trim();
}

export function reportedAuditLine(outcome, event = undefined) {
  const lead = event === 'started' ? 'Run start reported to the task source'
    : event === 'pr-opened' ? 'Pull request reported to the task source'
      : 'Result reported back to the task source';
  const note = pluginTextLine(outcome?.note);
  return note ? `${lead}: “${note}”` : `${lead}.`;
}

function buildResultLinks(bundle) {
  const links = [];
  if (bundle?.prUrl) links.push({ title: 'Pull request', url: bundle.prUrl });
  return links;
}

export async function reportResultForPipeline(pipelineRow, resultsBundle, { event } = {}) {
  try {
    if ((pipelineRow?.source_type || 'prompt') !== 'plugin') return { ok: true, skipped: true };
    let ref = null;
    try { ref = pipelineRow.source_ref ? JSON.parse(pipelineRow.source_ref) : null; } catch { ref = null; }
    if (!ref?.plugin || !ref?.sourceId || !ref?.taskId) return { ok: true, skipped: true };

    const profile = ref.profile || null;
    const allowLegacyDefault = !profile && isMultiProfileSource(ref.plugin, ref.sourceId);
    const callRef = {
      plugin: ref.plugin,
      sourceId: ref.sourceId,
      profile: allowLegacyDefault ? DEFAULT_PROFILE : profile,
      allowLegacyDefault,
    };

    const inputs = ref.inputs && typeof ref.inputs === 'object' ? ref.inputs : {};
    const ev = event || eventForStatus(pipelineRow.status);
    const status = wireStatus(ev);
    const ruled = ev === 'started' || ev === 'pr-opened' ? { none: true }
      : moveFor({ plugin: ref.plugin, sourceId: ref.sourceId, profile: callRef.profile || DEFAULT_PROFILE,
        project: typeof ref.project === 'string' ? ref.project : '', status });

    let writeBack = true;
    let caps = null;
    let probeFailed = false;
    try {
      caps = await callSource({ ...callRef, op: 'capabilities', args: { inputs } });
      if (caps && caps.writeBack === false) writeBack = false;
    } catch (err) {
      const kind = err?.kind || 'plugin';
      if (kind !== 'unimplemented' && 'writeBack' in inputs) {
        return { ok: false, error: `write-back capability probe failed: ${err?.message || String(err)}` };
      }
      probeFailed = kind !== 'unimplemented';
      writeBack = true;
    }
    if (!writeBack) return { ok: true, skipped: true };

    const move = ruled && ((caps && caps.ticketUpdates === true) || probeFailed) ? ruled : undefined;
    const answer = await callSource({
      ...callRef,
      op: 'reportResult',
      args: {
        id: ref.taskId,
        status,
        summary: buildResultSummary(pipelineRow, resultsBundle, ev),
        links: buildResultLinks(resultsBundle),
        inputs,
        ...(move ? { move } : {}),
      },
    });
    const line = pluginTextLine;
    const out = { ok: true };
    if (answer && typeof answer.note === 'string' && line(answer.note)) out.note = line(answer.note);
    if (answer && answer.moved && typeof answer.moved === 'object') out.moved = { from: line(answer.moved.from), to: line(answer.moved.to) };
    return out;
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function loadRunForReport(pipelineId) {
  const row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(pipelineId);
  if (!row) return { out: { ok: false, error: `unknown pipeline "${pipelineId}"` } };
  if ((row.source_type || 'prompt') !== 'plugin') return { out: { ok: true, skipped: true } };
  return { row };
}

function featureBranchOf(row) {
  try { return row.branch ? liveFeature(JSON.parse(row.branch)) : null; } catch { return null; }
}

function sourceBranchOf(row) {
  try { return (row.branch && JSON.parse(row.branch)?.source) || null; } catch { return null; }
}

async function terminalBundle(row) {
  const dir = await runDirForRow(row);
  let results = null;
  try { results = JSON.parse(await readRegularText(join(dir, RESULTS_FILE))); } catch { results = null; }
  const branch = featureBranchOf(row);
  let prUrl = null;
  if (branch) {
    try {
      const meta = row.is_test ? null : readStoreMeta(row.project_key);
      if (meta?.path && (await anyPrHost())) {
        const persisted = row.pr_url || null;
        prUrl = (await findPrForBranch({ projectDir: meta.path, head: branch, base: sourceBranchOf(row), prUrl: persisted }))?.url || null;
      }
    } catch { prUrl = null; }
  }
  return { results, branch, prUrl };
}

export async function retryWriteback(pipelineId) {
  try {
    const loaded = loadRunForReport(pipelineId);
    if (loaded.out) return loaded.out;
    const { row } = loaded;
    return await reportResultForPipeline(row, await terminalBundle(row), { event: eventForStatus(row.status) });
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function reportRunEvent(pipelineId, event, extra = {}) {
  try {
    const loaded = loadRunForReport(pipelineId);
    if (loaded.out) return loaded.out;
    const { row } = loaded;
    let bundle;
    if (event === 'started') bundle = { results: null, branch: null, prUrl: null };
    else if (event === 'pr-opened') {
      bundle = { results: null, branch: featureBranchOf(row), prUrl: extra?.prUrl || null, draft: !!extra?.draft,
        memberName: extra?.memberName || null };
    } else bundle = await terminalBundle(row);
    return await reportResultForPipeline(row, bundle, { event });
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function announcePrOpened(id, extra) {
  reportRunEvent(id, 'pr-opened', extra).then((outcome) => {
    if (outcome?.ok === false) {
      appendAuditById(id, `Pull request could not be reported to the task source: ${pluginTextLine(outcome.error)}.`);
    } else if (outcome?.ok && !outcome.skipped) {
      appendAuditById(id, reportedAuditLine(outcome, 'pr-opened'));
    }
  }).catch(() => {});
}
