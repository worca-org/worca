import { cardHead, answerSender, errLine, ownButton } from './card-chrome.mjs';
import { dueTime } from '../../../src/shared/format.mjs';
import { recoveryText } from '../../../src/shared/cli-finding.mjs';
import { appendInline } from '../engine-setup.mjs';

export function recoveryTitle(who = '', recovery = null) {
  if (recovery?.finding) return recoveryText(recovery.finding).title;
  return who ? `${who} failed` : 'A step failed';
}

function appendFindingBody(doc, panel, rec, now) {
  const t = recoveryText(rec.finding, { until: rec.network?.until ?? null, now: now() });
  const box = doc.createElement('div');
  box.className = 'finding-text recovery-finding';
  const line = (cls, text) => box.appendChild(appendInline(doc, doc.createElement('p'), text)).classList.add(cls);
  line('finding-cause', t.cause);
  if (t.fix) line('finding-fix', t.fix);
  if (t.hint) line('finding-hint', t.hint);
  panel.appendChild(box);
}

function appendRecoveryBody(doc, panel, rec) {
  const intro = doc.createElement('div');
  intro.className = 'gate-intro';
  const hint = rec.cls === 'auth'
    ? 'Re-authenticate (e.g. run `claude setup-token` or `/login`), then Retry.'
    : 'Fix the problem (wait out a limit, restore connectivity, top up credit), then Retry.';
  intro.textContent = `This step could not reach the model. ${hint} Or pause the run and come back later. Only Stop ends it.`;
  panel.appendChild(intro);

  if (rec.message) {
    const msg = doc.createElement('div');
    msg.className = 'issue-detail';
    msg.textContent = rec.message;
    panel.appendChild(msg);
  }

  if (rec.network && typeof rec.network === 'object') {
    const note = doc.createElement('div');
    note.className = 'gate-intro recovery-network';
    note.textContent = `Waiting for network… ${rec.network.host} is unreachable. worca picks Retry by itself when it answers again (until ${dueTime(rec.network.until)}). You can still Retry now or Pause.`;
    panel.appendChild(note);
  }
}

export function renderRecoveryCard(panel, pq, deps) {
  const { doc } = deps;
  const rec = pq.recovery || {};
  panel.appendChild(cardHead(doc, rec.finding ? recoveryTitle('', rec) : deps.title, deps.chip));
  if (rec.finding) appendFindingBody(doc, panel, rec, deps.now ?? Date.now);
  else appendRecoveryBody(doc, panel, rec);
  const giveUp = (Array.isArray(rec.options) && rec.options.find((o) => o && o.id !== 'retry')) || { id: 'pause' };
  const abort = giveUp.id === 'abort';
  const err = errLine(doc);
  const send = answerSender(deps, err);
  const quit = ownButton(doc, abort ? 'recovery-abort' : 'recovery-pause', abort ? 'Abort' : 'Pause',
    () => send({ decision: abort ? 'abort' : 'pause' }));
  quit.title = abort ? 'End the run here with this error. The worktree is torn down.'
    : 'Park the run here with this error as the reason. Nothing is discarded. Resume retries the step later.';
  const foot = doc.createElement('div');
  foot.className = 'qpanel-foot gate-actions';
  const offersRetry = !Array.isArray(rec.options) || rec.options.some((o) => o?.id === 'retry');
  foot.append(quit);
  if (offersRetry) foot.append(ownButton(doc, 'btn-primary recovery-retry', 'Retry', () => send({ decision: 'retry' })));
  panel.append(err, foot);
}
