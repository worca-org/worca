export const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const decode = (bytes) => UTF8.decode(bytes);

export const firstLineBreak = (text) => LINE_BREAK.exec(text)?.[0] ?? '';

export const lineAt = (source, index) => source.slice(0, index).split(LINE_BREAK).length;
