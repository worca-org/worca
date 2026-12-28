import { isBrowsableKind } from '../../../src/shared/artifact-kinds.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { rawArtifactUrl } from '../artifacts/render.mjs';
import { openArtifactViewer, downloadArtifact } from '../artifacts/viewer.mjs';
import { refusalText } from '../http.mjs';
import { decorateArtifact } from '../pinpoint-surfaces.mjs';
import { trayKey as pinpointTrayKey } from '../pinpoint-model.mjs';
import { baseName as artifactBaseName } from '../artifacts/common.mjs';
import { notify } from '../feedback.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { createArtifactsTab } from './artifacts-tab.mjs';

export function artifactViewerDeps() {
  return {
    loadMarkdown: window.__worcaTestHooks?.askMarkdown
      ?? (() => Promise.all([import('/vendor/marked/marked.esm.js'), import('/vendor/dompurify/purify.es.mjs')])
        .then(([m, d]) => ({ marked: m.marked, createDOMPurify: d.default }))),
    loadOfficeLite: () => import('../artifacts/office-lite.mjs'),
    officeImport: window.__worcaTestHooks?.officeImport,
  };
}

function sameArtifactFile(absPath, rel) {
  const x = String(absPath || '').replace(/\\/g, '/');
  const y = String(rel || '').replace(/\\/g, '/');
  if (!x || !y) return false;
  return x === y || x.endsWith(`/${y}`);
}

function artifactRelOf(a) {
  return String((a && (a.relPath || a.path)) || '');
}

export function closestArtifactIndex(list, path, accept = null) {
  const want = String(path || '');
  let best = -1;
  let bestGap = Infinity;
  if (!want) return best;
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (accept && !accept(a)) continue;
    const rel = artifactRelOf(a);
    if (!rel || !(sameArtifactFile(want, rel) || sameArtifactFile(rel, want))) continue;
    const gap = Math.abs(rel.length - want.length);
    if (gap < bestGap) { bestGap = gap; best = i; }
  }
  return best;
}

export function isDisplayableArtifact(a) {
  return !!a && !!(a.relPath || a.path) && isBrowsableKind(a.kind);
}

function runArtifactUrls(base) {
  return {
    text: (rel) => `${base}/artifact?rel=${encodeURIComponent(rel)}`,
    raw: (rel) => rawArtifactUrl(base, rel),
    download: (rel) => `${rawArtifactUrl(base, rel)}?download=1`,
    pdf: (rel) => `${rawArtifactUrl(base, rel)}?as=pdf`,
  };
}

export function createOpenArtifact({ deps }) {
  const { runs, historyDetail, diffHljsLoader, pinpoint, pinpointDraft } = deps;

  async function openRunArtifact(ctx, path, srcKind) {
    const r = ctx && ctx.run;
    if (!r || !path) return null;
    const rel = String(path);
    const rows = Array.isArray(r.artifacts) ? r.artifacts : [];
    const at = closestArtifactIndex(rows, rel);
    const known = at >= 0 ? rows[at] : null;
    return openRunArtifactPopup(ctx, { ...(known || {}), kind: srcKind || (known && known.kind) || null, relPath: rel });
  }

  function artifactRunFor(ctx = {}) {
    if (ctx.run) return ctx.run;
    if (ctx.runId && runs.has(ctx.runId)) return runs.get(ctx.runId);
    const pid = ctx.pipelineId || ctx.runId;
    if (!pid) return null;
    for (const r of runs.values()) if (r && (r.pipelineId === pid || r.id === pid)) return r;
    const hs = historyDetail.histDetailState;
    return hs && hs.id === pid && hs.data && hs.data.state ? hs.data.state : null;
  }

  function runArtifactBase(ctx = {}) {
    const r = artifactRunFor(ctx);
    const pid = ctx.pipelineId || (r && (r.pipelineId || r.id)) || ctx.runId || '';
    if (!pid) return '';
    return `/api/runs/${encodeURIComponent(pid)}`;
  }

  function artifactStepLabel(ctx, nodeId) {
    if (nodeId == null || nodeId === '') return 'Run';
    if (typeof ctx.nodeLabel === 'function') return ctx.nodeLabel(nodeId);
    const r = artifactRunFor(ctx);
    return nodeLabelLookup(r && r.stepper)(nodeId);
  }

  function openRunArtifactPopup(ctx, artifact, list = null) {
    const c = ctx || {};
    const base = runArtifactBase(c);
    if (!base || !artifact) return Promise.resolve(null);
    const viewer = openArtifactViewer({
      doc: document,
      win: window,
      fetch: (u, o) => fetch(u, o),
      artifact,
      list: Array.isArray(list) && list.length ? list : null,
      urls: runArtifactUrls(base),
      metaFor: (a) => ({ step: a && a.nodeId !== undefined ? artifactStepLabel(c, a.nodeId) : null, cycle: a ? a.cycle : null }),
      deps: { ...artifactViewerDeps(), hljsLoader: diffHljsLoader },
      decorate: (o) => pinpointArtifact(c, base, o),
    });
    return viewer.ready.then(() => viewer);
  }

  function pinpointArtifact(ctx, base, { artifact, stage, body, root }) {
    const rel = artifactRelOf(artifact);
    if (!rel || !/\.(md|markdown)$/i.test(rel)) return null;
    const run = artifactRunFor(ctx);
    const pid = ctx.pipelineId || (run && (run.pipelineId || run.id)) || ctx.runId || '';
    if (!pid) return null;
    const file = artifactBaseName(rel);
    const live = () => {
      const r = artifactRunFor(ctx);
      const status = String((r && r.status) || '').toLowerCase();
      return !!status && !ENDED_SET.has(status);
    };
    return decorateArtifact({
      pinpoint, doc: document, win: window, stage, body, root, file, key: pinpointTrayKey(pid, rel),
      storage: (() => { try { return window.localStorage; } catch { return null; } })(),
      live,
      plan: artifact.kind === 'plan' || /(^|\/)plans?(\/|[^/]*\.md$)/i.test(rel),
      async sendBack(text) {
        try {
          const res = await fetch(`/api/runs/${encodeURIComponent(pid)}/directions`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
          });
          if (res.status === 201) return null;
          let m = `could not send (${res.status})`;
          try { const b = await res.json(); if (b && b.error) m = b.error; } catch {}
          return m;
        } catch { return `It may not have been sent. ${refusalText(0)}`; }
      },
      draft: pinpointDraft,
    });
  }

  async function downloadRunArtifact(ctx, artifact) {
    const base = runArtifactBase(ctx || {});
    const rel = artifactRelOf(artifact);
    if (!base || !rel) return;
    const r = await downloadArtifact({ doc: document, fetch: (u, o) => fetch(u, o), url: runArtifactUrls(base).download(rel), name: artifactBaseName(rel) });
    if (!r.ok) notify({ tone: 'err', title: 'Download failed', detail: r.error });
  }

  const artifactsTab = createArtifactsTab({ openArtifact: openRunArtifactPopup, downloadArtifact: downloadRunArtifact,
    isDisplayable: isDisplayableArtifact, relOf: artifactRelOf, closestIndex: closestArtifactIndex });

  function buildRdArtifacts(sec, ctx) { artifactsTab.buildLive(sec, ctx); }

  function buildHdArtifacts(sec, record, data) { artifactsTab.buildSaved(sec, record, data); }

  return { openRunArtifact, openRunArtifactPopup, downloadRunArtifact, buildRdArtifacts, buildHdArtifacts };
}
