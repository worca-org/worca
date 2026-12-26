import { cardHead, answerSender, errLine, ownButton } from './card-chrome.mjs';
import { buildRoleFold } from './role-fold.mjs';

export function issueList(doc, issues) {
  const list = doc.createElement('ul');
  list.className = 'issues';
  issues.forEach((iss) => {
    const sev = String((iss && iss.severity) || 'suggestion').toLowerCase();
    const li = doc.createElement('li');
    li.className = `issue sev-${sev}`;

    const ihead = doc.createElement('div');
    ihead.className = 'issue-head';
    const sevEl = doc.createElement('span');
    sevEl.className = 'issue-sev';
    sevEl.textContent = sev;
    const titleEl = doc.createElement('span');
    titleEl.className = 'issue-title';
    titleEl.textContent = (iss && iss.title) || '(untitled issue)';
    ihead.append(sevEl, titleEl);
    li.appendChild(ihead);

    if (iss && iss.detail) {
      const det = doc.createElement('div');
      det.className = 'issue-detail';
      det.textContent = iss.detail;
      li.appendChild(det);
    }
    if (iss && iss.location) {
      const loc = doc.createElement('div');
      loc.className = 'issue-loc';
      loc.textContent = iss.location;
      li.appendChild(loc);
    }
    list.appendChild(li);
  });
  return list;
}

export function gateTitle(who = '') {
  return who ? `${who} needs a decision` : 'A decision is needed';
}

export function renderGateCard(panel, pq, deps) {
  const { doc } = deps;
  const issues = Array.isArray(pq.issues) ? pq.issues : [];
  panel.appendChild(cardHead(doc, deps.title, deps.chip));
  const intro = doc.createElement('div');
  intro.className = 'gate-intro';
  intro.textContent = `This cycle reached its limit${deps.wireCopy || ''}${issues.length ? ' with open issues' : ''}. Run another cycle to keep iterating, or accept the result as is.`;
  deps.tagLevel(intro, 'advanced');
  const plain = doc.createElement('div');
  plain.className = 'gate-intro';
  plain.dataset.maxLevel = 'simple';
  plain.textContent = issues.length
    ? 'The agents reviewed their own work and still see problems. Let them try once more, or carry on with what they have?'
    : 'The agents have used the attempts they are allowed. Let them try once more, or carry on with what they have?';
  panel.append(intro, plain);
  const fold = pq.roleReviews?.rounds?.length ? buildRoleFold(doc, pq.roleReviews, { sectionFallback: 'Diff', node: pq.nodeId }) : null;
  if (fold) panel.append(fold.line, fold.rows);
  else if (issues.length) panel.appendChild(issueList(doc, issues));
  const err = errLine(doc);
  const send = answerSender(deps, err);
  const foot = doc.createElement('div');
  foot.className = 'qpanel-foot gate-actions';
  foot.append(
    ownButton(doc, 'btn-quiet gate-continue', 'Accept as is', () => send({ decision: 'continue' })),
    ownButton(doc, 'btn-primary gate-another', 'Run another cycle', () => send({ decision: 'another' })));
  panel.append(err, foot);
}
