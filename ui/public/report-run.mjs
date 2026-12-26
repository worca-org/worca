import { REPORT_REASONS, OPT_IN_CLASSES } from '../../src/shared/report-reasons.mjs';

export function renderReasonOptions({ doc = globalThis.document } = {}) {
  return REPORT_REASONS.map((reason) => {
    const opt = doc.createElement('option');
    opt.value = reason.id;
    opt.textContent = reason.label;
    return opt;
  });
}

export function renderOptIns({ doc = globalThis.document, include = {} } = {}) {
  const wrap = doc.createElement('div');
  wrap.className = 'report-optins';
  for (const cls of OPT_IN_CLASSES) {
    const label = doc.createElement('label');
    label.className = 'confirm-checkbox';

    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.dataset.optin = cls.key;
    input.checked = include[cls.key] === true;

    const span = doc.createElement('span');
    span.textContent = cls.label;
    const hint = doc.createElement('span');
    hint.className = 'report-optin-hint';
    hint.textContent = cls.hint;
    span.appendChild(doc.createElement('br'));
    span.appendChild(hint);

    label.appendChild(input);
    label.appendChild(span);
    wrap.appendChild(label);
  }
  return wrap;
}

// Why: The person approves this text before it is sent: shorten or hide nothing in it.
export function previewText(payload) {
  if (!payload) return 'Building the report…';
  return JSON.stringify(payload, null, 2);
}

export const REPORT_PREVIEW_DEBOUNCE_MS = 1000;

export function reportBlobParts(payload) {
  return [`${JSON.stringify(payload, null, 2)}\n`];
}
