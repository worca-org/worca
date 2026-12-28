import { planCopyName } from '../../src/shared/plan-input.mjs';

const SHA256_RE = /^[0-9a-f]{64}$/;

export function runPlanModel(planRef) {
  const ref = planRef && typeof planRef === 'object' ? planRef : null;
  if (!ref || typeof ref.sha256 !== 'string' || !SHA256_RE.test(ref.sha256)) return null;
  const where = ref.from === 'run' || ref.from === 'file' ? ref.from : 'text';
  const name = typeof ref.name === 'string' && ref.name ? ref.name : planCopyName(ref.sha256);
  const copy = planCopyName(ref.sha256);
  if (where === 'file') return { name, where, text: 'in the project', href: null, copy };
  if (where === 'text') return { name, where, text: 'pasted', href: null, copy };
  const src = ref.source && typeof ref.source === 'object' ? ref.source : null;
  if (!src || !src.exists || !src.key) return { name, where, text: 'a run that no longer exists', href: null, copy };
  return { name, where, text: String(src.title || src.id || ref.run), href: `#history/${src.key}/${src.id || ref.run}`, copy };
}

export function renderRunPlan(doc, model, { onOpen } = {}) {
  if (!model) return null;
  const sec = doc.createElement('section');
  sec.className = 'run-plan';
  sec.setAttribute('aria-label', 'Plan');
  const h = doc.createElement('h3');
  h.className = 'run-setup-h';
  h.textContent = 'Plan';
  const line = doc.createElement('p');
  line.className = 'run-plan-line';
  const chip = doc.createElement('span');
  chip.className = 'badge';
  chip.textContent = model.name;
  line.append(chip, ' ');
  if (model.where === 'run') {
    line.append('from ');
    if (model.href) {
      const a = doc.createElement('a');
      a.href = model.href;
      a.textContent = model.text;
      line.append(a);
    } else line.append(model.text);
  } else line.append(model.text);
  const open = doc.createElement('button');
  open.type = 'button';
  open.className = 'btn btn-sm';
  open.textContent = 'Open the plan';
  open.addEventListener('click', () => { if (typeof onOpen === 'function') onOpen(model); });
  sec.append(h, line, open);
  return sec;
}
