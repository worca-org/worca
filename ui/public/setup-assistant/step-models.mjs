// ui/public/setup-assistant/step-models.mjs — the setup guide's fourth step, Models (boards 06–08, 17, 21, 33–39).
// Two columns: on the left the providers for the harness tab on screen (its built-in models and their sign-in, GitHub
// Copilot, OpenAI-compatible, Anthropic-compatible) and "Keys are saved"; on the right every model the harness would
// have, grouped by source. A checklist picks the Copilot and OpenAI-compatible models to import. The Copilot flows are
// copilot-flow.mjs (ctx.flows.copilot), Check again and Find models the shell's; the answers change through ctx.edit.
// Pure DOM over the guide's context (guide.mjs GuideCtx).
import { markTile, modelMark } from '../models/brand-marks.mjs';
import { renderCopilotSignIn } from '../bridge-view.mjs';
import { icon } from '../icons.mjs';
import { docsLink } from '../docs-links.mjs';
import { GHE_COM_ACCOUNT_TYPE, copilotBlockHost } from '../../../src/shared/ghe-host.mjs';
import { claudeCheckedWhere } from '../../../src/shared/claude-sign-in.mjs';
import { SETTINGS_KEYS_IN_FILE_TEXT } from '../../../src/shared/secret-vault-view.mjs';
import {
  harnessModels, featuredModels, builtInModels, harnessName, modelsTab, signInCommand, pendingCopilotModels, copilotHostMove,
  safeHttpUrl, OLLAMA_OPENAI_URL, namedImports,
} from './answers.mjs';
import { HOST_FIELD } from './copilot-flow.mjs';
import { el as make, button as makeButton, badge, commandBox } from './ui.mjs';

/** The most ids one import list holds (the server's limit, src/core/setup/apply.mjs). */
const MAX_PICKS = 200;
const COPILOT_PLANS = Object.freeze([['individual', 'Individual'], ['business', 'Business'], ['enterprise', 'Enterprise'], [GHE_COM_ACCOUNT_TYPE, 'GHE.com tenant']]);
const SOURCES = Object.freeze([['built-in', 'Built in'], ['copilot', 'GitHub Copilot'], ['openai', 'OpenAI-compatible'], ['anthropic', 'Anthropic-compatible'], ['other', 'Other']]);
const FOLD_AT = 6;
const EMPTY_PANEL = 'No models yet. Connect a provider, or sign in.';
const IN_USE = 'In use on Roles';
const CAP_LINE = '200 models at most.';
const EXPIRED_LINE = 'The device code expired. Start the sign-in again.';
const KEYS_TITLE = 'Keys are saved';

const checkOf = (detect, id) => (detect?.checks || []).find((c) => c?.id === id);
/** Every model id a role or the Chat answer names: such a model is never dropped from an import list. */
const roleNamed = (answers) => new Set([
  ...Object.values(answers.models?.modelRoles || {}).flatMap((h) => Object.values(h || {}).map((v) => v?.model)),
  answers.models?.askModel?.model,
].filter(Boolean));

/** Paint Models' body: the two columns, as one node. */
export function paintModels(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const a = S.answers.access;
  const flow = ctx.flows.copilot;
  // Copilot connected (here or on the key page): its models are fetched once per connection.
  if (a.copilot && a.copilotConnected && !S.copilotModels.length && !S.copilotModelsAsked) void flow.loadModels();
  const { tabs, tab } = modelsTab(S.answers, S.tab, ctx.tabOpts());
  const view = { ctx, doc, S, a, el, btn, tab, flow, named: roleNamed(S.answers),
    gctx: { saved: S.saved, detect: S.detect, catalog: S.saved?.catalog || [], copilotModels: S.copilotModels, openaiModels: S.openaiModels } };

  const main = el('div', 'sg-main');
  main.append(builtInCard(view));
  for (const name of ['copilot', 'openai', 'anthropic']) main.append(tab === 'claude' ? providerCard(view, name) : notYetCard(view, name));
  const keys = vaultChoiceView(doc, { vault: S.detect?.vault, value: a.vault, onPick: (v) => ctx.edit((x) => { x.access.vault = v; }) });
  if (keys) main.append(keys);
  const cols = el('div', 'sg-cols');
  cols.append(main, panel(view, tabs));
  return cols;
}

// ── the cards ──

