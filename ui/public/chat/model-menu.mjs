// ui/public/chat/model-menu.mjs — the model and effort the next message runs on: the composer's button and its menu, whose pick wins
// (the person's, the open chat's or the server's default), what this browser remembers of it, and moving a chat to another
// engine. The pick itself (st.picker) stays on the panel's state: a send and the sets read it.
import { failureText, lostAnswer, UNREACHABLE_READ } from '../action-errors.mjs';
import { credentialBadge } from '../credential-badges.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { runsOn, modelGroups, connectionOf, connectionLabel, HARNESS_EFFORTS } from '../../../src/shared/connections.mjs';
import { engineOfEntry, chatEngineOf, pickerGroups, engineNotReady, SET_UP_HARNESS, needsHarness, moreHarnesses, notInstalledHarnesses, ASK_CHAT_ENGINES, engineSwitchConfirm, readEnginePicks, rememberEnginePick, engineLead, switchEffort, pickerEngineName, pickerEngineLabel, engineRefusalText, unavailableModels } from '../ask-engine.mjs';
import { notify, chatSubject } from '../feedback.mjs';
import { checkMark, coerceEffort } from '../ask/composer-parts.mjs';
import { HARNESS_MARKS, markTile } from '../models/brand-marks.mjs';
import { splitModels } from '../models/model-family.mjs';

/**
 * Cold-start pick, used ONLY until GET /api/ask/models resolves — and afterwards
 * only if that payload carries no `default` (older stubs / a 500). The authoritative
 * default is ASK_LIMITS.defaultModel/defaultEffort, shipped as `catalog.default`
 * and already validated against the live catalog by src/core/ask/models.mjs.
 */
const FALLBACK_PICK = Object.freeze({ model: 'claude-opus-5-5', effort: 'high' });

/** ctx: { doc, win, fetch, confirm, storage, st, el, openEngineSetup, openAddModel, readStoredThread, make, setTip, turnBusy, focusComposer,
 *  closePopover, menuItems, openPopover, menuItem, switchThread, pushServerFrame, scheduleMcpRefresh }. Sets st.picker to this browser's
 *  pick as it is made. */
