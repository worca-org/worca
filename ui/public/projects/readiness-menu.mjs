// ui/public/projects/readiness-menu.mjs — how ready a project is for agents: the chip, its menu with each check, and the card in the
// project's settings.
import { h } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { ago } from '../branch-sync.mjs';
import { createFlyout } from '../side-flyout.mjs';
import { LEVEL_WORDS, readinessMenuModel, renderLevelLabel, renderReadinessChip } from '../readiness-chip.mjs';
import { failedTitle } from '../action-errors.mjs';
import { jumpTo } from '../shell/jump-to.mjs';

// The row summary of a fresh report (the server's summaryOf, report.mjs).
const summaryOfClient = (r) => ({ level: r.level, failingCount: r.counts.mustFix + r.counts.shouldFix, ...r.counts });

export function createReadinessMenu({ deps }) {
  const { state, router, projectByKey } = deps;

  // ---- Agent readiness: a chip per project row, its popover, the ignore list and the per-tool setting ----------
  // The row chip paints from the cache-only `readiness` summary on GET /api/projects. A project with no
  // summary yet is evaluated once per page load (warmReadiness) and the summaries are re-read after.
  // The row chip is status only (the whole row opens the project page); the project page header's chip opens the
  // popover with the final report (GET /api/projects/:key/readiness): only the tools the project uses are
  // judged. `readiness-changed` frames refetch it. Every string in a report is server data: textContent only.
  const readinessReports = {};        // projectKey → last full report
  const readinessHeadChips = new Map();   // projectKey → { chip, menu, fly }: the header chip's popover, reused across repaints
  /** The header chip record of one project, or of all projects. */
  const readinessRecs = (key) => (key ? [readinessHeadChips.get(key)] : [...readinessHeadChips.values()]).filter(Boolean);
  const readinessTried = new Set();   // keys the cold-start warm-up already asked for
  let readinessOff = false;           // GET answered {disabled: true}: no chips, no more asking

  async function fetchReadinessReport(key, { refresh = false } = {}) {
    const { ok, data } = await jsonResult('GET', `/api/projects/${encodeURIComponent(key)}/readiness${refresh ? '?refresh=1' : ''}`);
    if (data && data.disabled) { readinessOff = true; return null; }
    const report = ok && data && data.readiness ? data.readiness : null;
    if (report) readinessReports[key] = report;
    return report;
  }
  function applyReadinessReport(key, report) {
    const p = projectByKey(key);
    if (!p || !report || !report.counts) return;
    p.readiness = summaryOfClient(report);
  }

  async function syncReadinessSummaries() {
    const { data } = await jsonResult('GET', '/api/projects');   // without an answer: keep the summaries we have
    for (const q of Array.isArray(data.projects) ? data.projects : []) {
      const p = q && projectByKey(q.key);
      if (p) p.readiness = q.readiness || null;
    }
  }

  async function warmReadiness() {
    if (readinessOff) return;
    const cold = state.projects.filter((p) => p && p.key && p.exists && !p.readiness && !readinessTried.has(p.key));
    if (!cold.length) return;
    for (const p of cold) readinessTried.add(p.key);
    for (const p of cold) {
      if (readinessOff) break;
      await fetchReadinessReport(p.key);
    }
    if (!readinessOff) await syncReadinessSummaries();
    if (router.currentShownView === 'projects') paintReadinessChips();
  }

  // Re-read one project's report (`refresh` re-evaluates past the server cache) and repaint what shows it:
  // the row chip, the open flyout and the project settings cards (`cards: false` for the card that asked).
  async function refreshReadiness(key, { refresh = false, cards = true } = {}) {
    const report = await fetchReadinessReport(key, { refresh });
    if (!report) return;
    applyReadinessReport(key, report);
    if (router.currentShownView === 'projects') paintReadinessChips();
    if (deps.projDetail && deps.projDetail.key === key) paintReadinessHeadChip(deps.projDetail.screen, key);
    for (const rec of readinessRecs(key)) if (rec.fly.isOpen()) { paintReadinessMenu(key, rec); rec.fly.reposition(); }
    if (cards) for (const card of document.querySelectorAll('.readiness-settings-card')) if (card.dataset.key === key) void fillReadinessCard(card, key);
  }

  // Show one project's page with its report open (the add-project toast's action): the header chip opens it once painted.
  let readinessOpenOnPaint = null;
  function openReadinessBreakdown(key) {
    readinessOpenOnPaint = key;
    if (location.hash === `#projects/${key}` && deps.projDetail && deps.projDetail.key === key) paintReadinessHeadChip(deps.projDetail.screen, key);
    else location.hash = `projects/${key}`;
  }

  // The row chip is status only, like the row's other chips: the row stays a row and the whole of it opens the page. The
  // row names the chip in aria-describedby, so its state is read with the row.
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

  // The chip is the flyout's trigger (createFlyout toggles it on click); the menu lives on <body> and is
  // filled when it opens. One per project for the page's life — createFlyout's document listeners are never removed.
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
    // 'below': under the chip, left-aligned, height limited to the room below; only .rp-body scrolls.
    rec.fly = createFlyout({ doc: document, win: window, trigger: chip, menu, mode: 'below', closeOn, onOpen: () => void openReadinessMenu(key, rec) });
    chip.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      e.stopPropagation();
      chip.click();   // detail 0: createFlyout reads it as a keyboard open
    });
    return rec;
  }

  // The project page header's chip, beside the name: the list row's chip and popover, kept in its own record. A page
  // opened straight from a link has no summary yet: read the report once, then paint.
  function paintReadinessHeadChip(screen, key) {
    const slot = screen && screen.querySelector('.pd-rd-slot');
    if (!slot || !key) return;
    const p = projectByKey(key);
    if (p && !p.readiness && !readinessOff && p.exists && !readinessTried.has(key)) {
      readinessTried.add(key);
      void refreshReadiness(key, { cards: false });
    }
    const fresh = readinessOff ? null : renderReadinessChip(p && p.readiness, { doc: document });
    let rec = readinessHeadChips.get(key);
    if (!fresh) { slot.replaceChildren(); return; }
    if (rec) {
      rec.chip.className = fresh.className;
      rec.chip.title = fresh.title;
      rec.chip.setAttribute('aria-label', fresh.getAttribute('aria-label'));
      rec.chip.replaceChildren(...fresh.childNodes);
    } else {
      rec = newReadinessChip(key, fresh, { closeOn: screen });
      readinessHeadChips.set(key, rec);
    }
    if (rec.chip.parentNode !== slot) slot.replaceChildren(rec.chip);
    // The toast's "See what to add": open once this navigation is over (a hashchange closes every popover).
    if (readinessOpenOnPaint === key) {
      readinessOpenOnPaint = null;
      requestAnimationFrame(() => requestAnimationFrame(() => { if (rec.chip.isConnected) rec.fly.open({ focus: true }); }));
    }
  }

  // The Settings card's "View report": the header chip's popover, opened once this click is over (the flyout closes on
  // a click outside it) and after the header is scrolled into view (it closes on a scroll of the page).
  function openReadinessFromCard(key) {
    const rec = readinessHeadChips.get(key);
    if (!rec || !rec.chip.isConnected) return;
    (rec.chip.closest('.pd-header') || rec.chip).scrollIntoView({ block: 'start' });
    requestAnimationFrame(() => requestAnimationFrame(() => { if (rec.chip.isConnected) rec.fly.open({ focus: true }); }));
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
    // Keep the reader's place across a repaint: which boxes are open and where the body is scrolled.
    const open = [...rec.menu.querySelectorAll('.rp-more')].map((d) => d.open);
    const body = rec.menu.querySelector('.rp-body');
    const top = body ? body.scrollTop : 0;
    rec.menu.replaceChildren(buildReadinessMenu(key, report));
    rec.menu.querySelectorAll('.rp-more').forEach((d, i) => { if (open[i]) d.open = true; });
    const next = rec.menu.querySelector('.rp-body');
    if (next) next.scrollTop = top;
  }

  // The popover: head with the level and "N of M checks pass"; the tools this project uses; one line naming
  // the tools that are not judged; failing repository checks; the passed and ignored boxes; a fixed foot.
  // Every string from the report is server data: textContent only.
  function buildReadinessMenu(key, report) {
    const m = readinessMenuModel(report, { engineLabel });
    const el = (tag, cls, text) => h(document, tag, cls, text);
    const frag = document.createDocumentFragment();

    const head = el('div', 'rp-head');
    const title = el('div', 'rp-title', 'Agent readiness');
    const p = projectByKey(key);
    title.append(el('span', 'rp-sub', p ? p.name : key));
    head.append(title);
    const end = el('div', 'rp-head-end');
    if (LEVEL_WORDS[m.level]) end.append(renderLevelLabel(m.level, { doc: document }));
    // Closes this popover like Escape: a pointer click lets go of focus, a key press hands it back to the chip.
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
      // The run engine is always judged: its "(runs use it)" reason says so, and it gets no button.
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
    // Plain text: the foot's Settings link is the one way to change it.
    if (m.notJudged.length) body.append(el('div', 'rp-notjudged', `Not judged: ${m.notJudged.join(', ')}.`));

    body.append(sec('Repository', 'Applies to every tool'));
    // The shared severity chip (.issue-sev), its tone from the row's .sev-* class.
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
    foot.append(when, el('span', 'rp-sp'), settings, recheck);
    frag.append(foot);
    return frag;
  }

  // The settings PATCH replaces a whole value, so each write reads the list (or map) and writes it back. One chain per
  // project keeps those read-then-write pairs in click order: a second quick click reads what the first one wrote.
  const readinessWrites = new Map();   // projectKey → the tail of its write chain
  function queueReadinessWrite(key, fn) {
    const next = (readinessWrites.get(key) || Promise.resolve()).then(fn, fn);
    readinessWrites.set(key, next.catch(() => {}));
    return next;
  }

  // Add (`ignored`) or drop one check id on the project's own `readiness.ignore` list. Resolves to the
  // PATCH's answer; the other ids on the list, known or not, are kept. A failed read writes nothing.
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

  // Set one tool's readiness choice ('used' | 'unused' | 'detect') on the project's own readiness.tools map.
  // Resolves to the PATCH's answer and `prev`, the choice before it (for Undo); a failed read writes nothing.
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

  // The popovers live on <body>, outside every view: any hash navigation (Back, a link) closes them.
  function closeReadinessPopovers() {
    for (const rec of readinessRecs()) if (rec.fly.isOpen()) rec.fly.close();
  }

  // The project's Settings tab, scrolled to the Agent readiness card once that card has filled (fillReadinessCard).
  let readinessScrollTo = null;
  const settingsCardOf = (key) => [...document.querySelectorAll('.readiness-settings-card')].find((c) => c.dataset.key === key);
  const goToCard = (key) => jumpTo(() => settingsCardOf(key), { field: (c) => c, behavior: 'auto' });
  function openReadinessSettings(key) {
    closeReadinessPopovers();
    const hash = `projects/${key}/settings`;
    // Already on that tab (the header chip's popover): no hashchange will refill the card, so go to it now.
    if (location.hash === `#${hash}` && settingsCardOf(key)) { goToCard(key); return; }
    readinessScrollTo = key;
    location.hash = hash;
  }

  // The project page's Settings tab: a Detect / Used / Not used control per tool, then one switch per check
  // (on = skipped for this project).
  function buildReadinessSettingsCard(key) {
    const card = document.createElement('section');
    card.className = 'card readiness-settings-card';
    card.dataset.key = key;
    card.tabIndex = -1;   // openReadinessSettings focuses it
    void fillReadinessCard(card, key);
    return card;
  }

  async function fillReadinessCard(card, key) {
    const mine = (card.rdSeq = (card.rdSeq || 0) + 1);
    const head = document.createElement('div');
    head.className = 'rs-set-head';
    const view = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm btn-quiet rs-view', textContent: 'View report' });
    view.addEventListener('click', () => openReadinessFromCard(key));
    head.append(Object.assign(document.createElement('h3'), { textContent: 'Agent readiness' }), view);
    const hint = Object.assign(document.createElement('small'), { className: 'hint', textContent: 'Which tools this project uses. Detect lets Worca decide from runs and files.' });
    const msg = Object.assign(document.createElement('small'), { className: 'hint' });
    card.replaceChildren(head, hint);
    const [settings, report] = await Promise.all([
      jsonResult('GET', `/api/projects/${encodeURIComponent(key)}/settings`).then((r) => r.data),
      readinessReports[key] ? Promise.resolve(readinessReports[key]) : fetchReadinessReport(key),
    ]);
    if (mine !== card.rdSeq) return;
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
          const hadFocus = document.activeElement === b;   // before the disable: a browser blurs a disabled button
          const was = [...seg.children].map((x) => x.disabled);
          for (const x of seg.children) x.disabled = true;
          const { ok, status } = await setReadinessTool(key, name, v);
          if (!ok) {
            // Keep the card (a refresh would rebuild it and wipe the message) and hand the buttons back.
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
      // The run engine's note below already says runs use it: its line says only how it is judged.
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

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    window.addEventListener('hashchange', closeReadinessPopovers);
  }

  return {
    warmReadiness, refreshReadiness, openReadinessBreakdown, paintReadinessChips, paintReadinessHeadChip,
    openReadinessSettings, buildReadinessSettingsCard, wire,
    destroy: () => window.removeEventListener('hashchange', closeReadinessPopovers),
  };
}
