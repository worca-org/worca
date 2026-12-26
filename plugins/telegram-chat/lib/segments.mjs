import { toSlackMrkdwn, toTelegramHtml, escapeSlackText } from './markdown.mjs';

export const SEND_BACKOFF_DELAYS = [1000, 5000, 30000];

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const SLACK_STYLE = {
  title: (t) => `*${escapeSlackText(t)}*\n`,
  markdown: (v) => toSlackMrkdwn(v),
  bold: (v) => `*${escapeSlackText(v)}*`,
  code: (v) => `\`${escapeSlackText(v)}\``,
  code_block: (v) => `\`\`\`\n${escapeSlackText(v)}\n\`\`\``,
  link: (v, seg) => `<${String(seg.href ?? '').replace(/&/g, '&amp;')}|${escapeSlackText(v)}>`,
  text: (v) => escapeSlackText(v),
};

export const DISCORD_STYLE = {
  title: (t) => `**${t}**\n`,
  markdown: (v) => v ?? '',
  bold: (v) => `**${v}**`,
  code: (v) => `\`${v}\``,
  code_block: (v) => `\`\`\`\n${v}\n\`\`\``,
  link: (v, seg) => `[${v}](${seg.href ?? ''})`,
  text: (v) => v,
};

export const TELEGRAM_HTML_STYLE = {
  title: (t) => `<b>${escapeHtml(t)}</b>\n`,
  markdown: (v) => toTelegramHtml(v),
  bold: (v) => `<b>${escapeHtml(v)}</b>`,
  code: (v) => `<code>${escapeHtml(v)}</code>`,
  code_block: (v) => `<pre>${escapeHtml(v)}</pre>`,
  link: (v, seg) =>
    `<a href="${escapeHtml(seg.href ?? '')}">${escapeHtml(v)}</a>`,
  text: (v) => escapeHtml(v),
};

export function renderSegments(msg, style) {
  const parts = [];
  if (msg.title) {
    parts.push(style.title(msg.title));
  }
  for (const seg of msg.body) {
    const format = style[seg.kind] || style.text;
    parts.push(format(seg.value, seg));
  }
  return parts.join('');
}
