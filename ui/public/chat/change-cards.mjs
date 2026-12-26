import { button, h } from '../dom.mjs';
import { setRunButton, strokeSvg } from '../icons.mjs';
import { kindChip } from '../run-kind.mjs';
import { browserTimeZone } from '../schedule-sheet.mjs';
import { formatInstant } from '../../../src/shared/schedule/recurrence.mjs';

export const CARD_ICO = Object.freeze({ check: 'M5 13l4 4L19 7', save: 'M5 12l5 5L20 7' });

const capital = (s) => s[0].toUpperCase() + s.slice(1);
const listOf = (v) => (Array.isArray(v) ? v : []);
const wordsOf = (table, kind) => (Object.hasOwn(table, kind) ? table[kind] : { chip: kind || '', apply: 'Apply' });
const localWhen = (iso) => { const ms = Date.parse(iso || ''); return Number.isFinite(ms) ? formatInstant(ms, browserTimeZone()) : 'later'; };

function bodyKit(doc, el, block) {
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const result = block.card.result || {};
  const kit = {
    doc, make, result,
    proposed: block.state === 'proposed',
    applied: block.state === 'applied',
    line: (cls, text) => (text ? el.appendChild(make('div', cls, text)) : null),
    summary(text) {
      const line = el.appendChild(make('div', 'ask-mcard-summary'));
      if (kit.applied) line.appendChild(strokeSvg(doc, CARD_ICO.check, { size: 15, stroke: 2.4 }));
      line.appendChild(make('span', null, text));
    },
    list(cls, items, text = (item) => item) {
      if (!listOf(items).length) return;
      const ul = el.appendChild(make('ul', cls));
      for (const item of items) ul.appendChild(make('li', null, text(item)));
    },
    rows(rows) {
      const ul = el.appendChild(make('ul', 'ask-mcard-changes'));
      for (const { label, values, title, op } of rows) {
        const li = ul.appendChild(make('li', op === undefined ? null : 'ask-acard-change'));
        if (op !== undefined) li.setAttribute('data-op', op);
        const val = make('span', 'ask-mcard-change-val');
        if (title) val.title = title;
        val.append(...values);
        li.append(make('span', 'ask-mcard-change-label', label || ''), val);
      }
    },
    before: (text) => make('span', 'ask-mcard-before', text),
    after: (text) => make('span', 'ask-mcard-after', text),
    change: (before, after) => [make('span', before ? 'ask-mcard-before' : 'ask-mcard-before is-unset', before || 'unset'),
      make('span', 'ask-mcard-arrow', '→'), make('span', after ? 'ask-mcard-after' : 'ask-mcard-after is-unset', after || 'unset')],
    cautions() {
      if (!kit.proposed) return;
      kit.list('ask-mcard-effects ask-wscard-warn', block.card.warnings);
      kit.list('ask-mcard-effects ask-wscard-effects', block.card.effects);
    },
    outcome({ verb = 'apply', done = () => kit.line('ask-mcard-detail', result.detail) } = {}) {
      if (block.state === 'failed') return kit.line('ask-mcard-failed', `Could not ${verb}: ${block.error || result.error || 'unknown error'}`);
      if (kit.applied) done();
      return null;
    },
    link(text, href) {
      const a = el.appendChild(make('a', 'ask-card-sched-link', text));
      a.href = href;
    },
  };
  return kit;
}

function buttonRow(block, ctx, root, { decline, answers }) {
  const row = h(ctx.doc, 'div', 'ask-mcard-actions');
  row.appendChild(h(ctx.doc, 'span', 'ask-card-actions-spacer'));
  const all = [{ label: 'Decline', variant: 'quiet', tick: false, send: () => ({ state: 'declined' }), ...decline }, ...answers];
  for (const { hook, label, variant = 'primary', tick = true, run = false, title, send = () => ({ state: 'applied' }) } of all) {
    const btn = button(ctx.doc, label, { size: 'sm', variant, title, cls: variant === 'quiet' ? 'ask-card-not-now' : null,
      icon: tick ? strokeSvg(ctx.doc, CARD_ICO.save, { size: 12, stroke: 2.2 }) : null,
      onClick: () => ctx.pressCard(block, root, send(root), btn) });
    if (run) setRunButton(btn, label);
    btn.setAttribute(hook, '');
    row.appendChild(btn);
  }
  return row;
}

