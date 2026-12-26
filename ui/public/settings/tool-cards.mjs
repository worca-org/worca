// ui/public/settings/tool-cards.mjs — Settings › Runs: Actions (ports, the editor and the terminal to open) and where a run executes.
import { jsonResult, refusalText } from '../http.mjs';
import { fieldError } from '../feedback.mjs';
import { execEnvLabel, setExecEnvSelectValue } from '../exec-envs.mjs';
import { paintExecEnvCardBackend, paintExecEnvCardValues, readExecEnvCard } from '../exec-env-settings-card.mjs';

// What the field takes: ONE program, run as `<program> <checkout folder>` (no shell). Umbrella terms, no product names.
const ACT_DETECT_MISSING = {
  editor: 'No editor was found on this machine. Enter the command or full path of an IDE or code editor that opens a folder.',
  terminal: 'No terminal was found on this machine. Enter the command or full path of a terminal app that opens in a folder.',
};
const ACT_OS_NAME = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const ACT_BROWSE = '__browse__';   // the dropdown's Browse… entry (an app path never looks like this)
/** The card's values, or null when a check failed (the field already says why). */
function readActionsSettingsForm() {
  const val = (id) => (document.getElementById(id)?.value ?? '').trim();
  const num = (id) => (val(id) === '' ? null : Number(val(id)));   // blank -> null clears the key
  const form = { keep: val('act-keep') || 'never', portLow: num('act-port-low'), portHigh: num('act-port-high'),
    editor: val('act-editor'), terminal: val('act-terminal'), maxCheckouts: num('act-max') };
  const pp = document.getElementById('act-preview-ports');
  if (pp && !pp.disabled) form.previewPorts = pp.value === 'range' ? 'range' : 'all';
  if (form.portLow != null && form.portHigh != null && form.portLow > form.portHigh) {
    fieldError([document.getElementById('act-port-low'), document.getElementById('act-port-high')], 'The low port can’t be higher than the high port.');
    return null;
  }
  return form;
}

// Settings › Runs › Execution environment (exec-env-settings-card.mjs). No team layer: null clears each key.
const execEnvCard = () => document.getElementById('e2b-settings-card');

