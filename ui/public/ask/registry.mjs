const RENDERERS = new Map();

const NOOP_COLLECT = () => null;
const NOOP_ERRORS = () => {};
const NOOP_TITLE = () => '';
const NOOP_COUNT = () => null;

export function registerAskRenderer(kind, renderer) {
  if (typeof kind !== 'string' || kind === '') return;
  if (!renderer || typeof renderer.render !== 'function') return;
  RENDERERS.set(kind, Object.freeze({
    render: renderer.render,
    collect: typeof renderer.collect === 'function' ? renderer.collect : NOOP_COLLECT,
    setErrors: typeof renderer.setErrors === 'function' ? renderer.setErrors : NOOP_ERRORS,
    title: typeof renderer.title === 'function' ? renderer.title : NOOP_TITLE,
    count: typeof renderer.count === 'function' ? renderer.count : NOOP_COUNT,
  }));
}

export function askRendererFor(kind) {
  return RENDERERS.get(kind) || null;
}

export function askKindOf(pq) {
  if (!pq) return null;
  if (pq.kind === 'workflow') return 'workflow';
  if (pq.kind === 'recovery') return 'recovery';
  if (pq.kind === 'form') return 'form';
  if (pq.kind === 'plan') return 'plan';
  if (pq.kind === 'gate' || Array.isArray(pq.issues)) return 'gate';
  return 'clarify';
}
