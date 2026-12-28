import { guardModal } from '../modal-guard.mjs';
import { makeSwitch } from '../switch.mjs';

export function createModals({ host: el }) {
  let modalGen = 0;
  const confirmGuard = el.confirmModal ? guardModal(el.confirmModal) : null;
  let shellDone = null;
  function modalShell({
    title = 'Confirm', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel',
    checkbox = null, danger = false, fields = null, messageTone = null, focus = 'ok', choices = null,
  } = {}) {
    return new Promise((resolve) => {
      modalGen += 1;
      shellDone?.(false);
      el.confirmTitle.textContent = title;
      el.confirmTitle.classList.toggle('danger', !!danger);
      if (Array.isArray(message)) {
        el.confirmMessage.replaceChildren(...message.map((p) => (typeof p === 'string' ? document.createTextNode(p)
          : Object.assign(document.createElement('strong'), { textContent: String(p?.strong ?? '') }))));
      } else el.confirmMessage.textContent = message;
      el.confirmMessage.hidden = Array.isArray(message) ? !message.length : !message;
      el.confirmMessage.classList.toggle('err', messageTone === 'err');
      el.confirmOk.textContent = confirmLabel;
      el.confirmCancel.textContent = cancelLabel;
      el.confirmOk.classList.toggle('danger', !!danger);
      el.confirmOk.classList.toggle('btn-danger', !!danger);
      el.confirmOk.classList.toggle('btn-primary', !danger);

      const inputs = [];
      el.confirmFields.replaceChildren();
      for (const f of fields || []) {
        const wrap = document.createElement('div');
        wrap.className = 'confirm-field';
        if (f.switch) {
          const sw = makeSwitch(document, { label: f.label, checked: !!f.checked });
          sw.input.id = `confirm-f-${f.id}`;
          sw.input.dataset.fieldId = f.id;
          wrap.append(sw.row);
          if (f.hint) wrap.append(Object.assign(document.createElement('small'), { className: 'hint', textContent: f.hint }));
          el.confirmFields.appendChild(wrap);
          inputs.push(sw.input);
          continue;
        }
        const lab = document.createElement('label');
        lab.textContent = f.label;
        lab.htmlFor = `confirm-f-${f.id}`;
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
      function syncOk() {
        el.confirmOk.disabled = (fields || []).some((f, i) => f.required && !inputs[i].value.trim());
      }
      syncOk();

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

      el.confirmCheckboxWrap.classList.toggle('hidden', !checkbox);
      el.confirmCheckbox.checked = false;
      el.confirmCheckboxLabel.textContent = checkbox ? checkbox.label : '';
      el.confirmModal.classList.remove('hidden');
      confirmGuard?.opened({ kind: fields ? 'form' : 'decision', close: () => done(false) });
      (inputs[0] || (focus === 'cancel' ? el.confirmCancel : el.confirmOk)).focus();

      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (shellDone === done) shellDone = null;
        const checked = el.confirmCheckbox.checked;
        const values = {};
        for (const i of inputs) values[i.dataset.fieldId] = i.type === 'checkbox' ? (i.checked ? 'yes' : '') : i.value.trim();
        el.confirmOk.classList.remove('danger');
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

  function promptModal({ confirmLabel = 'Save', fields = [], ...rest } = {}) {
    return modalShell({ ...rest, confirmLabel, fields });
  }

  return {
    confirmModal, promptModal,
    get modalGen() { return modalGen; },
  };
}
