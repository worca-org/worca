import { formatCountdown, zonedToUtc, zonedParts, isValidTimeZone } from '../../src/shared/schedule/recurrence.mjs';
import { hx } from './dom.mjs';
import { guardModal } from './modal-guard.mjs';
import { layoutDialog } from './dialog-layout.mjs';
import { whenLabel } from './runs-list.mjs';
import { makeButton } from './button.mjs';

const KINDS = [['time', 'At a time'], ['after', 'After a run']];
const AFTER_STATE_WORD = { running: 'running', starting: 'starting', created: 'starting', pausing: 'pausing', paused: 'paused',
  scheduled: 'scheduled', firing: 'starting', missed: 'missed', fired: 'starting',
  done: 'finished', error: 'ended with an error', stopped: 'stopped', interrupted: 'interrupted, waits for a Resume', canceled: 'canceled',
  failed: 'could not start', skipped: 'skipped' };
const GRACE_CHOICES = [[30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [360, '6 hours'], [720, '12 hours'], [1440, '24 hours']];
const pad = (n) => String(n).padStart(2, '0');

export function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

const h = (tag, props, ...kids) => hx(document, tag, props, ...kids);

function selectEl(id, options, value, label) {
  const sel = h('select', { id, class: 'select', 'aria-label': label });
  for (const [v, text] of options) sel.append(h('option', { value: String(v), text }));
  sel.value = String(value);
  return h('div', { class: 'select-wrap' }, sel);
}

let openSheet = null;

export function closeScheduleSheet() {
  if (openSheet) openSheet(null);
}

export function openScheduleSheet({
  allowAfter = true, candidates = null,
  initial = {}, defaults = { graceMin: 360, ifMissed: 'run' },
  runTitle = '', warning = '', heading: headingOverride = '', confirmLabel: confirmOverride = '', engine = null,
} = {}) {
  closeScheduleSheet();
  return new Promise((resolve) => {
    let tz = browserTimeZone();
    const now = Date.now();
    const startMs = initial.scheduledFor ? Date.parse(initial.scheduledFor) : null;
    const seedParts = zonedParts(startMs && startMs > now ? startMs : now + 86400000, tz);
    const showKind = allowAfter && typeof candidates === 'function';
    const state = {
      date: `${seedParts.y}-${pad(seedParts.m)}-${pad(seedParts.d)}`,
      time: startMs && startMs > now ? `${pad(seedParts.hh)}:${pad(seedParts.mm)}` : '02:00',
      ifMissed: initial.ifMissed || defaults.ifMissed,
      graceMin: initial.graceMin ?? defaults.graceMin,
      kind: showKind && initial.after ? 'after' : 'time',
      after: initial.after || null, afterAny: initial.afterPolicy === 'any', cands: null, candsLoading: false, candsError: '',
    };

    const heading = headingOverride || (showKind ? 'Change when it starts' : 'Change time');
    const confirmLabel = confirmOverride || 'Save';

    const kindSeg = h('div', { class: 'seg sched-kind', role: 'group', 'aria-label': 'Start it' });
    for (const [key, label] of KINDS) kindSeg.append(h('button', { type: 'button', 'data-kind': key, text: label }));

    const quick = h('div', { class: 'sched-quick' });
    const dateIn = h('input', { type: 'date', id: 'sched-date', class: 'input', 'aria-label': 'Date' });
    const timeIn = h('input', { type: 'time', id: 'sched-time', class: 'input', 'aria-label': 'Time' });
    const onceRow = h('div', { class: 'field-grid-2 sched-once' },
      h('div', { class: 'field field-compact' }, h('label', { for: 'sched-date', text: 'Date' }), dateIn),
      h('div', { class: 'field field-compact sched-time-field' }, h('label', { for: 'sched-time', text: 'Time' }), timeIn));

    const afterSel = h('select', { id: 'sched-after', class: 'select', 'aria-label': 'The run to wait for' });
    const afterAny = h('div', { class: 'switch', id: 'sched-after-any', role: 'switch', tabindex: '0', 'aria-checked': 'false', 'aria-label': 'Start even if it fails or is stopped' });
    const afterRow = h('div', { class: 'sched-after' },
      h('div', { class: 'field field-compact' }, h('label', { for: 'sched-after', text: 'After' }), h('div', { class: 'select-wrap' }, afterSel)),
      h('div', { class: 'field field-compact switch-row' }, afterAny, h('span', { class: 'txt', text: 'Start even if it fails or is stopped' })));

    const sentence = h('div', { class: 'sched-sentence', 'aria-live': 'polite' });
    const tzLine = h('div', { class: 'sched-tz' });
    const tzIn = h('input', { type: 'text', id: 'sched-tz', class: 'input', spellcheck: 'false', list: 'sched-tz-list', 'aria-label': 'Timezone', hidden: true });
    const tzList = h('datalist', { id: 'sched-tz-list' });
    try { for (const z of Intl.supportedValuesOf('timeZone')) tzList.append(h('option', { value: z })); } catch {}

    const missedSel = selectEl('sched-missed', [['run', 'Start it late'], ['skip', 'Skip it']], state.ifMissed, 'If Worca is not running at that time');
    const graceSel = selectEl('sched-grace', GRACE_CHOICES.some(([m]) => m === state.graceMin) ? GRACE_CHOICES : [...GRACE_CHOICES, [state.graceMin, `${state.graceMin} minutes`]], state.graceMin, 'At most this late');
    const graceField = h('div', { class: 'field field-compact' }, h('label', { for: 'sched-grace', text: 'At most this late' }), graceSel);
    const missedRow = h('div', { class: 'field-grid-2' },
      h('div', { class: 'field field-compact' }, h('label', { for: 'sched-missed', text: 'If Worca is not running then' }), missedSel),
      graceField);

    const engineSel = engine ? selectEl('sched-engine', engine.choices, engine.value, 'Resume on') : null;
    const engineRow = engineSel ? h('div', { class: 'field field-compact' }, h('label', { for: 'sched-engine', text: 'Resume on' }), engineSel) : null;

    const err = h('div', { class: 'hint err sched-err', hidden: true });
    const cancelBtn = makeButton(document, { label: 'Cancel', hook: 'sched-cancel' });
    const okBtn = makeButton(document, { label: confirmLabel, variant: 'primary', hook: 'sched-ok' });

    const head = h('div', { class: 'card-head' }, h('h2', { id: 'sched-title', text: heading }));
    const runTitleEl = runTitle ? h('div', { class: 'sched-run-title', text: runTitle }) : null;
    const actions = h('div', { class: 'confirm-actions' }, cancelBtn, okBtn);
    const card = h('div', { class: 'card sched-card' },
      head, runTitleEl,
      showKind ? kindSeg : null,
      quick, onceRow, showKind ? afterRow : null,
      sentence, tzLine, tzIn, tzList,
      missedRow, engineRow,
      h('small', { class: 'hint sched-note', text: 'A scheduled run starts only while Worca is running and this computer is awake.' }),
      warning ? h('div', { class: 'hint warn hint-box sched-warn', text: warning }) : null,
      err, actions);
    layoutDialog(card, { head: [head, runTitleEl], foot: [err, actions] });
    const modal = h('div', { id: 'schedule-modal', class: 'viewer-modal confirm-modal sched-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sched-title' }, card);

    dateIn.value = state.date; timeIn.value = state.time; tzIn.value = tz;

    const onceInstant = () => {
      const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(state.date);
      const t = /^(\d{1,2}):(\d{2})$/.exec(state.time);
      if (!d || !t) return null;
      return zonedToUtc({ y: +d[1], m: +d[2], d: +d[3], hh: +t[1], mm: +t[2] }, tz);
    };

    const quickChoices = () => {
      const p = zonedParts(Date.now(), tz);
      const at = (addDays, hh, mm = 0) => {
        const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + addDays));
        return { date: `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`, time: `${pad(hh)}:${pad(mm)}` };
      };
      const inHour = zonedParts(Date.now() + 3600000, tz);
      const out = [['In 1 hour', { date: `${inHour.y}-${pad(inHour.m)}-${pad(inHour.d)}`, time: `${pad(inHour.hh)}:${pad(inHour.mm)}` }]];
      out.push(p.hh < 22 ? ['Today 22:00', at(0, 22)] : ['Tomorrow 22:00', at(1, 22)]);
      out.push(['Tomorrow 02:00', at(1, 2)]);
      const dow = (new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() + 6) % 7;
      out.push(['Monday 06:00', at(((7 - dow) % 7) || 7, 6)]);
      const ms = (v) => zonedToUtc({ y: +v.date.slice(0, 4), m: +v.date.slice(5, 7), d: +v.date.slice(8, 10), hh: +v.time.slice(0, 2), mm: +v.time.slice(3, 5) }, tz);
      return out.sort((a, b) => ms(a[1]) - ms(b[1]));
    };

    const afterKey = (a) => (a ? `${a.kind}:${a.id}` : '');
    function fillAfter() {
      const c = state.cands || { runs: [], tickets: [] };
      afterSel.replaceChildren();
      const running = h('optgroup', { label: 'Running' });
      for (const r of c.runs) running.append(h('option', { value: `pipeline:${r.pipelineId}`, text: `${r.title || r.pipelineId} · ${AFTER_STATE_WORD[r.status] || r.status}` }));
      const scheduled = h('optgroup', { label: 'Scheduled' });
      for (const t of c.tickets) scheduled.append(h('option', { value: `ticket:${t.id}`, text: `${t.title || t.id.slice(0, 8)} · ${t.after ? 'after another run' : (AFTER_STATE_WORD[t.status] || t.status)}` }));
      if (c.runs.length) afterSel.append(running);
      if (c.tickets.length) afterSel.append(scheduled);
      const all = [...c.runs.map((r) => ({ kind: 'pipeline', id: r.pipelineId, title: r.title || r.pipelineId, status: r.status })),
                   ...c.tickets.map((t) => ({ kind: 'ticket', id: t.id, title: t.title || t.id.slice(0, 8), status: t.status }))];
      const keep = state.after && all.find((a) => afterKey(a) === afterKey(state.after));
      if (state.after && !keep) {
        const a = { kind: state.after.kind, id: state.after.id, title: state.after.title || state.after.id, status: state.after.status || null };
        const current = h('optgroup', { label: 'Current' });
        current.append(h('option', { value: afterKey(a), text: `${a.title}${a.status ? ` · ${AFTER_STATE_WORD[a.status] || a.status}` : ''}` }));
        afterSel.prepend(current);
        all.unshift(a);
      }
      state.after = keep || all[0] || null;
      if (state.after) afterSel.value = afterKey(state.after);
      afterSel._all = all;
    }
    function loadCandidates() {
      if (state.cands || state.candsLoading || !candidates) return;
      state.candsLoading = true;
      Promise.resolve().then(candidates).then((c) => { state.cands = { runs: c && Array.isArray(c.runs) ? c.runs : [], tickets: c && Array.isArray(c.tickets) ? c.tickets : [] }; })
        .catch(() => { state.cands = { runs: [], tickets: [] }; state.candsError = 'The list of runs could not be loaded.'; })
        .then(() => { state.candsLoading = false; guard.fill(() => { fillAfter(); paint(); }); });
    }

    function paint() {
      const after = state.kind === 'after'; if (after) loadCandidates();
      for (const b of kindSeg.querySelectorAll('button')) { const on = b.dataset.kind === state.kind; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
      quick.hidden = after;
      quick.replaceChildren(...(!after ? quickChoices().map(([label, v]) => {
        const b = h('button', { type: 'button', class: 'filter-chip sched-chip', text: label });
        if (v.date === state.date && v.time === state.time) b.classList.add('on');
        b.addEventListener('click', () => { state.date = v.date; state.time = v.time; dateIn.value = v.date; timeIn.value = v.time; paint(); });
        return b;
      }) : []));
      onceRow.hidden = after;
      afterRow.hidden = !after;
      missedRow.hidden = after;
      afterAny.classList.toggle('on', state.afterAny); afterAny.setAttribute('aria-checked', state.afterAny ? 'true' : 'false');
      graceField.hidden = state.ifMissed !== 'run';

      let problem = '';
      if (after) {
        if (!state.cands) problem = '';
        else if (state.candsError) problem = state.candsError;
        else if (!state.after) problem = 'Nothing is running or scheduled for this project.';
        sentence.replaceChildren(
          h('b', { text: state.after ? `After ‘${state.after.title}’ finishes` : 'After a run' }),
          h('div', { class: 'sched-next', text: state.after && state.after.status ? `${state.after.title} is ${AFTER_STATE_WORD[state.after.status] || state.after.status}` : '' }));
      } else {
        const ms = onceInstant();
        if (ms == null) problem = 'Pick a date and a time.';
        else if (ms <= Date.now()) problem = 'That time is already in the past.';
        sentence.replaceChildren(
          h('b', { text: ms == null ? 'Once' : `Once, on ${whenLabel(ms, Date.now(), tz)}` }),
          h('div', { class: 'sched-next', text: ms != null && ms > Date.now() ? `Starts in ${formatCountdown(ms - Date.now())}` : '' }));
      }
      sentence.classList.toggle('bad', !!problem);
      if (after) tzIn.hidden = true;
      tzLine.hidden = after;
      tzLine.replaceChildren(h('span', { text: `${tz} time` }), ' ',
        h('button', { type: 'button', class: 'link-btn link-btn-sm sched-tz-change', text: tzIn.hidden ? 'Change' : 'Done' }));
      tzLine.querySelector('button').addEventListener('click', () => {
        tzIn.hidden = !tzIn.hidden;
        if (!tzIn.hidden) { tzIn.value = tz; tzIn.focus(); tzIn.select(); }
        paint();
      });
      err.hidden = !problem; err.textContent = problem;
      okBtn.disabled = !!problem || (after && !state.cands);
    }

    const bind = (node, key) => node.addEventListener('input', () => { state[key] = node.value; paint(); });
    bind(dateIn, 'date'); bind(timeIn, 'time');
    const bindSel = (wrap, key, conv = (v) => v) => wrap.firstChild.addEventListener('change', () => { state[key] = conv(wrap.firstChild.value); paint(); });
    bindSel(missedSel, 'ifMissed');
    bindSel(graceSel, 'graceMin', Number);
    kindSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-kind]');
      if (!b || b.dataset.kind === state.kind) return;
      state.kind = b.dataset.kind; paint();
    });
    afterSel.addEventListener('change', () => { state.after = (afterSel._all || []).find((a) => afterKey(a) === afterSel.value) || null; paint(); });
    const flipAny = () => { state.afterAny = !state.afterAny; paint(); };
    afterAny.addEventListener('click', flipAny);
    afterAny.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flipAny(); } });
    tzIn.addEventListener('change', () => { if (isValidTimeZone(tzIn.value.trim())) { tz = tzIn.value.trim(); tzIn.hidden = true; } paint(); });

    const prevFocus = document.activeElement;
    const tick = setInterval(paint, 30000);
    function finish(result) {
      clearInterval(tick);
      if (result && engineSel && engineSel.firstChild.value !== engine.choices[0][0]) result = { ...result, engine: engineSel.firstChild.value };
      modal.remove();
      openSheet = null;
      if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus(); } catch {} }
      resolve(result);
    }
    cancelBtn.addEventListener('click', () => finish(null));
    okBtn.addEventListener('click', () => {
      if (state.kind === 'after') {
        if (!state.after) return paint();
        return finish({ after: { kind: state.after.kind, id: state.after.id, title: state.after.title }, afterPolicy: state.afterAny ? 'any' : 'done' });
      }
      const ms = onceInstant();
      if (ms == null || ms <= Date.now()) return paint();
      finish({ scheduledFor: new Date(ms).toISOString(), ifMissed: state.ifMissed, graceMin: state.graceMin });
    });

    openSheet = finish;
    document.body.append(modal);
    const anyAtOpen = state.afterAny;
    const guard = guardModal(modal, { kind: 'form', close: () => finish(null), isDirty: () => guard.changed() || state.afterAny !== anyAtOpen });
    paint();
    guard.opened();
    (showKind ? kindSeg.querySelector('button.on') : dateIn)?.focus();
  });
}
