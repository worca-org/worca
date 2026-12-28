import { STAGE_LABEL, applyFlags, currentFlags, onFlagChange } from './flags.mjs';
import { flagByKey } from '../../src/shared/flags/registry.mjs';
import { escapeHtml as esc } from '../../src/shared/html.mjs';

export function flagRowsHtml(flags) {
  if (!flags.length) return '<p class="hint">No Labs features in this release.</p>';
  return flags.map((f) => {
    const lock = f.locked ? '<p class="flag-row-lock">Locked by WORCA_FLAGS</p>' : '';
    const docs = f.docsUrl ? `<a class="flag-row-docs" href="${esc(f.docsUrl)}" target="_blank" rel="noopener">How it works</a>` : '';
    return `<div class="flag-row" id="flag-row-${f.key}" data-flag-row="${f.key}">`
      + '<div class="flag-row-text">'
      + `<div class="flag-row-title">${esc(f.title)}<span class="badge flag-stage flag-stage-${f.stage}">${esc(STAGE_LABEL[f.stage] || f.stage)}</span></div>`
      + `<p class="flag-row-desc">${esc(f.description)}</p>${lock}${docs}</div>`
      + `<div class="switch${f.on ? ' on' : ''}${f.locked ? ' disabled' : ''}" role="switch" data-flag-switch="${f.key}"`
      + ` tabindex="${f.locked ? -1 : 0}" aria-checked="${f.on}" aria-disabled="${f.locked}" aria-label="${esc(f.title)}"></div>`
      + '</div>';
  }).join('');
}

export function allRowHtml(flags) {
  const free = flags.filter((f) => !f.locked);
  if (!free.length) return '';
  const on = free.every((f) => f.on);
  return '<div class="flag-row flag-row-all" id="flag-row-all">'
    + '<div class="flag-row-text"><div class="flag-row-title">All Labs features</div></div>'
    + `<div class="switch${on ? ' on' : ''}" role="switch" data-flag-all tabindex="0" aria-checked="${on}" aria-label="All Labs features"></div>`
    + '</div>';
}

