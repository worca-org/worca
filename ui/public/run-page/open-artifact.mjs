// ui/public/run-page/open-artifact.mjs — a run's files on both run pages: which ones can be shown, the viewer that opens them, their
// download and the Artifacts tab.
import { isBrowsableKind } from '../../../src/shared/artifact-kinds.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { rawArtifactUrl } from '../artifacts/render.mjs';
// The popup viewer every artifact opener uses (Chat P5).
import { openArtifactViewer, downloadArtifact } from '../artifacts/viewer.mjs';
import { refusalText } from '../http.mjs';
import { decorateArtifact } from '../pinpoint-surfaces.mjs';
import { trayKey as pinpointTrayKey } from '../pinpoint-model.mjs';
import { baseName as artifactBaseName } from '../artifacts/common.mjs';
import { notify } from '../feedback.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { createArtifactsTab } from './artifacts-tab.mjs';

// ── Per-step artifact viewers (Phase 3 UI) ──────────────────────────────────
// DOM glue for per-step artifacts. The viewers live in ../artifacts/render.mjs and the
// Artifacts tab in ./artifacts-tab.mjs; this block opens one file through
// GET /api/runs/:id/artifact and renders it with the typed viewer. Content
// is untrusted DATA — the markdown path reuses the vendored marked + DOMPurify.

// The marked+DOMPurify seam, read at CALL time so a test harness can stub it via
// window.__worcaTestHooks.askMarkdown — the SAME hook the Ask panel wires.
export function artifactViewerDeps() {
  return {
    loadMarkdown: window.__worcaTestHooks?.askMarkdown
      ?? (() => Promise.all([import('/vendor/marked/marked.esm.js'), import('/vendor/dompurify/purify.es.mjs')])
        .then(([m, d]) => ({ marked: m.marked, createDOMPurify: d.default }))),
    // No LibreOffice on the server (the PDF probe answers 501): the simplified in-browser Office preview, loaded on demand.
    loadOfficeLite: () => import('../artifacts/office-lite.mjs'),
    officeImport: window.__worcaTestHooks?.officeImport,
  };
}

// The rel/path the artifact routes want. Live WS artifacts carry `path` (from the
// artifact event); the plural endpoint / DB rows carry `relPath`. Both resolve
// through the id-based GET /api/runs/:id/artifact route.
/** Does an ABSOLUTE live artifact path (the WS event carries the filesystem
 *  path) denote the same file as a server row's run-relative `relPath`?
 *
 *  One-directional, exactly like resolveIndexedArtifactForRow: the ABSOLUTE side
 *  may end with the relative one, never the reverse. Testing both ways made a
 *  root-level `index.html` equal `deck/index.html` — basenames collide across
 *  directories, which is the very reason the server matches in one direction —
 *  so hydration skipped one of the two and the live dedupe overwrote the other,
 *  leaving one file unreachable. */
function sameArtifactFile(absPath, rel) {
  const x = String(absPath || '').replace(/\\/g, '/');
  const y = String(rel || '').replace(/\\/g, '/');
  if (!x || !y) return false;
  return x === y || x.endsWith(`/${y}`);
}

function artifactRelOf(a) {
  return String((a && (a.relPath || a.path)) || '');
}

// Among rows that suffix-match `path`, the one that MEANS the same file is the
// one closest in length. This is resolveIndexedArtifactFileForRow's "exact first,
// then the LONGEST suffix" rule, written to work in EITHER direction because a
// live row carries an absolute path while a server row carries a relative one —
// so whichever side is longer, the right answer is the smallest leftover prefix.
// Its callers used to take the first suffix hit: with rows `index.html`
// and `deck/index.html`, a live `<run>/deck/index.html` matched both, merging two
// different files into one row and leaving the other unreachable. Returns -1 for
// no match.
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
    const gap = Math.abs(rel.length - want.length);      // 0 on an exact hit
    if (gap < bestGap) { bestGap = gap; best = i; }
  }
  return best;
}

// Synthetic/transient markers reach the UI (as live WS artifact events and, for
// 'pipeline'/'live-log', as index rows) but are NOT user-facing artifacts:
// 'pipeline' is the run DIR itself (never on-disk-resolvable, so its viewer 404s),
// 'live-log' is the raw NDJSON transcript, and 'questions' is scratch that the
// orchestrator deletes once the round is answered (never indexed; the Q&A lives
// in the step_questions table / get_run_progress) — clicking it would 404.
// All four detail gates (HD badge/visible, RD badge, grouped browser)
// share THIS predicate so they can never drift. It checks the KIND and that a
// path string is present — it cannot tell whether the file exists, so that is
// enforced where the row is created instead (orchestrator._afterExecution
// indexes only ports the agent actually wrote).
export function isDisplayableArtifact(a) {
  return !!a && !!(a.relPath || a.path) && isBrowsableKind(a.kind);
}