/** A provider card's frame: mark, name, line and the head's tail (a badge or a button), then the card's own rows. */
function card(view, key, { mark, name, line, tail = [] }) {
  const { el } = view;
  const c = el('div', 'sg-provider'); c.dataset.provider = key;
  const head = el('div', 'sg-provider-head');
  const text = el('div', 'sg-provider-text');
  text.append(el('span', 'sg-provider-name', name));
  if (line) text.append(el('span', 'sg-provider-line', line));
  head.append(mark, text, ...tail);
  c.append(head);
  return c;
}

/** A provider this harness cannot use from here. */
function notYetCard(view, name) {
  const { doc, el } = view;
  const c = card(view, name, { mark: markTile(doc, { kind: 'provider', key: name }), name: PROVIDER_NAMES[name], line: `Not for ${harnessName(view.tab)} yet` });
  c.classList.add('sg-provider-off');
  c.querySelector('.sg-provider-line').classList.add('sg-not-yet');
  return c;
}
const PROVIDER_NAMES = Object.freeze({ copilot: 'GitHub Copilot', openai: 'OpenAI-compatible', anthropic: 'Anthropic-compatible' });

/**
 * "Built in to {name}": the harness's own models and their sign-in. Usable: the featured names and Included, with
 * Sign in again; else Optional with Sign in; Claude's unknown sign-in reads that it could not tell, with Check. The
 * sign-in panel says what to run in a terminal and checks again past the cache.
 */
function builtInCard(view) {
  const { ctx, doc, S, el, btn, tab } = view;
  const isClaude = tab === 'claude';
  const row = isClaude ? checkOf(S.detect, 'claude') : null;
  const all = builtInModels(view.gctx.catalog, tab, { hidden: !isClaude });
  const usable = harnessModels(tab, S.answers, view.gctx, { hidden: !isClaude }).some((m) => m.source === 'built-in');
  const signedIn = isClaude ? (!row || row.state === 'ok') : usable;
  const unknown = isClaude && !!row && (row.facts?.auth === 'unknown' || row.state === 'warn');
  const featured = featuredModels(view.gctx.catalog, tab, S.saved?.settings?.roleDefaults).map((m) => m.label || m.id);
  const more = all.length - featured.length;
  const open = !!S.claudeRelogin && (S.signInFor || 'claude') === tab;
  const openPanel = () => ctx.set({ claudeRelogin: true, signInFor: tab, claudeChecked: '' });
  let line; const tail = [];
  if (usable) {
    line = !featured.length ? 'Picks its own models' : more > 0 ? `${featured.join(', ')} and ${more} more` : joinNames(featured);
    tail.push(badge(doc, 'green', 'Included'));
  } else if (unknown) {
    line = 'Worca couldn’t tell whether it is signed in.';
    tail.push(badge(doc, 'amber', 'Check'));
  } else {
    line = 'Its own models come with a sign-in. Optional.';
    tail.push(badge(doc, 'grey', 'Optional'));
  }
  if (unknown && !open) tail.push(recheckButton(view, 'sg-claude-check', 'Check', false));
  else if (!open) tail.push(btn(signedIn ? 'Sign in again' : 'Sign in', `btn btn-sm btn-quiet ${signedIn ? 'sg-claude-relogin' : 'sg-claude-signin'}`, openPanel));
  const c = card(view, 'builtin', { mark: markTile(doc, { kind: 'harness', key: tab, label: harnessName(tab) }), name: `Built in to ${harnessName(tab)}`, line, tail });
  if (S.claudeChecked && (isClaude || open)) c.append(el('p', 'hint sg-claude-checked', S.claudeChecked));
  if (!open) return c;
  const steps = el('div', 'sg-signin');
  if (isClaude) {
    steps.append(el('p', 'sg-signin-line', signedIn ? 'In a terminal, run claude, then /logout and /login. Then check again here.'
      : 'Run claude, then /login, in a terminal. Then check again here.'));
    // Signed out: say which config folder the CLI read; a server with another HOME reads another sign-in.
    const dir = row?.facts?.configDirectory;
    if (!signedIn && dir) steps.append(el('p', 'hint sg-claude-where', claudeCheckedWhere(dir)));
    steps.append(commandBox(doc, 'claude'));
  } else {
    steps.append(el('p', 'sg-signin-line', 'Sign in once in a terminal. Then check again here.'));
    const command = signInCommand(tab);
    if (command) steps.append(commandBox(doc, command));
  }
  const actions = el('div', 'sg-signin-actions');
  actions.append(recheckButton(view, 'sg-recheck', 'Check again', isClaude),
    btn('Cancel', 'btn btn-sm btn-quiet sg-claude-cancel', () => ctx.set({ claudeRelogin: false })));
  steps.append(actions);
  c.append(steps);
  return c;
}
/** "A, B and C". */
const joinNames = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
/** Check again (or Check): "Checking…" and disabled while the shell's detect is out; the pressed button keeps the focus. */
function recheckButton(view, cls, label, relogin) {
  const { S, btn, ctx } = view;
  const b = btn(S.claudeChecking ? 'Checking…' : label, `btn btn-sm ${cls}`, (e) => { void ctx.flows.recheck({ relogin, button: e.currentTarget }); });
  b.disabled = !!S.claudeChecking;
  return b;
}