export function buildChangeCard(block, ctx, spec) {
  const make = (tag, cls, text) => h(ctx.doc, tag, cls, text);
  const { state } = block;
  if (state === 'declined') return { el: make('div', 'ask-card-stub', `Declined: ${spec.summary}`) };
  const root = make('div', ['ask-card ask-mcard', spec.look, `is-${state}`].filter(Boolean).join(' '));
  root.setAttribute(spec.hook, state);
  const head = make('div', 'ask-mcard-head');
  head.appendChild(make('span', 'ask-mcard-title', spec.title
    || (state === 'applied' ? `Applied ${spec.noun}` : state === 'failed' ? `${capital(spec.noun)} failed` : `Proposed ${spec.noun}`)));
  if (spec.chip != null) head.appendChild(make('span', 'ask-mcard-kind', spec.chip));
  const body = make('div', 'ask-mcard-body');
  spec.body(body, bodyKit(ctx.doc, body, block));
  root.append(head, body, make('div', 'ask-card-err'));
  if (state === 'proposed') root.appendChild(buttonRow(block, ctx, root, spec));
  return { el: root };
}

const METRICS_WORDS = Object.freeze({
  enable: { chip: 'Enable team metrics', apply: 'Enable' },
  record: { chip: 'Include my runs', apply: 'Apply' },
  workspace_home: { chip: 'Metrics home', apply: 'Set home' },
  route_members: { chip: 'Route members', apply: 'Route members' },
});
const POLICY_WORDS = Object.freeze({
  enable: { chip: 'Set up team policy', apply: 'Set up' },
  edit: { chip: 'Edit team policy', apply: 'Publish' },
  workspace_home: { chip: 'Policy home', apply: 'Set home' },
  route_members: { chip: 'Route members', apply: 'Route members' },
});
function buildMetricsCard(block, ctx) {
  const { card } = block;
  const policy = card.type === 'policy';
  const noun = policy ? 'policy change' : 'metrics change';
  const summary = card.summary || noun;
  const words = wordsOf(policy ? POLICY_WORDS : METRICS_WORDS, card.kind);
  return buildChangeCard(block, ctx, {
    summary, noun, chip: words.chip, look: policy ? 'ask-pcard' : '', hook: policy ? 'data-ask-pcard' : 'data-ask-mcard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-target', card.workspaceName ? `workspace ${card.workspaceName}` : card.projectName ? `project ${card.projectName}` : '');
      kit.line('ask-mcard-note', card.note);
      if (policy && listOf(card.changes).length) kit.rows(card.changes.map((c) => ({ label: c.label || c.key, values: kit.change(c.before, c.after) })));
      if (kit.proposed) kit.list('ask-mcard-effects', card.effects);
      const failed = kit.outcome({ done() {
        kit.line('ask-mcard-detail', kit.result.detail);
        routeResults(el, kit);
      } });
      if (failed) kit.line('ask-mcard-hint', kit.result.hint);
    },
    decline: { hook: 'data-ask-mc-decline' },
    answers: [{ hook: 'data-ask-mc-apply', label: policy && card.kind === 'enable' && card.mode === 'follow' ? 'Follow' : words.apply }],
  });
}
function routeResults(el, { make, result }) {
  if (!listOf(result.results).length) return;
  const ul = el.appendChild(make('ul', 'ask-mcard-results'));
  for (const r of result.results) {
    const li = ul.appendChild(make('li', `is-${r.result || 'unknown'}`));
    li.append(make('span', 'mono', r.slug || r.path || ''),
      make('span', null, ` · ${r.result || ''}${r.reason ? ` · ${r.reason}` : ''}${r.error ? ` · ${r.error}` : ''}`));
    if (r.hint) li.appendChild(make('div', 'ask-mcard-hint', r.hint));
  }
}

