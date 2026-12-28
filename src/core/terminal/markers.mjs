const ESC = '\x1b';
const BEL = '\x07';
const OSC = `${ESC}]`;
const CAN = '\x18';
const SUB = '\x1a';
const MAX_PENDING = 8192;
const MAX_MARK_PENDING = 1024 * 1024;

export function decodeB64(b64) {
  return Buffer.from(String(b64 || ''), 'base64').toString('utf8');
}

export function parseMark(body, nonce) {
  if (!nonce || !body.startsWith('133;')) return null;
  const [, kind, n, ...rest] = body.split(';');
  if (n !== nonce) return null;
  const arg = rest.join(';');
  if (kind === 'A' && !rest.length) return { type: 'prompt' };
  if (kind === 'C') return { type: 'start', command: decodeB64(arg) };
  if (kind === 'D') {
    if (!rest.length || arg === '') return { type: 'end', exitCode: null };
    return /^-?\d+$/.test(arg) ? { type: 'end', exitCode: Number(arg) } : null;
  }
  if (kind === 'W' && arg) return { type: 'cwd', cwd: decodeB64(arg) };
  return null;
}

function oscEnd(s, from) {
  for (let k = from; k < s.length; k++) {
    const c = s[k];
    if (c === BEL) return { bodyEnd: k, next: k + 1 };
    if (c === CAN || c === SUB) return { next: k, aborted: true };
    if (c === ESC) {
      if (k + 1 >= s.length) return null;
      if (s[k + 1] === '\\') return { bodyEnd: k, next: k + 2 };
      return { next: k, aborted: true };
    }
  }
  return null;
}

export class MarkerParser {
  constructor({ nonce } = {}) {
    this.nonce = nonce || null;
    this.pending = '';
    this.scanned = 0;
    this.inCommand = false;
    this.seen = false;
  }

  push(chunk) {
    const events = [];
    const s = this.pending + String(chunk);
    const resume = this.scanned;
    this.pending = '';
    this.scanned = 0;
    let text = '';
    let i = 0;
    while (i < s.length) {
      const j = s.indexOf(OSC, i);
      if (j < 0) {
        const cut = s.endsWith(ESC) ? 1 : 0;
        text += s.slice(i, s.length - cut);
        if (cut) this.pending = ESC;
        break;
      }
      text += s.slice(i, j);
      const end = oscEnd(s, j === 0 ? Math.max(2, resume - 1) : j + 2);
      if (!end) {
        const rest = s.slice(j);
        if (rest.length > (this.#ownMark(rest) ? MAX_MARK_PENDING : MAX_PENDING)) text += rest;
        else { this.pending = rest; this.scanned = rest.length; }
        break;
      }
      if (end.aborted) {
        text += s.slice(j, end.next);
        i = end.next;
        continue;
      }
      const mark = parseMark(s.slice(j + 2, end.bodyEnd), this.nonce);
      if (mark) {
        this.#output(text, events);
        text = '';
        this.#apply(mark, events);
      } else {
        text += s.slice(j, end.next);
      }
      i = end.next;
    }
    this.#output(text, events);
    return events;
  }

  #ownMark(rest) {
    if (!this.nonce || !rest.startsWith(`${OSC}133;`)) return false;
    const [, , n] = rest.slice(2, 2 + 16 + this.nonce.length).split(';');
    return n === this.nonce;
  }

  #output(text, events) {
    if (text && this.inCommand) events.push({ type: 'output', text });
  }

  #apply(mark, events) {
    this.seen = true;
    if (mark.type === 'start') {
      if (this.inCommand) events.push({ type: 'end', exitCode: null });
      this.inCommand = true;
      events.push(mark);
      return;
    }
    if (mark.type === 'end') {
      if (!this.inCommand) return;
      this.inCommand = false;
      events.push(mark);
      return;
    }
    events.push(mark);
  }
}

export function stripAnsi(s) {
  return String(s || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}
