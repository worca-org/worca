export const SECRETISH_RE = /auth|secret|password|credential|api_?key|(?:^|_)key(?:_|$)|(?:^|_)token(?:_|$)/i;

// Why: broker-guard.mjs and ask/model-proposal.mjs test their own copy: a header
// name added only here still carries its key past them.
export const SECRET_HEADER_RE = /authorization|api[-_]?key|token|secret|cookie|password/i;

export const QUERY_SECRET_RE = /^(api[-_]?key|key|token|access[-_]?token|secret|password|auth|sig|signature)$/i;

export function isSecretHeaderName(name) {
  const h = String(name);
  return SECRET_HEADER_RE.test(h) || SECRETISH_RE.test(h.replace(/-/g, '_'));
}
