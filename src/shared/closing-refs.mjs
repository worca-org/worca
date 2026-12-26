const CLOSING_REF = /(\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+)((?:[\w.-]+\/[\w.-]+)?)(?:#|GH-)(\d+)\b/gi;

export function inertClosingRefs(text) {
  return String(text ?? '').replace(CLOSING_REF, (_, keyword, repo, n) => `${keyword}${repo ? `${repo} ` : ''}issue ${n}`);
}
