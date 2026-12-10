// src/core/requirements/ticket-link.mjs
// A pasted ticket link, resolved to a connection: every connection of every source that can import (or export) is asked, at
// once, whether the link is its own (the connector's linkKey op); the host never reads a base URL. One match resolves, two or more
// are ambiguous, none is one refusal for both purposes. A connector that throws, times out or lacks the op counts as no match.
import { callSource as shimCallSource } from '../plugin-shim.mjs';
import { RequirementsError } from './spec.mjs';
import { trackersWith, connectionLabel } from './trackers.mjs';

/** One linkKey call's time limit. */
export const LINK_TIMEOUT_MS = 10_000;

export const NOT_CONNECTED = 'That link points to a Jira that is not connected in Worca.';

/** The shim, or a test's stand-in (d.callSource). */
const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);

/** Does this connection own the link? Its key, or null (no match, unimplemented, a failure or a time-out). Never throws. */
async function keyOf(conn, url, d) {
  const limit = (d && Number.isFinite(d.linkTimeoutMs)) ? d.linkTimeoutMs : LINK_TIMEOUT_MS;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), limit); });
  try {
    const call = Promise.resolve(callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined,
      op: 'linkKey', args: { url }, timeoutMs: limit })).then((r) => (r && typeof r.key === 'string' && r.key ? r.key : null), () => null);
    return await Promise.race([call, late]);
  } finally { clearTimeout(timer); }
}

/**
 * @param {{ scopeType: string, scopeKey: string, url: string, purpose: 'import'|'export', connection?: object }} o
 * @param {object} [d] test stand-ins: trackersWith, callSource, connectionLabel, linkTimeoutMs
 * @returns {Promise<{ connection: object, key: string, url: string } | { ambiguous: true, choices: object[], key: string }>}
 */
export async function resolveLink({ url, purpose, connection }, d = {}) {
  const refuse = () => new RequirementsError('BAD_REQUEST', NOT_CONNECTED, { notConnected: true });
  let conns;
  if (connection) {
    conns = [{ plugin: connection.plugin, sourceId: connection.sourceId, profile: connection.profile || null }];
  } else {
    const trackers = await (typeof d.trackersWith === 'function' ? d.trackersWith : trackersWith)(purpose === 'export' ? 'export' : 'import', d);
    conns = (trackers || []).flatMap((t) => (t.profiles || []).map((p) => ({ plugin: t.plugin, sourceId: t.sourceId, profile: p.id || null })));
  }
  const keys = await Promise.all(conns.map((c) => keyOf(c, url, d)));
  const matches = conns.map((c, i) => ({ c, key: keys[i] })).filter((m) => m.key);
  if (!matches.length) throw refuse();
  if (matches.length === 1) return { connection: matches[0].c, key: matches[0].key, url };
  const label = typeof d.connectionLabel === 'function' ? d.connectionLabel : connectionLabel;
  return { ambiguous: true, key: matches[0].key,
    choices: matches.map(({ c }) => ({ plugin: c.plugin, sourceId: c.sourceId, profile: c.profile, label: label(c) })) };
}
