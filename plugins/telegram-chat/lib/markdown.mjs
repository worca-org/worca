function escHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Why: Slack reads <!channel> as a control sequence: unescaped text, code too, can notify everyone.
export function escapeSlackText(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function processWithCodeProtection(
  md,
  transformText,
  transformCodeBlock,
  transformInlineCode,
) {
  const placeholders = [];
  let idx = 0;

  function placeholder(value) {
    const key = `\x00PH${idx++}\x00`;
    placeholders.push({ key, value });
    return key;
  }

  let result = md.replace(/```([\s\S]*?)```/g, (_match, code) => {
    return placeholder(transformCodeBlock(code));
  });

  result = result.replace(/`([^`]+)`/g, (_match, code) => {
    return placeholder(transformInlineCode(code));
  });

  result = transformText(result);

  for (const { key, value } of placeholders) {
    result = result.replace(key, () => value);
  }

  return result;
}

export function toTelegramHtml(md) {
  if (!md) return '';

  return processWithCodeProtection(
    md,
    (text) => {
      text = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      text = text.replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        (_m, label, url) => `<a href="${url}">${label}</a>`,
      );
      text = text.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      text = text.replace(/\*(.+?)\*/g, '<i>$1</i>');
      text = text.replace(/~~(.+?)~~/g, '<s>$1</s>');
      return text;
    },
    (code) => `<pre>${escHtml(code)}</pre>`,
    (code) => `<code>${escHtml(code)}</code>`,
  );
}

export function toSlackMrkdwn(md) {
  if (!md) return '';

  return processWithCodeProtection(
    md,
    (text) => {
      text = escapeSlackText(text);
      text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, url) => {
        const safeUrl = url.replace(/\|/g, '%7C');
        const safeLabel = label.replace(/\|/g, '\u2758');
        return `<${safeUrl}|${safeLabel}>`;
      });
      const boldParts = [];
      let bIdx = 0;
      text = text.replace(/\*\*(.+?)\*\*/g, (_m, content) => {
        const key = `\x01B${bIdx++}\x01`;
        boldParts.push({ key, content });
        return key;
      });
      text = text.replace(/\*(.+?)\*/g, '_$1_');
      for (const { key, content } of boldParts) {
        text = text.replace(key, () => `*${content}*`);
      }
      text = text.replace(/~~(.+?)~~/g, '~$1~');
      return text;
    },
    (code) => `\`\`\`${escapeSlackText(code)}\`\`\``,
    (code) => `\`${escapeSlackText(code)}\``,
  );
}

export function toPlainText(md) {
  if (!md) return '';

  return processWithCodeProtection(
    md,
    (text) => {
      text = text.replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        (_m, label, url) => `${label} (${url})`,
      );
      text = text.replace(/\*\*(.+?)\*\*/g, '$1');
      text = text.replace(/\*(.+?)\*/g, '$1');
      text = text.replace(/~~(.+?)~~/g, '$1');
      return text;
    },
    (code) => code,
    (code) => code,
  );
}
