import { registerComposerAddon } from './extensions.mjs';
import { homeIcon } from './home-icons.mjs';
import { INTENT_LEADS, splitShapeRole } from '../../../src/shared/intent-leads.mjs';

export const INTENT_ADDON_ID = 'intent';

export const INTENTS = Object.freeze({
  run: Object.freeze({ label: 'New run', icon: 'run', placeholder: 'Describe the task…', lead: INTENT_LEADS.run }),
  workflow: Object.freeze({ label: 'Build workflow', icon: 'workflow', placeholder: 'Describe the workflow…', lead: INTENT_LEADS.workflow }),
  schedule: Object.freeze({ label: 'Schedule a run', icon: 'schedule', placeholder: 'What should run, and when?', lead: INTENT_LEADS.schedule }),
  track: Object.freeze({ label: 'Track a run', icon: 'track', placeholder: 'Which run? Pick one or type its name', lead: INTENT_LEADS.track }),
  diff: Object.freeze({ label: 'Explain a diff', icon: 'diff', placeholder: 'Which run’s changes?', lead: INTENT_LEADS.diff }),
  script: Object.freeze({ label: 'Write a script', icon: 'script', placeholder: 'What should the script check?', lead: INTENT_LEADS.script }),
  away: Object.freeze({ label: 'Step away', icon: 'away', placeholder: "I'm away now", lead: INTENT_LEADS.away, prefill: "I'm away now" }),
  metrics: Object.freeze({ label: 'Team metrics', icon: 'metrics', placeholder: 'Which project or workspace?', lead: INTENT_LEADS.metrics }),
  model: Object.freeze({ label: 'Add a model', icon: 'model', placeholder: 'Which model or endpoint?', lead: INTENT_LEADS.model }),
  workspace: Object.freeze({ label: 'New workspace', icon: 'workspace', placeholder: 'Name it and list its projects', lead: INTENT_LEADS.workspace }),
  remember: Object.freeze({ label: 'Remember something', icon: 'remember', placeholder: 'What should worca remember?', lead: INTENT_LEADS.remember }),
  tasks: Object.freeze({ label: 'Find tasks', icon: 'tasks', placeholder: 'Which tracker, and what to look for?', lead: INTENT_LEADS.tasks }),
});

const known = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(INTENTS, id);
const messageCount = (thread) => (thread && Array.isArray(thread.messages) ? thread.messages.length : 0);

export function workflowLead(workflow) {
  return `Propose a pipeline run of workflow ${workflow.id} ("${workflow.name}") for this task.`;
}

export function intentText(id, text, workflow = null) {
  const body = String(text ?? '').trim();
  if (!known(id)) return body;
  const lead = id === 'run' && workflow ? workflowLead(workflow) : INTENTS[id].lead;
  return body ? `${lead}\n\n${body}` : lead;
}

const asWorkflow = (w) => (w && typeof w.id === 'string' && w.id
  ? Object.freeze({ id: w.id, name: String(w.name || w.id) }) : null);

export function splitIntentLead(text) {
  const s = String(text ?? '');
  const lead = INTENT_LEADS.shape;
  if (s === lead) return { intent: 'shape', text: '' };
  if (s.startsWith(`${lead}\n\n`)) {
    const rest = s.slice(lead.length + 2);
    const role = splitShapeRole(rest);
    return role ? { intent: 'shape', role: role.role, text: role.text } : { intent: 'shape', text: rest };
  }
  return { intent: null, text: s };
}

