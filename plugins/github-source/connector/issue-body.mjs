// plugins/github-source/connector/issue-body.mjs — the one body contract for every GitHub fingerprint and last line:
// a hidden marker comment placed after the footer, and pure helpers around it. No network.
import { createHash } from 'node:crypto';

export const MARKER_PREFIX = 'worca-export:';

const MARKER_RE = /<!--\s*worca-export:(.*?)\s*-->/g;

export function withMarker(text, marker) {
  return `${String(text ?? '').replace(/\s+$/, '')}\n\n<!-- ${MARKER_PREFIX}${marker} -->\n`;
}

export function stripMarker(body) {
  return String(body ?? '').replace(/\r\n?/g, '\n').replace(MARKER_RE, '').replace(/\s+$/, '');
}

export function markerOf(body) {
  const m = new RegExp(MARKER_RE.source).exec(String(body ?? '').replace(/\r\n?/g, '\n'));
  return m ? m[1] : null;
}

export function lastLineOf(body) {
  const lines = stripMarker(body).split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

export function bodyFingerprint(body) {
  return createHash('sha256').update(stripMarker(body ?? '').trim()).digest('hex');
}
