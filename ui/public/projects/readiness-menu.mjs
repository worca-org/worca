import { h } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { ago } from '../branch-sync.mjs';
import { createFlyout } from '../side-flyout.mjs';
import {
  LEVEL_WORDS, READINESS_CHECK_WORKFLOW_ID, READINESS_SETUP_WORKFLOW_ID, readinessAddedToast, readinessMenuModel, renderLevelLabel, renderReadinessChip,
} from '../readiness-chip.mjs';
import { failedTitle } from '../action-errors.mjs';
import { jumpTo } from '../shell/jump-to.mjs';

export const READINESS_RUN_TITLES = Object.freeze({ check: 'AI readiness check', setup: 'AI readiness setup' });

const summaryOfClient = (r) => ({ level: r.level, failingCount: r.counts.mustFix + r.counts.shouldFix, ...r.counts });

export function createReadinessMenu({ deps }) {
  const { state, router, projectByKey, workspaceById, beginRun, workspaceReadiness } = deps;

  const readinessReports = {};
  const readinessRuns = {};
  const readinessHeadChips = new Map();
  const readinessMemberChips = new Map();
  const readinessRecs = (key) => (key ? [readinessHeadChips.get(key), readinessMemberChips.get(key)]
    : [...readinessHeadChips.values(), ...readinessMemberChips.values()]).filter(Boolean);
  const readinessTried = new Set();
  let readinessOff = false;

  async function fetchReadinessReport(key, { refresh = false } = {}) {
    const { ok, data } = await jsonResult('GET', `/api/projects/${encodeURIComponent(key)}/readiness${refresh ? '?refresh=1' : ''}`);
    if (data && data.disabled) { readinessOff = true; return null; }
    const report = ok && data && data.readiness ? data.readiness : null;
    if (report) readinessReports[key] = report;
    if (ok && data && data.run) readinessRuns[key] = data.run;
    return report;
  }
  function applyReadinessReport(key, report) {
    const p = projectByKey(key);
    if (!p || !report || !report.counts) return;
    p.readiness = summaryOfClient(report);
  }

  async function syncReadinessSummaries() {
    const { data } = await jsonResult('GET', '/api/projects');
    for (const q of Array.isArray(data.projects) ? data.projects : []) {
      const p = q && projectByKey(q.key);
      if (p) p.readiness = q.readiness || null;
    }
  }

  async function warmReadiness({ keys = null } = {}) {
    if (readinessOff) return;
    const cold = state.projects.filter((p) => p && p.key && p.exists && !p.readiness && !readinessTried.has(p.key) && (!keys || keys.includes(p.key)));
    if (!cold.length) return;
    for (const p of cold) readinessTried.add(p.key);
    for (const p of cold) {
      if (readinessOff) break;
      await fetchReadinessReport(p.key);
    }
    if (!readinessOff) await syncReadinessSummaries();
    if (router.currentShownView === 'projects') paintReadinessChips();
    workspaceReadiness.paint();
  }

  async function refreshReadiness(key, { refresh = false, cards = true } = {}) {
    const report = await fetchReadinessReport(key, { refresh });
    if (!report) return;
    applyReadinessReport(key, report);
    if (router.currentShownView === 'projects') paintReadinessChips();
    if (deps.projDetail && deps.projDetail.key === key) paintReadinessHeadChip(deps.projDetail.screen, key);
    workspaceReadiness.paint();
    for (const rec of readinessRecs(key)) if (rec.fly.isOpen()) { paintReadinessMenu(key, rec); rec.fly.reposition(); }
    if (cards) for (const card of document.querySelectorAll('.readiness-settings-card')) if (card.dataset.key === key) void fillReadinessCard(card, key);
  }

  let readinessOpenOnPaint = null;
  function openReadinessBreakdown(key) {
    readinessOpenOnPaint = key;
    if (location.hash === `#projects/${key}` && deps.projDetail && deps.projDetail.key === key) paintReadinessHeadChip(deps.projDetail.screen, key);
    else location.hash = `projects/${key}`;
  }

  function paintReadinessChips() {
    for (const item of document.querySelectorAll('#projects-list .pl-item[data-key]')) {
      const key = item.dataset.key;
      const p = projectByKey(key);
      const slot = item.querySelector('.pl-rd-slot');
      if (!slot) continue;
      const chip = readinessOff ? null : renderReadinessChip(p && p.readiness, { doc: document });
      if (!chip) { slot.replaceChildren(); continue; }
      chip.id = `pl-rd-${key.replace(/[^\w-]/g, '_')}`;
      slot.replaceChildren(chip);
      item.querySelector('.pl-row')?.setAttribute('aria-describedby', chip.id);
    }
  }

  function newReadinessChip(key, chip, { closeOn = document.querySelector('.main') } = {}) {
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    chip.setAttribute('aria-haspopup', 'dialog');
    const menu = document.createElement('div');
    menu.className = 'activity-pop readiness-pop';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Agent readiness');
    menu.hidden = true;
    document.body.appendChild(menu);
    const rec = { chip, menu, fly: null };
    rec.fly = createFlyout({ doc: document, win: window, trigger: chip, menu, mode: 'below', closeOn, onOpen: () => void openReadinessMenu(key, rec) });
    chip.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      e.stopPropagation();
      chip.click();
    });
    return rec;
  }

  function placeChip(chips, key, fresh, opts) {
    const rec = chips.get(key);
    if (!rec) {
      const made = newReadinessChip(key, fresh, opts);
      chips.set(key, made);
      return made;
    }
    rec.chip.className = fresh.className;
    rec.chip.title = fresh.title;
    rec.chip.setAttribute('aria-label', fresh.getAttribute('aria-label'));
    rec.chip.replaceChildren(...fresh.childNodes);
    return rec;
  }

  function paintReadinessHeadChip(screen, key) {
    const slot = screen && screen.querySelector('.pd-rd-slot');
    if (!slot || !key) return;
    const p = projectByKey(key);
    if (p && !p.readiness && !readinessOff && p.exists && !readinessTried.has(key)) {
      readinessTried.add(key);
      void refreshReadiness(key, { cards: false });
    }
    const fresh = readinessOff ? null : renderReadinessChip(p && p.readiness, { doc: document });
    if (!fresh) { slot.replaceChildren(); return; }
    const rec = placeChip(readinessHeadChips, key, fresh, { closeOn: screen });
    if (rec.chip.parentNode !== slot) slot.replaceChildren(rec.chip);
    if (readinessOpenOnPaint === key) {
      readinessOpenOnPaint = null;
      requestAnimationFrame(() => requestAnimationFrame(() => { if (rec.chip.isConnected) rec.fly.open({ focus: true }); }));
    }
  }

  function openReadinessFromCard(key) {
    const rec = readinessHeadChips.get(key);
    if (!rec || !rec.chip.isConnected) return;
    (rec.chip.closest('.pd-header') || rec.chip).scrollIntoView({ block: 'start' });
    requestAnimationFrame(() => requestAnimationFrame(() => { if (rec.chip.isConnected) rec.fly.open({ focus: true }); }));
  }

  function paintMemberChips(card) {
    for (const slot of card.querySelectorAll('.wd-member-rd[data-key]')) {
      const key = slot.dataset.key;
      const p = projectByKey(key);
      const fresh = readinessOff ? null : renderReadinessChip(p && p.readiness, { doc: document });
      if (!fresh) { slot.replaceChildren(); continue; }
      const rec = placeChip(readinessMemberChips, key, fresh);
      if (rec.chip.parentNode !== slot) slot.replaceChildren(rec.chip);
    }
  }

  function toastOpts(key) {
    const ri = readinessRuns[key];
    return {
      run: () => openReadinessBreakdown(key),
      setup: ri && { available: !!(ri.available && ri.available.setup && ri.hasCode), run: () => void startReadinessRun(key, 'setup') },
      check: ri && { available: !!(ri.available && ri.available.check), run: () => void startReadinessRun(key, 'check') },
    };
  }

  async function onReadinessAdded(msg) {
    const key = msg.projectKey;
    const toast = readinessAddedToast(msg, toastOpts(key));
    if (!toast) return;
    notify(toast);
    if (readinessRuns[key]) return;
    await fetchReadinessReport(key);
    const showing = [...document.querySelectorAll('#toasts > .toast')].some((t) => t.dataset.key === toast.key);
    const full = readinessAddedToast(msg, { ...toastOpts(key), storage: null });
    if (showing && full && full.extraAction) notify(full);
  }

  function onReadinessChanged(key, { listShown = false } = {}) {
    if (key && (listShown || workspaceReadiness.shows(key) || settingsCardOf(key))) void refreshReadiness(key);
  }

  async function startReadinessRun(key, kind) {
    const p = projectByKey(key);
    const title = READINESS_RUN_TITLES[kind];
    const { ok, data } = await jsonResult('POST', `/api/projects/${encodeURIComponent(key)}/readiness-run`, { kind });
    if (!ok || !data.runId) { notify({ tone: 'err', title: data.error || `${title} could not be started` }); return false; }
    const live = { runId: data.runId, pipelineId: data.pipelineId || null, status: 'running', title,
      workflowId: kind === 'check' ? READINESS_CHECK_WORKFLOW_ID : READINESS_SETUP_WORKFLOW_ID, workspaceId: null, score: null, at: null };
    readinessRuns[key] = { ...(readinessRuns[key] || { available: { check: true, setup: true }, hasCode: true }), live, [kind === 'check' ? 'lastCheck' : 'lastSetup']: live };
    beginRun(data.runId, (p && p.path) || '', title);
    return true;
  }

  function refreshReadinessAfterRun(r) {
    void workspaceReadiness.refreshShown();
    const isRun = (last) => last && ((last.runId && last.runId === r.runId) || (last.pipelineId && last.pipelineId === r.pipelineId));
    for (const [key, ri] of Object.entries(readinessRuns)) {
      if (ri && [ri.live, ri.lastCheck, ri.lastSetup].some(isRun)) void refreshReadiness(key);
    }
  }

  const modelOpts = (key) => ({ engineLabel, run: readinessRuns[key], projectKey: key, workspaceName: (id) => workspaceById(id)?.name || '' });

  function runButtons(run, key, cls) {
    return [['evaluate', 'check', 'Evaluate in depth'], ['setup', 'setup', 'Set up with AI']].filter(([offer]) => run[offer].show).map(([offer, kind, label]) => {
      const b = h(document, 'button', `btn btn-sm ${cls}-${offer}`, label);
      b.type = 'button';
      b.addEventListener('click', async () => { b.disabled = true; if (!(await startReadinessRun(key, kind))) b.disabled = false; });
      return b;
    });
  }

  async function openReadinessMenu(key, rec) {
    if (!readinessReports[key]) {
      rec.menu.replaceChildren(Object.assign(document.createElement('div'), { className: 'rp-head', textContent: 'Checking...' }));
      rec.fly.reposition();
      await fetchReadinessReport(key);
    }
    if (rec.fly.isOpen()) { paintReadinessMenu(key, rec); rec.fly.reposition(); }
  }

  function paintReadinessMenu(key, rec) {
    const report = readinessReports[key];
    if (!report) {
      rec.menu.replaceChildren(Object.assign(document.createElement('div'), { className: 'rp-head', textContent: 'Readiness could not be read.' }));
      return;
    }
    const open = [...rec.menu.querySelectorAll('.rp-more')].map((d) => d.open);
    const body = rec.menu.querySelector('.rp-body');
    const top = body ? body.scrollTop : 0;
    rec.menu.replaceChildren(buildReadinessMenu(key, report));
    rec.menu.querySelectorAll('.rp-more').forEach((d, i) => { if (open[i]) d.open = true; });
    const next = rec.menu.querySelector('.rp-body');
    if (next) next.scrollTop = top;
  }

  function buildReadinessMenu(key, report) {
    const m = readinessMenuModel(report, modelOpts(key));
    const el = (tag, cls, text) => h(document, tag, cls, text);
    const frag = document.createDocumentFragment();

    const head = el('div', 'rp-head');
    const title = el('div', 'rp-title', 'Agent readiness');
    const p = projectByKey(key);
    title.append(el('span', 'rp-sub', p ? p.name : key));
    head.append(title);
    const end = el('div', 'rp-head-end');
    if (LEVEL_WORDS[m.level]) end.append(renderLevelLabel(m.level, { doc: document }));
    const close = el('button', 'btn btn-sm btn-quiet btn-icon rp-close');
    close.append(icon(document, 'x', 14));
    close.type = 'button';
    close.title = 'Close';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', (e) => {
      const rec = readinessRecs().find((r) => r.menu.contains(close));
      if (rec) rec.fly.close(e.detail === 0 ? { refocus: true } : { blur: true });
    });
    end.append(close);
    head.append(end);
    frag.append(head);

    const body = el('div', 'rp-body');
    const sec = (h, note) => { const s = el('div', 'rp-sec'); s.append(el('h3', '', h)); if (note) s.append(el('span', '', note)); return s; };

    body.append(sec('Tools this project uses'));
    for (const t of m.tools) {
      const row = el('div', 'rp-tool');
      const name = el('span', 'rp-tool-n', t.label);
      if (t.reason) name.append(' ', el('small', '', `(${t.reason})`));
      row.append(name);
      if (LEVEL_WORDS[t.level]) row.append(renderLevelLabel(t.level, { doc: document }));
      if (t.detail) row.append(el('span', 'rp-tool-d', t.detail));
      if (t.fix) row.append(el('span', 'rp-tool-f', t.fix));
      if (!t.runs) {
        const btn = el('button', 'btn btn-sm btn-quiet rp-act', 'Not used here');
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const { ok, status, prev } = await setReadinessTool(key, t.name, 'unused');
          if (!ok) { btn.disabled = false; notify({ tone: 'err', title: failedTitle(status, `Could not save. ${t.label} is still judged.`) }); return; }
          await refreshReadiness(key);
          notify({ tone: 'info', title: `${t.label} marked as not used`, key: `readiness-unused-${key}-${t.name}`,
            action: { label: 'Undo', run: async () => { if ((await setReadinessTool(key, t.name, prev)).ok) await refreshReadiness(key); } } });
        });
        row.append(btn);
      }
      body.append(row);
    }
    if (m.notJudged.length) body.append(el('div', 'rp-notjudged', `Not judged: ${m.notJudged.join(', ')}.`));

    body.append(sec('Repository', 'Applies to every tool'));
    const GROUP = { blocker: 'Must fix', warn: 'Should fix', info: 'Advice' };
    const SEV = { blocker: 'sev-critical', warn: 'sev-minor', info: 'sev-suggestion' };
    for (const sev of ['blocker', 'warn', 'info']) {
      for (const c of m.failing[sev]) {
        const row = el('div', `rp-chk ${SEV[sev]}`);
        const chip = el('span', 'issue-sev', GROUP[sev]);
        const ign = el('button', 'btn btn-sm btn-quiet rp-ign', 'Ignore');
        ign.type = 'button';
        ign.addEventListener('click', async () => { if ((await setReadinessIgnore(key, c.id, true)).ok) await refreshReadiness(key, { refresh: true }); });
        row.append(chip, el('span', 'rp-chk-t', c.title), ign);
        if (c.detail) row.append(el('span', 'rp-chk-d', c.detail));
        row.append(el('span', 'rp-chk-f', c.fix));
        body.append(row);
      }
    }

    const box = (lead, text) => {
      const d = el('details', 'rp-more disclosure');
      const s = el('summary');
      s.append(icon(document, lead, 14, `ic rp-lead is-${lead}`), el('span', '', text));
      d.append(s);
      return d;
    };
    const passedBox = box('check', `${m.passed.length} checks pass`);
    const list = el('ul');
    for (const it of m.passed) { const li = el('li'); li.append(el('b', '', it.title), el('span', '', it.detail)); list.append(li); }
    passedBox.append(list);
    body.append(passedBox);

    if (m.ignored.length) {
      const ignBox = box('none', `${m.ignored.length} ignored for this project`);
      const ul = el('ul');
      for (const it of m.ignored) {
        const li = el('li');
        const back = el('button', 'btn btn-sm btn-quiet rp-ign', 'Stop ignoring');
        back.type = 'button';
        back.addEventListener('click', async () => { if ((await setReadinessIgnore(key, it.id, false)).ok) await refreshReadiness(key, { refresh: true }); });
        li.append(el('b', '', it.title), back);
        ul.append(li);
      }
      ignBox.append(ul);
      body.append(ignBox);
    }
    frag.append(body);

    const foot = el('div', 'rp-foot');
    const when = el('span', '', report.checkedAt ? `Checked ${ago(report.checkedAt)}` : '');
    const settings = el('a', '', 'Settings');
    settings.href = `#projects/${key}/settings`;
    settings.addEventListener('click', (e) => { e.preventDefault(); openReadinessSettings(key); });
    const recheck = el('button', 'btn btn-sm', 'Recheck');
    recheck.type = 'button';
    recheck.addEventListener('click', async () => { recheck.disabled = true; await refreshReadiness(key, { refresh: true }); recheck.disabled = false; });
    foot.append(when, el('span', 'rp-sp'));
    for (const [line, cls] of [[m.run.live, 'rp-live-run'], [m.run.lastCheck, 'rp-check-run'], [m.run.lastSetup, 'rp-setup-run']]) {
      if (!line) continue;
      const a = el('a', `rp-run-line ${cls}`, line.text);
      if (line.href) a.href = line.href;
      foot.append(a);
    }
    const acts = el('div', 'rp-acts');
    acts.append(...runButtons(m.run, key, 'rp'), recheck);
    foot.append(settings, acts);
    frag.append(foot);
    return frag;
  }

  const readinessWrites = new Map();
  function queueReadinessWrite(key, fn) {
    const next = (readinessWrites.get(key) || Promise.resolve()).then(fn, fn);
    readinessWrites.set(key, next.catch(() => {}));
    return next;
  }

  function setReadinessIgnore(key, checkId, ignored) {
    const url = `/api/projects/${encodeURIComponent(key)}/settings`;
    return queueReadinessWrite(key, async () => {
      const { ok, data } = await jsonResult('GET', url);
      if (!ok) return { ok };
      const own = data.own && data.own['readiness.ignore'];
      const cur = Array.isArray(own) ? own : [];
      const next = ignored ? [...new Set([...cur, checkId])] : cur.filter((id) => id !== checkId);
      return jsonResult('PATCH', url, { 'readiness.ignore': next.length ? next : null });
    });
  }

  function setReadinessTool(key, engine, value) {
    const url = `/api/projects/${encodeURIComponent(key)}/settings`;
    return queueReadinessWrite(key, async () => {
      const { ok, data } = await jsonResult('GET', url);
      if (!ok) return { ok };
      const own = data.own && data.own['readiness.tools'];
      const cur = own && typeof own === 'object' && !Array.isArray(own) ? { ...own } : {};
      const prev = cur[engine] || 'detect';
      if (value === 'detect') delete cur[engine]; else cur[engine] = value;
      return { ...await jsonResult('PATCH', url, { 'readiness.tools': Object.keys(cur).length ? cur : null }), prev };
    });
  }

  function closeReadinessPopovers() {
    for (const rec of readinessRecs()) if (rec.fly.isOpen()) rec.fly.close();
  }

  let readinessScrollTo = null;
  const settingsCardOf = (key) => [...document.querySelectorAll('.readiness-settings-card')].find((c) => c.dataset.key === key);
  const goToCard = (key) => jumpTo(() => settingsCardOf(key), { field: (c) => c, behavior: 'auto' });
  function openReadinessSettings(key) {
    closeReadinessPopovers();
    const hash = `projects/${key}/settings`;
    if (location.hash === `#${hash}` && settingsCardOf(key)) { goToCard(key); return; }
    readinessScrollTo = key;
    location.hash = hash;
  }

  function buildReadinessSettingsCard(key) {
    const card = document.createElement('section');
    card.className = 'card readiness-settings-card';
    card.dataset.key = key;
    card.tabIndex = -1;
    void fillReadinessCard(card, key);
    return card;
  }

  async function fillReadinessCard(card, key) {
    const mine = (card.rdSeq = (card.rdSeq || 0) + 1);
    const head = document.createElement('div');
    head.className = 'rs-set-head';
    const view = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm btn-quiet rs-view', textContent: 'View report' });
    view.addEventListener('click', () => openReadinessFromCard(key));
    const acts = Object.assign(document.createElement('div'), { className: 'rs-acts' });
    acts.append(view);
    head.append(Object.assign(document.createElement('h3'), { textContent: 'Agent readiness' }), acts);
    const hint = Object.assign(document.createElement('small'), { className: 'hint', textContent: 'Which tools this project uses. Detect lets Worca decide from runs and files.' });
    const msg = Object.assign(document.createElement('small'), { className: 'hint' });
    card.replaceChildren(head, hint);
    const [settings, report] = await Promise.all([
      jsonResult('GET', `/api/projects/${encodeURIComponent(key)}/settings`).then((r) => r.data),
      readinessReports[key] ? Promise.resolve(readinessReports[key]) : fetchReadinessReport(key),
    ]);
    if (mine !== card.rdSeq) return;
    if (report && report.counts) acts.append(...runButtons(readinessMenuModel(report, modelOpts(key)).run, key, 'rs'));
    const CHOICES = [['detect', 'Detect'], ['used', 'Used'], ['unused', 'Not used']];
    for (const [name, e] of Object.entries((report && report.engines) || {})) {
      if (e.level === 'locked') continue;
      const runs = (e.reasons || []).some((r) => r.kind === 'run-engine');
      const row = document.createElement('div');
      row.className = 'rs-row';
      row.append(Object.assign(document.createElement('span'), { className: 'rs-name', textContent: engineLabel(name) }));
      const seg = document.createElement('div');
      seg.className = 'seg seg-sm';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', engineLabel(name));
      for (const [v, label] of CHOICES) {
        const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
        b.setAttribute('aria-pressed', String(e.setting === v));
        b.classList.toggle('on', e.setting === v);
        if (runs && v === 'unused') { b.disabled = true; b.title = 'Runs use this tool'; }
        b.addEventListener('click', async () => {
          if (b.disabled || e.setting === v) return;
          msg.textContent = '';
          const hadFocus = document.activeElement === b;
          const was = [...seg.children].map((x) => x.disabled);
          for (const x of seg.children) x.disabled = true;
          const { ok, status } = await setReadinessTool(key, name, v);
          if (!ok) {
            msg.textContent = failedTitle(status, 'Could not save.', 'It may not have been saved.');
            [...seg.children].forEach((x, i) => { x.disabled = was[i]; });
            if (hadFocus) b.focus();
            return;
          }
          void refreshReadiness(key, { cards: true });
        });
        seg.append(b);
      }
      row.append(seg);
      const finds = e.detectedReason ? `Detect finds: ${e.detectedReason}` : 'Detect finds nothing';
      const judged = e.used ? `Judged: ${LEVEL_WORDS[e.level] || e.level}.` : 'Not judged.';
      row.append(Object.assign(document.createElement('span'), { className: 'rs-find', textContent: runs ? judged : `${finds}. ${judged}` }));
      if (runs) row.append(Object.assign(document.createElement('span'), { className: 'rs-note', textContent: 'Runs use this tool, so it is always judged. To stop, change the Run engine setting.' }));
      card.append(row);
    }
    if (readinessScrollTo === key && card.isConnected) {
      readinessScrollTo = null;
      requestAnimationFrame(() => goToCard(key));
    }
    const own = settings && settings.own && settings.own['readiness.ignore'];
    const ignored = new Set(Array.isArray(own) ? own : []);
    const seen = new Set();
    const checks = ((report && report.checks) || []).filter((c) => !seen.has(c.id) && seen.add(c.id));
    if (!checks.length) hint.textContent = readinessOff ? 'Agent readiness is switched off.' : 'No readiness report yet.';
    else card.append(Object.assign(document.createElement('small'), { className: 'hint rs-skip', textContent: 'Switch a check on to skip it for this project.' }));
    for (const check of checks) {
      const label = document.createElement('label');
      label.className = 'qtune-sw';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'sw-input';
      input.checked = ignored.has(check.id);
      input.setAttribute('aria-label', `Skip ${check.title}`);
      input.addEventListener('change', async () => {
        msg.textContent = '';
        const want = input.checked;
        const { ok, status } = await setReadinessIgnore(key, check.id, want);
        if (ok) {
          void refreshReadiness(key, { refresh: true, cards: false });
        } else {
          input.checked = !want;
          msg.textContent = failedTitle(status, 'Could not save.', 'It may not have been saved.');
        }
      });
      const knob = Object.assign(document.createElement('span'), { className: 'switch' });
      const text = Object.assign(document.createElement('span'), { className: 'qtune-sw-t', textContent: check.title });
      label.append(input, knob, text);
      card.appendChild(label);
    }
    card.appendChild(msg);
  }

  function wire() {
    window.addEventListener('hashchange', closeReadinessPopovers);
  }

  return {
    warmReadiness, refreshReadiness, openReadinessBreakdown, paintReadinessChips, paintReadinessHeadChip,
    openReadinessSettings, buildReadinessSettingsCard, paintMemberChips, onReadinessAdded, onReadinessChanged, refreshReadinessAfterRun, wire,
    get readinessOff() { return readinessOff; },
    destroy: () => window.removeEventListener('hashchange', closeReadinessPopovers),
  };
}