/** The credential broker's note: what it keeps, and its key page when that is an http(s) address. */
function brokerNote(view, text, linkText) {
  const { el, S } = view;
  const p = el('p', 'hint sg-broker', text);
  const href = safeHttpUrl(S.saved.providers?.broker?.keyPage);
  if (href) {
    const link = el('a', 'link', linkText); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    p.append(' ', link);
  }
  return p;
}

/** A labelled field whose input carries its apply field (markField). */
function field(view, label, control, saField, cls) {
  const { el } = view;
  const f = el('div', `field sg-field ${cls}`);
  control.dataset.saField = saField;
  control.id = `sg-${saField.replace(/[^a-z0-9]+/gi, '-')}`;
  const l = el('label', null, label); l.htmlFor = control.id;
  f.append(l, control);
  return f;
}
function textInput(view, type, value, onValue, attrs = {}) {
  const i = view.el('input', 'input'); i.type = type; i.value = value ?? '';
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  i.addEventListener('input', () => onValue(i.value));
  return i;
}

/** Copilot, OpenAI-compatible or Anthropic-compatible on the Claude Code tab. */
function providerCard(view, name) {
  const { ctx, doc, S, a, btn } = view;
  const connect = () => ctx.edit((x) => {
    x.access[name] = true;
    // Ollama found by the check: its address is known, so connecting fills it.
    if (name === 'openai' && ollamaHere(S) && !x.access.openaiUrl) x.access.openaiUrl = OLLAMA_OPENAI_URL;
  });
  const mark = markTile(doc, { kind: 'provider', key: name, label: PROVIDER_NAMES[name] });
  if (!a[name]) {
    const c = card(view, name, { mark, name: PROVIDER_NAMES[name], line: closedLine(view, name), tail: [btn('Connect', 'btn btn-sm sg-connect', connect)] });
    c.querySelector('.sg-connect').dataset.value = name;
    return c;
  }
  return name === 'copilot' ? copilotCard(view, mark) : endpointCard(view, name, mark);
}
const ollamaHere = (S) => checkOf(S.detect, 'ollama')?.state === 'ok';
function closedLine(view, name) {
  const { S } = view;
  if (name === 'copilot') return S.copilotModels.length ? `${S.copilotModels.length} models on offer` : 'Models from your Copilot plan';
  if (name === 'openai') return S.openaiModels.length ? `${S.openaiModels.length} models on offer` : `Any server with the OpenAI API.${ollamaHere(S) ? ' Ollama found here.' : ''}`;
  return 'Any gateway with the Anthropic API';
}
/**
 * Close an open card that is not connected: it sends nothing then (a code on screen goes with it). Never while a role
 * or Chat names one of its imports ("In use on Roles"): the Apply would name a model it does not import.
 */
function closeButton(view, name) {
  const { ctx, btn, S } = view;
  const inUse = () => namedImports(S.answers, name, S.openaiModels).length > 0;
  const b = btn('Close', 'btn btn-sm btn-quiet sg-provider-close', () => {
    if (inUse()) return;
    if (name === 'copilot') { if (S.cpBusy) return; view.flow.cancel(); ctx.set({ cpSwitch: false }, { repaint: false }); }
    ctx.edit((x) => { x.access[name] = false; });
  });
  b.dataset.value = name;
  if (inUse()) { b.disabled = true; b.title = IN_USE; }
  return b;
}

