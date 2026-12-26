import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { imagesConfig, maskStoredSecret, resolveProviderSecret } from './settings.mjs';
import { modelEnvRef, isUpstreamBaseUrl, isLocalBaseUrl, envFlag } from './model-env.mjs';
import { brokerEnabled } from './broker-client.mjs';
import { sniffMime } from './ask-files.mjs';
import { imageSize } from './ask/show-files.mjs';
import { readBodyCapped } from './http-body.mjs';
import { abortError } from './async-util.mjs';
import { isMaskedEcho } from '../shared/is.mjs';
import { IMAGE_SERVICES, IMAGE_SHAPES, IMAGE_SIZE, IMAGE_ASPECT, IMAGES_MAX_PROMPT, originOf } from '../shared/image-services.mjs';

export { IMAGES_MAX_PROMPT };

export const IMAGES_TIMEOUT_MS = 180_000;
export const IMAGES_MAX_BYTES = 20 * 1024 * 1024;

const JSON_CAP = Math.ceil(IMAGES_MAX_BYTES * 4 / 3) + 64 * 1024;
const RETRY_MAX_MS = 30_000;
const MOCK_DELAY_MAX_MS = 10_000;
const MOCK_SIZE = Object.freeze({ wide: [384, 256], tall: [256, 384], square: [256, 256] });
const PICTURE_EXT = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']]);
const EXT_MIME = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' });
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEST_PROMPT = 'A small blue ceramic cup on a plain light grey table, soft daylight. No text, letters or logos.';

const PICTURES_OFF = 'pictures are off for this design';
const KEY_REJECTED = 'the image service rejected the key';
const UNREACHABLE = 'the image service could not be reached';
const NOT_A_PICTURE = 'the image service answered with something that is not a picture';
const VAR_REFUSED = 'Save the row before testing a key kept in a variable';
const VAR_UNSET = "the key's ${VAR} is not set in worca's environment";

export class ImagesError extends Error {
  constructor(message, status = 502) { super(message); this.name = 'ImagesError'; this.status = status; }
}

const stopError = () => abortError('This operation was aborted');

function readyOf(c) {
  if (!c.baseUrl || !c.model || c.price === null) return false;
  return c.apiKey ? !!resolveProviderSecret(c.apiKey, process.env, 'providers.images.apiKey') : isLocalBaseUrl(c.baseUrl);
}

export function imagesState() {
  const c = imagesConfig();
  const { apiKey, ...rest } = c;
  const ref = modelEnvRef(apiKey);
  return {
    ...rest,
    configured: readyOf(c),
    settable: !brokerEnabled(),
    keySet: !!apiKey,
    keySource: !apiKey ? null : ref ? 'env' : 'stored',
    keyRef: ref ? apiKey : null,
    keyMasked: apiKey && !ref ? maskStoredSecret(apiKey, 'providers.images.apiKey') : null,
    keyMissing: !!apiKey && !resolveProviderSecret(apiKey, process.env, 'providers.images.apiKey'),
  };
}

export function imagesReady() {
  return readyOf(imagesConfig());
}

export function pictureAskProblem({ shape, prompt } = {}) {
  if (!IMAGE_SHAPES.includes(shape)) return 'the shape must be wide, tall or square';
  if (typeof prompt !== 'string' || !prompt.trim()) return 'say what the picture shows';
  if (prompt.length > IMAGES_MAX_PROMPT) return `the description is longer than ${IMAGES_MAX_PROMPT} characters`;
  return null;
}

export function pictureSize(bytes) {
  let buf;
  try { buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes); } catch { return null; }
  const mime = sniffMime(buf);
  const ext = PICTURE_EXT.get(mime);
  if (!ext) return null;
  const size = imageSize(buf, mime);
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0) return null;
  return { ext, w: size.width, h: size.height };
}

function sameOrigin(a, b) {
  const o = originOf(a);
  return o !== '' && o !== 'null' && o === originOf(b);
}

