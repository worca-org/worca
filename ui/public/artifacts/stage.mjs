import { relOf, displayPath, previewKindFor, RAW_PREVIEW_KINDS, TEXT_PREVIEW_MAX_BYTES } from './common.mjs';
import { renderPreview, PINNABLE_PREVIEW_KINDS } from './preview.mjs';
import { safeJson } from '../http.mjs';

export const NO_PREVIEW = 'No preview for this file type';
export const OFFICE_NEEDS_LIBREOFFICE = 'Install LibreOffice to preview Office files';
const NUL = String.fromCharCode(0);
const OFFICE_INFO = Object.freeze({ 413: 'Too large to preview', 415: NO_PREVIEW, 422: 'Could not convert this file', 501: OFFICE_NEEDS_LIBREOFFICE });

export function errorText(err) {
  if (!err) return '';
  if (err.status === 404) return 'File not found';
  if (err.status === 413) return 'Too large to preview';
  if (err.status === 415) return NO_PREVIEW;
  return err.status ? `Could not load (HTTP ${err.status})` : 'Could not load';
}

export async function headOf(fetchFn, url) {
  try {
    const r = await fetchFn(url, { method: 'HEAD' });
    const v = r && r.ok && r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : null;
    const n = v == null || v === '' ? NaN : Number(v);
    return { ok: Boolean(r && r.ok), status: (r && r.status) || 0, size: Number.isFinite(n) && n >= 0 ? n : null };
  } catch {
    return { ok: false, status: 0, size: null };
  }
}

export async function utf16Text(fetchFn, url) {
  try {
    const r = await fetchFn(url);
    if (!r || !r.ok || typeof r.arrayBuffer !== 'function') return null;
    const b = new Uint8Array(await r.arrayBuffer());
    const enc = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : '';
    return enc ? new TextDecoder(enc).decode(b.subarray(2)) : null;
  } catch {
    return null;
  }
}

export function previewKindOf(a) {
  const p = a && a.previewKind;
  if (p) return p === 'none' || p === 'office' || PINNABLE_PREVIEW_KINDS.has(p) ? p : 'none';
  return previewKindFor(a && a.kind, relOf(a));
}

const STALE = Object.freeze({ state: 'stale' });
const info = (reason) => ({ state: 'info', reason });
const officeBad = (status) => (OFFICE_INFO[status] ? info(OFFICE_INFO[status]) : { state: 'error', message: errorText({ status }) });

async function officeLite({ rel, stage, urls, fetchFn, deps, live }) {
  let mod;
  try {
    mod = await deps.loadOfficeLite();
  } catch {
    return live() ? info(OFFICE_NEEDS_LIBREOFFICE) : STALE;
  }
  if (!live()) return STALE;
  return mod.renderOfficeLite({ name: rel, stage, url: urls.download(rel), downloadUrl: urls.download(rel), fetch: fetchFn, deps, live });
}

export async function loadPreview({ artifact: a, stage, urls, fetch: fetchFn, deps = {}, live = () => true, size = null, onSize = null, known = null }) {
  const rel = relOf(a);
  const shown = displayPath(rel);
  const kind = previewKindOf(a);
  const pin = a.previewKind && a.previewKind !== 'office' ? a.previewKind : null;
  if (kind === 'none') return info(NO_PREVIEW);
  if (kind === 'office') {
    if (typeof urls.pdf !== 'function') return info(NO_PREVIEW);
    const url = urls.pdf(rel);
    const probe = await headOf(fetchFn, url);
    if (!live()) return STALE;
    if (!probe.ok) {
      return probe.status === 501 && typeof deps.loadOfficeLite === 'function'
        ? officeLite({ rel, stage, urls, fetchFn, deps, live })
        : officeBad(probe.status);
    }
    await renderPreview({ kind: null, relPath: shown, url, previewKind: 'pdf' }, stage, deps);
    return { state: 'shown', media: null };
  }
  if (RAW_PREVIEW_KINDS.has(kind)) {
    const url = urls.raw(rel);
    const probe = await headOf(fetchFn, url);
    if (!live()) return STALE;
    if (probe.size != null && size == null && typeof onSize === 'function') onSize(probe.size);
    if (!probe.ok) return probe.status === 413 || probe.status === 415 ? info(errorText(probe)) : { state: 'error', message: errorText(probe) };
    await renderPreview({ kind: a.kind || null, relPath: shown, url, previewKind: pin }, stage, deps);
    return { state: 'shown', media: stage.querySelector('audio, video') };
  }
  let n = size;
  let text;
  if (known && typeof known.text === 'string') {
    if (known.binary) {
      const wide = n != null && n <= TEXT_PREVIEW_MAX_BYTES ? await utf16Text(fetchFn, urls.download(rel)) : null;
      if (!live()) return STALE;
      if (wide == null) return info(NO_PREVIEW);
      await renderPreview({ kind: a.kind || null, relPath: shown, text: wide, previewKind: pin }, stage, deps);
      return { state: 'shown', copyText: wide };
    }
    text = known.text;
  } else {
    if (n == null) {
      const got = (await headOf(fetchFn, urls.download(rel))).size;
      if (!live()) return STALE;
      if (got != null) { n = got; if (typeof onSize === 'function') onSize(got); }
    }
    if (Number(n) > TEXT_PREVIEW_MAX_BYTES) return info('Too large to preview');
    const res = await fetchFn(urls.text(rel));
    const data = await safeJson(res);
    if (!live()) return STALE;
    if (res.status === 413 || res.status === 415) return info(errorText({ status: res.status }));
    if (!res.ok) return { state: 'error', message: errorText({ status: res.status }) };
    text = typeof data.text === 'string' ? data.text : '';
    if (text.slice(0, 8192).includes(NUL)) {
      const wide = text.charCodeAt(0) === 0xfffd && text.charCodeAt(1) === 0xfffd ? await utf16Text(fetchFn, urls.download(rel)) : null;
      if (!live()) return STALE;
      if (wide == null) return info(NO_PREVIEW);
      await renderPreview({ kind: a.kind || null, relPath: shown, text: wide, previewKind: pin }, stage, deps);
      return { state: 'shown', copyText: wide };
    }
  }
  await renderPreview({ kind: a.kind || null, relPath: shown, text, previewKind: pin }, stage, deps);
  return { state: 'shown', text };
}