export function createIntentAddon({ onSend = null } = {}) {
  let current = null;
  let workflow = null;
  const key = () => (current == null ? null : `${current}|${workflow ? workflow.id : ''}`);
  let pending = null;
  const mounts = new Set();
  const subscribers = new Set();
  const sendSubscribers = new Set();
  const changed = () => {
    for (const fn of [...subscribers]) { try { fn(); } catch {} }
  };

  function set(id, { focus = true, workflow: wf = null } = {}) {
    if (!known(id)) return false;
    current = id;
    workflow = id === 'run' ? asWorkflow(wf) : null;
    pending = null;
    for (const m of mounts) m.paint(focus);
    changed();
    return true;
  }
  function clear({ focus = false } = {}) {
    pending = null;
    if (current == null) return;
    current = null;
    workflow = null;
    for (const m of mounts) m.paint(focus);
    changed();
  }
  function leave() {
    if (!pending) clear();
  }

  function mount(leadEl, ctx = {}) {
    const doc = ctx.doc || leadEl.ownerDocument;
    const call = (name, ...args) => (typeof ctx[name] === 'function' ? ctx[name](...args) : undefined);
    const chip = doc.createElement('span');
    chip.className = 'chat-intent';
    const ic = doc.createElement('span');
    ic.className = 'chat-intent-ic';
    const label = doc.createElement('span');
    label.className = 'chat-intent-l';
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'chat-intent-x';
    x.appendChild(homeIcon(doc, 'x', 12));
    chip.append(ic, label, x);

    const composer = typeof leadEl.closest === 'function' ? leadEl.closest('.ask-composer') : null;
    const input = (composer && composer.querySelector('.ask-input')) || doc.querySelector('[data-chat-page] .ask-input');
    const page = (typeof leadEl.closest === 'function' && leadEl.closest('[data-chat-page]')) || doc.querySelector('[data-chat-page]');
    const onHome = () => !page || page.dataset.view === 'home';
    let shown = null;
    let mine = null;

    function own(text) {
      mine = text;
      call('setPlaceholder', text);
    }
    function release() {
      if (mine == null) return;
      const ours = !input || input.placeholder === mine;
      mine = null;
      if (ours) call('setPlaceholder', null);
    }
    function paint(focus) {
      if (key() !== shown) {
        shown = key();
        if (current) {
          const it = INTENTS[current];
          const name = workflow ? workflow.name : it.label;
          chip.dataset.intent = current;
          ic.replaceChildren(homeIcon(doc, workflow ? 'workflow' : it.icon, 14));
          label.textContent = name;
          x.setAttribute('aria-label', `Remove ${name}`);
          x.title = `Remove ${name}`;
          if (chip.parentNode !== leadEl) leadEl.appendChild(chip);
          own(it.placeholder);
          call('announce', name);
        } else {
          chip.remove();
          delete chip.dataset.intent;
          release();
        }
      }
      if (focus) call('focus');
    }
    x.addEventListener('click', () => clear({ focus: true }));
    const onKey = (e) => {
      if (e.key !== 'Backspace' || current == null || e.isComposing) return;
      if (!e.target || e.target.value !== '') return;
      e.preventDefault();
      clear();
    };
    if (input) input.addEventListener('keydown', onKey);
    const onNewChat = (e) => {
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('[data-ask-new-btn]')) clear();
    };
    if (page) page.addEventListener('click', onNewChat, true);
    const view = doc.defaultView;
    const onHash = (e) => {
      if (!pending) return;
      const m = /#chat\/(ask_[0-9a-f]{8})(?:[/?]|$)/.exec(String((e && e.oldURL) || ''));
      if (m && (call('threadId') || null) !== m[1]) clear();
    };
    if (view && typeof view.addEventListener === 'function') view.addEventListener('hashchange', onHash);

    const handle = {
      paint,
      update(thread) {
        if (pending) { if (messageCount(thread) > pending.count) clear(); }
        else if (current != null && !onHome()) clear();
      },
      beforeSend() { return false; },
      transformSend(text) {
        if (typeof onSend === 'function') {
          try { onSend(); } catch {}
        }
        for (const fn of [...sendSubscribers]) { try { fn({ field: input }); } catch {} }
        if (current == null) return text;
        if (!pending) pending = { count: messageCount(call('thread')) };
        return intentText(current, text, workflow);
      },
      destroy() {
        if (input) input.removeEventListener('keydown', onKey);
        if (page) page.removeEventListener('click', onNewChat, true);
        if (view && typeof view.removeEventListener === 'function') view.removeEventListener('hashchange', onHash);
        chip.remove();
        mounts.delete(handle);
      },
    };
    mounts.add(handle);
    if (current) paint(false);
    return handle;
  }

  function onChange(fn) {
    subscribers.add(fn);
    return () => { subscribers.delete(fn); };
  }

  function subscribeSend(fn) {
    sendSubscribers.add(fn);
    return () => { sendSubscribers.delete(fn); };
  }

  return { addon: Object.freeze({ id: INTENT_ADDON_ID, mount }), set, clear, leave, onChange, onSend: subscribeSend,
    current: () => current, workflow: () => workflow };
}

export function installIntentAddon(opts = {}) {
  const ctl = createIntentAddon(opts);
  registerComposerAddon(ctl.addon);
  return ctl;
}
