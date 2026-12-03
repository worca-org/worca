// src/core/requirements/ticket-link.mjs
// A pasted ticket link, resolved to a connection: every connection of every source that can import (or export) is asked, at
// once, whether the link is its own (the connector's linkKey op); the host never reads a base URL. One match resolves, two or more
// are ambiguous, none is one refusal for both purposes (a pull request link has its own). A repository-scoped tracker's match must
// name a repository the scope covers. A connector that throws, times out or lacks the op counts as no match.
import { callSource as shimCallSource } from '../plugin-shim.mjs';
import { RequirementsError } from './spec.mjs';
import { trackersWith, connectionLabel, rulesFor } from './trackers.mjs';
import { coveredRepos, isCovered, notCoveredError } from './covered-repos.mjs';
import { projectOfKey } from './ticket-key.mjs';

/** One linkKey call's time limit. */
export const LINK_TIMEOUT_MS = 10_000;

export const NOT_CONNECTED = 'That link points to a tracker that is not connected in Worca.';

export const notIssueMessage = (purpose) => `That is a pull request link. Only issues can be ${purpose === 'export' ? 'exported to' : 'imported'}.`;

/** The shim, or a test's stand-in (d.callSource). */
const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);

/** Does this connection own the link? { key }, { notIssue: true } (its link, but not an issue) or null (no match, unimplemented, a failure or a time-out). Never throws. */
async function keyOf(conn, url, d) {
  const limit = (d && Number.isFinite(d.linkTimeoutMs)) ? d.linkTimeoutMs : LINK_TIMEOUT_MS;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), limit); });
  try {
    const call = Promise.resolve(callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined,
      op: 'linkKey', args: { url }, timeoutMs: limit })).then((r) => {
      if (r && typeof r.key === 'string' && r.key) return { key: r.key };
      return r && r.notIssue === true ? { notIssue: true } : null;
    }, () => null);
    return await Promise.race([call, late]);
  } finally { clearTimeout(timer); }
}

/** Whether a match's repository is one the scope covers; a tracker that is not repository-scoped, or no scope, covers everything. */
async function covers(conn, key, scope, d) {
  if (!scope) return true;
  const rules = await (typeof d.rulesFor === 'function' ? d.rulesFor : rulesFor)(conn, d);
  if (!rules || !rules.repoScoped) return true;
  const { repos } = await (typeof d.coveredRepos === 'function' ? d.coveredRepos : coveredRepos)(scope, d);
  return isCovered(repos, projectOfKey(key));
}

/**
 * @param {{ url: string, purpose: 'import'|'export', connection?: object, scope?: { type: string, key: string } }} o
 * @param {object} [d] test stand-ins: trackersWith, callSource, connectionLabel, linkTimeoutMs, rulesFor, coveredRepos (and the seams covered-repos.mjs takes)
 * @returns {Promise<{ connection: object, key: string, url: string } | { ambiguous: true, choices: object[], key: string }>}
 */
export async function resolveLink({ url, purpose, connection, scope }, d = {}) {
  let conns;
  if (connection) {
    conns = [{ plugin: connection.plugin, sourceId: connection.sourceId, profile: connection.profile || null }];
  } else {
    const trackers = await (typeof d.trackersWith === 'function' ? d.trackersWith : trackersWith)(purpose === 'export' ? 'export' : 'import', d);
    conns = (trackers || []).flatMap((t) => (t.profiles || []).map((p) => ({ plugin: t.plugin, sourceId: t.sourceId, profile: p.id || null })));
  }
  const answers = await Promise.all(conns.map((c) => keyOf(c, url, d)));
  const matches = conns.map((c, i) => ({ c, key: answers[i] && answers[i].key })).filter((m) => m.key);
  if (!matches.length) {
    if (answers.some((a) => a && a.notIssue)) throw new RequirementsError('BAD_REQUEST', notIssueMessage(purpose), { notIssue: true });
    throw new RequirementsError('BAD_REQUEST', NOT_CONNECTED, { notConnected: true });
  }
  const kept = [];
  for (const m of matches) if (await covers(m.c, m.key, scope, d)) kept.push(m);
  if (!kept.length) throw notCoveredError(projectOfKey(matches[0].key), scope);
  if (kept.length === 1) return { connection: kept[0].c, key: kept[0].key, url };
  const label = typeof d.connectionLabel === 'function' ? d.connectionLabel : connectionLabel;
  return { ambiguous: true, key: kept[0].key,
    choices: kept.map(({ c }) => ({ plugin: c.plugin, sourceId: c.sourceId, profile: c.profile, label: label(c) })) };
}