export function createToolCards({ deps }) {
  const { settingsCardPainted, settingsCardDirty, setPreviewPortGate, mountSettingsCard, paintExecEnvStatus } = deps;

  // ---- Settings › Runs › Actions ----
  function paintActionsSettings(data) {
    setPreviewPortGate(data);
    const a = (data && data.actions) || {};
    const set = (id, v) => { const n = document.getElementById(id); if (n) n.value = v ?? ''; };
    set('act-keep', a.keep || 'never');
    set('act-port-low', a.portLow);
    set('act-port-high', a.portHigh);
    set('act-editor', a.editor);
    set('act-terminal', a.terminal);
    set('act-max', a.maxCheckouts);
    // Preview ports (Browser tab): the effective mode comes from actionsGate — a hosted Worca locks it to the range.
    const gate = (data && data.actionsGate) || {};
    const pp = document.getElementById('act-preview-ports');
    if (pp) {
      pp.value = gate.previewPortsLocked ? 'range' : (a.previewPorts === 'range' ? 'range' : 'all');
      pp.disabled = !!gate.previewPortsLocked;
    }
    const ppNote = document.getElementById('act-preview-ports-note');
    if (ppNote) ppNote.textContent = gate.previewPortsLocked ? 'This hosted Worca previews only the Actions range and running Actions.' : '';
    actionsDetected = (data && data.actionsDetected) || {};
    // A save answers with actionsWarnings (a program Worca cannot find): amber on that field until it changes.
    for (const key of ['editor', 'terminal']) {
      const warn = data && data.actionsWarnings && data.actionsWarnings[key];
      if (warn) actionsFieldMsg[key] = { kind: 'warn', text: warn }; else delete actionsFieldMsg[key];
      paintActionsDetectNote(key);
    }
    void loadActionsLaunchers();
    settingsCardPainted('act-save');
  }
  // Blank Editor / Terminal fall back to detection: the placeholder and the note say what it found, so a
  // blank field never claims "detected" when nothing was (the run page then says "No editor was found").
  let actionsDetected = {};
  const actionsFieldMsg = {};   // editor | terminal -> { kind: ok | warn | err, text }: a Try result or a save warning, until the field changes
  let actionsLaunchers = null;  // GET /api/actions/launchers (what "Choose…" lists, the hover examples), loaded once
  function paintActionsDetectNote(key) {
    const input = document.getElementById(`act-${key}`);
    const note = document.getElementById(`act-${key}-note`);
    if (!input || !note) return;
    const label = actionsDetected[key] || null;
    input.placeholder = label ? `${label} (detected)` : 'None found on this machine';
    note.classList.remove('ok', 'warn', 'err');
    const msg = actionsFieldMsg[key];
    if (msg) { note.textContent = msg.text; note.classList.add(msg.kind); note.hidden = false; return; }
    note.textContent = input.value.trim() ? '' : label ? `Left blank, Worca uses ${label}.` : ACT_DETECT_MISSING[key];
    note.hidden = !note.textContent;
  }
  /** A picked app (a found one, or Browse…) fills the field with its command line. */
  function useActionsLine(key, label, line) {
    const input = document.getElementById(`act-${key}`);
    if (!input) return;
    input.value = line;
    // Why: Setting .value fires no input event: without the refresh, Save stays greyed out after a pick.
    settingsCardDirty('act-save')?.refresh();          // a write without an event (Browse… lands here after an await)
    actionsFieldMsg[key] = { kind: 'ok', text: `Picked ${label}. Try checks that it opens a folder; Save keeps it.` };
    paintActionsDetectNote(key);
    input.focus();
  }
  /** The dropdown lists what is installed on the machine that runs the command (the server), and the ⓘ shows
   *  that machine's examples: a Windows browser on a Mac server gets the macOS forms. */
  async function loadActionsLaunchers() {
    if (actionsLaunchers) return actionsLaunchers;
    const { ok, data } = await jsonResult('GET', '/api/actions/launchers');
    if (!ok || !Array.isArray(data.editor)) return null;   // refused, lost or unreadable: the next look asks again
    actionsLaunchers = data;
    for (const key of ['editor', 'terminal']) {
      const sel = document.getElementById(`act-${key}-choose`);
      if (sel) {
        // The closed dropdown shows its label through a hidden placeholder, so the first real entry (Browse…)
        // can be picked like any other: picking the entry that is already selected fires no change.
        const opt = (label, value) => Object.assign(document.createElement('option'), { textContent: label, value });
        const label = actionsLaunchers.browse ? 'Browse…' : 'Pick an app';
        const ph = opt(label, ''); ph.hidden = true; ph.disabled = true; ph.selected = true;
        const items = [ph];
        if (actionsLaunchers.browse) items.push(opt('Browse…', ACT_BROWSE));
        const found = actionsLaunchers[key] || [];
        const group = document.createElement('optgroup');
        group.label = found.length ? 'Found on this machine' : `No ${key} found on this machine`;
        for (const f of found) group.append(opt(f.label, f.line));
        items.push(group);
        sel.replaceChildren(...items);
        sel.value = '';
      }
      const tip = document.getElementById(`act-${key}-tip`);
      const ex = (actionsLaunchers.examples || {})[key] || [];
      if (tip && ex.length) {
        tip.dataset.base ??= tip.textContent.trim();
        const os = ACT_OS_NAME[actionsLaunchers.platform] || actionsLaunchers.platform;
        tip.replaceChildren(document.createTextNode(tip.dataset.base), document.createElement('br'), document.createElement('br'),
          document.createTextNode(`Examples on ${os}:`));
        for (const line of ex) tip.append(document.createElement('br'), Object.assign(document.createElement('code'), { textContent: line }));
      }
    }
    return actionsLaunchers;
  }
  function paintE2bSettings(data) {
    // Why: Through .value, a saved sandbox the list lacks reads as '': the
    // next Save clears it, and runs lose their sandbox.
    setExecEnvSelectValue(document.getElementById('e2b-exec-env'), data?.execEnv);
    paintExecEnvCardValues(execEnvCard(), data);
    paintExecEnvCardSelection();
    settingsCardPainted('e2b-settings-save');
  }
  function paintExecEnvCardSelection() {
    const v = document.getElementById('e2b-exec-env')?.value || 'local';
    paintExecEnvCardBackend(execEnvCard(), v, { label: execEnvLabel(v) });
    paintExecEnvStatus();
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    for (const key of ['editor', 'terminal']) {
      const input = document.getElementById(`act-${key}`);
      input?.addEventListener('input', () => { delete actionsFieldMsg[key]; paintActionsDetectNote(key); });
      // The dropdown: a found app fills its command line; Browse… opens the system's app picker on the machine
      // that runs Worca, and the pick comes back as a command line too.
      document.getElementById(`act-${key}-choose`)?.addEventListener('change', async (e) => {
        const sel = e.target;
        const value = sel.value;
        sel.value = '';                                   // back to the label, so any entry can be picked again
        if (!value) return;
        if (value !== ACT_BROWSE) {
          const f = ((actionsLaunchers || {})[key] || []).find((x) => x.line === value);
          useActionsLine(key, f ? f.label : 'the app', value);
          return;
        }
        sel.disabled = true;
        try {
          const { ok, status, data: j } = await jsonResult('POST', '/api/actions/launchers/browse', { kind: key });
          if (!ok) actionsFieldMsg[key] = { kind: 'err', text: refusalText(status, j, 'GET') };   // a picker stores nothing
          else if (j.status === 'picked') { useActionsLine(key, j.label, j.line); return; }
          else if (j.status === 'busy') actionsFieldMsg[key] = { kind: 'warn', text: 'A picker is already open on this machine. Finish or cancel it first.' };
          else if (j.status === 'unsupported') actionsFieldMsg[key] = { kind: 'warn', text: 'No app picker can open on this machine. Pick a found app or type the command.' };
        } finally {
          sel.disabled = false;
          paintActionsDetectNote(key);
        }
      });
      // Try: run what is typed (or the detected default) on the home folder, and say what happened on the field.
      document.getElementById(`act-${key}-try`)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const line = (input?.value || '').trim();
        btn.disabled = true;
        btn.textContent = 'Trying…';
        try {
          const { ok, status, data: j } = await jsonResult('POST', '/api/actions/launchers/try', { kind: key, line });
          const what = line ? 'It' : (actionsDetected[key] || `The detected ${key}`);
          actionsFieldMsg[key] = ok ? { kind: 'ok', text: `${what} opened your home folder as a test.${line ? ' Save to keep it.' : ''}` }
            : { kind: 'err', text: j.error ? `It did not open: ${j.error}` : refusalText(status, j, 'GET') };
        } finally {
          btn.disabled = false;
          btn.textContent = 'Try';
          paintActionsDetectNote(key);
        }
      });
    }
    mountSettingsCard({ card: 'actions-settings-card', save: 'act-save', reset: 'act-reset',
      read: () => { const actions = readActionsSettingsForm(); return actions && { actions }; },
      clear: () => ({ actions: { keep: null, portLow: null, portHigh: null, editor: null, terminal: null, maxCheckouts: null, previewPorts: null } }),
      paint: paintActionsSettings });
    mountSettingsCard({ card: 'e2b-settings-card', save: 'e2b-settings-save', read: () => readExecEnvCard(execEnvCard()), paint: paintE2bSettings });
    document.getElementById('e2b-exec-env')?.addEventListener('change', (e) => { e.target.dataset.want = e.target.value; paintExecEnvCardSelection(); });
  }

  return {
    paintActionsSettings, paintE2bSettings, paintExecEnvCardSelection, wire,
  };
}