/** OpenAI-compatible or Anthropic-compatible, open: the address and the key; OpenAI's Find models and its checklist. */
function endpointCard(view, name, mark) {
  const { ctx, S, a, el, btn } = view;
  const broker = !!S.saved.providers?.broker?.enabled; const pv = S.saved.providers || {};
  const line = name === 'openai' && S.openaiModels.length ? `${S.openaiModels.length} models on offer` : closedLine(view, name);
  const c = card(view, name, { mark, name: PROVIDER_NAMES[name], line, tail: [closeButton(view, name)] });
  const body = el('div', 'sg-provider-body');
  const typed = (key) => (v) => ctx.edit((x) => { x.access[key] = v; }, { repaint: false });
  const row = el('div', 'sg-provider-row');
  // Typing repaints only the foot (the field keeps its caret): Find models follows the address in place.
  const typedUrl = (v) => {
    typed(`${name}Url`)(v);
    const find = c.querySelector('.sg-find');
    if (find) find.disabled = !!S.openaiFinding || !String(v || '').trim();
  };
  row.append(field(view, 'Address', textInput(view, 'url', a[`${name}Url`], typedUrl,
    { placeholder: name === 'openai' ? 'http://localhost:11434/v1' : 'https://llm.example.com', spellcheck: 'false' }), `access.${name}.baseUrl`, 'sg-url'));
  if (!broker) {
    const key = textInput(view, 'password', a[`${name}Key`], typed(`${name}Key`), { autocomplete: 'off', placeholder: pv[name]?.keyMasked || 'API key, or ${VAR}' });
    key.classList.add('sg-key');
    const f = field(view, 'API key', key, `access.${name}.apiKey`, 'sg-key-field');
    if (pv[name]?.keyMasked) f.append(el('small', 'hint', 'A key is saved. Type a new one to replace it.'));
    row.append(f);
  }
  body.append(row);
  if (broker) body.append(brokerNote(view, 'Keys are kept by the credential broker. Add this one on its key page.', 'Open the key page'));
  if (name === 'openai') {
    const find = btn(S.openaiFinding ? 'Finding…' : 'Find models', 'btn btn-sm sg-find', () => { void ctx.flows.findOpenaiModels(); });
    find.disabled = !!S.openaiFinding || !String(a.openaiUrl || '').trim();
    const bar = el('div', 'sg-provider-actions'); bar.append(find); body.append(bar);
    if (S.openaiLine) body.append(el('p', 'hint err sg-find-line', S.openaiLine));
    if (S.openaiModels.length) body.append(checklist(view, 'openai'));
  }
  c.append(body);
  return c;
}

// ── GitHub Copilot ──

/** The ask a move shows: where the account goes, and why it is signed out. `to` is null while the typed host is not valid yet. */
const moveTitle = (m) => `Switch to ${m.to || 'your GHE.com tenant'}?`;
const moveLine = (a, m) => `This signs you out of GitHub Copilot${a.copilotLogin ? ` (@${a.copilotLogin})` : ''}, because the sign-in belongs to ${m.from || 'your GHE.com tenant'}.`;

/** One row of the Copilot card: a badge, a title and a line, then its buttons. */
function cpRow(view, mark, title, line, cls = '') {
  const { el } = view;
  const li = el('li', `sg-row${cls ? ` ${cls}` : ''}`);
  const main = el('div', 'sg-row-main');
  main.append(el('div', 'sg-row-name', title));
  if (line) main.append(el('div', 'sg-row-line', line));
  li.append(...(mark ? [mark] : []), main);
  return li;
}