const SCHEDULE_WORDS = Object.freeze({
  run_now: { chip: 'Run now', apply: 'Run now' },
  move: { chip: 'Change time', apply: 'Move' },
  edit: { chip: 'Edit schedule', apply: 'Apply' },
  cancel: { chip: 'Cancel run', apply: 'Cancel run' },
  delete: { chip: 'Delete schedule', apply: 'Delete' },
});
function buildScheduleCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'schedule change';
  const words = wordsOf(SCHEDULE_WORDS, card.action);
  const runNow = card.action === 'run_now';
  return buildChangeCard(block, ctx, {
    summary, noun: 'schedule change', chip: words.chip, look: 'ask-scard', hook: 'data-ask-scard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-target', card.targetName);
      kit.line('ask-mcard-note', card.note);
      const times = kit.proposed ? scheduleTimes(card).filter(([, value]) => value) : [];
      if (times.length) {
        const kv = el.appendChild(kit.make('div', 'ask-scard-kv'));
        for (const [key, value] of times) kv.append(kit.make('span', 'ask-scard-k', key), kit.make('span', 'ask-scard-v', value));
      }
      kit.outcome();
      if (!kit.proposed) kit.link('Schedules', '#schedules');
    },
    decline: { hook: 'data-ask-sc-decline' },
    answers: [{ hook: 'data-ask-sc-apply', label: words.apply, run: runNow, tick: !runNow,
      variant: card.action === 'cancel' || card.action === 'delete' ? 'danger' : 'primary' }],
  });
}
function scheduleTimes(card) {
  const before = card.before || {};
  const after = card.after || {};
  if (card.action === 'edit') {
    return [['Now', before.sentence], ['Becomes', after.sentence !== before.sentence && after.sentence],
      ['Next runs', listOf(after.next).map((n) => localWhen(n.at)).join(' · ')]];
  }
  if (card.action === 'move') return [['From', before.at ? localWhen(before.at) : before.when], ['To', after.at ? localWhen(after.at) : after.text]];
  return [[card.itemKind === 'recurring' ? 'Next run' : 'Scheduled for', before.at && localWhen(before.at)]];
}

const MODEL_WORDS = Object.freeze({
  add_model: { chip: 'Add model', apply: 'Add' },
  edit_model: { chip: 'Edit model', apply: 'Apply' },
  remove_model: { chip: 'Remove model', apply: 'Remove' },
  provider: { chip: 'Provider', apply: 'Apply' },
  import_copilot: { chip: 'From Copilot', apply: 'Import' },
});
function buildModelCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'model change';
  const words = wordsOf(MODEL_WORDS, card.kind);
  const remove = card.kind === 'remove_model';
  return buildChangeCard(block, ctx, {
    summary, noun: card.kind === 'provider' ? 'provider change' : 'model change', chip: words.chip, look: 'ask-modcard', hook: 'data-ask-modcard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      if (kit.proposed && listOf(card.rows).length) {
        kit.rows(card.rows.map((r) => ({ label: r.field, values: remove ? [kit.before(r.before || '')]
          : card.kind === 'add_model' ? [kit.after(r.after || '')] : kit.change(r.before, r.after) })));
      }
      if (kit.proposed) kit.list('ask-mcard-effects ask-modcard-warn', card.warnings);
      kit.outcome();
      if (!kit.proposed) kit.link('Models', '#models');
    },
    decline: { hook: 'data-ask-mod-decline' },
    answers: [{ hook: 'data-ask-mod-apply', label: words.apply, tick: !remove, variant: remove ? 'danger' : 'primary' }],
  });
}

function buildWebCard(block, ctx) {
  const { card, state } = block;
  const host = card.host || 'a website';
  const always = card.result && card.result.scope === 'always';
  return buildChangeCard(block, ctx, {
    summary: card.summary || `Read ${host}`, chip: 'Web', look: 'ask-webcard', hook: 'data-ask-webcard',
    title: state === 'failed' ? 'Web access not granted' : state !== 'applied' ? 'Chat wants to read a new site' : always ? 'Always allowed' : 'Allowed for this chat',
    body(el, kit) {
      kit.summary(host);
      kit.line('ask-mcard-note', card.reason);
      // Why: A secret can sit at the end of a long URL: show it in full, never shortened, before the person allows it.
      kit.rows([{ label: 'URL', values: [kit.after(card.url || '')] }]);
      kit.outcome({ verb: 'allow', done() {} });
    },
    decline: { hook: 'data-ask-web-decline', label: 'Deny' },
    answers: [
      { hook: 'data-ask-web-always', label: 'Always allow', variant: 'quiet', tick: false, title: `Adds ${host} to Settings → Chat → Web access`,
        send: () => ({ state: 'applied', scope: 'always' }) },
      { hook: 'data-ask-web-chat', label: 'Allow in chat', tick: false, send: () => ({ state: 'applied', scope: 'chat' }) },
    ],
  });
}

