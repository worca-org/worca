// ui/public/workflows/agent-wizard.mjs — making a new agent: what it is for (step 1), the generation that writes it (step 2) and the
// draft to look over and save (step 3). A chat's agent draft comes in at step 3.
import { coerceDraftIcon } from '../../../src/shared/graph/agent-icon.mjs';
import { failureText, lostAnswer } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { safeJson } from '../http.mjs';
import { holdStill } from '../pending-saves.mjs';
import { agentEditSnap, agentFormRead, ICON_STAGED_MSG } from './agent-form.mjs';

// One checkbox per option into host; values bound via .checked (never innerHTML).
function buildChipChecks(host, options, selected) {
  host.innerHTML = '';
  const sel = new Set(Array.isArray(selected) ? selected : []);
  for (const opt of options) {
    const row = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = opt;
    cb.checked = sel.has(opt);
    const txt = document.createElement('span');
    txt.textContent = opt;
    row.append(cb, txt);
    host.appendChild(row);
  }
}

const chipValues = (host) => [...host.querySelectorAll('input:checked')].map((c) => c.value);

const AGW_STEP1_HINT = 'Name + purpose are required (or paste your own markdown).';

export function createAgentWizard({ host: el, deps }) {
  const {
    state, agents, agentFormRender, loadAgentsList, setAgentsMsg, invalidateAgentCaches, gvLoadAgents, routeWorkflows,
    showClaudeSignedOut, wfvGoCanvas, wfvRefocus,
  } = deps;

  let wizard;   // the open wizard's own state, new on every close (resetAgentWizard)
  resetAgentWizard();

  function resetAgentWizard() {
    wizard = { step: 1, genId: '', abort: null, draft: null, opening: false, ownMd: false };
  }

  async function enterAgentWizard({ draft = null } = {}) {
    // A re-entry of the same hash with no new draft must not wipe a chat draft sitting at the review step
    // (a draft leaves genId empty, so the old guard alone would reset it to step 1).
    const keepDraft = !draft && (wizard.opening || (wizard.draft && wizard.step === 3));
    // A chat's draft takes the place of a generation still running, which would land its own draft over the edits made here.
    if (draft) { leaveAgentWizard(); wizard.opening = true; }   // until its fields are filled in, below
    else if (!keepDraft && !wizard.genId && !wizard.abort) resetAgentWizard();
    const mine = wizard;
    if (!agents.list.length) await loadAgentsList();
    if (wizard !== mine) return;   // closed or entered anew meanwhile: the fields are not this entry's any more
    const keys = agents.list.filter((a) => a.scope !== 'workspace-only').map((a) => a.key);
    buildChipChecks(el.agwBefore, keys, []);
    buildChipChecks(el.agwAfter, keys, []);
    if (draft && draft.meta) {
      // A composer-chat draft: straight to the review step, exactly as an agentgen-done draft lands.
      // Step 1's fields are filled too, so Regenerate posts the draft's name and purpose, not empty ones.
      if (el.agwName) el.agwName.value = draft.meta.displayName || draft.meta.key || '';
      if (el.agwPurpose) el.agwPurpose.value = draft.meta.description || '';
      wizard.draft = draft;
      wizard.opening = false;
      agentFormRender(document.getElementById('agw-step-3'), draft.meta, {
        markdown: draft.markdown || '', mockWriterRoles: agents.mockWriterRoles, registryKeys: agents.list.map((a) => a.key),
      });
      const s3 = document.getElementById('agw-step-3');
      s3.__agentBase = agentEditSnap(s3);           // wfvSheetLoss: an untouched chat draft holds nothing to lose
      wizard.fromChat = true;
      wizard.chatKey = draft.meta.key || '';   // saveGeneratedAgent keeps it (a rename or a Regenerate too)
      showAgentWizardStep(3);
    } else {
      showAgentWizardStep(wizard.step || 1);
    }
    syncAgwStartEnabled();
  }

  /** The chat's agent card → Edit…: the wizard's review step with the draft (#workflows/agents/new, so Back works). */
  async function openAgentDraft(draft) {
    deps.wfvPendingDraft.agent = draft && draft.meta ? { ...draft, meta: coerceDraftIcon(draft.meta) } : draft;
    if (location.hash.slice(1) === 'workflows/agents/new') await routeWorkflows('agents/new');
    else location.hash = 'workflows/agents/new';
  }

  function showAgentWizardStep(step) {
    wizard.step = step;
    for (let i = 1; i <= 3; i++) {
      const pane = document.getElementById(`agw-step-${i}`);
      if (pane) pane.classList.toggle('hidden', i !== step);
    }
    // The step that held the focus is hidden now (Generate, Abort, a finished or failed generation): the new step's
    // first control takes it, never <body>, where Escape no longer reaches the sheet.
    wfvRefocus(document.getElementById(`agw-step-${step}`).querySelector('input, button'));
  }

  function syncAgwStartEnabled() {
    const name = el.agwName ? el.agwName.value.trim() : '';
    const purpose = el.agwPurpose ? el.agwPurpose.value.trim() : '';
    const own = wizard.ownMd;
    const md = el.agwOwnMd ? el.agwOwnMd.value.trim() : '';
    if (el.agwStart) el.agwStart.disabled = !(name && (own ? md : purpose));
  }

  async function startAgentGenerate() {
    // Generate on step 1 starts a NEW agent, whose key follows its name; Regenerate on step 3 keeps a chat draft's key.
    if (wizard.step === 1) wizard.chatKey = '';
    wizard.genId = ''; // gate stale events before the POST resolves
    if (el.agwStatus) el.agwStatus.textContent = 'Starting…';
    if (el.agwMsg) el.agwMsg.textContent = '';
    showAgentWizardStep(2);
    const abort = new AbortController();
    wizard.abort = abort;
    const body = {
      name: el.agwName.value.trim(),
      purpose: el.agwPurpose.value.trim(),
      details: el.agwDetails.value,
      expectedBefore: chipValues(el.agwBefore),
      expectedAfter: chipValues(el.agwAfter),
    };
    if (wizard.ownMd && el.agwOwnMd.value.trim()) body.userMarkdown = el.agwOwnMd.value;
    try {
      const res = await fetch('/api/agents/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: abort.signal,
      });
      const data = await safeJson(res);
      if (abort.signal.aborted) return;
      if (!res.ok || !data.genId) {
        wizard.abort = null;
        showAgentWizardStep(1);
        setAgwStep1Error(data.error || res.status, data.code);
        return;
      }
      wizard.genId = data.genId;
      const ws = state.ws;
      if (ws && state.wsReady) { try { ws.send(JSON.stringify({ type: 'subscribe', genId: data.genId })); } catch { /* ignore */ } }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      wizard.abort = null;
      showAgentWizardStep(1);
      setAgwStep1Error(lostAnswer(err) ? `The generation may have started. ${failureText(err)}` : err.message);
    }
  }

  function resetAgwStep1Hint() {
    const hint = el.agwStep1Hint;
    if (!hint) return;
    deps.claudeSignedOutHints.delete(hint);
    hint.classList.remove('err');
    hint.textContent = AGW_STEP1_HINT;
  }

  function setAgwStep1Error(message, code) {
    const hint = el.agwStep1Hint;
    if (!hint) return;
    if (code === 'claude-signed-out') { showClaudeSignedOut(hint, resetAgwStep1Hint); return; }
    deps.claudeSignedOutHints.delete(hint);
    hint.classList.add('err');
    hint.textContent = `Generation error: ${message}`;
  }

  function onAgentGenEvent(msg) {
    if (!msg || !msg.genId || msg.genId !== wizard.genId) return; // stale/aborted gen
    if (msg.type === 'agentgen-progress') {
      if (el.agwStatus) el.agwStatus.textContent = msg.message || '';
      return;
    }
    if (msg.type === 'agentgen-done') {
      wizard.abort = null;
      wizard.draft = msg.draft || null;
      wizard.fromChat = false;             // a generated (paid) draft: closing loses it
      const root = document.getElementById('agw-step-3');
      if (root && msg.draft) {
        agentFormRender(root, msg.draft.meta || {}, {
          markdown: msg.draft.markdown || '',
          mockWriterRoles: agents.mockWriterRoles,
          registryKeys: agents.list.map((a) => a.key),
        });
      }
      showAgentWizardStep(3);
      return;
    }
    if (msg.type === 'agentgen-error') {
      wizard.abort = null;
      wizard.genId = '';
      showAgentWizardStep(1);
      setAgwStep1Error(msg.message || 'failed');
    }
  }

  async function saveGeneratedAgent() {
    const mine = wizard;
    const root = document.getElementById('agw-step-3');
    const { meta, markdown, problems } = agentFormRead(root);
    // The wizard derives the key from the FINAL display name (createAgent in agent-store.mjs):
    // the user may rename the draft on Step 3, and the key must follow. Only the
    // card editor PUTs an existing key — and a chat draft (Edit… on its card) keeps the key the chat gave it, renamed or
    // regenerated: its card's Save & add, its `then` ops and a build card's draft list name the agent by that key (a
    // derived key left the card offering to save, and to place, the unedited draft as a second agent).
    if (wizard.chatKey) meta.key = wizard.chatKey;
    else delete meta.key;
    if (root.querySelector('.agent-f-iconstaged')?.value === '1') {   // no fieldError surface here
      if (el.agwMsg) { el.agwMsg.textContent = ICON_STAGED_MSG; el.agwMsg.className = 'form-msg err'; }
      return;
    }
    if (problems.length) {   // two rows with one form id never reach the store
      if (el.agwMsg) { el.agwMsg.textContent = problems.join(' · '); el.agwMsg.className = 'form-msg err'; }
      return;
    }
    if (el.agwMsg) { el.agwMsg.textContent = ''; el.agwMsg.className = 'form-msg'; }
    if (el.agwSave) el.agwSave.disabled = true;
    const release = holdStill(root.querySelector('.agent-form'));
    const refused = (text) => {
      if (wizard !== mine) setAgentsMsg(`Agent "${meta.displayName}": ${text}`, 'err');   // left meanwhile: the message line is not its own
      else if (el.agwMsg) { el.agwMsg.textContent = text; el.agwMsg.className = 'form-msg err'; }
    };
    try {
      const res = await fetch('/api/agents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ meta, markdown }),
      });
      const data = await safeJson(res);
      if (!res.ok) { // 400/409 keep the user on Step 3 with the error verbatim
        refused(data.error || `HTTP ${res.status}`);
        return;
      }
      invalidateAgentCaches();
      setAgentsMsg(`Agent "${data.meta.key}" created.`, 'ok');
      // Left while the answer was out: the sheet, or a new wizard's draft, is not this agent's to close.
      if (wizard === mine) { resetAgentWizard(); location.hash = 'workflows/agents'; }
      void gvLoadAgents().then(() => deps.wfvLibrary?.highlight('agent', data.meta.key));
    } catch (err) {
      refused(failureText(err));
    } finally {
      if (el.agwSave) el.agwSave.disabled = false;
      release();
    }
  }

  function abortAgentGen() {
    const genId = wizard.genId;
    if (wizard.abort) { try { wizard.abort.abort(); } catch { /* ignore */ } }
    if (genId) {
      fetch('/api/agents/generate/stop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ genId }),
      }).catch((e) => notify({ tone: 'err', title: 'The generation may still be running', detail: failureText(e), key: 'agent-gen-stop' }));
      const ws = state.ws;
      if (ws && state.wsReady) { try { ws.send(JSON.stringify({ type: 'unsubscribe', genId })); } catch { /* ignore */ } }
    }
    wizard.abort = null;
    wizard.genId = '';
  }

  /** The sheet leaves the wizard: a generation still running is stopped, and the next entry starts at step 1. */
  function leaveAgentWizard() {
    if (wizard.genId || wizard.abort) abortAgentGen();
    resetAgentWizard();
  }

  /** What closing the wizard now would throw away, as the confirm's message ('' = nothing). */
  function agentWizardLoss() {
    if (wizard.step === 2) return 'The agent is still being generated. Stop it and discard the result?';
    // A chat draft (Edit… on its card) stays on its card: only edits made here are lost.
    if (wizard.step === 3 && wizard.fromChat) {
      const s3 = document.getElementById('agw-step-3');
      return agentEditSnap(s3) === s3.__agentBase ? '' : 'Your changes to this draft are not saved (its chat card keeps the original). Leave and discard them?';
    }
    if (wizard.step === 3) return 'The generated agent is not saved yet. Leave and discard it?';
    return '';
  }

  function wire() {
    if (el.agwStart) el.agwStart.addEventListener('click', () => startAgentGenerate());
    if (el.agwAbort) el.agwAbort.addEventListener('click', () => { abortAgentGen(); showAgentWizardStep(1); });
    if (el.agwRegen) el.agwRegen.addEventListener('click', () => startAgentGenerate());
    if (el.agwSave) el.agwSave.addEventListener('click', () => saveGeneratedAgent());
    if (el.agwClose) el.agwClose.addEventListener('click', () => wfvGoCanvas());
    for (const input of [el.agwName, el.agwPurpose, el.agwOwnMd]) {
      if (input) input.addEventListener('input', syncAgwStartEnabled);
    }
    if (el.agwOwnToggle) el.agwOwnToggle.addEventListener('click', () => {
      wizard.ownMd = !wizard.ownMd;
      el.agwOwnToggle.classList.toggle('on', wizard.ownMd);
      el.agwOwnToggle.setAttribute('aria-checked', String(wizard.ownMd));
      if (el.agwOwnPane) el.agwOwnPane.classList.toggle('hidden', !wizard.ownMd);
      syncAgwStartEnabled();
    });
    // role=switch needs Space/Enter (mirrors the mock + autoscroll switches).
    if (el.agwOwnToggle) el.agwOwnToggle.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      el.agwOwnToggle.click();
    });
  }

  return { enterAgentWizard, leaveAgentWizard, agentWizardLoss, openAgentDraft, onAgentGenEvent, wire };
}
