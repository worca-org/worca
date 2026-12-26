import { lookupPrForBranch, branchPushedTo, projectHasPrHost, projectHost } from './git-info.mjs';
import { limitTracking, limitBlocked, readLimitKey } from './host-rate-limit.mjs';
import {
  prStatusKey, prStatusNow, readPrStatus, writePrStatus, markUnread, forgetPrStatus, entryFresh,
  singleFlight, derivePr, stamp, storeTracking,
} from './pr-status-cache.mjs';

export async function lookupHostOf({ projectDir, prUrl = null }) {
  if (prUrl) { try { return new URL(prUrl).hostname; } catch {} }
  return projectHost(projectDir);
}

function entryOf(pr, { withVerdict, noRemote }) {
  const { verdict, ...rest } = pr || {};
  const live = pr && pr.state !== 'CLOSED' ? rest : null;
  return { checkedAt: prStatusNow(), live, closed: pr && !live ? rest : null,
    ...(withVerdict && live?.state === 'OPEN' ? { verdict: verdict ?? null } : {}),
    ...(noRemote ? { noRemote: true } : {}) };
}

export async function readPrStatusFor({ projectDir, head, prUrl = null, known = null, runEndedAt = null, withVerdict = false, includeClosed = false } = {}) {
  if (known?.state === 'MERGED') return { ok: true, pr: known, from: 'recorded' };
  const key = prStatusKey({ projectDir, head, prUrl });
  const view = { includeClosed, withVerdict };
  const recorded = !!(known || prUrl);
  const usable = (e) => !!e && entryFresh(e, { now: prStatusNow(), runEndedAt })
    && !(withVerdict && e.live?.state === 'OPEN' && !('verdict' in e));
  const first = readPrStatus(key);
  if (usable(first)) return { ok: true, pr: derivePr(first, view), from: 'store' };

  let pushedP = null;
  const pushed = () => (pushedP ||= branchPushedTo(projectDir, head).then(Boolean));
  const res = await singleFlight(key && `${key}\0${withVerdict ? 'v' : ''}`, async () => {
    const stored = readPrStatus(key);
    if (usable(stored)) return { ok: true, entry: stored, from: 'store' };
    if (limitTracking()) {
      const blocked = limitBlocked(readLimitKey(await lookupHostOf({ projectDir, prUrl })));
      if (blocked) return { ok: false, reason: 'rate-limited', retryAt: blocked.until };
    }
    const noRemote = !recorded && storeTracking() && !(await pushed());
    // Why: Taken after the lookup, this would let an answer older than a PR write of Worca be stored as new.
    const startedAt = stamp();
    const got = await lookupPrForBranch({ projectDir, head, prUrl, withVerdict, includeClosed: true });
    if (!got.ok && (recorded || ['rate-limited', 'gh-unavailable'].includes(got.reason) || (await projectHasPrHost(projectDir)))) return got;
    const entry = entryOf(got.ok ? got.pr : null, { withVerdict, noRemote });
    await writePrStatus(key, entry, { startedAt });
    return { ok: true, entry, from: 'host' };
  });
  if (res.ok) return { ok: true, pr: derivePr(res.entry, view), from: res.from };

  const stored = readPrStatus(key);
  const answered = Number.isFinite(stored?.checkedAt);
  const last = known || (answered ? derivePr(stored, view) : null);
  const unknown = !recorded && !answered && res.reason !== 'gh-unavailable' && !!projectDir && !!head && (await pushed());
  if (unknown) await markUnread(key);
  return { ok: false, reason: res.reason, ...(res.retryAt ? { retryAt: res.retryAt } : {}), last, unknown };
}

export function prUnknownFromStore({ projectDir, head }) {
  const e = readPrStatus(prStatusKey({ projectDir, head }));
  return !!e && !Number.isFinite(e.checkedAt) && Number.isFinite(e.unreadSince);
}

export async function onRunEnded({ projectDir, head, prUrl = null } = {}) {
  if (!projectDir || !head || !storeTracking()) return;
  try {
    await forgetPrStatus({ projectDir, head, url: prUrl });
    if (!prUrl && (await branchPushedTo(projectDir, head)) && (await projectHasPrHost(projectDir))) await markUnread(prStatusKey({ projectDir, head }));
  } catch (err) { console.error(`[worca] PR status after run end: ${err?.message || err}`); }
}