const CLONE_TITLES = Object.freeze({ applied: 'Project cloned', failed: 'Clone failed', cloning: 'Cloning…' });
function buildCloneCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'clone a repository';
  const url = String(card.url || '');
  const host = /^https:\/\/dev\.azure\.com\//i.test(url) ? 'Azure DevOps' : /^https:\/\/bitbucket\.org\//i.test(url) ? 'Bitbucket' : 'GitHub';
  return buildChangeCard(block, ctx, {
    summary, title: CLONE_TITLES[block.state] || 'Proposed project', chip: 'Clone', look: 'ask-clonecard', hook: 'data-ask-clonecard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      const rows = [['Repository', card.url], ['Branch', card.branch || 'default branch'], ['Folder', card.dir], [host, card.github]];
      kit.rows(rows.filter(([, value]) => value).map(([label, value]) => ({ label, values: [kit.after(value)] })));
      kit.outcome({ verb: 'clone', done() {
        const made = kit.result.project;
        if (made && made.path) kit.line('ask-mcard-detail', `Registered as ${made.name || card.name} at ${made.path}`);
      } });
    },
    decline: { hook: 'data-ask-clone-decline' },
    answers: [{ hook: 'data-ask-clone-apply', label: 'Clone' }],
  });
}

function buildProjectCard(block, ctx) {
  const { card, state } = block;
  const add = card.kind === 'add';
  const summary = card.summary || (add ? 'add a project' : 'create a project');
  return buildChangeCard(block, ctx, {
    summary, chip: add ? 'Folder' : 'New', look: 'ask-projectcard', hook: 'data-ask-projectcard',
    title: state === 'applied' ? (add ? 'Project added' : 'Project created') : state === 'failed' ? (add ? 'Add failed' : 'Create failed') : 'Proposed project',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      kit.rows([
        { label: 'Name', values: [kit.after(card.name || '')] },
        { label: 'Folder', values: [kit.after(card.displayPath || card.path || '')], title: card.path },
        { label: 'Kind', values: [kindChip(kit.doc, card.vcs === 'git' ? 'git' : 'folder')] },
      ]);
      kit.outcome({ verb: add ? 'add' : 'create', done() {
        const made = kit.result.project;
        if (made) kit.line('ask-mcard-detail', `Registered as ${made.name || card.name} at ${made.displayPath || made.path}`);
      } });
    },
    decline: { hook: 'data-ask-project-decline' },
    answers: [{ hook: 'data-ask-project-apply', label: add ? 'Add' : 'Create' }],
  });
}

const WORKSPACE_WORDS = Object.freeze({
  create: { chip: 'Create', apply: 'Create' },
  add_members: { chip: 'Add members', apply: 'Add' },
  remove_member: { chip: 'Remove member', apply: 'Remove' },
  rename: { chip: 'Rename', apply: 'Rename' },
});
const RESCANS = Object.freeze([
  { level: 'none', title: 'No re-scan', hint: 'Keep the pruned map. Instant, no agent runs.' },
  { level: 'partial', title: 'Partial re-scan', hint: 'One agent rewrites the overview and notes from the pruned map. A few minutes.' },
  { level: 'full', title: 'Full re-scan', hint: 'Scan every member left again. The slowest; runs in the background.' },
]);
function buildWorkspaceCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'workspace change';
  const words = wordsOf(WORKSPACE_WORDS, card.kind);
  const remove = card.kind === 'remove_member';
  return buildChangeCard(block, ctx, {
    summary, noun: 'workspace change', chip: words.chip, look: 'ask-wscard', hook: 'data-ask-wscard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      const member = (label, m, value = kit.after) => {
        const name = m && m.path ? `${m.name || ''} · ${m.path}` : (m && m.name) || '';
        return name && { label, values: [value(name), ...(m.vcs === 'none' ? [kindChip(kit.doc, 'folder')] : [])] };
      };
      const named = (label, name) => name && { label, values: [kit.after(name)] };
      kit.rows([
        named('Workspace', card.kind === 'create' ? card.name : card.workspaceName),
        ...(card.kind === 'create' ? (card.members || []).map((m) => member('Member', m)) : []),
        ...(card.kind === 'add_members' ? (card.added || []).map((m) => member('Add', m)) : []),
        remove && member('Remove', card.removed, kit.before),
        card.kind === 'rename' && named('New name', card.name),
      ].filter(Boolean));
      kit.cautions();
      if (kit.proposed && remove && card.recommendation) el.appendChild(rescanChoice(kit, block));
      kit.outcome();
      const id = kit.result.workspaceId || card.workspaceId;
      if (kit.applied && id) kit.link('Open the workspace', `#workspaces/${encodeURIComponent(id)}`);
    },
    decline: { hook: 'data-ask-ws-decline' },
    answers: [{ hook: 'data-ask-ws-apply', label: words.apply, tick: !remove, variant: remove ? 'danger' : 'primary',
      send(root) {
        const picked = root.querySelector('[data-ask-ws-rescan] input:checked');
        return { state: 'applied', ...(picked ? { rescan: picked.value } : {}) };
      } }],
  });
}
function rescanChoice({ make }, { id, card }) {
  const { level, reason, partialAvailable } = card.recommendation;
  const offered = RESCANS.filter((r) => r.level !== 'partial' || partialAvailable);
  const chosen = offered.some((r) => r.level === card.rescan) ? card.rescan : level;
  const box = make('fieldset', 'ask-wscard-rescan');
  box.setAttribute('data-ask-ws-rescan', '');
  const advice = RESCANS.find((r) => r.level === level);
  box.appendChild(make('div', 'ask-wscard-rescan-reason', `Recommended: ${advice ? advice.title.toLowerCase() : level}. ${reason || ''}`.trim()));
  for (const r of RESCANS) {
    const off = !offered.includes(r);
    const option = box.appendChild(make('label', `radio-card${off ? ' disabled' : ''}`));
    const input = make('input');
    input.type = 'radio'; input.name = `ask-ws-rescan-${id}`; input.value = r.level;
    input.checked = r.level === chosen && !off; input.disabled = off;
    const text = make('span', 'radio-card-text');
    text.append(make('b', null, `${r.title}${r.level === level ? ' (recommended)' : ''}`), make('small', 'hint', r.hint));
    option.append(input, text);
  }
  return box;
}