export function createModelMenu(ctx) {
  const { doc, win, fetch, confirm, storage, st, el, openEngineSetup, openAddModel, readStoredThread, make, setTip, turnBusy,
    focusComposer, closePopover, menuItems, openPopover, menuItem, switchThread, pushServerFrame, scheduleMcpRefresh } = ctx;
  const home = browserPick();
  st.picker = home.picker;
  // Whose pick it is, tracked per slot: only a MODEL the user actually picked outranks the backend default. An effort-only
  // record leaves the model slot unclaimed, so a later change to ASK_LIMITS.defaultModel still reaches here.
  let pickerFromStore = home.pickerFromStore;
  let effortFromStore = home.effortFromStore;
  let storeOtherEngine = false;    // the stored pair is the other engine's: this chat leaves the record alone
  // The picker shows the open thread's own last pick (its row's model/effort). It outranks the backend default like a
  // stored pick, but it is the chat's, not the browser's: nothing sourced from a thread reaches worca-cc.ask.model.
  let pickerFromThread = false;
  // The model was chosen in the picker during this chat (setPickerModel): it outranks the Ask-engine default that a
  // stored pick yields to. Cleared whenever the picker is re-seeded from the browser or a thread.
  let pickerExplicit = false;
  let catalog = null;
  let catalogLoading = null;
  const markFailed = new Set();    // engines whose harness mark file failed to load: the model button names them in text
  let firstOpenDone = false;
  let switching = false;           // an engine switch is out

  /**
   * The stored pick, or null when nothing usable is stored. `model` is null for an
   * EFFORT-ONLY record — the user moved the effort while the model was still the
   * backend default, so there is no model choice to honour. `effort` is always
   * a string. A legacy record (always `{model,effort}`) reads back unchanged.
   */
  function readStoredModel() {
    try {
      const raw = storage.getItem('worca-cc.ask.model');
      const v = raw ? JSON.parse(raw) : null;
      if (v && typeof v.effort === 'string') {
        return { model: typeof v.model === 'string' && v.model ? v.model : null, effort: v.effort };
      }
    } catch { /* storage unavailable */ }
    return null;                                    // no stored pick — the catalog decides
  }
  /** The browser-level pick — what a new chat starts with: the stored record over the cold-start literal, with each slot's provenance. */
  function browserPick() {
    const stored = readStoredModel();
    return {
      picker: {
        model: stored && stored.model ? stored.model : FALLBACK_PICK.model,
        effort: stored ? stored.effort : FALLBACK_PICK.effort,
      },
      pickerFromStore: !!(stored && stored.model),
      effortFromStore: stored !== null,
    };
  }
  function storeModel() {
    // Provenance travels with the record: writing st.picker.model when the user never
    // chose one would pin the cold-start literal (or a default they merely saw), and
    // the backend would be authoritative exactly once per browser. A thread's model
    // is not the user's browser-level choice either: an effort picked on it leaves
    // the record's model slot as it was.
    const model = pickerFromThread
      ? (readStoredModel() || { model: null }).model
      : (pickerFromStore ? st.picker.model : null);
    if (storeOtherEngine && !pickerFromStore) return;   // the stored pair is the other engine's: kept whole
    const rec = { model, effort: st.picker.effort };
    // Why: Storage can be full or blocked: without the catch a pick counts, but the button keeps the old model.
    try { storage.setItem('worca-cc.ask.model', JSON.stringify(rec)); } catch { /* ignore */ }
  }

  // ---- the catalog and the pick ---------------------------------------------
  function catalogEntry(id) { return catalog ? catalog.models.find((m) => m && m.id === id) || null : null; }
  /** The engine this chat runs on now (the person can move it), or null for a chat without a turn yet. */
  function activeEngine() {
    const thread = st.model && typeof st.model.thread === 'function' ? st.model.thread() : null;
    return chatEngineOf(st.model ? st.model.messages() : [], st.picker.model, catalog, thread && thread.engine);
  }
  /** The engine the next message will run on: the chat's, else the picked model's. */
  function pickerEngine() { return activeEngine() || engineOfEntry(catalogEntry(st.picker.model)); }
  /** pickerGroups' options now: an engine whose CLI is not installed here is shown only to the chat already on it. */
  function groupOpts() { return { active: activeEngine(), notReady: catalog && catalog.notReady, current: st.picker.model }; }

  function updatePickerButton() {
    if (!el.modelBtnLabel) return;
    const btn = el.modelBtnLabel.parentNode;
    // No engine in the picker has a model a chat can take, some not being installed here: the button asks for a harness
    // to be set up, and its menu lists them. No model, effort or mark: none of them would run.
    if (needsHarness(catalog, catalog && catalog.models, groupOpts())) {
      el.modelBtnLabel.textContent = SET_UP_HARNESS;
      el.modelBtnEffort.textContent = '';
      el.modelBtnEffort.hidden = true;
      el.modelBtnEngine.textContent = '';
      el.modelBtnEngine.hidden = true;
      if (el.modelBtnMark) { el.modelBtnMark.remove(); el.modelBtnMark = null; }
      if (btn) {
        delete btn.dataset.engine;
        btn.dataset.setup = '';
        const name = `${SET_UP_HARNESS}: no harness on this machine can run a chat yet`;
        btn.setAttribute('aria-label', name);
        setTip(btn, name);
      }
      if (el.fitBar) el.fitBar();
      return;
    }
    const entry = catalogEntry(st.picker.model);
    // A chat on an engine whose CLI is not installed here keeps its model, flagged: its next turn says why it cannot run.
    const notReady = engineNotReady(catalog, pickerEngine());
    // A '⚠' after the label flags an unverified cost, a missing secret or an engine not installed here.
    const flagged = !!notReady || (!!entry && (entry.costUnreliable === true
      || (Array.isArray(entry.secretsMissing) && entry.secretsMissing.length > 0)));
    el.modelBtnLabel.textContent = (entry ? entry.label : st.picker.model) + (flagged ? ' ⚠' : '');
    // A model that takes no reasoning effort shows none (the bridge leaves it out).
    el.modelBtnEffort.textContent = entry && entry.noEffort ? '' : st.picker.effort;
    el.modelBtnEffort.hidden = !!(entry && entry.noEffort);
    // The button names the engine the next message runs on. Its harness mark leads the button and stands for the
    // engine word; an engine with no mark, or whose mark file failed to load, keeps today's word, shown
    // whenever the catalog offers more than one engine (the extension's button says the same).
    const eng = pickerEngine();
    const hasMark = Object.hasOwn(HARNESS_MARKS, eng) && !markFailed.has(eng);
    if (el.modelBtnMark && (!hasMark || el.modelBtnMarkEngine !== eng)) { el.modelBtnMark.remove(); el.modelBtnMark = null; }
    if (hasMark && !el.modelBtnMark && btn) {
      const mark = markTile(doc, { kind: 'harness', key: eng, size: 'sm' });
      mark.querySelector('img').addEventListener('error', () => {   // never a broken image box
        markFailed.add(eng);
        mark.remove();
        if (el.modelBtnMark === mark) el.modelBtnMark = null;
        updatePickerButton();
      });
      btn.prepend(mark);
      el.modelBtnMark = mark;
      el.modelBtnMarkEngine = eng;
    }
    const engName = hasMark ? '' : pickerEngineName(catalog ? catalog.models : [], eng, groupOpts());
    el.modelBtnEngine.textContent = engName;
    el.modelBtnEngine.hidden = !engName;
    // One accessible name, which is also the tip. It names the connection too: the same model can come from the
    // Copilot CLI or from GitHub Copilot through the bridge (and from a GHE.com tenant).
    const effort = entry && entry.noEffort ? '' : ` · ${st.picker.effort}`;
    const via = entry && connectionOf(entry).kind === 'provider' ? ` · ${connectionLabel(entry)}` : '';
    if (btn) {
      btn.dataset.engine = eng;
      delete btn.dataset.setup;
      const name = `${pickerEngineLabel(eng)} · ${el.modelBtnLabel.textContent}${effort}${via}${notReady ? ` · ${notReady}` : ''}`;
      btn.setAttribute('aria-label', name);
      setTip(btn, name);
    }
    if (el.fitBar) el.fitBar();
  }

  /** The backend's default, or the cold-start literal for a payload without one. */
  function catalogDefault() {
    const d = catalog && catalog.default;
    if (d && typeof d.model === 'string' && typeof d.effort === 'string') return { model: d.model, effort: d.effort };
    return { ...FALLBACK_PICK };
  }

  function applyCatalogToPicker() {
    const list = catalog && Array.isArray(catalog.models) ? catalog.models : [];
    // A thread's model the catalog no longer has (a removed user model) falls back
    // to the browser-level pick, then the backend default. The thread is not
    // patched: its next send stores whatever is used.
    if (pickerFromThread && list.length && !catalogEntry(st.picker.model)) { restoreBrowserPick(); return; }
    const fallback = catalogDefault();
    // Each slot is decided by its own provenance: a stored MODEL outranks the backend
    // default, and a stored EFFORT survives even when the model comes from the default.
    // (effortFromStore ⊇ pickerFromStore — a stored model always carries its effort.)
    // A thread's pick claims both slots.
    // A new chat starts on the user's Ask engine; a stored pick of the OTHER engine does not override it.
    const askEngine = catalog && ASK_CHAT_ENGINES.includes(catalog.askEngine) ? catalog.askEngine : 'claude';
    // A stored pick on an engine whose CLI is not installed here does not fit either: the catalog leaves that engine out.
    const storeFits = pickerFromStore && (pickerExplicit || !catalogEntry(st.picker.model) || engineOfEntry(catalogEntry(st.picker.model)) === askEngine)
      && !engineNotReady(catalog, engineOfEntry(catalogEntry(st.picker.model)));
    if (pickerFromStore && !storeFits && !pickerFromThread) {
      // The stored pick is the other engine's: this chat claims neither its model nor its effort (the Ask slot's pair
      // applies), and nothing short of an explicit model choice writes over it (storeModel).
      pickerFromStore = false;
      effortFromStore = false;
      storeOtherEngine = true;
    }
    const wanted = {
      model: pickerFromThread || storeFits ? st.picker.model : fallback.model,
      effort: pickerFromThread || effortFromStore ? st.picker.effort : fallback.effort,
    };
    const wantedEntry = catalogEntry(wanted.model);
    if (!wantedEntry && list.length) pickerExplicit = false;   // the picked model left the catalog: the fallback below is not a user pick
    // Unknown stored/default id -> the backend default -> the first model we do
    // have that is not a hidden built-in (a hidden id is still a valid pick).
    const entry = wantedEntry || catalogEntry(fallback.model) || list.find((m) => m && !m.hidden && !m.needsSignIn && !engineNotReady(catalog, engineOfEntry(m))) || list[0] || null;
    if (!entry) { updatePickerButton(); return; }  // empty catalog: keep what we have
    const effort = wantedEntry ? wanted.effort : fallback.effort;
    const next = { model: entry.id, effort: coerceEffort(entry, effort) };
    const changed = next.model !== st.picker.model || next.effort !== st.picker.effort;
    if (next.model !== st.picker.model) scheduleMcpRefresh();   // the model sets the tool-name limit
    st.picker = next;
    // Persist ONLY a repair of a pick the user actually made. Writing the
    // backend default here would make it authoritative exactly once, ever — and a
    // thread's pick is never the browser's.
    if (changed && storeFits && !pickerFromThread) storeModel();
    updatePickerButton();
  }

  /** Back to the browser-level pick (new chat, a thread with no model of its own). */
  function restoreBrowserPick() {
    const home = browserPick();
    st.picker = home.picker;
    pickerFromStore = home.pickerFromStore;
    effortFromStore = home.effortFromStore;
    storeOtherEngine = false;
    pickerFromThread = false;
    pickerExplicit = false;
    if (catalog) applyCatalogToPicker();
    else updatePickerButton();
  }

  /** A thread SWITCH shows that thread's last model/effort; a row without one gets the browser-level pick. */
  function applyThreadPick(thread) {
    const t = thread && typeof thread === 'object' ? thread : null;
    if (!t || typeof t.model !== 'string' || !t.model || typeof t.effort !== 'string' || !t.effort) { restoreBrowserPick(); return; }
    st.picker = { model: t.model, effort: t.effort };
    pickerFromThread = true;
    pickerExplicit = false;
    if (catalog) applyCatalogToPicker();   // effort coerced against the entry; a dropped model falls back
    else updatePickerButton();               // the raw id shows until the catalog lands
  }

  /** Keep the pick on the open thread, so switching away and back finds it before any send. */
  function persistThreadPick() {
    const id = st.threadId;
    if (!id) return;                           // a brand-new chat: the first send stores it
    const body = JSON.stringify({ model: st.picker.model, effort: st.picker.effort });
    Promise.resolve()
      .then(() => fetch(`/api/ask/threads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }))
      .catch(() => { /* the next message stores the pick anyway */ });
  }

  // fresh: fetch again even with a catalog in hand. Models imported (or keys set on the key
  // page) after the first load reach the menu when it next opens, without a page reload.
  function loadCatalog({ fresh = false } = {}) {
    if (catalog && !fresh) return Promise.resolve(catalog);
    if (catalogLoading) return catalogLoading;
    catalogLoading = Promise.resolve()
      .then(() => fetch('/api/ask/models'))
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null)
      .then((body) => {
        catalogLoading = null;
        if (body && Array.isArray(body.models)) { catalog = body; applyCatalogToPicker(); }
        return catalog;
      });
    return catalogLoading;
  }

  /** restore: false when the route names the chat (the Chat page always routes) — the stored pointer is for a bare open(). */
  function ensureFirstOpen({ restore = true } = {}) {
    if (firstOpenDone) return;
    firstOpenDone = true;
    loadCatalog();
    const stored = restore ? readStoredThread() : null;
    if (stored && !st.threadId) switchThread(stored);
  }

  const splitCatalog = (list) => splitModels(list, { current: st.picker.model });

  function setPickerModel(id) {
    st.picker = { model: id, effort: coerceEffort(catalogEntry(id), st.picker.effort) };
    pickerFromStore = true;                      // an explicit model choice claims the slot
    effortFromStore = true;
    storeOtherEngine = false;
    pickerFromThread = false;                    // the user's own pick now, not the thread's
    pickerExplicit = true;
    storeModel();
    rememberEnginePick(storage, pickerEngine(), st.picker);   // this browser's last pick on this engine
    persistThreadPick();
    updatePickerButton();
    scheduleMcpRefresh();                           // the model sets the tool-name limit
    closePopover({ focusTrigger: false });
    focusComposer();
  }

  function setPickerEffort(effort) {
    st.picker = { ...st.picker, effort };
    effortFromStore = true;                      // the effort only — the model slot is untouched
    storeModel();
    rememberEnginePick(storage, pickerEngine(), st.picker);   // this browser's last pick on this engine
    persistThreadPick();
    updatePickerButton();
    closePopover({ focusTrigger: false });
    focusComposer();
  }

  // ---- engine switch ----------------------------------------------------------
  /** A model row's click: a model of the chat's engine (or any, before its first reply) is a pick; another engine's
   *  model moves the chat there, after the server's preview and the person's confirm. */
  function pickModelRow(m, engine) {
    const active = activeEngine();
    if (!active || engine === active) { setPickerModel(m.id); return; }
    closePopover({ focusTrigger: false });
    void switchEngine(m, engine);
  }

  /** Models just added from the picker's Add model (app.js addModelOn): the first of `ids` a chat on `engine` can take
   *  becomes the pick, as a click on its row would (a chat on another engine asks before it moves). Resolves whether
   *  one was picked. */
  async function pickAddedModel(ids, engine) {
    const want = (Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase());
    if (!want.length || st.destroyed) return false;
    const cat = await loadCatalog({ fresh: true });
    if (st.destroyed || !cat || !Array.isArray(cat.models)) return false;
    const takes = (m) => m && typeof m.id === 'string' && !m.needsSignIn && (!engine || runsOn(m, engine));
    const m = want.map((id) => cat.models.find((x) => takes(x) && x.id.toLowerCase() === id)).find(Boolean);
    if (!m) return false;
    pickModelRow(m, engine || engineOfEntry(m));
    return true;
  }

  async function postEngine(id, body) {
    const res = await fetch(`/api/ask/threads/${id}/engine`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The refusal's code and setup link ride along: the toast offers the next step (askEnginePreflight).
      const { code = null, docsUrl = null, setupLabel = null } = data || {};
      throw Object.assign(new Error((data && data.error) || `request failed (${res.status})`), { code, docsUrl, setupLabel });
    }
    return data;
  }

  async function switchEngine(m, engine) {
    const id = st.threadId;
    if (!id || switching) return;
    // Never mid-reply: the server refuses it too (TURN_IN_FLIGHT). A row can be enabled still when the menu opened
    // before the reply began, so say why nothing happens.
    const busyNote = () => notify({ tone: 'err', title: `Could not switch this chat to ${engineLabel(engine)}`, detail: 'A reply is running. Switch engines when it finishes.', key: `ask-engine-${id}`, subject: chatSubject(id) }, { doc });
    if (turnBusy()) { busyNote(); return; }
    switching = true;
    let moving = false;   // the preview changes nothing; the post after it does
    try {
      const effort = switchEffort(m, engine, readEnginePicks(storage), catalog && catalog.defaults);
      const plan = await postEngine(id, { engine, model: m.id, effort, dryRun: true });
      if (st.threadId !== id || st.destroyed) return;
      const ok = await confirm(engineSwitchConfirm(plan, m.label || m.id, { noEffort: !!m.noEffort }));
      if (!ok || st.threadId !== id || st.destroyed) { focusComposer(); return; }
      if (turnBusy()) { busyNote(); focusComposer(); return; }   // a reply began while the confirm was open: the server would refuse
      moving = true;
      const done = await postEngine(id, { engine, model: plan.model, effort: plan.effort, dropTurns: plan.transcript.droppedTurns });
      rememberEnginePick(storage, engine, done.engineSwitch);
      // The same frames the server broadcast, applied now: this tab need not wait for the socket (a repeat is a no-op).
      pushServerFrame({ type: 'ask-message', threadId: id, message: done.message });
      pushServerFrame({ type: 'ask-engine', threadId: id, ...done.engineSwitch, ...(done.thread && done.thread.totals ? { threadTotals: done.thread.totals } : {}) });
      focusComposer();
    } catch (e) {
      // The next step, when there is one: a new preview (more turns now drop), or the engine's setup page.
      const again = !!e && e.code === 'confirm-dropped-turns';
      const action = again ? { label: 'Review again', run: () => { void switchEngine(m, engine); } }
        : e && e.docsUrl ? { label: e.setupLabel || 'Set up', run: () => { try { win.open(e.docsUrl, '_blank', 'noopener'); } catch { /* blocked */ } } }
          : null;
      const lost = lostAnswer(e);
      notify({ tone: 'err', title: lost && moving ? `This chat may not have moved to ${engineLabel(engine)}` : `Could not switch this chat to ${engineLabel(engine)}`,
        detail: lost && !moving ? UNREACHABLE_READ : failureText(e), action, key: `ask-engine-${id}`, subject: chatSubject(id) }, { doc });
      focusComposer();
    } finally {
      switching = false;
    }
  }

  /** The open chat moved to another engine (this tab's switch, or another tab's ask-engine frame): the picker shows the
   *  new pair as the thread's own. */
  function applyEnginePick(frame) {
    if (frame.threadId !== st.threadId || typeof frame.model !== 'string' || typeof frame.effort !== 'string') return;
    st.picker = { model: frame.model, effort: frame.effort };
    pickerFromThread = true;
    pickerExplicit = false;
    updatePickerButton();
    scheduleMcpRefresh();
  }

  function openModelPopover(trigger) {
    const panel = openPopover({ panelClass: 'ask-pop-model', trigger, build: () => {} });
    if (!panel) return;
    const focusFirst = () => { const f = menuItems(panel)[0]; if (f) { f.tabIndex = 0; try { f.focus(); } catch { /* ignore */ } } };
    const tag = (text, variant, title) => {
      const t = make('span', variant ? `ask-model-tag ${variant}` : 'ask-model-tag', text);
      if (title) t.title = title;
      return t;
    };
    // The harness mark the model button leads with, before an engine's name in the menu (its heading, its row in
    // another engine's list, its More harnesses row). An engine with no mark, or whose mark file failed to load, keeps
    // its name alone: never a broken image box.
    const withMark = (node, engine) => {
      if (!Object.hasOwn(HARNESS_MARKS, engine) || markFailed.has(engine)) return node;
      const mark = markTile(doc, { kind: 'harness', key: engine, size: 'sm' });
      mark.querySelector('img').addEventListener('error', () => { markFailed.add(engine); mark.remove(); });
      node.prepend(mark);
      return node;
    };
    const modelItem = (m, engine) => {
      const active = activeEngine();
      const moves = !!active && !!engine && engine !== active;   // this row moves the chat to another engine
      const item = menuItem('ask-model-item', () => pickModelRow(m, engine || engineOfEntry(m)));
      if (moves) {
        item.dataset.engine = engine;
        if (turnBusy() || switching) { item.disabled = true; item.title = 'Wait for this reply to finish before switching engines.'; }
      }
      // The row carries NO provenance: a plugin name is arbitrary text and an origin
      // badge starved the label in a 292px panel. Where a model comes from is the
      // Models view's job; here the name is the thing being picked.
      item.appendChild(make('span', 'ask-model-name', m.label || m.id));
      // The STATUS badges stay — they are warnings, not provenance.
      if (m.costUnreliable) {
        item.appendChild(tag('⚠cost', 'is-warn',
          'This model reported no cost while consuming tokens. Chat spend may not count toward the budget.'));
      }
      if (Array.isArray(m.secretsMissing) && m.secretsMissing.length) {
        item.appendChild(tag('secret not set', 'is-err',
          `${m.secretsMissing.join(', ')} is not set. Configure it in the ${m.plugin ? `“${m.plugin}” ` : ''}plugin's Model secrets, or this model will fail.`));
      }
      if (m.needsSignIn) {
        item.appendChild(tag('needs sign-in', 'is-err', m.signInMessage || 'The provider behind this model is not usable yet. See Models › Providers.'));
      }
      const notReady = engineNotReady(catalog, engine || engineOfEntry(m));
      if (notReady) item.appendChild(tag('not installed', 'is-warn', notReady));   // amber: a warning, as ⚠cost
      if (moves && (readEnginePicks(storage)[engine] || {}).model === m.id) item.appendChild(tag('last used', null, 'The model you last used on this engine.'));
      // Credential broker: whether the signed-in person has the key this model spends from.
      const cb = credentialBadge(m.id);
      if (cb) item.appendChild(tag(cb.text, cb.missing ? 'is-err' : 'is-key', cb.title));
      if (m.id === st.picker.model && !moves) item.appendChild(checkMark(doc));   // never on the same model in another engine's section
      return item;
    };
    // Inside an engine's section the models group by connection, like every model picker (modelGroups); a sub-heading
    // when the section holds more than one connection, or when its one connection is a provider (GitHub Copilot through
    // the bridge must never pass for the Copilot CLI's own models).
    const appendByConnection = (models, engine) => {
      const groups = modelGroups(models, { engine });
      for (const c of groups) {
        if (groups.length > 1 || connectionOf(c.models[0]).kind === 'provider') panel.appendChild(make('div', 'ask-pop-subgroup', c.label));
        for (const m of c.models) panel.appendChild(modelItem(m, engine));
      }
    };
    // A model the engine's chat cannot take (catalog `unavailable`: OpenCode Zen's free models): greyed out, its reason
    // visible under the name, so a model the Models page lists is never just missing here. It picks nothing.
    const appendUnavailable = (engine) => {
      for (const m of unavailableModels(catalog, engine)) {
        const item = menuItem('ask-model-item is-unavailable', null);
        item.disabled = true;
        item.setAttribute('data-ask-unavailable', m.id);
        item.title = m.reason;
        // The name and its tag on one line; the reason in a few words under them, the whole one in the tip.
        const head = make('span', 'ask-model-head');
        head.append(make('span', 'ask-model-name', m.label || m.id), tag('not for chat'));
        item.append(head, make('span', 'ask-model-why', m.short || m.reason));
        panel.appendChild(item);
      }
    };
    // Another engine's section leads with the model last used there (else its default), in BOTH panes, so the
    // main/more split is the same and no model falls between them.
    const sectionSplit = (g, active) => {
      const lead = active && g.engine !== active ? engineLead(g.models, readEnginePicks(storage)[g.engine], ((catalog && catalog.defaults) || {})[g.engine]) : null;
      return splitCatalog(lead ? [lead, ...g.models.filter((x) => x !== lead)] : g.models);
    };
    const sectionsNow = () => pickerGroups(catalog ? catalog.models : [], groupOpts());
    // The engine the main pane lists: the chat's, else the picked model's, else the first with models.
    const shownEngine = () => {
      const sections = sectionsNow();
      const want = pickerEngine();
      return (sections.find((x) => x.engine === want) || sections[0] || {}).engine || null;
    };
    const moreModelsRow = (engine) => {
      const moreRow = menuItem('ask-more-models', () => renderPane(`more:${engine}`));
      moreRow.setAttribute('data-ask-more-models', '');
      moreRow.appendChild(make('span', null, 'More models'));
      moreRow.appendChild(make('span', 'ask-pop-row-chev', '›'));
      return moreRow;
    };
    // A harness not installed here opens its setup dialog (Connect <engine>: how to install it and sign it in, and Check
    // again), the same for every engine; a host with no dialog (the extension, a bare panel) opens its setup docs in a new
    // tab; with neither, a disabled row with the reason. The reason is the row's tip, and a quiet "not installed" sits
    // where a row's value goes. `lead`: the row that leads that engine's own section (only a chat already on it has one),
    // not dimmed, its "not installed" amber as the chat's own model row.
    const setupRow = (h, { lead = false } = {}) => {
      const dialog = typeof openEngineSetup === 'function';
      const open = dialog ? () => { closePopover(); openEngineSetup(h.engine); }
        : h.docsUrl ? () => { closePopover(); try { win.open(h.docsUrl, '_blank', 'noopener'); } catch { /* blocked */ } } : null;
      const row = menuItem(lead ? 'ask-harness-row ask-setup-lead' : 'ask-harness-row is-missing', open);
      row.setAttribute('data-ask-harness', h.engine);
      row.setAttribute(lead ? 'data-ask-setup-lead' : 'data-ask-harness-missing', '');
      if (!open) row.disabled = true;
      row.title = !open ? h.reason : `${h.reason} ${dialog ? `Opens Connect ${pickerEngineLabel(h.engine)}.` : 'Opens its setup docs.'}`;
      row.appendChild(make('span', null, lead ? `Set up ${pickerEngineLabel(h.engine)}` : h.label));
      if (!lead) withMark(row, h.engine);
      row.appendChild(make('span', 'ask-pop-row-value', 'not installed'));
      if (open) row.appendChild(make('span', 'ask-pop-row-chev', dialog ? '›' : '↗'));   // › a dialog here, ↗ a new tab
      return row;
    };
    const leadWithSetup = (g) => {
      const h = g.notReady ? notInstalledHarnesses(catalog).find((x) => x.engine === g.engine) : null;
      if (!h) return;
      panel.appendChild(setupRow(h, { lead: true }));
      panel.appendChild(make('div', 'ask-pop-divider'));
    };
    // The chat engines with no model yet sit behind one row, so the menu grows by one line however many there are.
    // Without a host that can open Add model (the extension, a bare panel) there is nowhere to lead, so no row. An engine
    // not installed here is not one (catalog.notReady): those are listed below them, each opening its setup, so a
    // machine with no other engine installed still has a way on. One a chat is already on has its own section instead.
    const harnessesNow = () => (typeof openAddModel === 'function' ? moreHarnesses(catalog ? catalog.models : [], catalog && catalog.notReady) : []);
    const missingNow = () => notInstalledHarnesses(catalog, sectionsNow().map((g) => g.engine));
    const anyHarnessNow = () => harnessesNow().length > 0 || missingNow().length > 0;
    // Each installed engine with no model yet leaves the chat for Models › Add model with that harness picked; below them,
    // the ones not installed here.
    const appendHarnessRows = () => {
      const installed = harnessesNow();
      for (const h of installed) {
        const row = menuItem('ask-harness-row', () => { closePopover(); openAddModel(h.engine); });
        row.setAttribute('data-ask-harness', h.engine);
        row.title = `Set up ${h.label} in Models`;
        row.appendChild(make('span', null, h.label));
        withMark(row, h.engine);
        row.appendChild(make('span', 'ask-pop-row-chev', '›'));
        panel.appendChild(row);
        appendUnavailable(h.engine);
      }
      const missing = missingNow();
      if (installed.length && missing.length) panel.appendChild(make('div', 'ask-pop-divider'));
      for (const h of missing) panel.appendChild(setupRow(h));
    };
    let shownPane = 'main';
    let effortPaneKey = '';   // the model + effort list the effort pane was painted from
    const effortKeyNow = () => { const e = catalogEntry(st.picker.model); return `${st.picker.model}:${e && Array.isArray(e.efforts) ? e.efforts.join() : ''}`; };
    const renderPane = (pane) => {
      shownPane = pane;
      if (pane === 'effort') effortPaneKey = effortKeyNow();
      panel.replaceChildren();
      if (pane === 'effort') {
        const back = menuItem('ask-pane-back', () => renderPane('main'));
        back.setAttribute('data-ask-pane-back', '');
        back.appendChild(make('span', null, '‹ Effort'));
        panel.appendChild(back);
        panel.appendChild(make('div', 'ask-pop-divider'));
        const entry = catalogEntry(st.picker.model);
        for (const eff of entry && Array.isArray(entry.efforts) ? entry.efforts : HARNESS_EFFORTS.claude) {
          const item = menuItem('ask-effort-item', () => setPickerEffort(eff));
          item.appendChild(make('span', 'ask-model-name', eff));
          if (eff === st.picker.effort) item.appendChild(checkMark(doc));
          panel.appendChild(item);
        }
      } else if (pane === 'harnesses') {
        // Each row leaves the chat for Models › Add model with that harness picked; a chat moves there once it has a model.
        const back = menuItem('ask-pane-back', () => renderPane('main'));
        back.setAttribute('data-ask-pane-back', '');
        back.appendChild(make('span', null, '‹ More harnesses'));
        panel.appendChild(back);
        panel.appendChild(make('div', 'ask-pop-divider'));
        appendHarnessRows();
      } else if (pane.startsWith('more:') || pane.startsWith('engine:')) {
        // 'engine:<name>': another engine's main list, led by the model last used there (else its default), so a pick
        // moves the chat after a confirm; 'more:<name>': that engine's more models, back to the list it came from.
        const more = pane.startsWith('more:');
        const engine = pane.slice(pane.indexOf(':') + 1);
        const g = sectionsNow().find((x) => x.engine === engine);
        const home = engine === shownEngine() ? 'main' : `engine:${engine}`;
        const back = menuItem('ask-pane-back', () => renderPane(more ? home : 'main'));
        back.setAttribute('data-ask-pane-back', '');
        back.appendChild(make('span', null, more && home === 'main' ? '‹ Models' : `‹ ${g ? g.label : 'Models'}`));
        panel.appendChild(back);
        panel.appendChild(make('div', 'ask-pop-divider'));
        if (g) {
          if (!more) leadWithSetup(g);
          const split = sectionSplit(g, activeEngine());
          appendByConnection(more ? split.rest : split.primary, g.engine);
          if (!more) appendUnavailable(g.engine);
          if (!more && split.rest.length) {
            panel.appendChild(make('div', 'ask-pop-divider'));
            panel.appendChild(moreModelsRow(engine));
          }
        }
      } else if (needsHarness(catalog, catalog && catalog.models, groupOpts())) {
        // No engine has a model a chat can take (the model button says "Set up a harness"): the harnesses to set up are
        // the whole menu.
        appendHarnessRows();
        if (!panel.childElementCount) panel.appendChild(make('div', 'ask-pop-empty', 'No harness on this machine can run a chat yet.'));
      } else {
        // The shown engine's models under its name (the chat's own is marked); every other engine is one
        // row that opens its own list, so the menu stays short however many engines have models.
        const sections = sectionsNow();
        const shown = shownEngine();
        const g = sections.find((x) => x.engine === shown);
        let hasMore = false;
        // A new chat whose engine has no model (catalog.default null: Claude Code signed out, the Everyday role empty):
        // the line naming the role to set leads the menu. A chat with a reply keeps its own model.
        const refused = activeEngine() ? null : engineRefusalText(catalog, shown || pickerEngine());
        if (refused) {
          const line = make('div', 'ask-pop-empty', refused);
          line.setAttribute('data-ask-refusal', '');
          panel.appendChild(line);
        }
        if (g) {
          if (sections.length > 1) panel.appendChild(withMark(make('div', 'ask-pop-group', g.label), g.engine));
          leadWithSetup(g);
          const split = sectionSplit(g, activeEngine());
          appendByConnection(split.primary, g.engine);
          appendUnavailable(g.engine);
          hasMore = split.rest.length > 0;
        }
        const others = sections.filter((x) => x !== g);
        if (others.length || anyHarnessNow()) panel.appendChild(make('div', 'ask-pop-divider'));
        for (const o of others) {
          const engineRow = menuItem('ask-engine-row', () => renderPane(`engine:${o.engine}`));
          engineRow.setAttribute('data-ask-engine-group', o.engine);
          engineRow.appendChild(make('span', null, o.label));
          withMark(engineRow, o.engine);
          engineRow.appendChild(make('span', 'ask-pop-row-chev', '›'));
          panel.appendChild(engineRow);
        }
        if (anyHarnessNow()) {
          const harnessRow = menuItem('ask-more-harnesses', () => renderPane('harnesses'));
          harnessRow.setAttribute('data-ask-more-harnesses', '');
          harnessRow.appendChild(make('span', null, 'More harnesses'));
          harnessRow.appendChild(make('span', 'ask-pop-row-chev', '›'));
          panel.appendChild(harnessRow);
        }
        panel.appendChild(make('div', 'ask-pop-divider'));
        const noEffort = !!catalogEntry(st.picker.model)?.noEffort;
        const effortRow = menuItem('ask-effort-row', noEffort ? null : () => renderPane('effort'));
        effortRow.setAttribute('data-ask-effort-row', '');
        effortRow.appendChild(make('span', null, 'Effort'));
        if (noEffort) {
          // The model's provider refused a reasoning effort; worca leaves it out of the request.
          effortRow.disabled = true;
          effortRow.title = 'This model takes no reasoning effort, so none is sent.';
          effortRow.appendChild(make('span', 'ask-pop-row-value', 'not supported'));
        } else {
          effortRow.appendChild(make('span', 'ask-pop-row-value', st.picker.effort));
          effortRow.appendChild(make('span', 'ask-pop-row-chev', '›'));
        }
        panel.appendChild(effortRow);
        if (hasMore) panel.appendChild(moreModelsRow(shown));
      }
      focusFirst();
    };
    // What we have paints at once; the refetch repaints the main pane if it is still showing.
    const had = catalog;
    loadCatalog({ fresh: true }).then((c) => {
      if (c === had || !st.popover || st.popover.panel !== panel) return;
      // The effort pane repaints only when the refresh changed what it lists (a dropped model fell back): a repaint moves focus.
      if (shownPane === 'main' || shownPane === 'harnesses' || (shownPane === 'effort' && effortKeyNow() !== effortPaneKey)) renderPane(shownPane);
    });
    renderPane('main');
  }

  return { catalogEntry, activeEngine, pickerEngine, restoreBrowserPick, applyThreadPick, ensureFirstOpen, pickAddedModel,
    applyEnginePick, openModelPopover };
}
