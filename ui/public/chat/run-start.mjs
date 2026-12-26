async function post(fetch, body) {
  try {
    return { res: await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) };
  } catch (err) {
    return { thrown: err };
  }
}

async function jsonOf(res) {
  try { return await res.json(); } catch { return null; }
}

export async function postRunStart(body, { fetch, chooseSyncRefusal, askTwoChoice }) {
  const cancelled = { ok: false, error: 'Start cancelled.' };
  const network = (thrown) => ({ ok: false, error: 'network error', cause: thrown });
  let sent = body;
  let r = await post(fetch, sent);
  if (r.thrown !== undefined) return network(r.thrown);
  let b = r.res.ok ? null : await jsonOf(r.res);
  const resend = async (extra) => {
    sent = { ...sent, ...extra };
    r = await post(fetch, sent);
    if (r.thrown !== undefined) return false;
    b = r.res.ok ? null : await jsonOf(r.res);
    return true;
  };
  if (!r.res.ok) {
    if (b && (b.code === 'sync-diverged' || b.code === 'sync-fetch-failed')) {
      const choice = await chooseSyncRefusal(b);
      if (!choice) return cancelled;
      if (!(await resend({ syncPolicy: choice }))) return network(r.thrown);
    }
    if (!r.res.ok && r.res.status === 409 && b && b.code === 'RUN_IN_PROGRESS') {
      const again = await askTwoChoice({
        title: 'A feature is already running', action: 'Run again',
        text: b.error || 'An attached feature already has a run in progress. Start another run anyway?',
      });
      if (!again) return cancelled;
      if (!(await resend({ confirmAttachedRunning: true }))) return network(r.thrown);
    }
    if (!r.res.ok && r.res.status === 409 && b && ((b.code === 'engine-refused' && b.overridable === true) || b.code === 'GUARDRAILS_CARD_ENGINE')) {
      const allow = await askTwoChoice({ title: 'Start without some guardrails?', text: b.error || '', action: 'Allow unguarded' });
      if (!allow) return cancelled;
      if (!(await resend({ allowUnguardedEngine: true }))) return network(r.thrown);
    }
  }
  if (r.res.ok) return { ok: true, data: await jsonOf(r.res) };
  const error = (b && b.error) || `request failed (${r.res.status})`;
  if (b && b.code === 'source-branch-required') return { ok: false, error, code: b.code, members: b.members };
  return { ok: false, error, ...(b && typeof b.code === 'string' && b.code ? { code: b.code } : {}) };
}
