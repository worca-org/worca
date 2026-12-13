// ui/public/setup-assistant/step-roles.mjs — the setup guide's fifth step, Roles (boards 09, 10, 40, 41).
// Per harness tab, three role cards (Deep thinking, Everyday tasks, Quick jobs): the model, picked in the shared model
// menu (models/model-picker.mjs), and its effort. Under them the Chat row (the model new chats start with, on Chat's
// harness tab only) and Pictures (the image service, saved at once through the shell's savePictures, never by Apply).
// The answers change through ctx.edit, which also keeps the Copilot imports in step (syncImports). Pure DOM over the
// guide's context (guide.mjs GuideCtx).
import { openModelPicker, pickLabel } from '../models/model-picker.mjs';
import { modelMark } from '../models/brand-marks.mjs';
import { roleEmptyLabel, ENGINE_EFFORTS } from '../engine-settings-view.mjs';
import { icon } from '../icons.mjs';
import { effortsOn, connectionOf, PROVIDER_LABELS } from '../../../src/shared/connections.mjs';
import { ROLE_LABELS, ROLE_SUBS, MODEL_ROLES, ROLE_HARNESSES, CLI_DECIDES, isCliDecides, decidesLabel } from '../../../src/shared/model-roles.mjs';
import { IMAGE_SERVICES, pictureSeconds, originOf } from '../../../src/shared/image-services.mjs';
import { askEngineOf, harnessName, runHarness, pendingCopilotModels, picturesBody, safeHttpUrl, TYPE_MODEL_ID } from './answers.mjs';
import { el as make, button as makeButton, badge } from './ui.mjs';

const NEEDS_MODEL = "Pick a model first: a role's effort goes with its model.";
const SAME_AS_EVERYDAY = 'Same as Everyday tasks';
const PICTURES_LINE = 'Draws pictures for your designs';
const BROKER_KEY_LINE = 'Keys are kept by the credential broker. Add this one on its key page.';
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** The effort ids in the design's words: "X-high" for xhigh, any other id with its first letter in upper case. */
const EFFORT_WORDS = Object.freeze(Object.fromEntries([...new Set(Object.values(ENGINE_EFFORTS).flat())]
  .map((e) => [e, e === 'xhigh' ? 'X-high' : cap(e)])));
