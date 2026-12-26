import { attrs, button, h } from './dom.mjs';
import { icon } from './icons.mjs';

const CLASS = Object.freeze({
  variant: { secondary: '', primary: 'btn-primary', quiet: 'btn-quiet', danger: 'btn-danger' },
  size: { medium: '', small: 'btn-sm', large: 'btn-lg' },
  shape: { rect: '', icon: 'btn-icon', block: 'btn-block', pill: 'btn-pill' },
  tone: { neutral: '', soft: 'btn-soft', accent: 'btn-accent' },
});

export const BUTTON_OPTIONS = Object.freeze(Object.fromEntries(Object.entries(CLASS).map(([k, m]) => [k, Object.freeze(Object.keys(m))])));

export const BUTTON_CLASSES = Object.freeze(new Set(['btn', 'btn-ic', 'btn-spin', 'run-ic', 'ic', 'is-busy', 'is-done', 'is-danger', 'is-picked',
  ...Object.values(CLASS).flatMap((m) => Object.values(m).filter(Boolean))]));

const known = (key, value) => {
  if (!Object.hasOwn(CLASS[key], value)) throw new RangeError(`button: unknown ${key} "${value}" (${BUTTON_OPTIONS[key].join(', ')})`);
  return CLASS[key][value];
};

function hookClasses(hook) {
  const list = (Array.isArray(hook) ? hook : String(hook ?? '').split(/\s+/)).filter(Boolean);
  for (const c of list) if (BUTTON_CLASSES.has(c)) throw new RangeError(`button: hook "${c}" is a library class; use an option instead`);
  return list;
}

export function makeButton(doc, { label, ariaLabel, variant = 'secondary', size = 'medium', shape = 'rect', tone = 'neutral',
  icon: iconName, href, pressed, disabled = false, danger = false, hook, data = {}, onClick } = {}) {
  const hasLabel = label != null && label !== '';
  if (!hasLabel && !iconName) throw new RangeError('button: needs a label or an icon');
  if (!hasLabel && !ariaLabel) throw new RangeError('button: an icon-only button needs an ariaLabel');
  const shapes = (Array.isArray(shape) ? shape : [shape]).map((s) => [s, known('shape', s)]);
  const picked = new Set(shapes.map(([s]) => s));
  const classes = ['btn', known('variant', variant), known('size', size), known('tone', tone)];
  if (!hasLabel) picked.add('icon');
  if (picked.has('pill') && size !== 'medium') throw new RangeError('button: a pill replaces the size; leave size at medium');
  for (const s of ['pill', 'block', 'icon']) if (picked.has(s)) classes.push(CLASS.shape[s]);
  if (danger) {
    if (variant !== 'quiet') throw new RangeError('button: danger is the red text of a quiet button; use variant "danger" for a red fill');
    classes.push('is-danger');
  }
  classes.push(...hookClasses(hook));

  const cls = classes.filter(Boolean).join(' ');
  const b = href != null ? attrs(h(doc, 'a', cls), { href }) : button(doc, null, { cls });
  if (iconName) b.append(icon(doc, iconName, 16, 'ic'));
  if (hasLabel) b.append(h(doc, 'span', '', label));
  if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
  if (pressed != null) b.setAttribute('aria-pressed', String(!!pressed));
  if (disabled) {
    if (href != null) { b.setAttribute('aria-disabled', 'true'); b.setAttribute('tabindex', '-1'); } else b.disabled = true;
  }
  for (const [k, v] of Object.entries(data)) b.dataset[k] = v;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}