export function createFlagsView({ host, msgEl = null, resetBtn = null, api, confirm }) {
  const doc = host.ownerDocument;
  let flags = [];
  const say = (text, tone = '') => { if (msgEl) { msgEl.textContent = text; msgEl.className = `form-msg${tone ? ` ${tone}` : ''}`; } };

  function paint({ focusKey = null, sub = '' } = {}) {
    const active = doc.activeElement;
    if (!focusKey && active && host.contains(active) && active.dataset.flagSwitch) focusKey = active.dataset.flagSwitch;
    const allFocused = active && host.contains(active) && active.hasAttribute('data-flag-all');
    host.innerHTML = allRowHtml(flags) + flagRowsHtml(flags);
    applyFlags(Object.fromEntries(flags.map((f) => [f.key, f.on])), doc);
    if (resetBtn) resetBtn.disabled = !flags.some((f) => !f.locked && f.source === 'settings');
    if (allFocused) { host.querySelector('[data-flag-all]')?.focus(); return; }
    const target = focusKey || (flagByKey(sub) ? sub : null);
    if (!target) return;
    const row = host.querySelector(`#flag-row-${target}`);
    if (!row) return;
    if (sub) { row.classList.add('flag-row-target'); row.scrollIntoView?.({ block: 'center' }); }
    row.querySelector('[data-flag-switch]').focus();
  }

  async function load(sub = '') {
    const r = await api('GET');
    if (!r.ok) { say((r.data && r.data.error) || 'Could not load the Labs features.', 'err'); return; }
    flags = Array.isArray(r.data.flags) ? r.data.flags : [];
    say('');
    paint({ sub });
  }

  async function save(body, focusKey = null) {
    const r = await api('PATCH', body);
    if (!r.ok) { say((r.data && r.data.error) || 'Could not save.', 'err'); return; }
    flags = r.data.flags || [];
    say('');
    paint({ focusKey });
  }

  function missing(key, acc = []) {
    for (const r of (flags.find((x) => x.key === key) || {}).requires || []) {
      const f = flags.find((x) => x.key === r);
      if (f && !f.on && !acc.includes(f)) { acc.push(f); missing(r, acc); }
    }
    return acc;
  }

  async function toggle(key) {
    const f = flags.find((x) => x.key === key);
    if (!f || f.locked) return;
    const turnOn = !f.on;
    if (turnOn) {
      const need = missing(key);
      if (need.length && !(await confirm({
        title: `Turn on ${f.title}?`,
        message: `It needs ${need.map((x) => x.title).join(', ')}, which will be turned on too.`,
        confirmLabel: 'Turn on',
      }))) return;
    }
    await save({ [key]: turnOn }, key);
  }

  async function toggleAll() {
    const free = flags.filter((f) => !f.locked);
    if (!free.length) return;
    const turnOn = !free.every((f) => f.on);
    await save(Object.fromEntries(free.map((f) => [f.key, turnOn])));
  }

  async function resetAll() {
    const keys = flags.filter((f) => !f.locked).map((f) => f.key);
    if (!keys.length) return;
    if (!(await confirm({
      title: 'Reset all Labs features?',
      message: 'Every feature goes back to its default. Features locked by WORCA_FLAGS stay as they are.',
      confirmLabel: 'Reset all',
    }))) return;
    await save(Object.fromEntries(keys.map((k) => [k, null])));
  }

  host.addEventListener('click', (e) => {
    if (e.target.closest('[data-flag-all]')) { void toggleAll(); return; }
    const s = e.target.closest('[data-flag-switch]');
    if (s) void toggle(s.dataset.flagSwitch);
  });
  host.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    const all = e.target.closest('[data-flag-all]');
    const s = e.target.closest('[data-flag-switch]');
    if (!all && !s) return;
    e.preventDefault();
    void (all ? toggleAll() : toggle(s.dataset.flagSwitch));
  });
  if (resetBtn) resetBtn.addEventListener('click', () => { void resetAll(); });
  return { load, toggle, toggleAll, resetAll };
}

export function bindFlagSwitch(el, key, { api, msgEl = null, onMsg = null }) {
  const doc = el.ownerDocument;
  const paint = (on) => { el.classList.toggle('on', on); el.setAttribute('aria-checked', String(on)); };
  const lock = () => { el.classList.add('disabled'); el.setAttribute('aria-disabled', 'true'); el.tabIndex = -1; };
  const say = (text, cls = 'form-msg err') => {
    if (msgEl) { msgEl.textContent = text; msgEl.className = text ? cls : 'form-msg'; }
    if (onMsg) onMsg(text, { error: !!text && cls === 'form-msg err' });
  };
  paint(currentFlags(doc)[key] === true);
  const off = onFlagChange(key, paint);
  api('GET').then((r) => {
    const f = r && r.ok && Array.isArray(r.data && r.data.flags) ? r.data.flags.find((x) => x.key === key) : null;
    if (!f) return;
    paint(f.on === true);
    if (f.locked) { lock(); say('Locked by WORCA_FLAGS', 'form-msg'); }
  });
  async function flip() {
    if (el.classList.contains('disabled')) return;
    const want = el.getAttribute('aria-checked') !== 'true';
    paint(want);
    const r = await api('PATCH', { [key]: want });
    if (!r.ok) {
      paint(!want);
      say((r.data && r.data.error) || 'Could not save.');
      if (r.status === 409) lock();
      return;
    }
    say('');
    applyFlags(Object.fromEntries((r.data.flags || []).map((f) => [f.key, f.on])), doc);
  }
  const onKey = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } };
  const native = el.tagName === 'BUTTON';
  el.addEventListener('click', flip);
  if (!native) el.addEventListener('keydown', onKey);
  return () => { off(); el.removeEventListener('click', flip); el.removeEventListener('keydown', onKey); };
}