/** The three URLs the viewer reads one artifact through. */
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

  /** A path someone clicked — the End result chip (graph and History header), a `.log-artifact` line — opens the popup
   *  viewer. `srcKind` is the artifact KIND when the caller has one (a `.log-artifact` carries it in data-kind): an
   *  extension-less plan/review/result resolves by kind only through it. The run's own row for that file, when the page
   *  holds one, supplies its size, step and cycle. */
  async function openRunArtifact(ctx, path, srcKind) {
    const r = ctx && ctx.run;
    if (!r || !path) return null;
    const rel = String(path);
    const rows = Array.isArray(r.artifacts) ? r.artifacts : [];
    const at = closestArtifactIndex(rows, rel);
    const known = at >= 0 ? rows[at] : null;
    return openRunArtifactPopup(ctx, { ...(known || {}), kind: srcKind || (known && known.kind) || null, relPath: rel });
  }

  // ── The popup viewer (Chat P5) ───────────────────────────────────────────────
  // Every artifact opener — the Artifacts tabs, `.log-artifact` lines, the graph's End
  // result chip, the History header's result link and the Chat (chatDeps.openArtifact) — opens ONE popup
  // (../artifacts/viewer.mjs). #viewer-card keeps only the plain-text notices showViewer() writes.

  /** The live run, or the open History run's saved state, an artifact ctx names — for its step labels. */
  function artifactRunFor(ctx = {}) {
    if (ctx.run) return ctx.run;
    if (ctx.runId && runs.has(ctx.runId)) return runs.get(ctx.runId);
    const pid = ctx.pipelineId || ctx.runId;
    if (!pid) return null;
    for (const r of runs.values()) if (r && (r.pipelineId === pid || r.id === pid)) return r;
    const hs = historyDetail.histDetailState;
    return hs && hs.id === pid && hs.data && hs.data.state ? hs.data.state : null;
  }

  /** The artifact routes' base for a ctx ({pipelineId?, runId?, run?}): the run's id finds it in any store, a project's
   *  or a workspace's, running or saved. '' when nothing names a run. */
  function runArtifactBase(ctx = {}) {
    const r = artifactRunFor(ctx);
    const pid = ctx.pipelineId || (r && (r.pipelineId || r.id)) || ctx.runId || '';
    if (!pid) return '';
    return `/api/runs/${encodeURIComponent(pid)}`;
  }

  /** The viewer's `<Step>` for a node id; no node = the unattributed "Run" folder. */
  function artifactStepLabel(ctx, nodeId) {
    if (nodeId == null || nodeId === '') return 'Run';
    if (typeof ctx.nodeLabel === 'function') return ctx.nodeLabel(nodeId);
    const r = artifactRunFor(ctx);
    return nodeLabelLookup(r && r.stepper)(nodeId);
  }

  /** Open one artifact in the popup viewer. `ctx` = {pipelineId?, runId?, run?, nodeLabel?} — a Chat ref
   *  {runId, pipelineId, projectKey, workspaceId} is one; `list` = the files ←/→ step through. Resolves, once the first
   *  preview has rendered, to the viewer handle (null when ctx names no run). */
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
      // A row that does not say which step made it (a log line, the End chip) shows no step rather than a wrong one.
      metaFor: (a) => ({ step: a && a.nodeId !== undefined ? artifactStepLabel(c, a.nodeId) : null, cycle: a ? a.cycle : null }),
      deps: { ...artifactViewerDeps(), hljsLoader: diffHljsLoader },
      decorate: (o) => pinpointArtifact(c, base, o),
    });
    return viewer.ready.then(() => viewer);
  }

  /** Pinpoint (#669) on a markdown artifact in the popup: the selection actions, and — while the run can still take a
   *  direction — the tray that sends Disagree / Note / Use this back as one. */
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
      // A plan artifact (kind 'plan', saved under plans/), or a file named plan*.md.
      plan: artifact.kind === 'plan' || /(^|\/)plans?(\/|[^/]*\.md$)/i.test(rel),
      async sendBack(text) {
        try {
          const res = await fetch(`/api/runs/${encodeURIComponent(pid)}/directions`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
          });
          if (res.status === 201) return null;
          let m = `could not send (${res.status})`;
          try { const b = await res.json(); if (b && b.error) m = b.error; } catch { /* keep the fallback */ }
          return m;
        } catch { return `It may not have been sent. ${refusalText(0)}`; }
      },
      draft: pinpointDraft,
    });
  }

  /** A row's Download (the browser's hover button): the viewer's probe-then-save; a failure is a toast, the row has no
   *  room for it. */
  async function downloadRunArtifact(ctx, artifact) {
    const base = runArtifactBase(ctx || {});
    const rel = artifactRelOf(artifact);
    if (!base || !rel) return;
    const r = await downloadArtifact({ doc: document, fetch: (u, o) => fetch(u, o), url: runArtifactUrls(base).download(rel), name: artifactBaseName(rel) });
    if (!r.ok) notify({ tone: 'err', title: 'Download failed', detail: r.error });
  }

  // The Artifacts tab (./artifacts-tab.mjs), built once per page load.
  const artifactsTab = createArtifactsTab({ openArtifact: openRunArtifactPopup, downloadArtifact: downloadRunArtifact,
    isDisplayable: isDisplayableArtifact, relOf: artifactRelOf, closestIndex: closestArtifactIndex });

  function buildRdArtifacts(sec, ctx) { artifactsTab.buildLive(sec, ctx); }

  function buildHdArtifacts(sec, record, data) { artifactsTab.buildSaved(sec, record, data); }

  return { openRunArtifact, openRunArtifactPopup, downloadRunArtifact, buildRdArtifacts, buildHdArtifacts };
}