function copilotCard(view, mark) {
  const { ctx, doc, S, a, el, btn, flow } = view;
  const broker = !!S.saved.providers?.broker?.enabled; const pv = S.saved.providers || {};
  const tail = a.copilotConnected ? [badge(doc, 'green', 'Connected')] : [closeButton(view, 'copilot')];
  const c = card(view, 'copilot', { mark, name: 'GitHub Copilot', line: S.copilotModels.length ? `${S.copilotModels.length} models on offer` : 'Models from your Copilot plan', tail });
  c.classList.add('sg-copilot');
  const body = el('div', 'sg-provider-body');
  if (broker) {
    body.append(brokerNote(view, 'The Copilot sign-in is kept by the credential broker.', 'Open key page'));
    const li = a.copilotConnected
      ? cpRow(view, badge(doc, 'green', 'OK'), 'GitHub Copilot is signed in on the key page.')
      : cpRow(view, badge(doc, 'amber', 'Check'), 'Sign in on the key page, then come back here.', S.cpChecked);
    if (!a.copilotConnected) {
      const again = btn('Check again', 'btn btn-sm sg-cp-recheck', () => { void flow.recheck(); });
      again.disabled = !!S.cpChecking; li.append(again);
    }
    const list = el('ul', 'sg-rows sg-cp'); list.append(li); body.append(list);
    if (a.copilotConnected && S.copilotModels.length) body.append(checklist(view, 'copilot'));
    c.append(body);
    return c;
  }
  const moved = copilotHostMove(S.saved, S.answers);
  const on = copilotBlockHost(pv.copilot);   // where a sign-in lives: the saved host
  // The plan: always while signed out; once connected after Change plan, or while a move asks.
  if (!a.copilotConnected || S.cpPlanOpen || moved) {
    // A pick changes what a pending sign-in is bound to, so a code on screen (or a save in flight) is dropped first.
    const seg = el('div', 'seg sg-cp-plans'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Plan');
    for (const [v, t] of COPILOT_PLANS) {
      const b = btn(t, null, () => {
        if (v === a.copilotAccount) return;
        flow.cancel(); ctx.set({ cpSwitch: false }, { repaint: false });
        ctx.edit((x) => { x.access.copilotAccount = v; });
      });
      b.dataset.value = v; b.setAttribute('aria-pressed', String(v === a.copilotAccount));
      seg.append(b);
    }
    body.append(seg);
    if (a.copilotAccount === GHE_COM_ACCOUNT_TYPE) {
      // Typing repaints only when it dropped a code or flipped the "moved" state: a repaint on every key would swap the
      // Sign in and Switch buttons between a press and its click. Otherwise the ask's title follows in place.
      const host = textInput(view, 'text', a.copilotHost, (v) => {
        const wasMoved = !!copilotHostMove(S.saved, S.answers);
        ctx.edit((x) => { x.access.copilotHost = v; }, { repaint: false });
        if (flow.cancel() || !!copilotHostMove(S.saved, S.answers) !== wasMoved) ctx.repaint();
        else {
          const m = copilotHostMove(S.saved, S.answers); const t = c.querySelector('.sg-cp-move-title');
          if (m && t) t.textContent = moveTitle(m);
        }
      }, { placeholder: 'acme.ghe.com', autocomplete: 'off', spellcheck: 'false' });
      host.classList.add('sg-cp-host');
      const f = field(view, 'GHE.com host', host, HOST_FIELD, 'sg-cp-host-field');
      f.append(el('small', 'hint', 'Your tenant. Sign-in, models and quota then use it.'));
      body.append(f);
    }
  }
  if (!on) body.append(el('p', 'hint sg-cp-nohost', 'No valid GHE.com host is saved.'));
  const savedLine = S.cpSavedHost && on === S.cpSavedHost ? `GitHub Copilot is saved on ${S.cpSavedHost}.` : '';
  if (savedLine) body.append(el('p', 'hint sg-cp-saved', `${savedLine} It stays saved if you close setup.`));
  if (a.copilotConnected) {
    // A plan or host that moves the sign-in to another GitHub host asks first (the server signs the account out in the
    // same write); otherwise Use another account: sign out, then the device sign-in starts here.
    const li = cpRow(view, badge(doc, 'green', 'OK'), `Connected as @${a.copilotLogin || 'github'}${on ? ` · ${on}` : ''}`);
    if (!S.cpPlanOpen && !moved) li.append(btn('Change plan', 'btn btn-sm btn-quiet sg-cp-plan', () => ctx.set({ cpPlanOpen: true })));
    if (!S.cpSwitch && !moved) li.append(btn('Use another account', 'btn btn-sm btn-quiet sg-cp-switch', () => ctx.set({ cpSwitch: true })));
    const list = el('ul', 'sg-rows sg-cp'); list.append(li);
    if (moved) {
      const ask = cpRow(view, badge(doc, 'amber', 'Check'), moveTitle(moved), moveLine(a, moved), 'sg-cp-move');
      ask.querySelector('.sg-row-name').classList.add('sg-cp-move-title');
      const go = btn('Switch and sign in', 'btn btn-sm sg-cp-move-go', () => { void flow.move(); });
      go.disabled = !!S.cpBusy;
      // The save is already out once busy: Cancel could not send nothing, so it waits for the answer.
      const cancel = btn('Cancel', 'btn btn-sm btn-quiet sg-cp-move-cancel', () => { flow.cancelMove(); });
      cancel.disabled = !!S.cpBusy;
      ask.append(go, cancel);
      list.append(ask);
    } else if (S.cpSwitch) {
      const ask = cpRow(view, badge(doc, 'amber', 'Check'), 'Sign out of GitHub Copilot?', 'Models bridged through Copilot stop working until you sign in again.', 'sg-cp-ask');
      const go = btn('Sign out and sign in again', 'btn btn-sm sg-cp-switch-go', () => { void flow.signOut(); });
      go.disabled = !!S.cpBusy;
      ask.append(go, btn('Cancel', 'btn btn-sm btn-quiet sg-cp-switch-cancel', () => ctx.set({ cpSwitch: false })));
      list.append(ask);
    }
    body.append(list);
    if (S.copilotModels.length) body.append(checklist(view, 'copilot'));
  } else if (S.cpFlow?.error) {
    // The device code expired or was refused: say so, and start over.
    const expired = /expire/i.test(S.cpFlow.error);
    const li = cpRow(view, badge(doc, 'red', 'Not signed in'), expired ? EXPIRED_LINE : S.cpFlow.error, null, 'sg-cp-failed');
    li.append(btn('Start again', 'btn btn-sm sg-cp-again', () => { flow.cancel(); void flow.signIn(); }));
    const list = el('ul', 'sg-rows sg-cp-fail'); list.append(li); body.append(list);
  } else {
    const go = btn('Sign in with GitHub', 'btn btn-sm sg-cp-signin', () => { void flow.signIn(); });
    go.disabled = !!S.cpFlow || !!S.cpBusy;
    const bar = el('div', 'sg-provider-actions'); bar.append(go); body.append(bar);
    if (S.cpFlow) {
      // The device box polls by itself (copilot-flow.mjs): its Cancel drops the code.
      const box = renderCopilotSignIn(S.cpFlow, { doc });
      box.querySelector('.mv-cp-cancel')?.addEventListener('click', () => { flow.cancel(); ctx.repaint(); });
      body.append(box);
    }
  }
  c.append(body);
  return c;
}

// ── the model checklist (Copilot and OpenAI-compatible) ──

/**
 * The rows a checklist offers: `{ id (what the pick stores), catalogId, name, fixed ('catalog' | 'role' | null), blocked }`.
 * Copilot: the models GitHub's own picker shows, picked by id without `copilot-`; OpenAI-compatible: the endpoint's rows,
 * picked by their plain id.
 */
function pickRows(view, kind) {
  const { S, named } = view;
  if (kind === 'copilot') {
    const pending = pendingCopilotModels(S.copilotModels);
    return S.copilotModels.filter((m) => m && m.pickerEnabled !== false).map((m) => {
      // Inside the Copilot card the "(Copilot)" suffix says nothing; a name that repeats keeps its model id.
      const label = m.inCatalog ? (m.name || m.id) : (pending.find((p) => p.id === m.catalogId)?.label || m.name || m.id).replace(/ \(Copilot\)$/, '');
      const fixed = m.inCatalog ? 'catalog' : named.has(m.catalogId) ? 'role' : null;
      return { id: String(m.catalogId || '').replace(/^copilot-/, '') || m.id, catalogId: m.catalogId, name: label, fixed, blocked: '' };
    });
  }
  return S.openaiModels.filter(Boolean).map((m) => ({ id: m.id, catalogId: m.catalogId || m.id, name: m.name || m.id,
    fixed: m.inCatalog ? 'catalog' : named.has(m.catalogId || m.id) ? 'role' : null, blocked: m.importable === false ? (m.blocked || 'Cannot be imported') : '' }));
}
/** The list the checklist's picks are written to. */
const pickKey = (kind) => (kind === 'copilot' ? 'pickedImports' : 'openaiImportModels');

function checklist(view, kind) {
  const { ctx, doc, S, a, el, btn } = view;
  const rows = pickRows(view, kind);
  const key = pickKey(kind);
  const mine = new Set(a[key] || []);
  const isOn = (r) => !!r.fixed || mine.has(r.id);
  // What counts toward the cap: every id the import would carry (Copilot's sum includes the role picks).
  const total = () => (kind === 'copilot' ? new Set([...(a[key] || []), ...rows.filter((r) => r.fixed === 'role').map((r) => r.id)]).size : (a[key] || []).length);
  const added = rows.filter((r) => r.fixed !== 'catalog' && isOn(r)).length;
  const offered = rows.filter((r) => r.fixed !== 'catalog').length;
  const open = !!S.pickOpen?.[kind];
  const query = () => String(S.pickQuery?.[kind] || '').trim().toLowerCase();
  const wrap = el('div', 'sg-pick'); wrap.dataset.kind = kind;
  const toggle = btn(added ? `${added} of ${offered} models added` : `Pick from ${offered} models`, 'sg-pick-toggle',
    () => ctx.set({ pickOpen: { ...S.pickOpen, [kind]: !open } }));
  toggle.dataset.value = kind;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.append(icon(doc, open ? 'chevron-up' : 'chevron-down', 12));
  wrap.append(toggle);
  if (!open) return wrap;
  const pickIds = (list) => ctx.edit((x) => { x.access[key] = list; });
  const matches = (r) => !query() || `${r.name} ${r.id}`.toLowerCase().includes(query());
  const bar = el('div', 'sg-pick-bar');
  const search = el('input', 'input sg-pick-search'); search.type = 'search'; search.placeholder = 'Search models';
  search.setAttribute('aria-label', 'Search models'); search.value = String(S.pickQuery?.[kind] || ''); search.dataset.value = kind;
  const all = btn('Add all', 'btn btn-sm btn-quiet sg-pick-all', () => {
    const next = [...(a[key] || [])]; let room = MAX_PICKS - total();
    for (const r of rows) {
      if (room <= 0) break;
      if (r.fixed || r.blocked || next.includes(r.id) || !matches(r)) continue;
      next.push(r.id); room--;
    }
    pickIds(next);
  });
  all.dataset.value = kind;
  // Clear keeps what a role or Chat names (its row stays checked, "In use on Roles"): for Copilot syncImports adds those
  // back on its own; an OpenAI-compatible pick is only imported while it is in this list.
  const clear = btn('Clear', 'btn btn-sm btn-quiet sg-pick-clear', () => pickIds(kind === 'copilot' ? [] : rows.filter((r) => r.fixed === 'role').map((r) => r.id)));
  clear.dataset.value = kind;
  bar.append(search, all, clear);
  // pick-scroll: the one scroller inside the guide (148px), named apart from the .sg- rules, which never scroll.
  const list = el('ul', 'sg-pick-list pick-scroll');
  const none = el('p', 'hint sg-pick-none', 'No model matches.');
  const full = total() >= MAX_PICKS;
  const paintList = () => {
    list.replaceChildren();
    for (const r of rows.filter(matches)) {
      const li = el('li', 'sg-pick-row');
      const label = el('label', 'sg-pick-label');
      const cb = el('input', 'sg-pick-cb'); cb.type = 'checkbox';
      cb.value = r.id; cb.dataset.value = `${kind}:${r.id}`; cb.checked = isOn(r);
      cb.disabled = !!r.fixed || !!r.blocked || (full && !cb.checked);
      if (r.fixed === 'role') label.title = IN_USE;
      else if (r.fixed === 'catalog') label.title = 'Already in the catalogue';
      else if (r.blocked) label.title = r.blocked;
      cb.addEventListener('change', () => pickIds(cb.checked ? [...(a[key] || []), r.id] : (a[key] || []).filter((x) => x !== r.id)));
      label.append(cb, el('span', 'sg-pick-name', r.name));
      if (r.fixed === 'role') label.append(el('span', 'sg-pick-why', IN_USE));
      else if (r.blocked) label.append(el('span', 'sg-pick-why', r.blocked));
      li.append(label);
      list.append(li);
    }
    none.hidden = list.children.length > 0;
  };
  // Typing filters the list in place: the search keeps its focus and caret.
  search.addEventListener('input', () => { ctx.set({ pickQuery: { ...S.pickQuery, [kind]: search.value } }, { repaint: false }); paintList(); });
  paintList();
  wrap.append(bar, list, none);
  if (full) wrap.append(el('p', 'hint sg-pick-cap', CAP_LINE));
  return wrap;
}

// ── the right panel ──

/** Every model the harness on screen would have, by source, with the harness tabs when more than one is picked. */
function panel(view, tabs) {
  const { ctx, doc, S, a, el, btn, tab, named } = view;
  const aside = el('aside', 'sg-panel');
  if (tabs.length > 1) {
    const seg = el('div', 'seg sg-tabs'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Harness');
    for (const h of tabs) {
      const b = btn(harnessName(h), null, () => { if (h !== tab) ctx.set({ tab: h }); });
      b.dataset.value = h; b.setAttribute('aria-pressed', String(h === tab));
      seg.append(b);
    }
    aside.append(seg);
  }
  const models = harnessModels(tab, S.answers, view.gctx, { hidden: tab !== 'claude' });
  const head = el('div', 'sg-panel-head');
  head.append(el('span', 'sg-panel-name', harnessName(tab)), el('span', 'sg-panel-count', models.length === 1 ? '1 model' : `${models.length} models`));
  aside.append(head);
  if (!models.length) { aside.append(el('p', 'hint sg-panel-empty', EMPTY_PANEL)); return aside; }
  const featured = new Set(featuredModels(view.gctx.catalog, tab, S.saved?.settings?.roleDefaults).map((m) => m.id));
  for (const [source, title] of SOURCES) {
    const rows = models.filter((m) => m.source === source);
    if (!rows.length) continue;
    const foldKey = `${tab}:${source}`;
    const open = !!S.panelOpen?.[foldKey];
    const shown = open ? rows
      : source === 'built-in' ? (rows.length > 3 ? rows.filter((m) => featured.has(m.id)).slice(0, 3) : rows)
        : rows.slice(0, FOLD_AT);
    const group = el('section', 'sg-group'); group.dataset.source = source;
    const gh = el('div', 'sg-group-head');
    gh.append(el('span', 'sg-group-name', title), badge(doc, 'grey', String(rows.length)));
    const list = el('ul', 'sg-group-list');
    for (const m of shown) {
      const li = el('li', 'sg-model'); li.dataset.id = m.id;
      li.append(modelMark(doc, { id: m.id, label: m.label }, 'sm'), el('span', 'sg-model-name', m.label));
      // A pick of this session can go again here, unless a role or Chat names it.
      if (m.pending && !named.has(m.id)) {
        const rm = btn(null, 'sg-remove', () => removePick(ctx, a, m, S.openaiModels));
        rm.setAttribute('aria-label', `Remove ${m.label}`); rm.dataset.value = m.id;
        rm.append(icon(doc, 'x', 12));
        li.append(rm);
      }
      list.append(li);
    }
    group.append(gh, list);
    if (shown.length < rows.length || open) {
      const more = btn(open ? 'Show fewer' : `Show all ${rows.length}`, 'link-btn sg-show-all', () => ctx.set({ panelOpen: { ...S.panelOpen, [foldKey]: !open } }));
      more.dataset.value = foldKey;
      group.append(more);
    }
    aside.append(group);
  }
  return aside;
}
/** Drop a pick of this session from its import list. */
function removePick(ctx, a, m, openaiModels) {
  if (m.source === 'copilot') {
    const id = m.id.replace(/^copilot-/, '');
    ctx.edit((x) => { x.access.pickedImports = (x.access.pickedImports || []).filter((p) => p !== id); });
    return;
  }
  const plain = (openaiModels || []).find((r) => (r?.catalogId || r?.id) === m.id)?.id || m.id;
  ctx.edit((x) => { x.access.openaiImportModels = (x.access.openaiImportModels || []).filter((p) => p !== plain); });
}

// ── Keys are saved ──

/**
 * "Keys are saved": the secret vault choice (docs/secrets.md), or null when there is nothing to offer. Offered only on a
 * native install with the vault on, a key store that can be used and keys still in their files (detect `vault`): In
 * files (the default, nothing sent) or In the vault (Apply runs the key store's check, then moves them). With the vault
 * already on, one line says so. `value`: 'move' | undefined; `onPick(v)`.
 */
export function vaultChoiceView(doc, { vault, value, onPick } = {}) {
  if (!vault || vault.state === 'container' || ['disabled', 'unavailable', 'kept'].includes(vault.state)) return null;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const box = el('section', 'sg-keys');
  box.append(el('h3', 'sg-section-title', KEYS_TITLE));
  const more = el('p', 'hint sg-keys-docs');
  more.append(docsLink(doc, 'secrets', 'Secrets and the vault'));
  if (!vault.offer) {
    box.append(el('p', 'sg-keys-line', `Secret vault is on. Saved keys are encrypted, with the key in ${vault.label}.${vault.settingsKeys === false ? ` ${SETTINGS_KEYS_IN_FILE_TEXT}` : ''}`), more);
    return box;
  }
  const now = value === 'move' ? 'move' : 'keep';
  const seg = el('div', 'seg sg-keys-pick'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', KEYS_TITLE);
  for (const [v, t] of [['keep', 'In files'], ['move', 'In the vault']]) {
    const b = makeButton(doc, t, null, () => { if (v !== now) onPick?.(v === 'move' ? 'move' : undefined); });
    b.dataset.value = v; b.setAttribute('aria-pressed', String(v === now));
    seg.append(b);
  }
  const n = vault.inFiles;
  const line = el('p', 'hint sg-keys-line', now === 'move'
    ? `Worca checks ${vault.label} first, then moves ${n} saved ${n === 1 ? 'secret' : 'secrets'} into the vault.`
    : `${n} saved ${n === 1 ? 'secret stays in its file' : 'secrets stay in their files'}, readable only by your user.`);
  box.append(seg, line, more);
  return box;
}
