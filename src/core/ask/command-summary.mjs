import { auxTextCall, isRefusalTitle } from '../title.mjs';
import { redactAskText } from './redact.mjs';
import { cleanCommandSummary } from './commands.mjs';
import { ASK_LIMITS } from './limits.mjs';

export const COMMAND_SUMMARY_SYSTEM = [
  'You describe one shell command for a chat transcript.',
  'Reply with ONE line and nothing else: what the command does in 3-10 words, starting with an -ing verb',
  '(for example "Syncing the latest code from dev"), no quotes, no trailing period.',
  'You see only the command, never its output. Never run anything, never ask questions, never add commentary.',
].join(' ');

const PROMPT_MAX = 2000;
const CACHE_MAX = 500;
const PICK_TTL_MS = 60_000;
const MAX_IN_FLIGHT = 4;

export const redactCommand = (command) => redactAskText(String(command ?? '')).trim();

export function buildSummaryPrompt(redacted) {
  return { systemPrompt: COMMAND_SUMMARY_SYSTEM, prompt: `Command:\n${String(redacted).slice(0, PROMPT_MAX)}` };
}

export function parseSummary(raw, max = ASK_LIMITS.commandSummaryMaxChars) {
  const first = String(raw || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  // Why: Without the lookbehind a reply of 100,000 quotes blocks the server for seconds.
  const line = first.replace(/^["'`“]+/, '').replace(/(?<!["'`”])["'`”]+$/, '').replace(/(?<!\.)\.+$/, '').trim();
  if (!line || isRefusalTitle(line)) return null;
  return cleanCommandSummary(line, max);
}

export function commandSummariesWanted({ flag, summariseCommands, mock, blocked } = {}) {
  return flag === true && summariseCommands !== false && !mock && !blocked;
}

export function createCommandSummariser({ pickModel, run, onCost, now = Date.now, cacheMax = CACHE_MAX, maxInFlight = MAX_IN_FLIGHT } = {}) {
  const cache = new Map();
  let picked = null;
  let pickedAt = -Infinity;
  let inFlight = 0;
  const remember = (key, value) => {
    cache.delete(key); cache.set(key, value);
    if (cache.size > cacheMax) cache.delete(cache.keys().next().value);
  };
  async function pick() {
    if (now() - pickedAt > PICK_TTL_MS) { picked = await pickModel(); pickedAt = now(); }
    return picked;
  }
  async function summarise(command, { signal } = {}) {
    const key = redactCommand(command);
    if (!key) return null;
    if (cache.has(key)) {
      const hit = cache.get(key);
      if (typeof hit === 'string') remember(key, hit);
      return hit;
    }
    if (inFlight >= maxInFlight) return null;
    inFlight += 1;
    const job = (async () => {
      const chosen = await pick();
      if (!chosen || (!chosen.model && chosen.source !== 'cli-decides')) return null;
      const out = await auxTextCall({ ...buildSummaryPrompt(key), model: chosen.model || undefined },
        { run, onCost, signal, effortOverride: chosen.effort || undefined });
      return parseSummary(out);
    })().catch(() => null).finally(() => { inFlight -= 1; });
    cache.set(key, job);
    const summary = await job;
    if (summary) remember(key, summary); else cache.delete(key);
    return summary;
  }
  return { summarise, size: () => cache.size };
}

// Why: The caller does not wait for this: an error that gets out ends the server.
export async function summariseCommandCard({ threadId, cardId, blockId, command }, { enabled, summariser, flipCard, broadcast }) {
  try {
    if (!enabled()) return null;
    const summary = await summariser.summarise(command);
    if (!summary || !enabled()) return null;
    if (!flipCard(threadId, cardId, { card: { summary } })) return null;
    broadcast({ type: 'ask-command-summary', threadId, blockId, summary });
    return summary;
  } catch { return null; }
}
