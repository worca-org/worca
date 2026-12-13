// ui/public/setup-assistant/screen-apply.mjs — the setup guide's last two screens (boards 13, 14, 20, 46–49, 53).
// Applying: one row per step of the apply job (resultRow, ui.mjs), a spinner on the first that has not finished.
// Ready: the run harness with its model count and sources, a row per role with its test answer (Try again and Pick
// another when it did not answer), Pictures, the summary of the other answers, and the missing-provider line. The
// apply job, its frames and polls, finishSetup and both screens' foots are the shell's (guide.mjs). Pure DOM over the
// guide's context (guide.mjs GuideCtx).
import { markTile } from '../models/brand-marks.mjs';
import { LEVEL_INFO } from '../ui-level.mjs';
import { connectionOf, PROVIDER_LABELS } from '../../../src/shared/connections.mjs';
import { ROLE_LABELS, MODEL_ROLES, isCliDecides, decidesLabel } from '../../../src/shared/model-roles.mjs';
import { IMAGE_SERVICES } from '../../../src/shared/image-services.mjs';
import { diffRows, harnessModelCount, harnessName, runHarness, pendingCopilotModels } from './answers.mjs';
import { EXEC_ENV_CHOICES } from './step-preferences.mjs';
import { el as make, button as makeButton, badge, resultRow } from './ui.mjs';

const NO_PROVIDER_LINE = 'Sign in to a model provider to start running.';
const NO_PICTURES_LINE = 'Designs get no drawn pictures';

// ── Applying ──

/** Paint Applying's body: the job's rows; while it runs, the first one not finished is the running one. */
export function paintApplying(ctx) {
  const { doc, S } = ctx;
  const rows = [...S.results.values()];
  if (!rows.length) return null;
  const running = S.done ? -1 : rows.findIndex((r) => r.state === 'pending');
  const list = make(doc, 'ul', 'sg-rows sg-apply');
  list.append(...rows.map((r, i) => resultRow(doc, r, i === running ? 'running' : r.state)));
  return list;
}

// ── Ready ──

/** The context harnessModelCount and diffRows read. */
const countCtx = (S) => ({ saved: S.saved, detect: S.detect, catalog: S.saved.catalog, copilotModels: S.copilotModels, openaiModels: S.openaiModels });
/** The catalog rows a role can name: the saved catalog, then the Copilot and OpenAI-compatible models Apply imported. */
function knownModels(S) {
  const rows = [...(Array.isArray(S.saved?.catalog) ? S.saved.catalog : []), ...pendingCopilotModels(S.copilotModels)];
  for (const m of S.openaiModels || []) {
    if (m?.catalogId && !rows.some((x) => x?.id === m.catalogId)) rows.push({ id: m.catalogId, label: m.name || m.id, upstream: { provider: 'openai', model: m.id } });
  }
  return rows;
}
/** Where a catalog row's model comes from, in the same words as the cards on the Roles step. */
function sourceOf(entry) {
  if (!entry) return '';
  const c = connectionOf(entry);
  if (c.kind === 'provider') return PROVIDER_LABELS[c.provider] || c.provider;
  if (c.kind === 'env') return 'Custom endpoint';
  return 'Built in';
}
/** "Spending: …": the per-run and total limits, or no limit. */
function spendingWords(w) {
  const parts = [];
  if (w.pipelineCostLimitUsd != null) parts.push(`$${w.pipelineCostLimitUsd} per run`);
  if (w.totalCostLimitUsd != null) parts.push(`$${w.totalCostLimitUsd} total`);
  return parts.length ? parts.join(', ') : 'no limit';
}

