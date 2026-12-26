export const EVENT_TYPES = Object.freeze(new Set([
  'session', 'text', 'usage', 'tool', 'toolInput', 'toolResult', 'subagent', 'result', 'retry', 'hook', 'stderr', 'log', 'compact', 'background', 'scope', 'limit',
  'relayCost',
  'thinking',
]));

export function isNormalized(e) {
  return !!e && typeof e === 'object' && EVENT_TYPES.has(e.type) && (e.type === 'hook' || !('raw' in e));
}