function isLoopback(url) {
  if (!isUpstreamBaseUrl(url)) return false;
  const host = new URL(url.trim()).hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function endpoint(typed) {
  const stored = imagesConfig();
  const t = typed && typeof typed === 'object' ? typed : {};
  const c = { ...stored };
  if (typeof t.service === 'string' && Object.hasOwn(IMAGE_SERVICES, t.service) && t.service !== stored.service) {
    const preset = IMAGE_SERVICES[t.service];
    c.service = t.service;
    c.baseUrl = preset.baseUrl;
    c.model = preset.model;
  }
  if (typeof t.baseUrl === 'string' && isUpstreamBaseUrl(t.baseUrl)) c.baseUrl = t.baseUrl.trim().replace(/\/+$/, '');
  if (typeof t.model === 'string' && t.model.trim()) c.model = t.model.trim();
  let apiKey = '';
  let varRefused = false;
  let fromStored = false;
  if (typeof t.apiKey === 'string' && t.apiKey.trim() && !isMaskedEcho(t.apiKey)) {
    const typedKey = t.apiKey.trim();
    const mayRead = !brokerEnabled() && ((typedKey === stored.apiKey && sameOrigin(c.baseUrl, stored.baseUrl))
      || sameOrigin(c.baseUrl, IMAGE_SERVICES[c.service].baseUrl) || isLoopback(c.baseUrl));
    if (modelEnvRef(typedKey) && !mayRead) varRefused = true;
    else apiKey = typedKey;
  } else if (stored.apiKey && sameOrigin(c.baseUrl, stored.baseUrl)) { apiKey = stored.apiKey; fromStored = true; }
  const key = resolveProviderSecret(apiKey, process.env, fromStored ? 'providers.images.apiKey' : null);
  return { ...c, apiKey, key, unresolved: !!apiKey && !key, varRefused };
}

function retryAfterMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function drop(r) {
  // Why: cancel() rejects on a body that already broke, and an unhandled rejection ends the whole server.
  try { r.body?.cancel().catch(() => {}); } catch {}
}

async function readCapped(r, cap, signal) {
  const { buf, tooBig } = await readBodyCapped(r.body, cap, { signal });
  if (tooBig) throw new ImagesError(NOT_A_PICTURE);
  return buf;
}

function isHttpUrl(u) {
  try { const p = new URL(u).protocol; return p === 'http:' || p === 'https:'; } catch { return false; }
}

function flatPng(w, h, rgb) {
  const row = Buffer.alloc(1 + 3 * w);
  for (let x = 0; x < w; x++) rgb.copy(row, 1 + 3 * x);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 4 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

async function mockPicture({ prompt, shape, signal, c, t0 }) {
  const delay = /\bMOCK_DELAY_MS=(\d+)\b/.exec(prompt);
  const n = delay ? Number(delay[1]) : 0;
  if (n > 0 && n <= MOCK_DELAY_MAX_MS) {
    try { await sleep(n, undefined, { signal }); } catch { throw stopError(); }
  }
  if (/\bMOCK_REFUSE\b/.test(prompt)) throw new ImagesError('the image service refused this description: mock', 502);
  const [w, h] = MOCK_SIZE[shape];
  const rgb = createHash('sha256').update(prompt).digest().subarray(0, 3);
  return { bytes: flatPng(w, h, rgb), ext: 'png', w, h, model: c.model, ms: Math.round(performance.now() - t0), costUsd: c.price ?? 0 };
}

export async function generatePicture({ prompt, shape, fetch, signal, typed, timeoutMs = IMAGES_TIMEOUT_MS, mock } = {}) {
  const t0 = performance.now();
  if (signal?.aborted) throw stopError();
  const problem = pictureAskProblem({ shape, prompt });
  if (problem) throw new ImagesError(problem, 400);
  const c = endpoint(typed);
  if (!c.baseUrl || !c.model || c.unresolved || c.varRefused) throw new ImagesError(PICTURES_OFF, 409);
  if (mock ?? envFlag('WORCA_MOCK', 'ORCH_MOCK')) return mockPicture({ prompt, shape, signal, c, t0 });
  const deadline = new AbortController();
  let deadlineFired = false;
  let timer;
  const call = fetch ?? globalThis.fetch;
  try {
    timer = setTimeout(() => { deadlineFired = true; deadline.abort(); }, timeoutMs);
    const joined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    const preset = IMAGE_SERVICES[c.service];
    const body = { model: c.model, prompt, n: 1 };
    if (preset.sizeMode === 'aspect') body.aspect_ratio = IMAGE_ASPECT[shape];
    else body.size = IMAGE_SIZE[shape];
    Object.assign(body, preset.extra);
    if (preset.responseFormat) body.response_format = preset.responseFormat;
    const headers = { 'content-type': 'application/json' };
    if (c.key) headers.authorization = `Bearer ${c.key}`;
    const post = () => call(`${c.baseUrl}${preset.path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: joined });
    let r = await post();
    if (r.status === 429 || r.status === 503) {
      const wait = retryAfterMs(r.headers.get('retry-after'));
      if (wait !== null && wait <= RETRY_MAX_MS) {
        drop(r);
        await sleep(wait, undefined, { signal: joined });
        joined.throwIfAborted();
        r = await post();
      }
    }
    if (r.status === 401 || r.status === 403) { drop(r); throw new ImagesError(KEY_REJECTED); }
    if (r.status === 400) {
      const text = (await readCapped(r, JSON_CAP, joined)).toString('utf8');
      let said = '';
      try {
        const j = JSON.parse(text);
        if (j && typeof j === 'object' && j.error && typeof j.error.message === 'string') said = j.error.message.trim();
      } catch {}
      const message = (said || text.trim()).slice(0, 200);
      throw new ImagesError(message ? `the image service refused this description: ${message}` : 'the image service answered 400');
    }
    if (!r.ok) { drop(r); throw new ImagesError(`the image service answered ${r.status}`); }
    const raw = await readCapped(r, JSON_CAP, joined);
    let j;
    try { j = JSON.parse(raw.toString('utf8')); } catch { throw new ImagesError(NOT_A_PICTURE); }
    const item = j && typeof j === 'object' && Array.isArray(j.data) ? j.data[0] : null;
    if (!item || typeof item !== 'object') throw new ImagesError(NOT_A_PICTURE);
    let bytes;
    if (typeof item.b64_json === 'string') bytes = Buffer.from(item.b64_json, 'base64');
    else if (item.b64_json == null && typeof item.url === 'string' && isHttpUrl(item.url)) {
      joined.throwIfAborted();
      const got = await call(item.url, { headers: { 'user-agent': 'worca' }, signal: joined });
      if (!got.ok) { drop(got); throw new ImagesError(NOT_A_PICTURE); }
      bytes = await readCapped(got, IMAGES_MAX_BYTES + 1, joined);
    } else throw new ImagesError(NOT_A_PICTURE);
    if (bytes.length > IMAGES_MAX_BYTES) throw new ImagesError(NOT_A_PICTURE);
    const size = pictureSize(bytes);
    if (!size) throw new ImagesError(NOT_A_PICTURE);
    const cost = j.usage && typeof j.usage === 'object' ? j.usage.cost : undefined;
    const costUsd = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : c.price ?? 0;
    return { bytes, ext: size.ext, w: size.w, h: size.h, model: c.model, ms: Math.round(performance.now() - t0), costUsd };
  } catch (err) {
    if (signal?.aborted) throw stopError();
    if (deadlineFired) throw new ImagesError(`the image service did not answer in ${Math.max(1, Math.round(timeoutMs / 1000))} s`, 504);
    if (err instanceof ImagesError) throw err;
    throw new ImagesError(UNREACHABLE);
  } finally {
    clearTimeout(timer);
  }
}

export async function testImages(typed = {}, fetch) {
  try {
    const c = endpoint(typed);
    if (!c.baseUrl) return { ok: false, message: 'Enter a base URL' };
    if (!c.model) return { ok: false, message: 'Enter a model' };
    if (c.varRefused) return { ok: false, message: VAR_REFUSED };
    if (c.unresolved) return { ok: false, message: VAR_UNSET };
    const r = await generatePicture({ prompt: TEST_PROMPT, shape: 'square', fetch, typed });
    return { ok: true, w: r.w, h: r.h, ms: r.ms, dataUrl: `data:${EXT_MIME[r.ext]};base64,${r.bytes.toString('base64')}` };
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) };
  }
}