// Why: The person approves commands that will run on this computer: show each one in full, never shortened.
function commandRows(kit, changes, { labelOf, beforeStays }) {
  kit.rows(listOf(changes).map((c) => {
    const both = c.before != null && c.after != null;
    const values = [];
    if (c.before != null && (kit.proposed || (beforeStays && !both))) {
      if (both) values.push(kit.make('span', 'ask-acard-tag', 'Now'));
      values.push(kit.make('span', 'ask-mcard-before ask-acard-cmd', c.before));
    }
    if (c.after != null) {
      if (both && kit.proposed) values.push(kit.make('span', 'ask-acard-tag', 'New'));
      values.push(kit.make('span', 'ask-mcard-after ask-acard-cmd', c.after));
    }
    return { op: c.op || '', label: labelOf(c), values };
  }));
}

const ACTIONS_CHIP = Object.freeze({ project: 'Project actions', stacks: 'Workspace stacks' });
const ACTION_OP = Object.freeze({ add: 'Add', change: 'Change', remove: 'Remove' });
function buildActionsCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'actions change';
  return buildChangeCard(block, ctx, {
    summary, noun: 'actions change', chip: ACTIONS_CHIP[card.kind] || card.kind || '', look: 'ask-acard', hook: 'data-ask-acard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      commandRows(kit, card.changes, { labelOf: (c) => `${ACTION_OP[c.op] || ''} ${c.label || c.id || ''}`.trim() });
      kit.cautions();
      kit.outcome();
      if (!kit.applied) return;
      const stacks = card.kind === 'stacks';
      const href = stacks && card.workspaceId ? `#workspaces/${encodeURIComponent(card.workspaceId)}`
        : card.projectKey ? `#projects/${encodeURIComponent(card.projectKey)}/actions` : null;
      if (href) kit.link(stacks ? 'Open the workspace' : 'Open the Actions tab', href);
    },
    decline: { hook: 'data-ask-act-decline' },
    answers: [{ hook: 'data-ask-act-apply', label: 'Save' }],
  });
}

const MCP_WORDS = Object.freeze({
  add: { chip: 'Add server', apply: 'Add' },
  edit: { chip: 'Edit definition', apply: 'Save' },
  remove: { chip: 'Remove server', apply: 'Remove' },
  import: { chip: 'Import servers', apply: 'Import' },
});
function buildMcpCard(block, ctx) {
  const { card } = block;
  const summary = card.summary || 'MCP server change';
  const words = wordsOf(MCP_WORDS, card.kind);
  return buildChangeCard(block, ctx, {
    summary, noun: 'MCP server change', chip: words.chip, look: 'ask-acard ask-mcpcard', hook: 'data-ask-mcpcard',
    body(el, kit) {
      kit.summary(summary);
      kit.line('ask-mcard-note', card.note);
      commandRows(kit, card.changes, { labelOf: (c) => c.label, beforeStays: true });
      kit.cautions();
      if (kit.proposed) {
        kit.list('ask-mcard-effects ask-wscard-effects ask-mcard-present', card.alreadyPresent, (s) => `Already in worca: ${s.name || ''} (${s.from || ''})`);
      }
      const failed = kit.outcome();
      if (failed) failed.setAttribute('role', 'alert');
      if (!kit.proposed) kit.link('Manage in Connectors › MCP servers', '#connectors/servers');
    },
    decline: { hook: 'data-ask-mcp-decline' },
    answers: [{ hook: 'data-ask-mcp-apply', label: words.apply, tick: false, variant: card.kind === 'remove' ? 'danger' : 'primary' }],
  });
}

