import { GHE_COM_ACCOUNT_TYPE, normalizeGheHost, copilotBlockHost } from '../../../src/shared/ghe-host.mjs';
import { copilotHostOf, GHE_HOST_LINE } from './answers.mjs';

export const HOST_FIELD = 'access.copilot.enterpriseHost';
const HOST_REFUSAL = /enterpriseHost/;
const SIGN_IN_CHANGED = 'COPILOT_SIGN_IN_CHANGED';
const CHECK_FAILED = "Couldn't check the GitHub Copilot sign-in.";

const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const copilotAnswerHost = (a) => copilotHostOf(a.copilotAccount, a.copilotHost);
const savedCopilotAnswers = (pv) => ({ copilotAccount: pv?.copilot?.accountType || 'individual', copilotHost: pv?.copilot?.enterpriseHost || '' });
function copilotPlanBody(a) {
  return { accountType: a.copilotAccount, ...(a.copilotAccount === GHE_COM_ACCOUNT_TYPE ? { enterpriseHost: normalizeGheHost(a.copilotHost) } : {}) };
}

export function createCopilotFlow(shell) {
  const { doc, S, call, timers, isClosed, paint, paintBody, paintFoot, rebase, followSavedCopilot, syncCopilotSignIn, cancelFlow } = shell;
  const closed = () => isClosed();

  const refreshBlocked = () => closed() || !S.saved || !S.answers || !!S.loadError || S.applying || S.netJob
    || S.step === 'apply' || S.step === 'ready' || !!S.retryLogin;
  async function refreshProviders({ manual = false } = {}) {
    if (refreshBlocked() || !S.saved.providers?.broker?.enabled || S.cpChecking) return;
    S.cpChecking = true; const seq = ++S.provSeq;
    if (manual) { S.error = ''; paintBody(); }
    const r = await call('/api/providers');
    S.cpChecking = false;
    if (closed()) return;
    // Why: An answer overtaken by a load or a save would put the older sign-in back on screen.
    if (refreshBlocked() || seq !== S.provSeq) { if (S.answers && S.step === 'models') paintBody(); return; }
    if (!r.ok) {
      if (manual) { S.error = r.data?.error || CHECK_FAILED; paintBody(); paintFoot(); }
      return;
    }
    let changed = JSON.stringify(S.saved.providers) !== JSON.stringify(r.data);
    S.saved.providers = r.data;
    changed = syncCopilotSignIn() || changed;
    if (manual) S.cpChecked = 'Checked again just now.';
    if (changed || manual) paint();
  }

  async function loadModels() {
    S.copilotModelsAsked = true; const seq = S.cpSeq;
    const list = await call('/api/providers/copilot/models');
    if (closed()) return;
    if (seq !== S.cpSeq) { if (!S.copilotModels.length) S.copilotModelsAsked = false; return; }
    if (list.ok && Array.isArray(list.data?.models)) { S.copilotModels = list.data.models; if (S.step === 'models') { paintBody(); paintFoot(); } }
  }

  function refuseHost() { S.error = GHE_HOST_LINE; S.errField = HOST_FIELD; paint(); }

  function showSignIn(providers, { asked = true } = {}) {
    S.provSeq++; S.saved.providers = providers; S.cpSwitch = false;
    followSavedCopilot(); syncCopilotSignIn();
    paint();
    if (asked) doc.querySelector('.setup-card .sg-cp-move-cancel')?.focus();
  }

  async function rereadSignIn(refusal, seq) {
    const r = await call('/api/providers');
    if (closed() || !r.ok) return false;
    S.cpBusy = false;
    const asked = seq === S.cpSeq;
    showSignIn(r.data, { asked });
    if (asked && !S.answers.access.copilotConnected) { S.error = refusal; paintFoot(); }
    return true;
  }

  async function saveCopilotPlan(agreedSignOut, seq) {
    const a = S.answers.access;
    const tenant = a.copilotAccount === GHE_COM_ACCOUNT_TYPE; const host = copilotAnswerHost(a);
    S.cpWriting = true;
    const r = await call('/api/providers/copilot', { method: 'PATCH', body: { ...copilotPlanBody(a), agreedSignOut } });
    S.cpWriting = false;
    if (closed()) return false;
    if (r.data?.code === SIGN_IN_CHANGED && await rereadSignIn(r.data.error, seq)) return false;
    if (closed()) return false;
    if (!r.ok || !isRecord(r.data?.copilot)) {
      if (seq === S.cpSeq) { S.error = r.data?.error || "Couldn't save the GitHub Copilot plan"; S.errField = tenant && HOST_REFUSAL.test(r.data?.error || '') ? HOST_FIELD : null; }
      return false;
    }
    // Why: Also for an overtaken save: the server has stored it, and S.saved must not keep the old plan.
    S.provSeq++; S.saved.providers = r.data;
    S.cpSavedHost = host;
    const live = S.answers.access;
    rebase(seq === S.cpSeq ? { copilotAccount: live.copilotAccount, copilotHost: live.copilotHost } : savedCopilotAnswers(r.data));
    return true;
  }

  async function signIn() {
    const a = S.answers.access;
    if (S.saved.providers?.broker?.enabled || S.cpBusy) return;
    const to = copilotAnswerHost(a);
    if (!to) { refuseHost(); return; }
    const seq = ++S.cpSeq; S.cpBusy = true; S.error = ''; S.errField = null; paint();
    const read = await call('/api/providers');
    if (closed()) return;
    if (seq !== S.cpSeq) { S.cpBusy = false; paint(); return; }
    if (!read.ok) { S.cpBusy = false; S.error = read.data?.error || CHECK_FAILED; paint(); return; }
    const cp = read.data?.copilot || {}; const from = copilotBlockHost(cp);
    if (from !== to && cp.connected) { S.cpBusy = false; showSignIn(read.data); return; }
    if (from === to && copilotBlockHost(S.saved.providers?.copilot) !== to) {
      S.provSeq++; S.saved.providers = read.data; syncCopilotSignIn();
      if (a.copilotAccount === savedCopilotAnswers(read.data).copilotAccount) rebase({ copilotAccount: a.copilotAccount, copilotHost: a.copilotHost });
      if (a.copilotConnected) { S.cpBusy = false; paint(); return; }
    }
    const want = copilotPlanBody(a);
    if (want.accountType !== (cp.accountType || 'individual') || (want.enterpriseHost || null) !== (cp.enterpriseHost || null)) {
      const saved = await saveCopilotPlan(null, seq);
      if (closed()) return;
      if (!saved || seq !== S.cpSeq) { S.cpBusy = false; paint(); return; }
    }
    await startCopilotFlow(seq);
  }

  async function startCopilotFlow(seq) {
    paint();
    const start = await call('/api/providers/copilot/login', { method: 'POST', body: {} });
    if (closed()) return;
    S.cpBusy = false;
    // Why: Polling an overtaken code would sign in an account for the plan the person has left.
    if (seq !== S.cpSeq) { paint(); return; }
    if (!start.ok) { S.error = start.data?.error || 'Sign-in did not start'; paint(); return; }
    const flow = { ...start.data, status: `Waiting for approval on ${start.data.host || copilotAnswerHost(S.answers.access)}…` };
    S.cpFlow = flow; paint();
    const poll = async () => {
      if (closed() || S.cpFlow !== flow) return;
      const r = await call(`/api/providers/copilot/login/${encodeURIComponent(flow.deviceCode)}`, { method: 'POST', body: {} });
      if (closed() || S.cpFlow !== flow) return;
      if (r.data?.ok) {
        const live = S.answers.access;
        live.copilotConnected = true; live.copilotLogin = r.data.login || ''; S.cpFlow = null;
        const list = await call('/api/providers/copilot/models');
        if (closed() || seq !== S.cpSeq) return;
        S.copilotModels = list.ok && Array.isArray(list.data?.models) ? list.data.models : []; S.copilotModelsAsked = true;
        paint(); return;
      }
      if (r.status === 0) { S.cpT = timers.setTimeout(poll, Math.max(3, flow.interval || 5) * 1000); return; }
      if (r.data?.error || !r.ok) { S.cpFlow = { ...flow, error: r.data?.error || `HTTP ${r.status}` }; paint(); return; }
      S.cpT = timers.setTimeout(poll, Math.max(3, Number(r.data?.interval) || flow.interval || 5) * 1000);
    };
    S.cpT = timers.setTimeout(poll, Math.max(3, Number(flow.interval) || 5) * 1000);
  }

  async function signOut() {
    if (S.cpBusy) return;
    const a = S.answers.access;
    // Why: signIn() refuses without a usable host: signing out first would leave the person signed out.
    if (!copilotAnswerHost(a)) { refuseHost(); return; }
    const named = { host: copilotBlockHost(S.saved.providers?.copilot), login: a.copilotLogin };
    cancelFlow(); const seq = S.cpSeq; S.cpBusy = true; paint();
    const now = await call('/api/providers');
    if (closed()) return;
    // Why: Cancel works while this is read: going on would sign out an account the person chose to keep.
    // Why: Cancel can come while that read is out: without this check the account is signed out anyway.
    if (seq !== S.cpSeq || !S.cpSwitch) { S.cpBusy = false; paint(); return; }
    if (!now.ok) { S.cpBusy = false; S.error = now.data?.error || CHECK_FAILED; paint(); return; }
    const cp = now.data?.copilot;
    if (cp?.connected && ((cp.login || '') !== named.login || copilotBlockHost(cp) !== named.host)) { S.cpBusy = false; showSignIn(now.data); return; }
    S.cpWriting = true;
    const r = await call('/api/providers/copilot/logout', { method: 'POST', body: { agreedSignOut: named } });
    S.cpWriting = false;
    if (closed()) return;
    if (r.data?.code === SIGN_IN_CHANGED && await rereadSignIn(r.data.error, seq)) return;
    if (closed()) return;
    S.cpBusy = false;
    if (!r.ok) { if (seq === S.cpSeq) S.error = r.data?.error || "Couldn't sign out of GitHub Copilot"; paint(); return; }
    S.cpSwitch = false; a.copilotConnected = false; a.copilotLogin = '';
    // Why: Skip step reads this: still true, it would show the signed-out account as connected.
    if (S.saved.providers?.copilot) S.saved.providers.copilot.connected = false;
    paint();
    if (seq === S.cpSeq) await signIn();
  }

  function cancelMove() {
    if (S.cpBusy) return;
    cancelFlow();
    Object.assign(S.answers.access, savedCopilotAnswers(S.saved.providers)); S.cpSwitch = false;
    S.error = ''; S.errField = null;
    paint();
  }
  async function move() {
    if (S.saved.providers?.broker?.enabled || S.cpBusy) return;
    const a = S.answers.access;
    if (!copilotAnswerHost(a)) { refuseHost(); return; }
    const named = { host: copilotBlockHost(S.saved.providers?.copilot), login: a.copilotLogin };
    const seq = ++S.cpSeq; S.cpBusy = true; S.error = ''; S.errField = null; paint();
    const saved = await saveCopilotPlan(named, seq);
    if (closed()) return;
    if (!saved) { S.cpBusy = false; paint(); return; }
    syncCopilotSignIn();
    // Why: A sign-in the server kept has the same login, so syncCopilotSignIn() leaves the old host's list.
    S.copilotModels = []; S.copilotModelsAsked = false; S.cpSwitch = false;
    if (seq !== S.cpSeq || S.answers.access.copilotConnected) { S.cpBusy = false; paint(); return; }
    await startCopilotFlow(seq);
  }

  return {
    signIn, cancel: cancelFlow, signOut, move, cancelMove,
    recheck: () => refreshProviders({ manual: true }),
    loadModels,
    onFocus: () => refreshProviders(),
    dispose() { S.cpSeq++; timers.clearTimeout(S.cpT); S.cpT = null; },
  };
}
