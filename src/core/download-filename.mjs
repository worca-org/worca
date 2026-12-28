const WINDOWS_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\..*)?$/i;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_NAME = 200;
const MAX_BYTES = 255;
const utf8Size = (s) => new TextEncoder().encode(s).length;

export function downloadFilename(rel) {
  let name = String(rel ?? '').toWellFormed().split(/[\\/]/).filter(Boolean).pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(BIDI, '_').replace(/[. ]+$/, '');
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  if (Array.from(name).length > MAX_NAME || utf8Size(name) > MAX_BYTES) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    const stem = Array.from(ext ? name.slice(0, -ext.length) : name).slice(0, MAX_NAME - Array.from(ext).length);
    while (stem.length && utf8Size(stem.join('') + ext) > MAX_BYTES) stem.pop();
    const cut = stem.join('');
    name = (ext ? cut : cut.replace(/[. ]+$/, '')) + ext;
  }
  return name || 'artifact';
}

export function attachmentDisposition(rel) {
  const name = downloadFilename(rel);
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/[%\\"]/g, '_');
  const star = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}
