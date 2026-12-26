import { failureText, lostAnswer, UNREACHABLE_READ } from '../action-errors.mjs';
import { credentialBadge } from '../credential-badges.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { runsOn, modelGroups, connectionOf, connectionLabel, HARNESS_EFFORTS } from '../../../src/shared/connections.mjs';
import { engineOfEntry, chatEngineOf, pickerGroups, engineNotReady, SET_UP_HARNESS, needsHarness, moreHarnesses, notInstalledHarnesses, ASK_CHAT_ENGINES, engineSwitchConfirm, readEnginePicks, rememberEnginePick, engineLead, switchEffort, pickerEngineName, pickerEngineLabel, engineRefusalText, unavailableModels } from '../ask-engine.mjs';
import { notify, chatSubject } from '../feedback.mjs';
import { checkMark, coerceEffort } from '../ask/composer-parts.mjs';
import { HARNESS_MARKS, markTile } from '../models/brand-marks.mjs';
import { splitModels } from '../models/model-family.mjs';

const FALLBACK_PICK = Object.freeze({ model: 'claude-opus-5-5', effort: 'high' });

export function createModelMenu(ctx) {
  const { doc, win, fetch, confirm, storage, st, el, openEngineSetup, openAddModel, readStoredThread, make, setTip, turnBusy,
    focusComposer, closePopover, menuItems, openPopover, menuItem, switchThread, pushServerFrame, scheduleMcpRefresh } = ctx;
  const home = browserPick();
  st.picker = home.picker;
  let pickerFromStore = home.pickerFromStore;
  let effortFromStore = home.effortFromStore;
  let storeOtherEngine = false;
  let pickerFromThread = false;
  let pickerExplicit = false;
  let catalog = null;
  let catalogLoading = null;
  const markFailed = new Set();
  let firstOpenDone = false;
  let switching = false;

  function readStoredModel() {
    try {
      const raw = storage.getItem('worca-cc.ask.model');
      const v = raw ? JSON.parse(raw) : null;
      if (v && typeof v.effort === 'string') {
        return { model: typeof v.model === 'string' && v.model ? v.model : null, effort: v.effort };
      }
    } catch {}
    return null;
  }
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
    const model = pickerFromThread
      ? (readStoredModel() || { model: null }).model
      : (pickerFromStore ? st.picker.model : null);
    if (storeOtherEngine && !pickerFromStore) return;
    const rec = { model, effort: st.picker.effort };
    // Why: Storage can be full or blocked: without the catch a pick counts, but the button keeps the old model.
    try { storage.setItem('worca-cc.ask.model', JSON.stringify(rec)); } catch {}
  }

  function catalogEntry(id) { return catalog ? catalog.models.find((m) => m && m.id === id) || null : null; }
  function activeEngine() {
    const thread = st.model && typeof st.model.thread === 'function' ? st.model.thread() : null;
    return chatEngineOf(st.model ? st.model.messages() : [], st.picker.model, catalog, thread && thread.engine);
  }
  function pickerEngine() { return activeEngine() || engineOfEntry(catalogEntry(st.picker.model)); }
  function groupOpts() { return { active: activeEngine(), notReady: catalog && catalog.notReady, current: st.picker.model }; }

  function updatePickerButton() {
    if (!el.modelBtnLabel) return;
    const btn = el.modelBtnLabel.parentNode;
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
    const notReady = engineNotReady(catalog, pickerEngine());
    const flagged = !!notReady || (!!entry && (entry.costUnreliable === true
      || (Array.isArray(entry.secretsMissing) && entry.secretsMissing.length > 0)));
    el.modelBtnLabel.textContent = (entry ? entry.label : st.picker.model) + (flagged ? ' ⚠' : '');
    el.modelBtnEffort.textContent = entry && entry.noEffort ? '' : st.picker.effort;
    el.modelBtnEffort.hidden = !!(entry && entry.noEffort);
    const eng = pickerEngine();
    const hasMark = Object.hasOwn(HARNESS_MARKS, eng) && !markFailed.has(eng);
    if (el.modelBtnMark && (!hasMark || el.modelBtnMarkEngine !== eng)) { el.modelBtnMark.remove(); el.modelBtnMark = null; }
    if (hasMark && !el.modelBtnMark && btn) {
      const mark = markTile(doc, { kind: 'harness', key: eng, size: 'sm' });
      mark.querySelector('img').addEventListener('error', () => {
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

  function catalogDefault() {
    const d = catalog && catalog.default;
    if (d && typeof d.model === 'string' && typeof d.effort === 'string') return { model: d.model, effort: d.effort };
    return { ...FALLBACK_PICK };
  }

  function applyCatalogToPicker() {
    const list = catalog && Array.isArray(catalog.models) ? catalog.models : [];
    if (pickerFromThread && list.length && !catalogEntry(st.picker.model)) { restoreBrowserPick(); return; }
    const fallback = catalogDefault();
    const askEngine = catalog && ASK_CHAT_ENGINES.includes(catalog.askEngine) ? catalog.askEngine : 'claude';
    const storeFits = pickerFromStore && (pickerExplicit || !catalogEntry(st.picker.model) || engineOfEntry(catalogEntry(st.picker.model)) === askEngine)
      && !engineNotReady(catalog, engineOfEntry(catalogEntry(st.picker.model)));
    if (pickerFromStore && !storeFits && !pickerFromThread) {
      pickerFromStore = false;
      effortFromStore = false;
      storeOtherEngine = true;
    }
    const wanted = {
      model: pickerFromThread || storeFits ? st.picker.model : fallback.model,
      effort: pickerFromThread || effortFromStore ? st.picker.effort : fallback.effort,
    };
    const wantedEntry = catalogEntry(wanted.model);
    if (!wantedEntry && list.length) pickerExplicit = false;
    const entry = wantedEntry || catalogEntry(fallback.model) || list.find((m) => m && !m.hidden && !m.needsSignIn && !engineNotReady(catalog, engineOfEntry(m))) || list[0] || null;
    if (!entry) { updatePickerButton(); return; }
    const effort = wantedEntry ? wanted.effort : fallback.effort;
    const next = { model: entry.id, effort: coerceEffort(entry, effort) };
    const changed = next.model !== st.picker.model || next.effort !== st.picker.effort;
    if (next.model !== st.picker.model) scheduleMcpRefresh();
    st.picker = next;
    if (changed && storeFits && !pickerFromThread) storeModel();
    updatePickerButton();
  }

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

  function applyThreadPick(thread) {
    const t = thread && typeof thread === 'object' ? thread : null;
    if (!t || typeof t.model !== 'string' || !t.model || typeof t.effort !== 'string' || !t.effort) { restoreBrowserPick(); return; }
    st.picker = { model: t.model, effort: t.effort };
    pickerFromThread = true;
    pickerExplicit = false;
    if (catalog) applyCatalogToPicker();
    else updatePickerButton();
  }

  function persistThreadPick() {
    const id = st.threadId;
    if (!id) return;
    const body = JSON.stringify({ model: st.picker.model, effort: st.picker.effort });
    Promise.resolve()
      .then(() => fetch(`/api/ask/threads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }))
      .catch(() => {});
  }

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
    pickerFromStore = true;
    effortFromStore = true;
    storeOtherEngine = false;
    pickerFromThread = false;
    pickerExplicit = true;
    storeModel();
    rememberEnginePick(storage, pickerEngine(), st.picker);
    persistThreadPick();
    updatePickerButton();
    scheduleMcpRefresh();
    closePopover({ focusTrigger: false });
    focusComposer();
  }

  function setPickerEffort(effort) {
    st.picker = { ...st.picker, effort };
    effortFromStore = true;
    storeModel();
    rememberEnginePick(storage, pickerEngine(), st.picker);
    persistThreadPick();
    updatePickerButton();
    closePopover({ focusTrigger: false });
    focusComposer();
  }

  function pickModelRow(m, engine) {
    const active = activeEngine();
    if (!active || engine === active) { setPickerModel(m.id); return; }
    closePopover({ focusTrigger: false });
    void switchEngine(m, engine);
  }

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
      const { code = null, docsUrl = null, setupLabel = null } = data || {};
      throw Object.assign(new Error((data && data.error) || `request failed (${res.status})`), { code, docsUrl, setupLabel });
    }
    return data;
  }

  async function switchEngine(m, engine) {
    const id = st.threadId;
    if (!id || switching) return;
    const busyNote = () => notify({ tone: 'err', title: `Could not switch this chat to ${engineLabel(engine)}`, detail: 'A reply is running. Switch engines when it finishes.', key: `ask-engine-${id}`, subject: chatSubject(id) }, { doc });
    if (turnBusy()) { busyNote(); return; }
    switching = true;
    let moving = false;
    try {
      const effort = switchEffort(m, engine, readEnginePicks(storage), catalog && catalog.defaults);
      const plan = await postEngine(id, { engine, model: m.id, effort, dryRun: true });
      if (st.threadId !== id || st.destroyed) return;
      const ok = await confirm(engineSwitchConfirm(plan, m.label || m.id, { noEffort: !!m.noEffort }));
      if (!ok || st.threadId !== id || st.destroyed) { focusComposer(); return; }
      if (turnBusy()) { busyNote(); focusComposer(); return; }
      moving = true;
      const done = await postEngine(id, { engine, model: plan.model, effort: plan.effort, dropTurns: plan.transcript.droppedTurns });
      rememberEnginePick(storage, engine, done.engineSwitch);
      pushServerFrame({ type: 'ask-message', threadId: id, message: done.message });
      pushServerFrame({ type: 'ask-engine', threadId: id, ...done.engineSwitch, ...(done.thread && done.thread.totals ? { threadTotals: done.thread.totals } : {}) });
      focusComposer();
    } catch (e) {
      const again = !!e && e.code === 'confirm-dropped-turns';
      const action = again ? { label: 'Review again', run: () => { void switchEngine(m, engine); } }
        : e && e.docsUrl ? { label: e.setupLabel || 'Set up', run: () => { try { win.open(e.docsUrl, '_blank', 'noopener'); } catch {} } }
          : null;
      const lost = lostAnswer(e);
      notify({ tone: 'err', title: lost && moving ? `This chat may not have moved to ${engineLabel(engine)}` : `Could not switch this chat to ${engineLabel(engine)}`,
        detail: lost && !moving ? UNREACHABLE_READ : failureText(e), action, key: `ask-engine-${id}`, subject: chatSubject(id) }, { doc });
      focusComposer();
    } finally {
      switching = false;
    }
  }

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
    const focusFirst = () => { const f = menuItems(panel)[0]; if (f) { f.tabIndex = 0; try { f.focus(); } catch {} } };
    const tag = (text, variant, title) => {
      const t = make('span', variant ? `ask-model-tag ${variant}` : 'ask-model-tag', text);
      if (title) t.title = title;
      return t;
    };
    const withMark = (node, engine) => {
      if (!Object.hasOwn(HARNESS_MARKS, engine) || markFailed.has(engine)) return node;
      const mark = markTile(doc, { kind: 'harness', key: engine, size: 'sm' });
      mark.querySelector('img').addEventListener('error', () => { markFailed.add(engine); mark.remove(); });
      node.prepend(mark);
      return node;
    };
    const modelItem = (m, engine) => {
      const active = activeEngine();
      const moves = !!active && !!engine && engine !== active;
      const item = menuItem('ask-model-item', () => pickModelRow(m, engine || engineOfEntry(m)));
      if (moves) {
        item.dataset.engine = engine;
        if (turnBusy() || switching) { item.disabled = true; item.title = 'Wait for this reply to finish before switching engines.'; }
      }
      item.appendChild(make('span', 'ask-model-name', m.label || m.id));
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
      if (notReady) item.appendChild(tag('not installed', 'is-warn', notReady));
      if (moves && (readEnginePicks(storage)[engine] || {}).model === m.id) item.appendChild(tag('last used', null, 'The model you last used on this engine.'));
      const cb = credentialBadge(m.id);
      if (cb) item.appendChild(tag(cb.text, cb.missing ? 'is-err' : 'is-key', cb.title));
      if (m.id === st.picker.model && !moves) item.appendChild(checkMark(doc));
      return item;
    };
    const appendByConnection = (models, engine) => {
      const groups = modelGroups(models, { engine });
      for (const c of groups) {
        if (groups.length > 1 || connectionOf(c.models[0]).kind === 'provider') panel.appendChild(make('div', 'ask-pop-subgroup', c.label));
        for (const m of c.models) panel.appendChild(modelItem(m, engine));
      }
    };
    const appendUnavailable = (engine) => {
      for (const m of unavailableModels(catalog, engine)) {
        const item = menuItem('ask-model-item is-unavailable', null);
        item.disabled = true;
        item.setAttribute('data-ask-unavailable', m.id);
        item.title = m.reason;
        const head = make('span', 'ask-model-head');
        head.append(make('span', 'ask-model-name', m.label || m.id), tag('not for chat'));
        item.append(head, make('span', 'ask-model-why', m.short || m.reason));
        panel.appendChild(item);
      }
    };
    const sectionSplit = (g, active) => {
      const lead = active && g.engine !== active ? engineLead(g.models, readEnginePicks(storage)[g.engine], ((catalog && catalog.defaults) || {})[g.engine]) : null;
      return splitCatalog(lead ? [lead, ...g.models.filter((x) => x !== lead)] : g.models);
    };
    const sectionsNow = () => pickerGroups(catalog ? catalog.models : [], groupOpts());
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
    const setupRow = (h, { lead = false } = {}) => {
      const dialog = typeof openEngineSetup === 'function';
      const open = dialog ? () => { closePopover(); openEngineSetup(h.engine); }
        : h.docsUrl ? () => { closePopover(); try { win.open(h.docsUrl, '_blank', 'noopener'); } catch {} } : null;
      const row = menuItem(lead ? 'ask-harness-row ask-setup-lead' : 'ask-harness-row is-missing', open);
      row.setAttribute('data-ask-harness', h.engine);
      row.setAttribute(lead ? 'data-ask-setup-lead' : 'data-ask-harness-missing', '');
      if (!open) row.disabled = true;
      row.title = !open ? h.reason : `${h.reason} ${dialog ? `Opens Connect ${pickerEngineLabel(h.engine)}.` : 'Opens its setup docs.'}`;
      row.appendChild(make('span', null, lead ? `Set up ${pickerEngineLabel(h.engine)}` : h.label));
      if (!lead) withMark(row, h.engine);
      row.appendChild(make('span', 'ask-pop-row-value', 'not installed'));
      if (open) row.appendChild(make('span', 'ask-pop-row-chev', dialog ? '›' : '↗'));
      return row;
    };
    const leadWithSetup = (g) => {
      const h = g.notReady ? notInstalledHarnesses(catalog).find((x) => x.engine === g.engine) : null;
      if (!h) return;
      panel.appendChild(setupRow(h, { lead: true }));
      panel.appendChild(make('div', 'ask-pop-divider'));
    };
    const harnessesNow = () => (typeof openAddModel === 'function' ? moreHarnesses(catalog ? catalog.models : [], catalog && catalog.notReady) : []);
    const missingNow = () => notInstalledHarnesses(catalog, sectionsNow().map((g) => g.engine));
    const anyHarnessNow = () => harnessesNow().length > 0 || missingNow().length > 0;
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
    let effortPaneKey = '';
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
        const back = menuItem('ask-pane-back', () => renderPane('main'));
        back.setAttribute('data-ask-pane-back', '');
        back.appendChild(make('span', null, '‹ More harnesses'));
        panel.appendChild(back);
        panel.appendChild(make('div', 'ask-pop-divider'));
        appendHarnessRows();
      } else if (pane.startsWith('more:') || pane.startsWith('engine:')) {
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
        appendHarnessRows();
        if (!panel.childElementCount) panel.appendChild(make('div', 'ask-pop-empty', 'No harness on this machine can run a chat yet.'));
      } else {
        const sections = sectionsNow();
        const shown = shownEngine();
        const g = sections.find((x) => x.engine === shown);
        let hasMore = false;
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
    const had = catalog;
    loadCatalog({ fresh: true }).then((c) => {
      if (c === had || !st.popover || st.popover.panel !== panel) return;
      if (shownPane === 'main' || shownPane === 'harnesses' || (shownPane === 'effort' && effortKeyNow() !== effortPaneKey)) renderPane(shownPane);
    });
    renderPane('main');
  }

  return { catalogEntry, activeEngine, pickerEngine, restoreBrowserPick, applyThreadPick, ensureFirstOpen, pickAddedModel,
    applyEnginePick, openModelPopover };
}
