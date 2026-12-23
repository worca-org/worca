// src/core/graph/shipped-seeds.mjs
// The workflows Worca ships as rows of the workflows table: each current graph, and the fingerprints of the shapes it
// was shipped as before (presentation-workflow.mjs says when to add one). The schema ladder brings an unedited row up
// to date from this list on every version bump. It never inserts from it: each row has a rung of its own in db.mjs, or
// a workflow a person deleted would come back.
//
// builtin-workflows.mjs must not import this file or a seed file: they take deepFreeze from it, and a seed file loaded
// first would then read this list before its own graph exists.
import { GRAPH_PRESENTATION_WORKFLOW, PRESENTATION_SHIPPED_FINGERPRINTS } from './presentation-workflow.mjs';
import { GRAPH_ARCHITECTURE_WORKFLOW, ARCHITECTURE_SHIPPED_FINGERPRINTS } from './architecture-workflow.mjs';
import { GRAPH_PROMO_VIDEO_WORKFLOW, PROMO_VIDEO_SHIPPED_FINGERPRINTS } from './promo-video-workflow.mjs';
import { GRAPH_BUILD_PLAN_WORKFLOW, BUILD_PLAN_SHIPPED_FINGERPRINTS } from './build-plan-workflow.mjs';
import { GRAPH_SHAPER_WORKFLOW, SHAPER_SHIPPED_FINGERPRINTS } from './shaper-workflow.mjs';

export const SHIPPED_SEEDS = Object.freeze([
  { graph: GRAPH_PRESENTATION_WORKFLOW, fingerprints: PRESENTATION_SHIPPED_FINGERPRINTS },
  { graph: GRAPH_ARCHITECTURE_WORKFLOW, fingerprints: ARCHITECTURE_SHIPPED_FINGERPRINTS },
  { graph: GRAPH_PROMO_VIDEO_WORKFLOW, fingerprints: PROMO_VIDEO_SHIPPED_FINGERPRINTS },
  { graph: GRAPH_BUILD_PLAN_WORKFLOW, fingerprints: BUILD_PLAN_SHIPPED_FINGERPRINTS },
  { graph: GRAPH_SHAPER_WORKFLOW, fingerprints: SHAPER_SHIPPED_FINGERPRINTS },
]);
