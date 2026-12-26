import { checkWebUrl } from './web-fetch.mjs';
import { ANY_HOST, hostAllowed } from '../web-allowlist.mjs';
import { clip, eventText, cardEventPrompt } from './card-event-text.mjs';

const str = (v) => (typeof v === 'string' ? v.trim() : '');

export function createWebValidator({ allowed, teamCap = () => null }) {
  return async function validateWebProposal(input) {
    const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    if (!str(inp.url)) return { ok: false, errors: ['url is required'] };
    let url;
    try { url = checkWebUrl(str(inp.url), [ANY_HOST]); } catch (err) { return { ok: false, errors: [err.message] }; }
    const host = url.hostname;
    if (hostAllowed(host, allowed())) return { ok: false, errors: [`${host} is already allowed — call web_fetch instead`] };
    const cap = teamCap();
    if (Array.isArray(cap) && !hostAllowed(host, cap)) {
      return { ok: false, errors: [`${host} is outside the team policy's web allowlist for this project — tell the user; a card cannot allow it`] };
    }
    const reason = clip(str(inp.reason), 200);
    return { ok: true, card: {
      type: 'web', kind: 'web', summary: `Read ${host}`, host, url: url.href.slice(0, 500),
      ...(reason ? { reason } : {}),
      change: { host },
    } };
  };
}

export function chatWebHosts(messages) {
  const out = [];
  for (const m of messages || []) {
    for (const b of Array.isArray(m?.blocks) ? m.blocks : []) {
      if (b && b.kind === 'card' && b.state === 'applied' && b.card?.type === 'web' && b.card.result?.scope === 'chat'
        && typeof b.card.host === 'string' && !out.includes(b.card.host)) out.push(b.card.host);
    }
  }
  return out;
}

export function webEventPrompt(answer) {
  const host = eventText(answer.card?.host, 253);
  const scope = answer.result?.scope === 'always' ? 'is on the allowlist from now on' : 'is allowed for this chat';
  return cardEventPrompt('web', answer, { summary: 200, error: 300,
    declined: `: do not fetch ${host} — answer without it`, applied: `: ${host} ${scope} — fetch it now` });
}

export function webNoticeText({ state, card = {}, result = null }) {
  const host = clip(card.host, 253);
  if (state === 'declined') return `Declined: ${clip(card.summary, 160)}`;
  if (state === 'failed') return `Could not allow ${host}: ${clip(result?.error || 'unknown error', 200)}`;
  return result?.scope === 'always' ? `Always allowing ${host}` : `Allowed ${host} for this chat`;
}