function buildAwayCard(block, ctx) {
  const { card } = block;
  return buildChangeCard(block, ctx, {
    summary: card.summary || 'Away mode change', title: 'Change Away mode?', look: 'ask-awcard', hook: 'data-ask-awcard',
    body(el, kit) {
      kit.line('ask-mcard-target', card.level === 'project' ? `project ${card.projectName || card.projectKey || ''}` : 'user settings');
      kit.line('ask-mcard-note', card.note);
      const before = listOf(card.before);
      const part = (cls, title, ...kids) => el.appendChild(kit.make('div', cls)).append(kit.make('b', null, title), ...kids);
      part('ask-awcard-now', 'Now: ', ...before.map((line) => kit.make('div', 'ask-awcard-line', line)));
      part('ask-awcard-after', 'After: ', ...listOf(card.after).map((line, i) => markedLine(kit, line, before[i])));
      if (listOf(card.changes).length) {
        const ul = kit.make('ul', 'ask-awcard-changes');
        for (const c of card.changes) ul.appendChild(kit.make('li', null, `${c.label || c.field || ''}: ${c.before ?? ''} → ${c.after ?? ''}`));
        part('ask-awcard-changed', 'Changed:', ul);
      }
      kit.outcome({ done: () => kit.line('ask-awcard-saved', `Saved.${kit.result.detail ? ` ${kit.result.detail}` : ''}`) });
    },
    decline: { hook: 'data-ask-ac-decline', label: 'Keep as is' },
    answers: [{ hook: 'data-ask-ac-apply', label: 'Apply' }],
  });
}
function markedLine({ doc, make }, after, before) {
  const line = make('div', 'ask-awcard-line');
  const had = new Set(String(before || '').split(/\s+/));
  for (const part of String(after || '').split(/(\s+)/)) {
    if (!part) continue;
    line.append(/^\s+$/.test(part) || had.has(part) ? doc.createTextNode(part) : make('mark', null, part));
  }
  return line;
}

const PROXY_LIVE = 'New connections use it now.';
function buildProxyCard(block, ctx) {
  const { card } = block;
  const labs = card.kind === 'flag';
  const note = labs ? PROXY_LIVE : (card.restartNote || PROXY_LIVE);
  const changes = labs ? [{ label: 'Network proxy', before: 'Off', after: 'On' }] : listOf(card.changes);
  return buildChangeCard(block, ctx, {
    summary: card.summary || '', title: labs || card.kind === 'enable' ? 'Turn on the corporate proxy?' : 'Change the network proxy?',
    look: 'ask-pxcard', hook: 'data-ask-pxcard',
    body(el, kit) {
      kit.line('ask-mcard-note', card.note);
      const ul = el.appendChild(kit.make('ul', 'ask-mcard-changes'));
      for (const c of changes) ul.appendChild(kit.make('li', null, `${c.label}: ${c.before} → ${c.after}`));
      const failed = kit.outcome({ done() {
        kit.line('ask-awcard-saved', kit.result.detail || `Saved. ${note}`);
        kit.link('Open Settings › General › Network proxy', '#settings/general/network-proxy');
      } });
      if (!failed && !kit.applied) kit.line('ask-pxcard-restart', note);
    },
    decline: { hook: 'data-ask-px-decline', label: 'Keep as is' },
    answers: [{ hook: 'data-ask-px-apply', label: 'Apply' }],
  });
}

export const CHANGE_CARD_BUILDERS = Object.freeze({
  metrics: buildMetricsCard,
  policy: buildMetricsCard,
  schedule: buildScheduleCard,
  model: buildModelCard,
  clone: buildCloneCard,
  project: buildProjectCard,
  workspace: buildWorkspaceCard,
  web: buildWebCard,
  actions: buildActionsCard,
  mcp: buildMcpCard,
  away: buildAwayCard,
  proxy: buildProxyCard,
});

export const CHANGE_CARD_TYPES = Object.freeze(Object.keys(CHANGE_CARD_BUILDERS));
