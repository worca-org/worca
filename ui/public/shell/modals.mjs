// ui/public/shell/modals.mjs — the page's one confirm dialog (#confirm-modal) and its prompt twin. A new question replaces the one
// on screen, which then answers "no".
import { guardModal } from '../modal-guard.mjs';

export function createModals({ host: el }) {
  // ---- Reusable confirm / prompt modal ---------------------------------------
  // One shell, two public entry points:
  //   confirmModal(opts) -> Promise<boolean>, or Promise<{ok, checked}> when
  //     opts.checkbox is given, or Promise<{ok, choice}> when opts.choices is given.
  //   promptModal(opts)  -> Promise<object|null> keyed by field id. This is what
  //     replaced window.prompt: it takes an ARRAY of fields, so the two places
  //     that used to fire two blocking prompts back to back (name + domain,
  //     profile id + label) now ask once.
  // opts.danger tints the title and the OK button red for a destructive action
  // (opt-in). `done` always clears every opt-in again — the modal is shared, and
  // neither the tint nor a leftover field may leak into the next, harmless call.
  let modalGen = 0;
  // One guard for the shared #confirm-modal: a plain confirm is a decision (a backdrop click or Escape is the
  // safe No); promptModal's fields make it a form (never on the backdrop; Escape asks once typed in).
  const confirmGuard = el.confirmModal ? guardModal(el.confirmModal) : null;
  // The call the shell is showing. A new call replaces its content, so the one still waiting is settled
  // first as the safe No: it was never answered, and its OK must not stay live on #confirm-ok for the next
  // confirm's OK to run (a double-click on a delete stacks two calls).
  let shellDone = null;
  function modalShell({
    title = 'Confirm', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel',
    checkbox = null, danger = false, fields = null, messageTone = null, focus = 'ok', choices = null,
  } = {}) {
    return new Promise((resolve) => {
      modalGen += 1;   // the extension pair prompt checks this to detect a confirm opened over it (see promptExtensionPair)
      shellDone?.(false);
      el.confirmTitle.textContent = title;
      el.confirmTitle.classList.toggle('danger', !!danger);
      // message: a string, or parts [text | { strong: text }] so the variable bits (a branch, a command)
      // stand out. Every part goes in as text, never as markup.
      if (Array.isArray(message)) {
        el.confirmMessage.replaceChildren(...message.map((p) => (typeof p === 'string' ? document.createTextNode(p)
          : Object.assign(document.createElement('strong'), { textContent: String(p?.strong ?? '') }))));
      } else el.confirmMessage.textContent = message;
      el.confirmMessage.hidden = Array.isArray(message) ? !message.length : !message;
      // messageTone:'err' paints the shared message in the app's error colour
      // (.confirm-message.err → --red-ink); done() always drops it again so the
      // tint never leaks to the next caller of this shared modal.
      el.confirmMessage.classList.toggle('err', messageTone === 'err');
      el.confirmOk.textContent = confirmLabel;
      el.confirmCancel.textContent = cancelLabel;
      el.confirmOk.classList.toggle('danger', !!danger);   // hook a few tests read
      el.confirmOk.classList.toggle('btn-danger', !!danger);
      el.confirmOk.classList.toggle('btn-primary', !danger);

      // prompt fields: built fresh each time, values bound via .value (never innerHTML)
      const inputs = [];
      el.confirmFields.replaceChildren();
      for (const f of fields || []) {
        const wrap = document.createElement('div');
        wrap.className = 'confirm-field';
        const lab = document.createElement('label');
        lab.textContent = f.label;
        lab.htmlFor = `confirm-f-${f.id}`;
        // `options` [{value, text, group?}] makes the field a select (grouped when any option names a group).
        const inp = document.createElement(Array.isArray(f.options) ? 'select' : 'input');
        if (Array.isArray(f.options)) {
          inp.className = 'select';
          let og = null;
          for (const o of f.options) {
            const opt = document.createElement('option');
            opt.value = o.value; opt.textContent = o.text ?? o.value;
            if (o.group) { if (!og || og.label !== o.group) { og = document.createElement('optgroup'); og.label = o.group; inp.appendChild(og); } og.appendChild(opt); } else inp.appendChild(opt);
          }
        } else {
          inp.type = 'text';
          inp.className = 'input';
          inp.placeholder = f.placeholder || '';
          inp.autocomplete = 'off';
        }
        inp.id = `confirm-f-${f.id}`;
        inp.dataset.fieldId = f.id;
        inp.value = f.value || '';
        if (f.mono) inp.style.fontFamily = 'var(--mono)';
        wrap.append(lab, inp);
        if (f.hint) {
          const hint = document.createElement('small');
          hint.className = 'hint';
          hint.textContent = f.hint;
          wrap.appendChild(hint);
        }
        el.confirmFields.appendChild(wrap);
        inputs.push(inp);
        if (f.required) inp.addEventListener('input', syncOk);
      }
      // A required field with nothing in it is the old `if (!name) return` guard,
      // moved to where the user can see it.
      function syncOk() {
        el.confirmOk.disabled = (fields || []).some((f, i) => f.required && !inputs[i].value.trim());
      }
      syncOk();

      // choices: ONE radio group as .radio-card rows — { name, label, value, options: [{value, title, hint, disabled}] }.
      // confirmModal then resolves { ok, choice }. Built fresh each time, text only (never innerHTML).
      const choiceInputs = [];
      if (choices && Array.isArray(choices.options)) {
        const group = document.createElement('div');
        group.className = 'confirm-choices';
        group.setAttribute('role', 'radiogroup');
        if (choices.label) group.setAttribute('aria-label', choices.label);
        for (const o of choices.options) {
          const row = document.createElement('label');
          row.className = `radio-card${o.disabled ? ' disabled' : ''}`;
          const inp = document.createElement('input');
          inp.type = 'radio'; inp.name = `confirm-choice-${choices.name || 'pick'}`; inp.value = o.value;
          inp.checked = o.value === choices.value && !o.disabled; inp.disabled = !!o.disabled;
          const text = document.createElement('span');
          text.className = 'radio-card-text';
          text.appendChild(Object.assign(document.createElement('b'), { textContent: o.title }));
          if (o.hint) text.appendChild(Object.assign(document.createElement('small'), { className: 'hint', textContent: o.hint }));
          row.append(inp, text);
          group.appendChild(row);
          choiceInputs.push(inp);
        }
        el.confirmFields.appendChild(group);
      }

      // opt-in checkbox: shown only when requested, always reset to unchecked
      el.confirmCheckboxWrap.classList.toggle('hidden', !checkbox);
      el.confirmCheckbox.checked = false;
      el.confirmCheckboxLabel.textContent = checkbox ? checkbox.label : '';
      el.confirmModal.classList.remove('hidden');
      confirmGuard?.opened({ kind: fields ? 'form' : 'decision', close: () => done(false) });
      (inputs[0] || (focus === 'cancel' ? el.confirmCancel : el.confirmOk)).focus();

      let settled = false;
      const done = (val) => {
        if (settled) return;   // a newer call may own the shell by now: never tear its content down
        settled = true;
        if (shellDone === done) shellDone = null;
        const checked = el.confirmCheckbox.checked;
        const values = {};
        for (const i of inputs) values[i.dataset.fieldId] = i.value.trim();
        el.confirmOk.classList.remove('danger');   // never leak the tint to the next caller
        el.confirmTitle.classList.remove('danger');
        el.confirmMessage.classList.remove('err');
        el.confirmOk.disabled = false;
        el.confirmMessage.hidden = false;
        const choice = (choiceInputs.find((i) => i.checked) || {}).value ?? null;
        el.confirmFields.replaceChildren();
        el.confirmModal.classList.add('hidden');
        el.confirmCheckboxWrap.classList.add('hidden');
        el.confirmOk.removeEventListener('click', onOk);
        el.confirmCancel.removeEventListener('click', onCancel);
        document.removeEventListener('keydown', onKey);
        if (fields) resolve(val ? values : null);
        else if (choices) resolve({ ok: val, choice });
        else resolve(checkbox ? { ok: val, checked } : val);
      };
      const onOk = () => { if (!el.confirmOk.disabled) done(true); };
      const onCancel = () => done(false);
      const onKey = (e) => {
        // Escape is modal-guard's. Enter submits a filled-in prompt, the way the native one did — but never
        // while the "Discard changes?" question is up over it, wherever the focus is.
        if (e.key === 'Enter' && fields && !el.confirmOk.disabled && confirmGuard.isTop()) { e.preventDefault(); done(true); }
      };

      el.confirmOk.addEventListener('click', onOk);
      el.confirmCancel.addEventListener('click', onCancel);
      document.addEventListener('keydown', onKey);
      shellDone = done;
    });
  }

  function confirmModal(opts = {}) {
    return modalShell({ ...opts, fields: null });
  }

  // fields: [{ id, label, placeholder, value, hint, mono, required }]
  function promptModal({ confirmLabel = 'Save', fields = [], ...rest } = {}) {
    return modalShell({ ...rest, confirmLabel, fields });
  }

  return {
    confirmModal, promptModal,
    get modalGen() { return modalGen; },
  };
}