const effortWord = (e) => EFFORT_WORDS[e] || cap(String(e));
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The service seg's word: the preset's label cut before a bracket ("Other (OpenAI-compatible)" → "Other"). */
const serviceWord = (s) => s.label.replace(/\s*\(.*$/, '');

/** Paint Roles' body: the harness tabs, the team line, the role cards, then Chat and Pictures. */
export function paintRoles(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const a = S.answers.access;
  // Copilot connected: its models still to import are in the menus. Roles asks for the list when Models never did.
  if (a.copilot && a.copilotConnected && !S.copilotModels.length && !S.copilotModelsAsked) {
    void Promise.resolve(ctx.flows.copilot.loadModels()).then(() => {
      if (S.step === 'roles' && S.copilotModels.length && live(doc)) ctx.repaint();
    });
  }
  const tabs = roleTabs(S);
  const tab = tabs.includes(S.tab) ? S.tab : tabs[0];
  const view = { ctx, doc, S, el, btn, tab, catalog: pickerCatalog(S) };
  // Ready's "Pick another" (S.openRole, { harness, role } or "<harness>.<role>"): this tab, that role's menu open.
  if (S.openRole) queueMicrotask(() => openRequested(view));

  const out = doc.createDocumentFragment();
  if (tabs.length > 1) {
    const seg = el('div', 'seg sg-tabs sg-role-tabs'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Harness');
    for (const h of tabs) {
      const b = btn(harnessName(h), null, () => { if (h !== tab) ctx.set({ tab: h }); });
      b.dataset.value = h; b.setAttribute('aria-pressed', String(h === tab));
      seg.append(b);
    }
    out.append(seg);
  }
  if ((S.answers.found?.team || []).some((k) => k.startsWith('models.'))) {
    const line = el('p', 'hint sg-team-line');
    line.append(badge(doc, 'team', 'Team'), doc.createTextNode(' Your team recommends these roles.'));
    out.append(line);
  }
  const cards = el('div', 'sg-role-cards');
  for (const r of MODEL_ROLES) cards.append(roleCard(view, tab, r));
  out.append(cards);
  const extras = el('div', 'sg-role-extras');
  if (tab === askEngineOf(S.saved?.settings)) extras.append(chatRow(view, tab));
  extras.append(picturesRow(view));
  out.append(extras);
  return out;
}

/** Whether the guide is still on screen (a request answered after a close paints nothing). */
const live = (doc) => !!doc.getElementById('setup-modal');

/** The harness tabs: the run harness first, then each picked one and each with a role saved in settings.json (so a
 *  saved one never hides), in ROLE_HARNESSES order. Saved roles are read from what is saved, never the answers. */
function roleTabs(S) {
  const run = runHarness(S.answers);
  const saved = isRecord(S.saved?.settings?.modelRoles) ? S.saved.settings.modelRoles : {};
  const hasSaved = (h) => Object.values(isRecord(saved[h]) ? saved[h] : {}).some((v) => v && (v.model || isCliDecides(v)));
  const shown = new Set([...(S.answers.harness?.picked || []), ...ROLE_HARNESSES.filter(hasSaved)]);
  return [run, ...ROLE_HARNESSES.filter((h) => h !== run && shown.has(h))];
}

/** The menus' catalog: /api/config's models, the Copilot models still to import and the OpenAI-compatible picks. */
function pickerCatalog(S) {
  const a = S.answers.access;
  const rows = [...(Array.isArray(S.saved?.catalog) ? S.saved.catalog : [])];
  const has = (id) => rows.some((m) => m?.id === id);
  if (a.copilot) for (const p of pendingCopilotModels(S.copilotModels)) if (!has(p.id)) rows.push(p);
  if (a.openai) {
    for (const id of a.openaiImportModels || []) {
      const row = (S.openaiModels || []).find((m) => m?.id === id);
      const catalogId = row?.catalogId || id;
      if (!has(catalogId)) rows.push({ id: catalogId, label: row?.name || id, upstream: { provider: 'openai', api: null, model: id } });
    }
  }
  return rows;
}

/** The efforts a pick of `modelId` offers on `h`: the model's own (effortsOn), else the harness's. */
function effortsFor(modelId, h, catalog) {
  const entry = modelId ? catalog.find((m) => m?.id === modelId) : null;
  const own = entry ? effortsOn(entry, h) : [];
  return own.length ? own : [...(ENGINE_EFFORTS[h] || [])];
}
/** A model pick, keeping the effort it had when the new model offers it. */
function withModel(model, cur, h, catalog) {
  return { model, ...(cur?.effort && effortsFor(model, h, catalog).includes(cur.effort) ? { effort: cur.effort } : {}) };
}

/** Where a picked model comes from, as the trigger's second line. */
function sourceOf(entry, defaulted) {
  const c = connectionOf(entry);
  if (c.kind === 'provider') return PROVIDER_LABELS[c.provider] || c.provider;
  if (c.kind === 'env') return 'Custom endpoint';
  return defaulted ? 'Built in · Worca’s default' : 'Built in';
}
/** A catalog row as the mark helper reads it (/api/config rows carry `upstreamModel`, not `upstream`). */
const markOf = (m) => ({ ...m, upstream: m.upstream || (m.upstreamModel ? { model: m.upstreamModel } : undefined) });

/** The Effort label, Model default and the seg, for a value on harness `h`; null when the harness takes no effort. */
function effortBlock(view, { key, h, value, onEffort }) {
  const { el, btn, catalog } = view;
  const model = value && !isCliDecides(value) ? value.model || '' : '';
  const list = effortsFor(model, h, catalog);
  if (!list.length) return null;
  const box = el('div', 'sg-effort');
  const top = el('div', 'sg-effort-top');
  const dflt = btn('Model default', 'link-btn sg-effort-default', () => onEffort(''));
  dflt.dataset.value = key;
  top.append(el('span', 'sg-effort-label', 'Effort'), dflt);
  const seg = el('div', 'seg sg-effort-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Effort');
  for (const e of list) {
    const b = btn(effortWord(e), 'sg-effort-btn', () => onEffort(e));
    b.dataset.value = `${key}:${e}`; b.setAttribute('aria-pressed', String(!!model && value.effort === e));
    seg.append(b);
  }
  if (!model) for (const b of [dflt, ...seg.children]) { b.disabled = true; b.title = NEEDS_MODEL; }
  box.append(top, seg);
  return box;
}

// ── a role card ──

function roleCard(view, h, r) {
  const { ctx, doc, S, el, btn, catalog } = view;
  const own = S.answers.models.modelRoles?.[h]?.[r];
  const st = S.saved?.settings || {};
  const empty = roleEmptyLabel(h, r, { roleDefaults: isRecord(st.roleDefaults) ? st.roleDefaults : null, claudeAuth: st.claudeAuth || 'unknown', catalog, own });
  const c = el('div', 'sg-role-card'); c.dataset.harness = h; c.dataset.role = r;

  const head = el('div', 'sg-role-head');
  const text = el('div', 'sg-role-text');
  text.append(el('span', 'sg-role-name', ROLE_LABELS[r]), el('span', 'sg-role-sub', ROLE_SUBS[r]));
  head.append(text);
  if ((S.answers.found?.team || []).includes(`models.modelRoles.${h}.${r}`)) head.append(badge(doc, 'team', 'Team'));
  c.append(head);

  // The trigger: the model, then where it comes from (or what an empty role means).
  let label; let source; let mark = null;
  if (isCliDecides(own)) { label = decidesLabel(empty.tool); source = 'The harness picks the model'; }
  else if (own?.model) {
    const pl = pickLabel(own, catalog);
    label = pl.text; source = pl.missing ? '' : sourceOf(pl.model, own.model === empty.dflt);
    if (pl.model) mark = modelMark(doc, markOf(pl.model), 'sm');
  } else { label = 'No model'; source = empty.label; }
  const trigger = btn(null, 'sg-role-pick', () => {
    openModelPicker({ doc, win: ctx.win, anchor: trigger, catalog, engine: h, value: own ?? null, clearLabel: 'No model set',
      decideLabel: empty.decide ? decidesLabel(empty.tool) : '', modelOnly: true, onPick: (next) => pickRole(view, h, r, next) });
  });
  trigger.dataset.value = `${h}.${r}`;
  trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
  const words = el('span', 'sg-role-words');
  words.append(el('span', 'sg-role-model', label));
  if (source) words.append(el('span', 'sg-role-source', source));
  if (mark) trigger.append(mark);
  trigger.append(words, icon(doc, 'chevron-down', 14, 'ic sg-role-chev'));
  c.append(trigger);

  const eff = effortBlock(view, { key: `${h}.${r}`, h, value: own, onEffort: (e) => ctx.edit((x) => {
    const cur = x.models.modelRoles?.[h]?.[r];
    if (!cur?.model) return;
    x.models.modelRoles[h][r] = e ? { model: cur.model, effort: e } : { model: cur.model };
  }) });
  if (eff) c.append(eff);

  // A team role no source here serves; "Your pick is kept." only when there is a pick to keep (ux-2-1).
  for (const u of (S.answers.found?.unmapped || []).filter((x) => (x?.harness || 'claude') === h && x?.role === r)) {
    const p = el('p', 'hint sg-role-team');
    p.append(el('strong', 'sg-role-team-name', `Your team named ${u.upstream}.`), doc.createTextNode(` None of your sources offer it.${own?.model ? ' Your pick is kept.' : ''}`));
    c.append(p);
  }
  return c;
}
/** A menu pick for a role: a model (keeping an effort it offers), null (no model) or Let … decide. */
function pickRole(view, h, r, next) {
  const { ctx, catalog } = view;
  ctx.edit((x) => {
    const roles = (x.models.modelRoles[h] ||= {});
    if (!next) delete roles[r];
    else if (isCliDecides(next)) roles[r] = { ...CLI_DECIDES };
    else roles[r] = withModel(next.model, roles[r], h, catalog);
  });
}
/** Ready's "Pick another": open the asked role's menu on its harness tab. */
function openRequested(view) {
  const { ctx, doc, S } = view;
  const want = S.openRole;
  if (!want || S.step !== 'roles' || !live(doc)) return;
  const [harness, role] = typeof want === 'string' ? want.split('.') : [want.harness, want.role];
  ctx.set({ openRole: null, ...(roleTabs(S).includes(harness) ? { tab: harness } : {}) });
  const trigger = [...doc.querySelectorAll('#setup-modal button.sg-role-pick')].find((b) => b.dataset.value === `${harness}.${role}`);
  trigger?.click();
}

// ── Chat ──

function chatRow(view, h) {
  const { ctx, doc, S, el, btn, catalog } = view;
  const m = S.answers.models; const v = m.askModel;
  const labelOf = (value) => pickLabel(value, catalog).text;
  // The empty choice names what Chat uses now: the Everyday pick on screen.
  const everyday = m.modelRoles?.[h]?.everyday?.model ? m.modelRoles[h].everyday : null;
  const line = v?.model ? `${labelOf(v)}${v.effort ? ` · ${effortWord(v.effort)}` : ''} answers in Chat`
    : everyday ? `${SAME_AS_EVERYDAY} · ${labelOf(everyday)}` : SAME_AS_EVERYDAY;
  const row = el('div', 'sg-chat-row sg-extra');
  const head = el('div', 'sg-extra-head');
  const text = el('div', 'sg-extra-text');
  text.append(el('span', 'sg-extra-name', 'Chat'), el('span', 'sg-chat-line', line));
  const change = btn('Change', 'btn btn-sm sg-chat-change', () => {
    openModelPicker({ doc, win: ctx.win, anchor: change, catalog, engine: h, value: v ?? null, clearLabel: SAME_AS_EVERYDAY, modelOnly: true,
      onPick: (next) => ctx.edit((x) => { x.models.askModel = next?.model ? withModel(next.model, x.models.askModel, h, catalog) : null; }) });
  });
  change.dataset.saField = `models.askModels.${h}`;   // an apply 400 marks it (the shell's markField)
  change.setAttribute('aria-haspopup', 'menu'); change.setAttribute('aria-expanded', 'false');
  head.append(text, change);
  row.append(head);
  // "Same as Everyday tasks" stores nothing, so an effort goes with a model of Chat's own only.
  if (v?.model) {
    const eff = effortBlock(view, { key: 'chat', h, value: v, onEffort: (e) => ctx.edit((x) => {
      const cur = x.models.askModel;
      if (cur?.model) x.models.askModel = e ? { model: cur.model, effort: e } : { model: cur.model };
    }) });
    if (eff) row.append(eff);
  }
  row.append(el('p', 'hint sg-chat-note', `New chats on ${harnessName(h)} start with this model.`));
  return row;
}

// ── Pictures ──

/** The form's values for service `id`: the saved ones for the saved service, else the preset's. The saved key stays
 *  for the saved service, or for a preset at the saved address's origin (bridge-view.mjs applyImagesPreset). */
function picturesForm(im, id) {
  const storedService = Object.hasOwn(IMAGE_SERVICES, im.service || '') ? im.service : 'openai';
  const p = IMAGE_SERVICES[id];
  const same = id === storedService;
  const v = same ? { baseUrl: String(im.baseUrl || p.baseUrl || ''), model: String(im.model || p.model || ''), price: String(im.price ?? p.price ?? '') }
    : { baseUrl: p.baseUrl, model: p.model, price: p.price == null ? '' : String(p.price) };
  const origin = originOf(p.baseUrl);
  const keep = same || (!!origin && origin === originOf(im.baseUrl));
  const typed = !p.models.length || (v.model !== '' && !p.models.includes(v.model));
  return { service: id, baseUrl: v.baseUrl, model: typed ? TYPE_MODEL_ID : v.model, typedModel: typed ? v.model : '', price: v.price,
    apiKey: keep ? String(im.keyRef || im.keyMasked || '') : '' };
}
/** The PATCH /api/providers/images (and POST /api/images/test) body for the form on screen. */
function picturesFormBody(f, im, broker) {
  const model = f.model === TYPE_MODEL_ID ? (f.typedModel.trim() || TYPE_MODEL_ID) : f.model;
  return picturesBody({ service: f.service, baseUrl: f.baseUrl, model, price: f.price, ...(broker ? {} : { apiKey: f.apiKey }) }, im);
}

function picturesRow(view) {
  const { ctx, doc, S, el, btn } = view;
  const pv = S.saved?.providers || {};
  const im = isRecord(pv.images) ? pv.images : {};
  const broker = !!pv.broker?.enabled || im.settable === false;
  const row = el('div', 'sg-pictures sg-extra');
  const head = el('div', 'sg-extra-head');
  const text = el('div', 'sg-extra-text');
  const title = el('span', 'sg-extra-title');
  title.append(el('span', 'sg-extra-name', 'Pictures'));
  if (!im.configured) title.append(badge(doc, 'grey', 'Off'));
  const service = IMAGE_SERVICES[im.service] || IMAGE_SERVICES.openai;
  text.append(title, el('span', 'sg-pic-line', im.configured ? `${im.model || service.model || ''} · ${service.label}` : PICTURES_LINE));
  head.append(text);
  if (!S.picOpen) {
    head.append(btn(im.configured ? 'Change' : 'Set up', 'btn btn-sm sg-pic-open',
      () => ctx.set({ picOpen: true, picForm: picturesForm(im, Object.hasOwn(IMAGE_SERVICES, im.service || '') ? im.service : 'openai'), picLine: null, picBusy: '' })));
  }
  row.append(head);
  if (S.picOpen && S.picForm) row.append(picturesFormView(view, im, broker));
  return row;
}

function picturesFormView(view, im, broker) {
  const { ctx, doc, S, el, btn } = view;
  const f = S.picForm;
  const p = IMAGE_SERVICES[f.service];
  const form = el('div', 'sg-pic-form');

  const seg = el('div', 'seg sg-pic-service'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Service');
  for (const s of Object.values(IMAGE_SERVICES)) {
    const b = btn(serviceWord(s), null, () => { if (s.id !== f.service) ctx.set({ picForm: picturesForm(im, s.id), picLine: null }); });
    b.dataset.value = s.id; b.setAttribute('aria-pressed', String(s.id === f.service));
    seg.append(b);
  }
  form.append(seg);

  const field = (label, control, cls) => {
    const box = el('div', `field sg-field ${cls}`);
    control.id = `${cls}-input`;
    const l = el('label', null, label); l.htmlFor = control.id;
    box.append(l, control);
    return box;
  };
  const input = (cls, key, attrs = {}) => {
    const n = el('input', `input ${cls}`); n.type = attrs.type || 'text'; n.value = f[key];
    for (const [k, v] of Object.entries(attrs)) if (k !== 'type') n.setAttribute(k, v);
    n.addEventListener('input', () => { f[key] = n.value; });
    return n;
  };
  const fields = el('div', 'sg-pic-fields');
  const modelBox = el('div', 'field sg-field sg-pic-model-field');
  if (p.models.length) {
    const sel = el('select', 'select sg-pic-model'); sel.id = 'sg-pic-model-input';
    const option = (v, t) => { const o = el('option', null, t); o.value = v; sel.append(o); };
    if (!p.model) option('', 'Pick a model');
    for (const id of p.models) option(id, id);
    option(TYPE_MODEL_ID, 'Type a model id');
    sel.value = f.model;
    sel.addEventListener('change', () => ctx.set({ picForm: { ...f, model: sel.value } }));
    const l = el('label', null, 'Model'); l.htmlFor = sel.id;
    modelBox.append(l, sel);
    if (f.model === TYPE_MODEL_ID) {
      const typed = input('sg-pic-model-id', 'typedModel', { placeholder: 'Model id, as the service names it', 'aria-label': 'Model id', spellcheck: 'false' });
      modelBox.append(typed);
    }
  } else {
    const typed = input('sg-pic-model-id', 'typedModel', { placeholder: 'Model id, as the service names it', spellcheck: 'false' });
    typed.id = 'sg-pic-model-input';
    const l = el('label', null, 'Model'); l.htmlFor = typed.id;
    modelBox.append(l, typed);
  }
  fields.append(modelBox, field('Price per picture ($)', input('sg-pic-price', 'price', { inputmode: 'decimal', placeholder: '0 for a free server' }), 'sg-pic-price-field'));
  if (f.service === 'other') fields.append(field('Base URL', input('sg-pic-url', 'baseUrl', { placeholder: 'https://images.example.com/v1', spellcheck: 'false' }), 'sg-pic-url-field'));
  if (!broker) {
    const key = field('API key', input('sg-pic-key', 'apiKey', { type: 'password', autocomplete: 'off', placeholder: 'API key, or ${VAR}' }), 'sg-pic-key-field');
    if (f.apiKey && f.apiKey === String(im.keyRef || im.keyMasked || '')) key.append(el('small', 'hint', 'A key is saved. Type a new one to replace it.'));
    fields.append(key);
  }
  form.append(fields);
  if (broker) {
    const note = el('p', 'hint sg-broker', BROKER_KEY_LINE);
    const href = safeHttpUrl(S.saved?.providers?.broker?.keyPage);
    if (href) {
      const link = el('a', 'link', 'Open the key page'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      note.append(' ', link);
    }
    form.append(note);
  }

  const body = () => picturesFormBody(S.picForm, im, broker);
  const actions = el('div', 'sg-pic-actions');
  const test = btn(S.picBusy === 'test' ? 'Testing…' : 'Test picture', 'btn btn-sm sg-pic-test', async () => {
    if (S.picBusy) return;
    ctx.set({ picBusy: 'test', picLine: null });
    const r = await ctx.flows.testPictures(body());
    if (!live(doc)) return;
    const d = isRecord(r?.data) ? r.data : {};
    ctx.set({ picBusy: '', picLine: r?.ok && d.ok ? { ok: true, text: `Test picture made · ${d.w}×${d.h} in ${pictureSeconds(d.ms)} s` }
      : { ok: false, text: d.message || d.error || `HTTP ${r?.status}` } });
  });
  const save = btn(S.picBusy === 'save' ? 'Saving…' : 'Save', 'btn btn-sm btn-primary sg-pic-save', async () => {
    if (S.picBusy) return;
    ctx.set({ picBusy: 'save', picLine: null });
    const r = await ctx.flows.savePictures(body());
    if (!live(doc)) return;
    if (r?.ok) ctx.set({ picBusy: '', picOpen: false, picForm: null, picLine: null });
    else ctx.set({ picBusy: '', picLine: { ok: false, text: r?.data?.error || `HTTP ${r?.status}` } });
  });
  const cancel = btn('Cancel', 'btn btn-sm btn-quiet sg-pic-cancel', () => ctx.set({ picOpen: false, picForm: null, picLine: null }));
  test.disabled = save.disabled = !!S.picBusy;
  actions.append(test, save, cancel);
  form.append(actions);
  if (S.picLine) {
    const line = el('p', `hint sg-pic-result${S.picLine.ok ? '' : ' err'}`, S.picLine.text);
    line.setAttribute('role', 'status');
    form.append(line);
  }
  return form;
}
