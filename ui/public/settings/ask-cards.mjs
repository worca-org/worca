import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { cardAlert, fieldError, withButton } from '../feedback.mjs';
import { channelBadge } from '../plugins-view.mjs';
import {
  collectAskWebFields, collectChatSettings, collectReplyToRunsToggle, collectRunStartToggle, collectScriptToolsToggle,
  collectSuggestionsToggle, collectSummariesToggle, renderAskWebFields, renderChatSettings, renderReplyToRunsToggle, renderRunStartToggle,
  renderScriptToolsToggle, renderSuggestionsToggle, renderSummariesToggle,
} from '../chat-settings-view.mjs';
import { askPatchToSettingsBody, readAskEngineSection, renderAskEngineSection } from '../engine-settings-view.mjs';
import { makeSwitch } from '../switch.mjs';
import { postSettingsCard, setHintMsg } from './cards.mjs';
import { testModelRow } from '../models/model-lists.mjs';
import { cssEscape, reportStatus } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';

function setAskHistoryMsg(text, kind) {
  reportStatus(document.getElementById('askHistoryMsg'), 'hint', text, kind);
}
function askHistoryCount(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
function normalizeAskHistory(data) {
  const num = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  return { threads: num(data?.threads), worktrees: num(data?.worktrees), attachments: num(data?.attachments), inFlight: num(data?.inFlight) };
}
function paintAskHistory(counts) {
  const line = document.getElementById('askHistoryCounts');
  const btn = document.getElementById('askHistoryDelete');
  if (!line || !btn) return;
  line.textContent = counts.threads
    ? `${askHistoryCount(counts.threads, 'chat')} · ${askHistoryCount(counts.worktrees, 'worktree')}`
    : 'No saved chats.';
  btn.disabled = counts.threads === 0;
}
const fetchAskHistory = async () => normalizeAskHistory(await jsonFetch('GET', '/api/ask/history'));
export async function loadAskHistory() {
  if (!document.getElementById('askHistoryCounts')) return;
  try { paintAskHistory(await fetchAskHistory()); } catch (e) { setAskHistoryMsg(e.message, 'err-inline'); }
}
function askHistoryConfirmMessage(c) {
  const lines = ['This permanently deletes all chat history:'];
  if (c.threads) lines.push(`• ${askHistoryCount(c.threads, 'chat thread')} and ${c.threads === 1 ? 'its transcript' : 'their transcripts'}`);
  if (c.worktrees) {
    lines.push(`• ${askHistoryCount(c.worktrees, 'git worktree')} checked out for ${c.threads === 1 ? 'that chat' : 'those chats'} (removed from ${c.worktrees === 1 ? 'its source repo' : 'their source repos'})`);
  }
  if (c.attachments) lines.push(`• ${askHistoryCount(c.attachments, 'attachment')}`);
  if (c.inFlight) lines.push(`• ${askHistoryCount(c.inFlight, 'chat')} currently in progress will be stopped`);
  lines.push('Runs started from these chats are not affected. This cannot be undone.');
  return lines.join('\n');
}

export function createAskCards({ host: el, deps }) {
  const { settingsCardPainted, mountSettingsCard, setChatSummariesPref, confirmModal, setChatLinksPref } = deps;

  async function paintChatSettings(prefs, stillClean = () => true) {
    if (!el.chatSettingsHost) return;
    const channels = (await jsonResult('GET', '/api/chat/status')).data.channels || [];
    if (!stillClean()) return;
    el.chatSettingsHost.replaceChildren(renderChatSettings({ prefs, channels }));
    settingsCardPainted('chatSettingsSave');
  }

  function onChannelStatus(msg) {
    const key = `${msg.plugin}/${msg.channelId}`;
    const row = (deps.marketplacePage?.state?.channelStatus || []).find((c) => c.plugin === msg.plugin && c.channelId === msg.channelId);
    if (row) Object.assign(row, { state: msg.state, detail: msg.detail ?? null });
    for (const b of document.querySelectorAll(`.pl-channel[data-channel-key="${cssEscape(key)}"]`)) {
      b.replaceWith(channelBadge(document, { ...msg, displayName: b.textContent.split(' · ')[0] }));
    }
    for (const b of document.querySelectorAll(`.chat-state[data-channel-key="${cssEscape(key)}"]`)) {
      const stateCls = { connected: 'green', degraded: 'waiting', connecting: 'waiting', unconfigured: 'waiting' }[msg.state] || 'red';
      b.className = `badge ${stateCls} chat-state`;
      b.textContent = msg.state;
      if (msg.detail) b.title = msg.detail;
    }
  }

  function paintAskSettings(data) {
    const turns = document.getElementById('askMaxTurns');
    const budget = document.getElementById('askMaxBudgetUsd');
    const noCap = document.getElementById('askNoCap');
    if (!turns || !budget || !noCap) return;
    turns.value = data.askMaxTurns == null ? '' : String(data.askMaxTurns);
    noCap.checked = data.askMaxBudgetUsd === null;
    budget.disabled = noCap.checked;
    budget.value = data.askMaxBudgetUsd == null ? '' : String(data.askMaxBudgetUsd);
    const scriptHost = document.getElementById('ask-script-tools-host');
    if (scriptHost) scriptHost.replaceChildren(renderScriptToolsToggle({ prefs: data.chat || {} }, { doc: document }));
    const suggestHost = document.getElementById('ask-suggestions-host');
    if (suggestHost) suggestHost.replaceChildren(renderSuggestionsToggle({ prefs: data.chat || {} }, { doc: document }));
    const runStartHost = document.getElementById('ask-run-start-host');
    if (runStartHost) runStartHost.replaceChildren(renderRunStartToggle({ prefs: data.chat || {} }, { doc: document }));
    const runRepliesHost = document.getElementById('ask-run-replies-host');
    if (runRepliesHost) runRepliesHost.replaceChildren(renderReplyToRunsToggle({ prefs: data.chat || {} }, { doc: document }));
    const summariesHost = document.getElementById('ask-summaries-host');
    if (summariesHost) summariesHost.replaceChildren(renderSummariesToggle({ prefs: data.chat || {} }, { doc: document }));
    setChatSummariesPref(data.chat);
    const webHost = document.getElementById('ask-web-host');
    if (webHost) webHost.replaceChildren(renderAskWebFields({ askWeb: data.askWeb }, { doc: document }));
    settingsCardPainted('askLimitsSave');
    void paintAskEngine(data);
  }
  let askEnginePaintSeq = 0;
  async function paintAskEngine(data, { force = false } = {}) {
    const root = document.getElementById('ask-engine-root');
    if (!root) return;
    if (!force && Object.keys(readAskEngineSection(root)).length) return;
    const seq = ++askEnginePaintSeq;
    const { data: cat } = await jsonResult('GET', '/api/ask/models');
    if (seq !== askEnginePaintSeq) return;
    // Why: The list takes time to load: a choice made meanwhile would be painted over.
    // Why: This check is no copy of the first: a pick made while the model list loads is lost without it.
    if (!force && Object.keys(readAskEngineSection(root)).length) return;
    const catalog = Array.isArray(cat.models) ? cat.models.map((m) => ({ ...m, engine: m.engine || 'claude' })) : [];
    renderAskEngineSection(root, { catalog, askEngine: data.askEngine ?? undefined, askEngineUnavailable: data.askEngineUnavailable || null, askModels: data.askModels || {}, defaults: cat.defaults || {}, onTest: testModelRow, status: document.getElementById('askEngineMsg') });
  }
  function readAskLimits() {
    const turnsEl = document.getElementById('askMaxTurns');
    const capEl = document.getElementById('askMaxBudgetUsd');
    const turnsRaw = turnsEl.value.trim();
    const noCap = document.getElementById('askNoCap').checked;
    const budgetRaw = capEl.value.trim();
    let askMaxTurns = '';
    if (turnsRaw !== '') {
      const n = Number(turnsRaw);
      if (!Number.isInteger(n) || n < 1 || n > 500) { fieldError(turnsEl, 'Enter a whole number from 1 to 500, or leave it blank.'); return null; }
      askMaxTurns = n;
    }
    let askMaxBudgetUsd = '';
    if (noCap) askMaxBudgetUsd = null;
    else if (budgetRaw !== '') {
      const b = Number(budgetRaw);
      if (!Number.isFinite(b) || b < 0.1 || b > 100) { fieldError(capEl, 'Enter an amount from 0.1 to 100, or tick No cap.'); return null; }
      askMaxBudgetUsd = b;
    }
    const scriptHost = document.getElementById('ask-script-tools-host');
    const webHost = document.getElementById('ask-web-host');
    const askWebBody = webHost ? collectAskWebFields(webHost) : null;
    const suggestHost = document.getElementById('ask-suggestions-host');
    const summariesHost = document.getElementById('ask-summaries-host');
    const runStartHost = document.getElementById('ask-run-start-host');
    const runRepliesHost = document.getElementById('ask-run-replies-host');
    const chat = {
      ...(scriptHost ? collectScriptToolsToggle(scriptHost) : {}),
      ...(suggestHost ? collectSuggestionsToggle(suggestHost) : {}),
      ...(summariesHost ? collectSummariesToggle(summariesHost) : {}),
      ...(runStartHost ? collectRunStartToggle(runStartHost) : {}),
      ...(runRepliesHost ? collectReplyToRunsToggle(runRepliesHost) : {}),
    };
    return { askMaxTurns, askMaxBudgetUsd,
      ...(Object.keys(chat).length ? { chat } : {}),
      ...(askWebBody ? { askWeb: askWebBody } : {}) };
  }
  async function deleteAskHistory() {
    setAskHistoryMsg('');
    let counts;
    try { counts = await fetchAskHistory(); } catch (e) { setAskHistoryMsg(e.message, 'err'); return; }
    paintAskHistory(counts);
    if (!counts.threads) return;
    const ok = await confirmModal({
      title: 'Delete all chat history?',
      message: askHistoryConfirmMessage(counts),
      confirmLabel: 'Delete everything',
      danger: true,
    });
    if (!ok) return;
    const { ok: deleted, status, data } = await jsonResult('DELETE', '/api/ask/threads');
    if (!deleted) { setAskHistoryMsg(refusalText(status, data), 'err'); if (status) await loadAskHistory(); return; }
    const removed = normalizeAskHistory(data.removed);
    const failed = Array.isArray(data.failed) ? data.failed.length : 0;
    const summary = `Deleted ${askHistoryCount(removed.threads, 'chat')} and ${askHistoryCount(removed.worktrees, 'worktree')}.`;
    if (failed) setAskHistoryMsg(`${summary} ${askHistoryCount(failed, 'chat')} could not be removed.`, 'err');
    else setAskHistoryMsg(summary, 'ok');
    await loadAskHistory();
  }
  function paintChatLinksSettings(data) {
    setChatLinksPref(!(data && data.chatLinksInPanel === false));
    const host = document.getElementById('chatLinksInPanelHost');
    if (!host) return;
    const { row, input } = makeSwitch(document, { ariaLabel: 'Open chat links in the panel', checked: deps.chatLinksPref !== false,
      data: { setting: 'chatLinksInPanel' } });
    input.id = 'chatLinksInPanel';
    input.setAttribute('aria-labelledby', 'chatLinksInPanelLabel');
    host.replaceChildren(row);
  }

  function wire() {
    mountSettingsCard({ card: 'chat-settings-card', save: 'chatSettingsSave', read: () => ({ chat: collectChatSettings(el.chatSettingsHost) }) });

    if (el.chatSettingsHost) el.chatSettingsHost.addEventListener('click', async (e) => {
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('chat-test')) return;
      const card = document.getElementById('chat-settings-card');
      cardAlert(card, null);
      await withButton(t, async () => {
        const { ok, status, data } = await jsonResult('POST', '/api/chat/test', { plugin: t.dataset.plugin, channelId: t.dataset.channelId });
        if (!ok) {
          const error = refusalText(status, data, 'GET');
          cardAlert(card, { title: failedTitle(status, 'Test message not sent', 'The test message may not have been sent'), detail: error });
          return { ok: false, error };
        }
        const failed = (data.results || []).filter((r) => !r.ok);
        if (!failed.length) return { ok: true };
        const detail = failed[0].error?.message || failed[0].error?.kind || '';
        cardAlert(card, { title: `Delivery failed for ${failed.map((f) => f.chatId).join(', ')}`, detail });
        return { ok: false, error: detail };
      }, { busy: 'Sending…', done: 'Delivered' });
    });
    mountSettingsCard({ card: 'ask-settings-card', save: 'askLimitsSave', reset: 'askLimitsReset',
      read: readAskLimits, clear: () => ({ askMaxTurns: '', askMaxBudgetUsd: '' }), paint: paintAskSettings });
    document.getElementById('askEngineSave')?.addEventListener('click', (e) => {
      const body = askPatchToSettingsBody(readAskEngineSection(document.getElementById('ask-engine-root')));
      if (!Object.keys(body).length) { setHintMsg('askEngineMsg', 'Nothing changed.', ''); return; }
      setHintMsg('askEngineMsg', '', '');
      // Why: Painting the other Chat cards here would throw away what the person is typing in them.
      postSettingsCard(body, { card: document.getElementById('ask-engine-card'), button: e.currentTarget, gate: false,
        paint: (data) => paintAskEngine(data, { force: true }), appliesWhen: 'New chats use this.' });
    });
    document.getElementById('askNoCap')?.addEventListener('change', () => {
      const budget = document.getElementById('askMaxBudgetUsd');
      if (budget) budget.disabled = document.getElementById('askNoCap').checked;
    });
    document.getElementById('askHistoryDelete')?.addEventListener('click', deleteAskHistory);
    document.getElementById('chatLinksInPanelHost')?.addEventListener('change', async (e) => {
      const sw = e.target.closest?.('#chatLinksInPanel');
      if (!sw || sw.disabled) return;
      sw.disabled = true;
      const r = await postSettingsCard({ chatLinksInPanel: sw.checked }, { card: document.getElementById('chat-links-card'), paint: paintChatLinksSettings });
      if (!r || !r.ok) paintChatLinksSettings({ chatLinksInPanel: deps.chatLinksPref !== false });
      else sw.disabled = false;
    });
  }

  return {
    paintChatSettings, onChannelStatus, paintAskSettings, paintAskEngine, paintChatLinksSettings, wire,
  };
}