/** Paint Ready's body: the harness card with its role rows and Pictures, the summary, the missing-provider line. */
export function paintReady(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const out = doc.createDocumentFragment();
  if ((S.ready?.missing || []).includes('provider')) out.append(el('p', 'sg-ready-missing', NO_PROVIDER_LINE));

  const run = runHarness(S.answers); const name = harnessName(run);
  const card = el('div', 'sg-ready-card');

  // The run harness: its name, how many models it has and where they come from.
  const n = harnessModelCount(run, S.answers, countCtx(S));
  const sources = (diffRows(S.saved, S.answers, countCtx(S)).find((r) => r.step === 'models')?.line || '').split(' · ')[0];
  const head = el('div', 'sg-ready-harness'); head.dataset.harness = run;
  const text = el('div', 'sg-ready-harness-text');
  text.append(el('span', 'sg-ready-name', name), el('span', 'sg-ready-count', `${n === 1 ? '1 model' : `${n} models`}${sources ? ` · ${sources}` : ''}`));
  head.append(markTile(doc, { kind: 'harness', key: run }), text);
  card.append(head);

  // A row per role of the run harness: the model, where it comes from, and its test call's answer.
  const known = knownModels(S);
  const list = el('ul', 'sg-ready-roles');
  const roles = S.answers.models.modelRoles?.[run] || {};
  for (const r of MODEL_ROLES) {
    const v = roles[r];
    const entry = v?.model ? known.find((m) => m?.id === v.model) : null;
    const li = el('li', 'sg-ready-role'); li.dataset.role = r;
    const model = el('div', 'sg-ready-role-model');
    model.append(el('span', 'sg-ready-role-label', isCliDecides(v) ? decidesLabel(name) : v?.model ? (entry?.label || v.model) : 'No model'));
    const src = sourceOf(entry);
    if (src) model.append(el('span', 'sg-ready-role-source', src));
    li.append(el('span', 'sg-ready-role-name', ROLE_LABELS[r]), model);
    const id = `role-test.${run}.${r}`;
    const test = S.results.get(id);
    if (test?.state === 'ok' || test?.state === 'failed') {
      const state = el('div', 'sg-ready-role-state');
      if (test.state === 'ok') state.append(badge(doc, 'green', 'Answered'));
      else {
        const again = btn('Try again', 'btn btn-sm sg-try-again', () => ctx.flows.retryRoleTest(id));
        // Roles opens on this harness with this role's menu open (step-roles.mjs reads S.openRole).
        const other = btn('Pick another', 'btn btn-sm btn-quiet sg-pick-another', () => { ctx.set({ openRole: `${run}.${r}` }, { repaint: false }); void ctx.flows.back('roles'); });
        again.dataset.value = r; other.dataset.value = r;
        state.append(badge(doc, 'red', 'Did not answer'), again, other);
        if (test.line) li.title = test.line;
      }
      li.append(state);
    }
    list.append(li);
  }

  // Pictures: the saved image service, or Off with the way to set it up.
  const im = S.saved?.providers?.images || {};
  const pic = el('li', 'sg-ready-role sg-ready-pictures'); pic.dataset.role = 'pictures';
  const picModel = el('div', 'sg-ready-role-model');
  if (im.configured) {
    picModel.append(el('span', 'sg-ready-role-label', im.model || IMAGE_SERVICES[im.service]?.model || 'On'));
    const service = IMAGE_SERVICES[im.service]?.label;
    if (service) picModel.append(el('span', 'sg-ready-role-source', service));
    pic.append(el('span', 'sg-ready-role-name', 'Pictures'), picModel, badge(doc, 'green', 'On'));
  } else {
    picModel.append(el('span', 'sg-ready-role-label', 'Off'), el('span', 'sg-ready-role-source', NO_PICTURES_LINE));
    pic.append(el('span', 'sg-ready-role-name', 'Pictures'), picModel, btn('Set up', 'btn btn-sm sg-pictures-setup', () => { void ctx.flows.back('roles'); }));
  }
  list.append(pic);
  card.append(list);

  // The other answers in one line each.
  const w = S.answers.work;
  const level = w.uiLevel || doc.documentElement.dataset.level || 'simple';
  const place = EXEC_ENV_CHOICES.find((c) => c.name === (w.execEnv || 'local'))?.label || w.execEnv;
  const summary = el('ul', 'sg-ready-summary');
  for (const t of [`Internet: ${S.answers.network.mode === 'proxy' ? 'proxy' : 'direct'}`, `Interface: ${LEVEL_INFO[level]?.label || level}`,
    `Agents run: ${place}`, `Spending: ${spendingWords(w)}`]) summary.append(el('li', 'sg-ready-item', t));
  card.append(summary);
  out.append(card);
  return out;
}
