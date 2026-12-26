import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { worcaHome } from './home.mjs';
import { databaseSyncCtor, hasSqliteTable, mainDbFile, usableBackup } from './sqlite.mjs';
import { maybeMigrateFromFs } from './migrate-fs-to-db.mjs';
import { vcsAtUpgrade } from './project-kind.mjs';
import { backfillHumanHours } from './human-backfill.mjs';
import { SEED_TEMPLATES, NODE_ID_MAP, FB_WIRE_MAP } from './graph/seed-templates.mjs';
import { WORKFLOW_REVISIONS_DDL, WORKFLOW_TESTS_DDL, WORKFLOW_TEST_PROJECTS_DDL, WORKFLOW_TEST_CRITERIA_DDL, WORKFLOW_TEST_TABLES,
  WORKFLOW_TEST_CRITERIA_COLUMNS } from './workflow-tests/schema.mjs';
import { AGENT_TUNABLES } from '../shared/graph/validate.mjs';
import { pickTemplateExtras } from '../shared/graph/template.mjs';
import { GRAPH_PRESENTATION_WORKFLOW, presentationGraphFingerprint } from './graph/presentation-workflow.mjs';
import { GRAPH_ARCHITECTURE_WORKFLOW } from './graph/architecture-workflow.mjs';
import { GRAPH_PROMO_VIDEO_WORKFLOW } from './graph/promo-video-workflow.mjs';
import { GRAPH_BUILD_PLAN_WORKFLOW } from './graph/build-plan-workflow.mjs';
import { GRAPH_SHAPER_WORKFLOW } from './graph/shaper-workflow.mjs';
import { SHIPPED_SEEDS } from './graph/shipped-seeds.mjs';
import { closeOldShaperWork, oldShaperActs, oldShaperWork } from './migrations/old-shaper.mjs';
import { backfillResolveRounds } from './migrations/resolve-rounds.mjs';

let _db = null;
let _txDepth = 0;
let _stmtCache = new Map();

const BUSY_TIMEOUT_MS = 5000;

// Why: SQLite ignores busy_timeout on the switch to WAL: with no retry, a rival process fails this open.
const OPEN_RETRY_LIMIT = 100;
const OPEN_BACKOFF_MS = 15;

export const SCHEMA_VERSION = 119;

export const GUARDRAILS_DEFAULT_META_KEY = 'guardrails:default';

export function dbPath() {
  return join(worcaHome(), 'worca-cc.db');
}

export function getDb() {
  if (_db) return _db;
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const db = _openConfiguredMigrated();
  maybeMigrateFromFs(db);
  reconcileAfterFsImport(db);
  // Why: Set last: after a failed import the next getDb() would hand out a database without that data.
  _db = db;
  return _db;
}

function _openConfiguredMigrated() {
  for (let attempt = 0; ; attempt++) {
    let db = null;
    try {
      db = new (databaseSyncCtor())(dbPath());
      _configure(db);
      migrate(db);
      return db;
    } catch (err) {
      try { if (db) db.close(); } catch {}
      if (_isBusyError(err) && attempt < OPEN_RETRY_LIMIT) { _sleepMs(OPEN_BACKOFF_MS); continue; }
      throw err;
    }
  }
}

function _isBusyError(err) {
  if (err && (err.errcode === 5 || err.errcode === 6)) return true;
  // Why: On Windows a rival's first open can raise a passing "disk I/O error", so it is retried too.
  if (err && Number.isInteger(err.errcode) && (err.errcode & 0xff) === 10) return true;
  const msg = err && err.message ? err.message : String(err);
  return /locked|busy|disk I\/O error/i.test(msg);
}

function _sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function _configure(db) {
  // Why: SQLite does not wait for a lock on the switch to WAL: only the retry of the open covers that race.
  db.exec(`
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
  `);
}

const SCHEMA_V1 = `
-- projects: the named project registry (was projects.json: [{name,path}]).
-- key is the stable projectKey (store.mjs). name is case-insensitively unique.
CREATE TABLE projects (
  key        TEXT PRIMARY KEY,
  name       TEXT NOT NULL COLLATE NOCASE,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_projects_name ON projects (name COLLATE NOCASE);

-- workspaces: named sets of 2+ projects (was workspaces.json header fields).
-- id is the frozen workspaceKey (wks-<slug>-<sha1[:8]>). name is CI-unique.
-- metrics_project (v30, added via INCREMENTAL_COLUMNS/ladder, NOT in this base
-- DDL — matches diff_comments.parent_id) holds the team-metrics home: one
-- member's absolute path, or NULL for no home configured.
CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_workspaces_name ON workspaces (name COLLATE NOCASE);

-- workspace_projects: the ordered projectPaths[] of a workspace (was the array).
-- ordinal preserves the PERSISTED member order; (workspace_id, ordinal) is the PK.
-- project_key holds the ABSOLUTE member PATH (ordinal-ordered), NOT a key (A1);
-- the real projectKey is recomputed on read via store.projectKey(path) (one-way
-- hash). projectKeys/exists are derived on read (not stored), per
-- workspaces.mjs#annotate.
CREATE TABLE workspace_projects (
  workspace_id TEXT NOT NULL,
  project_key  TEXT NOT NULL,
  ordinal      INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, ordinal),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE
);

-- workflows: user workflow templates (was workflows/<id>.json). DEFAULT_WORKFLOW
-- stays built-in (not a row). steps/feedbacks are JSON (topology arrays).
CREATE TABLE workflows (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  steps      TEXT NOT NULL DEFAULT '[]',  -- JSON: [[ {id,key} ]]
  feedbacks  TEXT NOT NULL DEFAULT '[]',  -- JSON: [ {id,from,to} ]
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- project_config: per-project model/effort selection (was <projectDir>/.worca-cc/
-- config.json). steps/custom_models are JSON (the legacy {steps,customModels}
-- view). active_workflow_id remembers the last New-Pipeline choice. extra is JSON
-- preserving unknown top-level keys (e.g. webUiTesting).
CREATE TABLE project_config (
  project_key        TEXT PRIMARY KEY,
  steps              TEXT NOT NULL DEFAULT '{}',  -- JSON: { role: {model?,effort?,subagentModel?,fanOut?} }
  custom_models      TEXT NOT NULL DEFAULT '[]',  -- JSON: [ {id,label} ]
  active_workflow_id TEXT,
  extra              TEXT NOT NULL DEFAULT '{}'   -- JSON: unknown top-level keys
);

-- config_workflow_nodes: normalized per-node overrides (was config.json
-- workflows[wf].nodes[nodeId] = {model?,effort?,subagentModel?,fanOut?}). One row per node.
CREATE TABLE config_workflow_nodes (
  project_key TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  node_id     TEXT NOT NULL,
  model       TEXT,
  effort      TEXT,
  fan_out     INTEGER,  -- nullable boolean (0/1); NULL = inherit
  PRIMARY KEY (project_key, workflow_id, node_id)
);

-- config_workflow_feedbacks: normalized feedback cycle counts (was config.json
-- workflows[wf].feedbacks[fbId] = {maxCycles}). max_cycles is an integer >= 1.
CREATE TABLE config_workflow_feedbacks (
  project_key TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  fb_id       TEXT NOT NULL,
  max_cycles  INTEGER NOT NULL,
  PRIMARY KEY (project_key, workflow_id, fb_id)
);

-- pipelines: one run = one row (was state.json, scalar fields). workspace_key is
-- the composite "workspaces/<key>" tag for workspace runs (NULL for single-project).
-- target is 'project' | 'workspace'. date_prefix/base_name link plan/review md
-- files (pipeline-delete.mjs#deriveNames). branch/workspace_meta/stepper/tools are
-- JSON (objects/manifests). prompt is the resolved prompt body.
CREATE TABLE pipelines (
  id              TEXT PRIMARY KEY,
  project_key     TEXT NOT NULL,
  workspace_key   TEXT,
  target          TEXT NOT NULL DEFAULT 'project',
  title           TEXT,
  base_name       TEXT,
  date_prefix     TEXT,
  status          TEXT NOT NULL DEFAULT 'created',
  phase           TEXT NOT NULL DEFAULT 'created',
  cycle           INTEGER NOT NULL DEFAULT 0,
  started_at      TEXT,
  updated_at      TEXT,
  total_cost_usd  REAL NOT NULL DEFAULT 0,
  total_active_ms INTEGER NOT NULL DEFAULT 0,
  elapsed_ms      INTEGER NOT NULL DEFAULT 0,  -- the run clock, folded ms; 0 with a NULL elapsed_since = no figure (an old run)
  elapsed_since   INTEGER,                     -- epoch ms the run clock has been running since; NULL = parked or no figure
  prompt          TEXT,
  branch          TEXT,  -- JSON: { source, feature, worktreeDir, reusedExisting, ... }
  workspace_meta  TEXT,  -- JSON: { workspaceId, workspaceName, projectKeys, projects[], checkpointRefs, branches, workspaceDescription }
  stepper         TEXT,  -- JSON: buildStepperManifest() snapshot
  tools           TEXT   -- JSON: detectTools()/resolved tool descriptor
  -- resume_point TEXT (added v5): JSON dispatch position of a paused run (NULL otherwise)
);
CREATE INDEX idx_pipelines_project_started   ON pipelines (project_key, started_at);
CREATE INDEX idx_pipelines_workspace_started ON pipelines (workspace_key, started_at);
CREATE INDEX idx_pipelines_status            ON pipelines (status);

-- pipeline_steps: one row per state.steps[] entry (orchestrator _nodeStep/
-- _recordStep). key is the stable step key "<stepIndex>:<nodeId>[#cycle]".
-- running_since is the resume timestamp (null when paused); active_ms accumulates.
CREATE TABLE pipeline_steps (
  pipeline_id   TEXT NOT NULL,
  key           TEXT NOT NULL,
  node_id       TEXT,
  phase         TEXT,
  step_index    INTEGER,
  cycle         INTEGER,
  status        TEXT,
  started_at    TEXT,
  updated_at    TEXT,
  active_ms     INTEGER NOT NULL DEFAULT 0,
  running_since TEXT,
  cost_usd      REAL NOT NULL DEFAULT 0,
  -- session_id TEXT (added v5): Claude Code session id from the stream-json init event
  PRIMARY KEY (pipeline_id, key),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);

-- pipeline_events: append-only audit trail (was pipeline.md timeline lines, one
-- "- \`<ISO ts>\` <text>" per appendAudit call). id AUTOINCREMENT preserves order.
CREATE TABLE pipeline_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id TEXT NOT NULL,
  ts          TEXT NOT NULL,
  text        TEXT NOT NULL,
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX idx_pipeline_events_pipeline ON pipeline_events (pipeline_id, id);

-- clarify: one row per pipeline (was clarify.json + clarify-answers.json).
-- questions/answers are JSON ({questions:[...]} / {answers:[...]} payloads).
CREATE TABLE clarify (
  pipeline_id TEXT PRIMARY KEY,
  questions   TEXT,  -- JSON: { questions: [ {id,question,options[2..4],allowFreeText} ] }
                     --    OR: the full resolved ask form { kind:'form', … } (spec §9)
  answers     TEXT,  -- JSON: { answers: [ {id,question,choice} ] }
                     --    OR: { kind:'form', form, version, values } (spec §9)
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);

-- reviews: per-cycle review verdicts (was *-review-cycleN.json). kind is one of
-- refine|impl|plan|ws|webui (5-value open set, A2); verdict is JSON {issues:[...],summary}.
CREATE TABLE reviews (
  pipeline_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  cycle       INTEGER NOT NULL,
  verdict     TEXT,  -- JSON: { issues:[{severity,title,detail,location}], summary }
  PRIMARY KEY (pipeline_id, kind, cycle),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);

-- store_meta: per-project / per-workspace meta.json (runs/run-create.mjs ensureMeta/
-- ensureWorkspaceMeta). key is the store key; kind is 'project' | 'workspace';
-- data is the full meta JSON ({key,path,name,firstSeenAt} or the workspace shape).
CREATE TABLE store_meta (
  key  TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  data TEXT NOT NULL  -- JSON: the meta.json object
);

-- artifacts: NEW index of the FS markdown + extras paths kept on disk after the
-- migration. kind is e.g. plan|review|manual-checklist|webui-review|extra; rel_path
-- is relative to the pipeline/store dir. Replaces baseName-derivation in
-- pipeline-delete.mjs with an exact lookup.
CREATE TABLE artifacts (
  pipeline_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  rel_path    TEXT NOT NULL,
  PRIMARY KEY (pipeline_id, kind, rel_path),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
`;

const SCHEMA_V2 = `
-- sub_agents: one row per Task/Agent child agent a node spawned (canonical key is the
-- spawning tool_use id). PK (pipeline_id, id); FK to pipelines ONLY (ON DELETE CASCADE).
-- status ∈ running|finished|error|stopped. duration_ms/tokens/cost_usd are nullable
-- telemetry (populated only by the feature-detected hook-events path). step_key is a
-- plain grouping column (NO FK — survives writeState's pipeline_steps delete-all).
CREATE TABLE sub_agents (
  pipeline_id  TEXT NOT NULL,
  id           TEXT NOT NULL,
  step_key     TEXT,
  node_id      TEXT,
  step_index   INTEGER,
  cycle        INTEGER,
  label        TEXT,
  status       TEXT NOT NULL DEFAULT 'running',
  started_at   TEXT,
  finished_at  TEXT,
  duration_ms  INTEGER,
  tokens       INTEGER,
  cost_usd     REAL,
  PRIMARY KEY (pipeline_id, id),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX idx_sub_agents_pipeline ON sub_agents (pipeline_id);
CREATE INDEX idx_sub_agents_step     ON sub_agents (pipeline_id, step_key);
`;

const SCHEMA_V3 = `ALTER TABLE sub_agents ADD COLUMN ui_phase TEXT;`;

const SCHEMA_V4 = `
CREATE TABLE pipeline_phases (
  pipeline_id TEXT NOT NULL,
  ordinal     INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',  -- pending|running|done|error
  started_at  TEXT,
  finished_at TEXT,
  PRIMARY KEY (pipeline_id, ordinal),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);

CREATE TABLE pipeline_tasks (
  pipeline_id   TEXT NOT NULL,
  id            TEXT NOT NULL,
  phase_ordinal INTEGER NOT NULL,
  task_index    INTEGER NOT NULL,
  title         TEXT,
  file_rel_path TEXT,
  node_id       TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',  -- pending|running|done|error
  started_at    TEXT,
  finished_at   TEXT,
  PRIMARY KEY (pipeline_id, id),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX idx_pipeline_tasks_pipeline ON pipeline_tasks (pipeline_id);
`;

const SCHEMA_V5 = `
ALTER TABLE pipelines ADD COLUMN resume_point TEXT;
ALTER TABLE pipeline_steps ADD COLUMN session_id TEXT;
`;

const SCHEMA_V6 = `
ALTER TABLE sub_agents ADD COLUMN skills TEXT;
ALTER TABLE pipeline_steps ADD COLUMN skills TEXT;
`;

const SCHEMA_V7 = `
ALTER TABLE sub_agents ADD COLUMN subagent_type TEXT;
`;

const SCHEMA_V8 = `
ALTER TABLE sub_agents ADD COLUMN graphify_count INTEGER;
ALTER TABLE pipeline_steps ADD COLUMN graphify_count INTEGER;
`;

const SCHEMA_V9 = `
ALTER TABLE workflows ADD COLUMN domain TEXT;
`;

const SCHEMA_V10 = `
ALTER TABLE pipelines ADD COLUMN owner_pid    INTEGER;
ALTER TABLE pipelines ADD COLUMN owner_host   TEXT;
ALTER TABLE pipelines ADD COLUMN heartbeat_at TEXT;
`;

const STEP_QUESTIONS_DDL = `
CREATE TABLE IF NOT EXISTS step_questions (
  pipeline_id TEXT NOT NULL,
  step_key    TEXT NOT NULL,
  round       INTEGER NOT NULL,
  node_id     TEXT,
  agent_key   TEXT,
  questions   TEXT,  -- JSON: { questions: [ {id,question,options[2..4],allowFreeText} ] }
                     --    OR: the full resolved ask form { kind:'form', … } (spec §9)
  answers     TEXT,  -- JSON: { answers: [ {id,question,choice} ] }
                     --    OR: { kind:'form', form, version, values } (spec §9)
  PRIMARY KEY (pipeline_id, step_key, round),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
`;

const SOURCE_BINDINGS_DDL = `
CREATE TABLE IF NOT EXISTS source_bindings (
  scope_type TEXT NOT NULL,   -- 'project' | 'workspace'
  scope_key  TEXT NOT NULL,   -- projects.key | workspaces.id
  plugin     TEXT NOT NULL,
  source_id  TEXT NOT NULL,
  profile    TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope_type, scope_key, plugin, source_id)
);
`;

const GUARDRAIL_SETS_DDL = `
CREATE TABLE IF NOT EXISTS guardrail_sets (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  settings   TEXT NOT NULL DEFAULT '{}',  -- JSON: the 5-key guardrails shape (sanitizeGuardrails on read)
  origin     TEXT,                        -- 'plugin:<name>' provenance; NULL = user-created; built-ins are never rows
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const COST_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS cost_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id TEXT NOT NULL,
  step_key    TEXT,
  amount_usd  REAL NOT NULL,
  ts          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cost_ledger_ts ON cost_ledger (ts);
`;

const MODEL_COST_FLAGS_DDL = `
CREATE TABLE IF NOT EXISTS model_cost_flags (
  model_id   TEXT PRIMARY KEY COLLATE NOCASE,
  flagged_at TEXT NOT NULL
);
`;

// Why: A column added only here never reaches a database that already has the table.
const ASK_DDL = `
CREATE TABLE IF NOT EXISTS ask_threads (
  id          TEXT PRIMARY KEY,            -- 'ask_' + 8 hex
  title       TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  model       TEXT,                        -- last model / effort used
  effort      TEXT,
  session_id  TEXT,                        -- claude session for --resume; NULL = fresh
  context     TEXT,                        -- JSON: last page context
  totals      TEXT NOT NULL DEFAULT '{}'   -- JSON {costUsd,input,output,cacheRead,cacheCreation,turns,agents}
);
CREATE TABLE IF NOT EXISTS ask_messages (
  id          TEXT PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,            -- MAX(seq)+1 allocated inside tx()
  role        TEXT NOT NULL,               -- user | assistant | system
  text        TEXT NOT NULL DEFAULT '',
  blocks      TEXT,                        -- JSON array (ask-worca-design.md §7.1 block schema)
  status      TEXT,                        -- assistant: streaming | done | stopped | error
  reason      TEXT,                        -- stopped: user | max_turns | max_budget
  model       TEXT,
  effort      TEXT,
  usage       TEXT,                        -- JSON {input,output,cacheRead,cacheCreation}
  cost_usd    REAL,                        -- NULL when the turn ended before a \`result\`
  duration_ms INTEGER,
  created_at  TEXT NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_ask_messages_thread ON ask_messages (thread_id, seq);
CREATE TABLE IF NOT EXISTS ask_attachments (
  id          TEXT PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
  message_id  TEXT,
  name        TEXT NOT NULL,               -- sanitized basename (display only)
  bytes       INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_attachments_thread ON ask_attachments (thread_id);
CREATE TABLE IF NOT EXISTS ask_run_links (
  thread_id   TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
  run_id      TEXT NOT NULL,               -- runs-Map UUID from POST /api/run
  pipeline_id TEXT,                        -- short id, from the first \`state\` event
  card_id     TEXT,
  status      TEXT,                        -- last seen status
  phase       TEXT,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (thread_id, run_id)
);
`;

const ASK_COST_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS ask_cost_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  TEXT NOT NULL,
  message_id TEXT,
  amount_usd REAL NOT NULL,
  tokens     INTEGER,
  model      TEXT,
  ts         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_cost_ledger_ts ON ask_cost_ledger (ts);
`;

const ASK_WORKTREES_DDL = `
CREATE TABLE IF NOT EXISTS ask_worktrees (
  id              TEXT PRIMARY KEY,          -- 'wt_' + 8 hex
  thread_id       TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
  project_key     TEXT NOT NULL,
  project_dir     TEXT NOT NULL,             -- source repo at creation time
  ref             TEXT NOT NULL,             -- last ref the model checked out (label)
  resolved_commit TEXT NOT NULL,             -- HEAD sha after the last navigation
  run_id          TEXT,                      -- set when created via run-id sugar
  worktree_dir    TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_worktrees_thread ON ask_worktrees (thread_id);
`;

const DIFF_COMMENTS_DDL = `
CREATE TABLE IF NOT EXISTS diff_comments (
  id           TEXT PRIMARY KEY,            -- 'dc_' + 8 hex
  store_key    TEXT NOT NULL,               -- '<projectKey>' | 'workspaces/<workspaceId>'
  pipeline_id  TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  project_key  TEXT,                        -- member project of a workspace patch; NULL otherwise
  path         TEXT NOT NULL,               -- NEW-side path of the anchored section
  old_path     TEXT,                        -- the section's source path (rename): the read-time both-sides guard
  side         TEXT NOT NULL,               -- 'old' | 'new'
  line_no      INTEGER NOT NULL,
  line_text    TEXT,                        -- snapshot of the anchored row, captured server-side
  body         TEXT NOT NULL,
  author       TEXT NOT NULL,               -- 'user' | 'ask'
  resolved     INTEGER NOT NULL DEFAULT 0,
  resolved_at  TEXT,
  sent_run_id  TEXT,                        -- 8-hex pipeline id; NEVER auto-resolves
  source       TEXT,                        -- RESERVED (GitHub sync) — unused
  external_url TEXT,                        -- RESERVED (GitHub sync) — unused
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diff_comments_run ON diff_comments (store_key, pipeline_id);
CREATE TABLE IF NOT EXISTS ask_card_comments (
  card_id    TEXT NOT NULL,                 -- proposal card id; the block itself is JSON in ask_messages
  comment_id TEXT NOT NULL REFERENCES diff_comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (card_id, comment_id)
);
`;

const SCHEDULED_RUNS_DDL = `
CREATE TABLE IF NOT EXISTS schedules (
  id             TEXT PRIMARY KEY,           -- 'sch_' + 8 hex
  title          TEXT,
  project_key    TEXT,
  project_dir    TEXT,
  workspace_id   TEXT,
  request        TEXT NOT NULL,              -- JSON: POST /api/run body shape (+ internal)
  rule           TEXT NOT NULL,              -- JSON: recurrence rule (local time + tz)
  overlap        TEXT NOT NULL DEFAULT 'skip',   -- skip | start | queue
  max_failures   INTEGER NOT NULL DEFAULT 3,     -- 0 = never pause
  failure_streak INTEGER NOT NULL DEFAULT 0,
  if_missed      TEXT NOT NULL DEFAULT 'run',    -- run | skip
  grace_min      INTEGER NOT NULL DEFAULT 360,
  status         TEXT NOT NULL DEFAULT 'active', -- active | paused | ended
  pause_reason   TEXT,                       -- user | failure_streak
  runs_count     INTEGER NOT NULL DEFAULT 0,
  next_run_at    TEXT,
  last_result    TEXT,                       -- last occurrence outcome (display)
  ask_thread_id  TEXT,                       -- the Ask Worca card that made it (NULL = made by hand)
  ask_card_id    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_runs (
  id           TEXT PRIMARY KEY,             -- the runId UUID the fired run will carry
  schedule_id  TEXT REFERENCES schedules(id) ON DELETE CASCADE,
  title        TEXT,
  project_key  TEXT,
  project_dir  TEXT,
  workspace_id TEXT,
  run_at       TEXT NOT NULL,                -- UTC ISO instant
  request      TEXT NOT NULL,                -- JSON: POST /api/run body shape (+ internal)
  status       TEXT NOT NULL DEFAULT 'scheduled', -- scheduled|firing|fired|canceled|skipped|missed|failed
  if_missed    TEXT NOT NULL DEFAULT 'run',
  grace_min    INTEGER NOT NULL DEFAULT 360,
  attempts     INTEGER NOT NULL DEFAULT 0,
  retry_at     TEXT,                         -- next attempt after a transient start error
  queued       INTEGER NOT NULL DEFAULT 0,   -- overlap=queue: waiting for the previous run
  forced       INTEGER NOT NULL DEFAULT 0,   -- Run now: start at once, bypass missed/overlap checks
  owner_pid    INTEGER,                      -- a waiting --wait CLI (or the firing process)
  owner_host   TEXT,
  pipeline_id  TEXT,
  fail_reason  TEXT,
  ask_thread_id TEXT,
  ask_card_id  TEXT,
  after_kind   TEXT,                         -- v34: 'ticket' | 'pipeline' | NULL (a timed ticket)
  after_id     TEXT,                         -- v34: scheduled_runs.id | pipelines.id
  after_policy TEXT NOT NULL DEFAULT 'done', -- v34: done | any
  source_from_previous INTEGER NOT NULL DEFAULT 0,  -- v34: start on the predecessor's feature branch
  resume_pipeline_id TEXT,                 -- v44: resume this paused pipeline instead of starting a new run
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_runs_due ON scheduled_runs (status, run_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_runs_schedule ON scheduled_runs (schedule_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_runs_after ON scheduled_runs (after_id);
CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  scope       TEXT NOT NULL DEFAULT 'schedule',
  kind        TEXT NOT NULL,                 -- missed|failed|skipped|late|paused|completed|run_error|run_paused|ended|retrying
  severity    TEXT NOT NULL DEFAULT 'problem',   -- problem | info
  schedule_id TEXT,
  ticket_id   TEXT,
  pipeline_id TEXT,
  project_dir TEXT,
  title       TEXT,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  read_at     TEXT,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_scope ON notifications (scope, created_at);
`;

const SCHEMA_V11 = `
ALTER TABLE config_workflow_nodes ADD COLUMN ask_questions INTEGER;
${STEP_QUESTIONS_DDL}
`;

// Why: A column only in its CREATE TABLE or its rung never reaches some databases: list it here too.
const INCREMENTAL_COLUMNS = {
  designs:                { models_json: 'TEXT', pictures: 'INTEGER NOT NULL DEFAULT 1', sound_json: 'TEXT', origin_thread_id: 'TEXT' },
  req_cost_ledger:        { brief_id: 'INTEGER', attachment_id: 'TEXT', helper_message_id: 'INTEGER',
                            engine: 'TEXT', step: 'TEXT', cost_kind: 'TEXT', input_tokens: 'INTEGER', output_tokens: 'INTEGER' },
  req_features:           { early_start_reason: 'TEXT', model_json: 'TEXT' },
  req_turns:              { engine: 'TEXT', notices_json: 'TEXT' },
  req_helper_messages:    { engine: 'TEXT', notices_json: 'TEXT' },
  req_briefs:             { engine: 'TEXT', made_cost_usd: 'REAL', made_cost_kind: 'TEXT' },
  req_starts:             { files_json: "TEXT NOT NULL DEFAULT '[]'",
                            note: 'TEXT', note_overrides: 'INTEGER NOT NULL DEFAULT 0' },
  run_groups:             { name_source: "TEXT NOT NULL DEFAULT 'user'" },
  req_export_links:       { origin: "TEXT NOT NULL DEFAULT 'export'" },
  req_attachments:        { fetch_json: 'TEXT', read_engine: 'TEXT' },
  pipelines:              { resume_point: 'TEXT', owner_pid: 'INTEGER', owner_host: 'TEXT', heartbeat_at: 'TEXT',
                            source_type: "TEXT DEFAULT 'prompt'", source_ref: 'TEXT', guardrails_id: 'TEXT',
                            archived_at: 'TEXT', cost_cap_override: 'INTEGER NOT NULL DEFAULT 0',
                            pr_url: 'TEXT', pr_number: 'INTEGER', pr_state: 'TEXT', pr_checked_at: 'TEXT',
                            outcome: 'TEXT',
                            scheduled_for: 'TEXT', schedule_id: 'TEXT',
                            policy_state: 'TEXT',
                            human_hours: 'REAL NOT NULL DEFAULT 0',
                            started_by: 'TEXT',
                            started_by_source: 'TEXT',
                            review_stats: 'TEXT',
                            elapsed_ms: 'INTEGER NOT NULL DEFAULT 0',
                            elapsed_since: 'INTEGER',
                            run_setup: 'TEXT',
                            deleted_at: 'TEXT',
                            pr_verdict: 'TEXT',
                            pr_base: 'TEXT',
                            release_version: 'TEXT',
                            release_target: 'TEXT',
                            release_at: 'TEXT',
                            release_url: 'TEXT',
                            release_error: 'TEXT',
                            pr_auto: 'TEXT',
                            finished_at: 'TEXT',
                            credit_key: 'TEXT',
                            rerun_of: 'TEXT',
                            plan_ref: 'TEXT',
                            extras_names: 'TEXT',
                            is_test: 'INTEGER' },
  pipeline_steps:         { session_id: 'TEXT', skills: 'TEXT', graphify_count: 'INTEGER',
                            execution_id: 'TEXT', exec_kind: 'TEXT', agent_key: 'TEXT', ended_at: 'TEXT',
                            exec_trigger: 'TEXT', exec_result: 'TEXT', exec_meta: 'TEXT',
                            human_hours: 'REAL', human_signals: 'TEXT' },
  sub_agents:             { ui_phase: 'TEXT', skills: 'TEXT', subagent_type: 'TEXT', graphify_count: 'INTEGER',
                            run_model: 'TEXT' },
  workflows:              { domain: 'TEXT', origin: 'TEXT', graph: 'TEXT', archived_at: 'TEXT',
                            live_version_no: 'INTEGER' },
  wf_test_tries:          { start_commit: 'TEXT', disk_bytes: 'INTEGER',
                            setup: 'TEXT', changes: 'TEXT' },
  ...WORKFLOW_TEST_CRITERIA_COLUMNS,
  config_workflow_nodes:  { ask_questions: 'INTEGER', subagent_model: 'TEXT',
                            roles: 'TEXT',
                            engine: 'TEXT' },
  ask_run_links:          { comment_ids: 'TEXT',
                            origin: 'TEXT' },
  artifacts:              { step_key: 'TEXT', node_id: 'TEXT', cycle: 'INTEGER', created_at: 'TEXT' },
  ask_attachments:        { kind: "TEXT NOT NULL DEFAULT 'text'",
                            mime: 'TEXT',
                            source_path: 'TEXT',
                            source_run_id: 'TEXT', source_project_key: 'TEXT', source_rel: 'TEXT' },
  ask_messages:           { engine: 'TEXT', superseded_by: 'TEXT' },
  chat_conversations:     { header_new_off: 'INTEGER NOT NULL DEFAULT 0' },
  project_config:         { human_in_loop: 'INTEGER NOT NULL DEFAULT 1' },
  diff_comments:          { parent_id: 'TEXT REFERENCES diff_comments(id) ON DELETE CASCADE',
                            author_name: 'TEXT' },
  ask_threads:            { created_by: 'TEXT',
                            mcp_off: 'TEXT',
                            contexts: 'TEXT',
                            agent_mode: 'INTEGER',
                            engine: 'TEXT',
                            mode: 'TEXT',
                            composer: 'TEXT',
                            archived_at: 'TEXT',
                            pinned_at: 'TEXT',
                            group_id: 'TEXT',
                            active_design_id: 'TEXT',
                            widgets: 'TEXT',
                            read_outside: 'TEXT' },
  pipeline_events:        { actor: 'TEXT' },
  workspaces:             { metrics_project: 'TEXT',
                            policy_project: 'TEXT',
                            map_json: 'TEXT',
                            map_overrides_json: 'TEXT',
                            description_origin: 'TEXT',
                            actions_json: 'TEXT',
                            scan_models_json: 'TEXT',
                            settings_json: 'TEXT' },
  schedules:              { ask_thread_id: 'TEXT', ask_card_id: 'TEXT',
                            created_by: 'TEXT', updated_by: 'TEXT',
                            preset_id: 'TEXT' },
  scheduled_runs:         { after_kind: 'TEXT', after_id: 'TEXT', after_policy: "TEXT NOT NULL DEFAULT 'done'",
                            source_from_previous: 'INTEGER NOT NULL DEFAULT 0',
                            created_by: 'TEXT', updated_by: 'TEXT',
                            resume_pipeline_id: 'TEXT',
                            preset_id: 'TEXT' },
  projects:               { vcs: 'TEXT' },
  wf_test_example_projects: { project_name: 'TEXT' },
  automation_rules:       { options: 'TEXT' },
  automation_events:      { due_at: 'TEXT', activity_at: 'TEXT',
                            follow_up: 'INTEGER NOT NULL DEFAULT 0',
                            comment_attempts: 'INTEGER NOT NULL DEFAULT 0',
                            comment_retry_at: 'TEXT',
                            comment_stopped: 'TEXT' },
  tool_tabs:              { target: 'TEXT' },
  run_sequences:          { grow: 'TEXT' },
};

const CONFIG_WORKFLOW_WIRES_DDL = `
CREATE TABLE IF NOT EXISTS config_workflow_wires (
  project_key  TEXT NOT NULL,
  workflow_id  TEXT NOT NULL,
  wire_id      TEXT NOT NULL,
  max_cycles   INTEGER NOT NULL,
  PRIMARY KEY (project_key, workflow_id, wire_id)
);
`;

const NOTIFICATION_READS_DDL = `
CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id INTEGER NOT NULL,
  reader          TEXT NOT NULL,
  read_at         TEXT NOT NULL,
  PRIMARY KEY (notification_id, reader)
);
`;

const NIGHT_DECISIONS_DDL = `
CREATE TABLE IF NOT EXISTS night_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts TEXT NOT NULL,
  record TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_night_decisions_pipeline ON night_decisions(pipeline_id, id);
`;

const PIPELINE_COMMANDS_DDL = `
CREATE TABLE IF NOT EXISTS pipeline_commands (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,  -- FIFO arrival order; commands are anonymous (a ticket's id becomes its run's id, a command's does not)
  pipeline_id  TEXT NOT NULL,                -- the 8-hex History id, prefix-resolved client-side before insert
  action       TEXT NOT NULL,                -- 'stop' | 'pause' (payload-bearing actions, e.g. answer, ride the same table later)
  payload      TEXT,                         -- JSON, reserved for those future actions
  by           TEXT,                         -- who issued it (identity.mjs actor; 'local' from the CLI)
  created_at   TEXT NOT NULL,
  consumed_at  TEXT,                         -- NULL until claimed: the claim marker AND the CLI's "executed vs enqueued" signal
  consumed_by  TEXT                          -- who claimed it (pid@host), for audit
);
CREATE INDEX IF NOT EXISTS idx_pipeline_commands_pending ON pipeline_commands (pipeline_id, consumed_at);
`;

const TERMINAL_DDL = `
CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, label TEXT, run_id TEXT, member TEXT, project_key TEXT, branch TEXT,
  cwd TEXT NOT NULL, shell TEXT NOT NULL, shell_kind TEXT NOT NULL, mode TEXT NOT NULL,
  integration INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, exit_code INTEGER, pid INTEGER, owner_pid INTEGER,
  created_by TEXT, created_at TEXT NOT NULL, ended_at TEXT, closed_by TEXT );
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_run ON terminal_sessions (run_id);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_status ON terminal_sessions (status);
CREATE TABLE IF NOT EXISTS terminal_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, seq INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'person', run_id TEXT, member TEXT, command TEXT NOT NULL, cwd TEXT,
  status TEXT NOT NULL, exit_code INTEGER, started_at TEXT NOT NULL, ended_at TEXT, duration_ms INTEGER,
  output TEXT NOT NULL DEFAULT '', output_bytes INTEGER NOT NULL DEFAULT 0, output_truncated INTEGER NOT NULL DEFAULT 0,
  run_by TEXT, stopped_by TEXT, UNIQUE (session_id, seq) );
CREATE INDEX IF NOT EXISTS idx_terminal_blocks_run ON terminal_blocks (run_id, started_at);
CREATE TABLE IF NOT EXISTS terminal_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, session_id TEXT NOT NULL, block_seq INTEGER,
  run_id TEXT, actor TEXT, action TEXT NOT NULL, detail TEXT );
CREATE INDEX IF NOT EXISTS idx_terminal_audit_session ON terminal_audit (session_id, ts);
CREATE INDEX IF NOT EXISTS idx_terminal_audit_run ON terminal_audit (run_id, ts);
CREATE TABLE IF NOT EXISTS terminal_worktrees (
  dir TEXT PRIMARY KEY, project_key TEXT NOT NULL, branch TEXT NOT NULL, detached INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL );
CREATE INDEX IF NOT EXISTS idx_terminal_worktrees_branch ON terminal_worktrees (project_key, branch);
`;

const PIPELINE_MEMBER_PRS_DDL = `
CREATE TABLE IF NOT EXISTS pipeline_member_prs (
  pipeline_id    TEXT NOT NULL,
  member_key     TEXT NOT NULL,
  pr_url         TEXT NOT NULL,
  pr_number      INTEGER,
  pr_state       TEXT NOT NULL DEFAULT 'OPEN',
  pr_checked_at  TEXT,
  PRIMARY KEY (pipeline_id, member_key),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
`;

const PR_WATCH_DDL = `
CREATE TABLE IF NOT EXISTS pr_watches (
  pr_url TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL,
  member_key TEXT NOT NULL DEFAULT '',
  push_remote TEXT NOT NULL DEFAULT 'origin',
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'watching',
  reason TEXT,
  fix_runs INTEGER NOT NULL DEFAULT 0,
  active_run_id TEXT,
  active_pipeline_id TEXT,
  handled TEXT NOT NULL DEFAULT '[]',
  pending TEXT,
  retry_state TEXT NOT NULL DEFAULT '{}',
  enabled_by TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS pr_watch_runs (
  run_id TEXT PRIMARY KEY,
  pr_url TEXT NOT NULL,
  pipeline_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  FOREIGN KEY (pr_url) REFERENCES pr_watches(pr_url) ON DELETE CASCADE,
  FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE SET NULL
);
`;

const TOOL_TABS_DDL = `
CREATE TABLE IF NOT EXISTS tool_tabs (
  owner     TEXT NOT NULL DEFAULT '',     -- the signed-in person on a shared deployment, '' otherwise
  scope     TEXT NOT NULL,                -- chat:<threadId> | project:<projectKey>
  id        TEXT NOT NULL,                -- tab_… (ui/public/tool-tabs.mjs)
  kind      TEXT NOT NULL,                -- browser | terminal | files | changes | …
  url       TEXT,                         -- a Browser tab's address
  target    TEXT,                         -- a Files tab's file or folder: JSON { path, dir?, line?, endLine?, root?, member? }
  opened_by TEXT NOT NULL DEFAULT 'user', -- user | assistant
  delivered INTEGER NOT NULL DEFAULT 1,   -- 0: the assistant opened it and no page has taken it in yet
  at        INTEGER NOT NULL,
  pos       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, scope, id)
);
`;

const CHAT_CONVERSATIONS_DDL = `
CREATE TABLE IF NOT EXISTS chat_conversations (
  id             TEXT PRIMARY KEY,
  plugin         TEXT NOT NULL,
  channel_id     TEXT NOT NULL,
  platform       TEXT NOT NULL,
  guild_id       TEXT,
  parent_chat_id TEXT NOT NULL,
  chat_id        TEXT NOT NULL,
  owner_user_id  TEXT NOT NULL,
  worca_identity TEXT NOT NULL,
  ask_thread_id  TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
  header_message_id TEXT,
  header_new_off INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'active',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (plugin, channel_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_conversations_thread ON chat_conversations(ask_thread_id);
CREATE TABLE IF NOT EXISTS chat_controls (
  ref             TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  card_id         TEXT,
  action          TEXT NOT NULL,
  issued_state    TEXT,
  owner_user_id   TEXT NOT NULL,
  single_use      INTEGER NOT NULL DEFAULT 1,
  expires_at      TEXT NOT NULL,
  used_at         TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_controls_card ON chat_controls(conversation_id, card_id);
CREATE TABLE IF NOT EXISTS chat_deliveries (
  conversation_id     TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  ask_message_id      TEXT NOT NULL,
  part                TEXT NOT NULL,
  platform_message_id TEXT,
  shown_state         TEXT,
  delivered_at        TEXT NOT NULL,
  PRIMARY KEY (conversation_id, ask_message_id, part)
);
CREATE TABLE IF NOT EXISTS chat_inbound_seen (
  plugin     TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  seen_at    TEXT NOT NULL,
  PRIMARY KEY (plugin, channel_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_inbound_seen_at ON chat_inbound_seen(seen_at);
`;

const AUTOMATIONS_DDL = `
CREATE TABLE IF NOT EXISTS automation_rules (
  id            TEXT PRIMARY KEY,
  project_key   TEXT NOT NULL,
  project_dir   TEXT NOT NULL,
  scope         TEXT NOT NULL DEFAULT 'project',     -- project | workspace
  workspace_id  TEXT,                                -- the workspace a workspace rule watches; NULL = a project's
  repo          TEXT,                                -- owner/name on GitHub, from the project's remote
  event         TEXT NOT NULL,                       -- issue.opened | pr.opened
  action        TEXT NOT NULL,                       -- run | propose | fix | review
  workflow_id   TEXT,                                -- action run: the workflow it starts
  filter        TEXT NOT NULL DEFAULT '{}',          -- JSON { labels, excludeLabels, triggerLabel, allowLogins }
  limits        TEXT NOT NULL DEFAULT '{}',          -- JSON { dailyRuns, maxCostUsd, maxConcurrent }
  options       TEXT,                                -- JSON { comments, debounceMinutes } (normalizeOptions); NULL = none
  guardrails_id TEXT NOT NULL DEFAULT 'secure',
  origin        TEXT NOT NULL DEFAULT 'rule',        -- rule | auto-handle
  enabled       INTEGER NOT NULL DEFAULT 1,
  enabled_at    TEXT NOT NULL,                       -- nothing opened before it triggers the rule
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_rules_project ON automation_rules (project_key);
CREATE TABLE IF NOT EXISTS automation_events (
  id          TEXT PRIMARY KEY,
  rule_id     TEXT NOT NULL,
  project_key TEXT NOT NULL,
  repo        TEXT,
  subject     TEXT NOT NULL,                         -- issue:o/r#42 | issue:o/r#42~r2 (a comment's round) | pr:o/r#7 | pr:o/r#7@<head sha> (review)
  kind        TEXT NOT NULL,                         -- issue | pr
  number      INTEGER,
  url         TEXT,
  title       TEXT,
  author      TEXT,
  head_sha    TEXT,
  action      TEXT,
  phase       TEXT,                                  -- propose: plan, then fix once approved
  via         TEXT NOT NULL,                         -- poll | webhook
  status      TEXT NOT NULL,                         -- skipped | debouncing | queued | starting | running | awaiting-approval | done | failed
  reason      TEXT,
  run_id      TEXT,
  pipeline_id TEXT,
  pr_url      TEXT,
  prs         TEXT,                                  -- JSON [{name, repo, url, closes}] a workspace fix opened, one per changed member; NULL = one PR (pr_url)
  started_at  TEXT,                                  -- when its run started (the daily cap counts by it); NULL = not started
  posted      INTEGER NOT NULL DEFAULT 0,
  approved_by TEXT,
  cost_usd    REAL,
  due_at      TEXT,                                  -- status debouncing: when the item has been quiet long enough to start
  activity_at TEXT,                                  -- the newest activity (opened, trusted comment, start) this row accounts for
  follow_up   INTEGER NOT NULL DEFAULT 0,            -- 1 = a trusted comment came in during the run: one more round after it
  comment_attempts INTEGER NOT NULL DEFAULT 0,       -- triage comment: attempts made, the first post included
  comment_retry_at TEXT,                             -- triage comment: when the next attempt is due (NULL = due now)
  comment_stopped  TEXT,                             -- triage comment: NULL while retrying; the refusal's HTTP status, or 'attempts'
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (rule_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_automation_events_status ON automation_events (status);
CREATE INDEX IF NOT EXISTS idx_automation_events_project ON automation_events (project_key, created_at);
CREATE TABLE IF NOT EXISTS automation_cursors (
  project_key TEXT NOT NULL,
  stream      TEXT NOT NULL,                         -- issues | comments
  since       TEXT,
  etag        TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (project_key, stream)
);
CREATE TABLE IF NOT EXISTS automation_deliveries (
  delivery_id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_posted_comments (
  repo        TEXT NOT NULL,                         -- lower-case owner/name, or the Azure DevOps repository slug
  comment_id  TEXT NOT NULL,                         -- the id the host gave the comment Worca posted
  posted_at   TEXT NOT NULL,
  PRIMARY KEY (repo, comment_id)
);
`;

const RUN_LABELS_DDL = `
CREATE TABLE IF NOT EXISTS run_labels (
  pipeline_id TEXT NOT NULL,
  label       TEXT NOT NULL,
  added_at    TEXT NOT NULL,
  PRIMARY KEY (pipeline_id, label),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_run_labels_label ON run_labels (label);
`;

const UTILITY_COST_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS utility_cost_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  tokens_in  INTEGER,
  tokens_out INTEGER,
  model      TEXT,
  ts         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_utility_cost_ledger_ts ON utility_cost_ledger (ts);
`;

const RUN_TAGS_DDL = `
CREATE TABLE IF NOT EXISTS run_tags (
  pipeline_id TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (pipeline_id, key),
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_run_tags_key_value ON run_tags (key, value);
CREATE TABLE IF NOT EXISTS run_tag_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id TEXT NOT NULL,
  ts          TEXT NOT NULL,
  actor       TEXT,
  before_tags TEXT NOT NULL,   -- JSON string[] (normalised)
  after_tags  TEXT NOT NULL,   -- JSON string[] (normalised)
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_run_tag_events_pipeline ON run_tag_events (pipeline_id, id);
`;

const RUN_PRESETS_DDL = `
CREATE TABLE IF NOT EXISTS run_presets (
  id TEXT PRIMARY KEY,                          -- rp_ + 12 hex
  name TEXT NOT NULL,
  scope_kind TEXT NOT NULL DEFAULT 'global',    -- global | project | workspace
  scope_ref TEXT,                               -- project key or workspace id; NULL for global
  setup TEXT NOT NULL DEFAULT '{}',             -- JSON: src/shared/run-presets.mjs PRESET_SETUP_KEYS
  created_by TEXT,                              -- identity name on a shared deployment, else NULL
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS run_presets_owner_name ON run_presets (COALESCE(created_by, ''), name COLLATE NOCASE);
`;

const RUN_GROUPS_DDL = `
CREATE TABLE IF NOT EXISTS run_groups (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  project_key TEXT,
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_group_members (
  pipeline_id TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL,
  position    INTEGER NOT NULL,
  added_by    TEXT,
  added_at    TEXT NOT NULL,
  FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_run_group_members_group ON run_group_members (group_id, position);
`;

export const ROUND_OF_EXPR = "json_extract(CASE WHEN json_valid(branch) THEN branch END, '$.roundOf.pipelineId')";
const ROUND_OF_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_pipelines_round_of ON pipelines (${ROUND_OF_EXPR})`;

const REQUIREMENTS_DDL = `
CREATE TABLE IF NOT EXISTS req_features (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_type TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  epic_seq INTEGER,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  orientation_json TEXT,
  criteria_seq INTEGER NOT NULL DEFAULT 0,
  assumption_seq INTEGER NOT NULL DEFAULT 0,
  rounds INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  saved_path TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS req_features_scope ON req_features(scope_type, scope_key);
CREATE TABLE IF NOT EXISTS req_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  model TEXT,
  cost_usd REAL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS req_turns_feature ON req_turns(feature_seq, id);
CREATE TABLE IF NOT EXISTS req_contexts (
  scope_type TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  look_at_code INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope_type, scope_key)
);
CREATE TABLE IF NOT EXISTS req_cost_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_seq INTEGER NOT NULL,
  turn_id INTEGER,
  amount_usd REAL NOT NULL,
  model TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS req_cost_ledger_ts ON req_cost_ledger(ts);
`;

const REQUIREMENTS_STARTS_DDL = `
CREATE TABLE IF NOT EXISTS req_starts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_seq   INTEGER NOT NULL,
  version       INTEGER NOT NULL,
  run_id        TEXT NOT NULL UNIQUE,
  pipeline_id   TEXT,
  spec_json     TEXT NOT NULL,
  title         TEXT NOT NULL,
  ready         INTEGER NOT NULL,
  failing_json  TEXT NOT NULL DEFAULT '[]',
  reason        TEXT,
  workflow_id   TEXT, source_branch TEXT,
  started_by    TEXT, started_at TEXT NOT NULL,
  UNIQUE (feature_seq, version)
);
CREATE INDEX IF NOT EXISTS req_starts_feature ON req_starts(feature_seq, version);
CREATE INDEX IF NOT EXISTS req_starts_pipeline ON req_starts(pipeline_id);
`;

const REQUIREMENTS_BRIEFS_DDL = `
CREATE TABLE IF NOT EXISTS req_briefs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_type    TEXT NOT NULL,
  scope_key     TEXT NOT NULL,
  status        TEXT NOT NULL,
  sections_json TEXT NOT NULL DEFAULT '{}',
  edited_json   TEXT NOT NULL DEFAULT '{}',
  sources_json  TEXT NOT NULL DEFAULT '[]',
  files_json    TEXT NOT NULL DEFAULT '[]',
  seed_json     TEXT,
  model         TEXT,
  cost_usd      REAL NOT NULL DEFAULT 0,
  error_json    TEXT,
  made_by TEXT, made_at TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL,
  UNIQUE (scope_type, scope_key)
);
`;

const ASK_CHAT_GROUPS_DDL = `
CREATE TABLE IF NOT EXISTS ask_chat_groups (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  name_source TEXT NOT NULL DEFAULT 'user',
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);`;

const REQUIREMENTS_ATTACHMENTS_DDL = `
CREATE TABLE IF NOT EXISTS req_attachments (
  id             TEXT PRIMARY KEY,
  owner_type     TEXT NOT NULL,
  owner_id       INTEGER NOT NULL,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL,
  mime           TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  status         TEXT NOT NULL,
  error_json     TEXT,
  summary        TEXT NOT NULL DEFAULT '',
  summary_edited INTEGER NOT NULL DEFAULT 0,
  asks_json      TEXT NOT NULL DEFAULT '[]',
  history_json   TEXT NOT NULL DEFAULT '[]',
  send_with_run  INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0,
  read_cost_usd  REAL,
  read_model     TEXT, read_at TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS req_attachments_owner ON req_attachments(owner_type, owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS req_attachments_sha ON req_attachments(owner_type, owner_id, sha256);
`;

const REQUIREMENTS_HELPER_DDL = `
CREATE TABLE IF NOT EXISTS req_helper_messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_seq    INTEGER NOT NULL,
  role           TEXT NOT NULL,
  text           TEXT NOT NULL DEFAULT '',
  focus_json     TEXT,
  round_turn_id  INTEGER,
  drafts_json    TEXT NOT NULL DEFAULT '[]',
  proposals_json TEXT NOT NULL DEFAULT '[]',
  error_json     TEXT,
  cost_usd       REAL,
  model          TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS req_helper_messages_feature ON req_helper_messages(feature_seq, id);
`;

const REQUIREMENTS_EXPORT_DDL = `
CREATE TABLE IF NOT EXISTS req_export_setups (
  scope_type      TEXT NOT NULL,
  scope_key       TEXT NOT NULL,
  plugin          TEXT NOT NULL, source_id TEXT NOT NULL, profile TEXT,
  tracker_project TEXT NOT NULL, tracker_project_name TEXT NOT NULL,
  issue_type      TEXT NOT NULL, issue_type_name TEXT NOT NULL,
  labels_json     TEXT NOT NULL DEFAULT '["worca"]',
  priority        TEXT, priority_name TEXT,
  criteria_json   TEXT NOT NULL DEFAULT '{"target":"description"}',
  done_status     TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (scope_type, scope_key)
);
CREATE TABLE IF NOT EXISTS req_export_links (
  feature_seq     INTEGER PRIMARY KEY,
  plugin          TEXT NOT NULL, source_id TEXT NOT NULL, profile TEXT,
  tracker_project TEXT NOT NULL,
  ticket_key      TEXT, ticket_url TEXT,
  created_at      TEXT,
  exported_at     TEXT,
  spec_json       TEXT,
  fields_json     TEXT,
  fingerprint     TEXT,
  pending_marker  TEXT, pending_at TEXT,
  updated_by TEXT, updated_at TEXT NOT NULL
);
`;

const DESIGN_DDL = `
CREATE TABLE IF NOT EXISTS designs (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, fast INTEGER NOT NULL DEFAULT 0,
  project_key TEXT, thread_id TEXT, engine TEXT, status TEXT NOT NULL DEFAULT 'empty',
  current_build TEXT, version INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, models_json TEXT,
  pictures INTEGER NOT NULL DEFAULT 1, sound_json TEXT, origin_thread_id TEXT);
CREATE INDEX IF NOT EXISTS designs_updated ON designs(updated_at);
CREATE TABLE IF NOT EXISTS design_builds (
  id TEXT PRIMARY KEY, design_id TEXT NOT NULL, round INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
  brief TEXT NOT NULL, fast INTEGER NOT NULL, reason TEXT, sections_json TEXT NOT NULL DEFAULT '[]',
  agents_total INTEGER NOT NULL DEFAULT 0, layers INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, ended_at TEXT, created_by TEXT);
CREATE INDEX IF NOT EXISTS design_builds_design ON design_builds(design_id, round);
CREATE TABLE IF NOT EXISTS design_agents (
  id TEXT PRIMARY KEY, build_id TEXT NOT NULL, role TEXT NOT NULL, section_id TEXT, job TEXT NOT NULL,
  engine TEXT NOT NULL, model TEXT, effort TEXT, session_id TEXT, status TEXT NOT NULL,
  cost_usd REAL, cost_known INTEGER NOT NULL DEFAULT 1, tokens TEXT, asks INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, ended_at TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS design_agents_build ON design_agents(build_id);
CREATE TABLE IF NOT EXISTS design_cost_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, design_id TEXT NOT NULL, build_id TEXT, agent_id TEXT,
  amount_usd REAL NOT NULL, model TEXT, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS design_cost_ledger_ts ON design_cost_ledger(ts);
`;

const DESIGN_PICTURES_DDL = `
CREATE TABLE IF NOT EXISTS design_pictures (
  id INTEGER PRIMARY KEY AUTOINCREMENT, design_id TEXT NOT NULL, build_id TEXT NOT NULL, round INTEGER NOT NULL,
  name TEXT NOT NULL, shape TEXT NOT NULL, prompt TEXT NOT NULL, model TEXT, state TEXT NOT NULL,
  file TEXT, w INTEGER, h INTEGER, cost_usd REAL, ms INTEGER, reason TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS design_pictures_design ON design_pictures(design_id, round, id);
`;

const RUN_SEQUENCES_DDL = `
CREATE TABLE IF NOT EXISTS run_sequences (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  project_key   TEXT NOT NULL,
  project_dir   TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  pr_open       TEXT NOT NULL DEFAULT 'none',
  pr_mode       TEXT NOT NULL DEFAULT 'one',
  pr_url        TEXT,
  stop_key      TEXT,
  ended_at      TEXT,
  canceled_at   TEXT,
  ask_thread_id TEXT,
  ask_card_id   TEXT,
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  grow          TEXT            -- v117 (chat flow C15): JSON Grow, NULL for a plain sequence; also in INCREMENTAL_COLUMNS
);
CREATE TABLE IF NOT EXISTS run_sequence_members (
  sequence_id TEXT NOT NULL REFERENCES run_sequences(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  title       TEXT NOT NULL,
  depends_on  TEXT NOT NULL DEFAULT '[]',
  request     TEXT NOT NULL,
  ticket_id   TEXT,
  pipeline_id TEXT,
  skipped_at  TEXT,
  attempts    TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (sequence_id, position)
);
CREATE INDEX IF NOT EXISTS idx_run_sequence_members_ticket ON run_sequence_members (ticket_id);
CREATE INDEX IF NOT EXISTS idx_run_sequence_members_pipeline ON run_sequence_members (pipeline_id);
`;

// Why: Another checkout may stamp a database past a table's rung: unlisted, the table never appears.
const INCREMENTAL_TABLES = {
  config_workflow_wires: CONFIG_WORKFLOW_WIRES_DDL,
  step_questions:    STEP_QUESTIONS_DDL,
  guardrail_sets:    GUARDRAIL_SETS_DDL,
  cost_ledger:       COST_LEDGER_DDL,
  model_cost_flags:  MODEL_COST_FLAGS_DDL,
  source_bindings:   SOURCE_BINDINGS_DDL,
  ask_threads:       ASK_DDL,
  ask_messages:      ASK_DDL,
  ask_attachments:   ASK_DDL,
  ask_run_links:     ASK_DDL,
  ask_cost_ledger:   ASK_COST_LEDGER_DDL,
  ask_worktrees:     ASK_WORKTREES_DDL,
  diff_comments:     DIFF_COMMENTS_DDL,
  ask_card_comments: DIFF_COMMENTS_DDL,
  schedules:         SCHEDULED_RUNS_DDL,
  scheduled_runs:    SCHEDULED_RUNS_DDL,
  notifications:     SCHEDULED_RUNS_DDL,
  pipeline_commands: PIPELINE_COMMANDS_DDL,
  notification_reads: NOTIFICATION_READS_DDL,
  pipeline_member_prs: PIPELINE_MEMBER_PRS_DDL,
  pr_watches: PR_WATCH_DDL,
  pr_watch_runs: PR_WATCH_DDL,
  run_tags:       RUN_TAGS_DDL,
  run_tag_events: RUN_TAGS_DDL,
  run_labels:     RUN_LABELS_DDL,
  utility_cost_ledger: UTILITY_COST_LEDGER_DDL,
  run_presets:    RUN_PRESETS_DDL,
  automation_rules:      AUTOMATIONS_DDL,
  automation_events:     AUTOMATIONS_DDL,
  automation_cursors:    AUTOMATIONS_DDL,
  automation_deliveries: AUTOMATIONS_DDL,
  automation_posted_comments: AUTOMATIONS_DDL,
  run_groups:        RUN_GROUPS_DDL,
  run_group_members: RUN_GROUPS_DDL,
  ask_chat_groups:   ASK_CHAT_GROUPS_DDL,
  ...WORKFLOW_TEST_TABLES,
  night_decisions:   NIGHT_DECISIONS_DDL,
  chat_conversations: CHAT_CONVERSATIONS_DDL,
  chat_controls: CHAT_CONVERSATIONS_DDL,
  chat_deliveries: CHAT_CONVERSATIONS_DDL,
  chat_inbound_seen: CHAT_CONVERSATIONS_DDL,
  terminal_sessions:  TERMINAL_DDL,
  terminal_blocks:    TERMINAL_DDL,
  terminal_audit:     TERMINAL_DDL,
  terminal_worktrees: TERMINAL_DDL,
  req_features:      REQUIREMENTS_DDL,
  req_turns:         REQUIREMENTS_DDL,
  req_contexts:      REQUIREMENTS_DDL,
  req_cost_ledger:   REQUIREMENTS_DDL,
  req_starts:        REQUIREMENTS_STARTS_DDL,
  req_briefs:        REQUIREMENTS_BRIEFS_DDL,
  req_attachments:   REQUIREMENTS_ATTACHMENTS_DDL,
  req_helper_messages: REQUIREMENTS_HELPER_DDL,
  req_export_setups: REQUIREMENTS_EXPORT_DDL,
  req_export_links:  REQUIREMENTS_EXPORT_DDL,
  designs:            DESIGN_DDL,
  design_builds:      DESIGN_DDL,
  design_agents:      DESIGN_DDL,
  design_cost_ledger: DESIGN_DDL,
  design_pictures:    DESIGN_PICTURES_DDL,
  tool_tabs: TOOL_TABS_DDL,
  run_sequences:        RUN_SEQUENCES_DDL,
  run_sequence_members: RUN_SEQUENCES_DDL,
};

const INCREMENTAL_INDEXES = {
  idx_ask_attachments_thread: {
    table: 'ask_attachments',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_ask_attachments_thread ON ask_attachments (thread_id)',
  },
  idx_scheduled_runs_after: {
    table: 'scheduled_runs',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_scheduled_runs_after ON scheduled_runs (after_id)',
  },
  idx_pipelines_round_of: { table: 'pipelines', column: 'branch', ddl: ROUND_OF_INDEX_DDL },
  req_starts_pipeline: {
    table: 'req_starts',
    ddl: 'CREATE INDEX IF NOT EXISTS req_starts_pipeline ON req_starts (pipeline_id)',
  },
};

function missingColumns(db) {
  const missing = [];
  for (const [table, cols] of Object.entries(INCREMENTAL_COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    if (have.size === 0) continue;
    for (const [col, type] of Object.entries(cols)) {
      if (!have.has(col)) missing.push({ table, col, type });
    }
  }
  return missing;
}

const hasColumn = (db, table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
const hasSqliteObject = (db, type, name) => db.prepare(
  "SELECT count(*) AS n FROM sqlite_master WHERE type=? AND name=?"
).get(type, name).n > 0;

function schemaGaps(db) {
  const tables = Object.keys(INCREMENTAL_TABLES)
    .filter((t) => !hasSqliteObject(db, 'table', t));
  const indexes = Object.entries(INCREMENTAL_INDEXES)
    .filter(([name, { table, column }]) => hasSqliteObject(db, 'table', table)
                                && (!column || hasColumn(db, table, column))
                                && !hasSqliteObject(db, 'index', name))
    .map(([name]) => name);
  return { columns: missingColumns(db), tables, indexes };
}

function repairSchemaGaps(db, gaps) {
  const addColumns = () => {
    for (const { table, col, type } of missingColumns(db)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  };
  addColumns();
  for (const ddl of new Set((gaps.tables || []).map((t) => INCREMENTAL_TABLES[t]))) db.exec(ddl);
  addColumns();
  for (const name of gaps.indexes || []) db.exec(INCREMENTAL_INDEXES[name].ddl);
}

function reconcileSchema(db) {
  const gaps = schemaGaps(db);
  if (gaps.columns.length === 0 && gaps.tables.length === 0
      && gaps.indexes.length === 0) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    repairSchemaGaps(db, schemaGaps(db));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function reconcileAfterFsImport(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name));
  if (!cols.has('version') || !cols.has('archived_at')) return;
  const hit = db.prepare('SELECT 1 AS n FROM workflows WHERE version = 1 AND archived_at IS NULL LIMIT 1').get();
  if (!hit) return;
  db.exec('BEGIN IMMEDIATE');
  let report;
  try { report = reconcileV1Workflows(db, { seed: false }); db.exec('COMMIT'); }
  catch (err) { db.exec('ROLLBACK'); throw err; }
  if (hasSqliteTable(db, 'store_meta')) {
    db.prepare('INSERT OR REPLACE INTO store_meta (key, kind, data) VALUES (?, ?, ?)')
      .run('migration:v24:fs-import', 'migration', JSON.stringify(report));
  }
}

function applySchemaV12(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV13(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV14(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV15(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV16(db) {
  repairSchemaGaps(db, schemaGaps(db));
  const has = (table, col) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('pipelines', 'total_cost_usd') || !has('pipeline_steps', 'cost_usd')) return;
  const rows = db.prepare(`
    SELECT p.id,
      CASE WHEN p.total_cost_usd > 0 THEN p.total_cost_usd ELSE COALESCE(s.sc, 0) END AS cost,
      COALESCE(p.started_at, p.updated_at) AS ts_iso
    FROM pipelines p
    LEFT JOIN (SELECT pipeline_id, SUM(cost_usd) sc
               FROM pipeline_steps GROUP BY pipeline_id) s ON s.pipeline_id = p.id
    WHERE NOT EXISTS (SELECT 1 FROM cost_ledger cl WHERE cl.pipeline_id = p.id)
  `).all();
  const ins = db.prepare(
    'INSERT INTO cost_ledger (pipeline_id, step_key, amount_usd, ts) VALUES (?, NULL, ?, ?)');
  for (const r of rows) {
    const ts = Date.parse(r.ts_iso ?? '');
    if (!(r.cost > 0) || !Number.isFinite(ts)) continue;
    ins.run(r.id, r.cost, ts);
  }
}

function applySchemaV20(db) {
  repairSchemaGaps(db, schemaGaps(db));
  const has = (table, col) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('ask_messages', 'cost_usd')) return;
  const rows = db.prepare(`
    SELECT id, thread_id, cost_usd, usage, model, created_at
    FROM ask_messages
    WHERE cost_usd > 0
      AND NOT EXISTS (SELECT 1 FROM ask_cost_ledger l WHERE l.message_id = ask_messages.id)
  `).all();
  const ins = db.prepare(
    'INSERT INTO ask_cost_ledger (thread_id, message_id, amount_usd, tokens, model, ts) VALUES (?, ?, ?, ?, ?, ?)');
  for (const r of rows) {
    const ts = Date.parse(r.created_at ?? '');
    if (!Number.isFinite(ts)) continue;
    let tokens = null;
    try {
      const u = JSON.parse(r.usage ?? 'null');
      if (u && typeof u === 'object') {
        tokens = ['input', 'output', 'cacheRead', 'cacheCreation']
          .reduce((a, k) => a + (Number(u[k]) || 0), 0);
      }
    } catch {}
    ins.run(r.thread_id, r.id, r.cost_usd, tokens, r.model, ts);
  }
}

function applySchemaV22(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV23(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV25(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

const V26_MODEL_RENAMES = [['claude-fable-5', 'claude-fable-5-1']];

function applySchemaV26(db) {
  for (const [from, to] of V26_MODEL_RENAMES) renameStoredModelPins(db, from, to);
}

function applySchemaV27(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV28(db) {
  repairSchemaGaps(db, schemaGaps(db));
  if (hasSqliteTable(db, 'project_config')) {
    db.prepare("UPDATE project_config SET active_workflow_id = 'wf_auto'").run();
  }
}

function applySchemaV29(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV30(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV31(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV32(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV33(db) {
  repairSchemaGaps(db, schemaGaps(db));
  // Why: A throw here rolls back the whole upgrade, and Worca cannot open its database.
  try { backfillHumanHours(db); } catch {}
}

function applySchemaV34(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

const V35_MODEL_RENAMES = [['claude-opus-5', 'claude-opus-5-5']];

function applySchemaV35(db) {
  for (const [from, to] of V35_MODEL_RENAMES) renameStoredModelPins(db, from, to);
}

function applySchemaV36(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV37(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV38(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV39(db) {
  repairSchemaGaps(db, schemaGaps(db));
  for (const t of ['schedules', 'scheduled_runs']) {
    try {
      db.exec(`UPDATE ${t} SET created_by = json_extract(request, '$.internal.startedBy')
        WHERE created_by IS NULL AND json_valid(request) AND json_type(request, '$.internal.startedBy') = 'text'`);
    } catch {}
  }
}

function applySchemaV40(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV41(db) {
  seedShippedWorkflow(db, GRAPH_PRESENTATION_WORKFLOW);
}

function applySchemaV55(db) {
  seedShippedWorkflow(db, GRAPH_ARCHITECTURE_WORKFLOW);
}

function applySchemaV60(db) {
  seedShippedWorkflow(db, GRAPH_PROMO_VIDEO_WORKFLOW);
}

function applySchemaV113(db) {
  seedShippedWorkflow(db, GRAPH_BUILD_PLAN_WORKFLOW);
}

function applySchemaV115(db) {
  seedShippedWorkflow(db, GRAPH_SHAPER_WORKFLOW);
}

function seedShippedWorkflow(db, t) {
  if (!shippedSeedable(db)) return;
  const graph = JSON.stringify({ nodes: t.nodes, wires: t.wires });
  const now = new Date().toISOString();
  db.prepare(`INSERT OR IGNORE INTO workflows
    (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
    VALUES (?, ?, 2, ?, NULL, '[]', '[]', ?, ?, ?, NULL)`)
    .run(t.id, t.name, t.domain, graph, t.createdAt, now);
}

function shippedSeedable(db) {
  if (!hasSqliteTable(db, 'workflows')) return false;
  const cols = new Set(db.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name));
  for (const need of ['version', 'domain', 'origin', 'steps', 'feedbacks', 'graph', 'created_at', 'updated_at', 'archived_at']) {
    if (!cols.has(need)) return false;
  }
  return true;
}

const NODE_KEPT_AGENT_KEYS = ['session', 'timeLimitMinutes', 'idleLimitMinutes'];

export function mergeShippedSeed(stored, t) {
  const storedNodes = new Map((stored?.nodes || []).filter((n) => n && n.id).map((n) => [n.id, n]));
  const merged = t.nodes.map((n) => {
    const prev = storedNodes.get(n.id);
    if (!prev || !prev.config) return n;
    const carry = (k) => AGENT_TUNABLES.includes(k) || (NODE_KEPT_AGENT_KEYS.includes(k) && n.kind === 'agent');
    const kept = Object.fromEntries(Object.entries(prev.config).filter(([k]) => carry(k)));
    return Object.keys(kept).length ? { ...n, config: { ...(n.config || {}), ...kept } } : n;
  });
  const extras = pickTemplateExtras(stored, merged);
  delete extras.canvas;
  return { nodes: merged, wires: t.wires, ...(stored?.canvas ? { canvas: stored.canvas } : {}), ...extras };
}

function refreshShippedSeed(db, t, shipped) {
  if (!shippedSeedable(db)) return;
  const graph = JSON.stringify({ nodes: t.nodes, wires: t.wires });
  const now = new Date().toISOString();

  const row = db.prepare(
    "SELECT graph FROM workflows WHERE id = ? AND origin IS NULL AND archived_at IS NULL",
  ).get(t.id);
  if (!row || !row.graph) return;
  let stored = null;
  try { stored = JSON.parse(row.graph); } catch { return; }
  const fp = presentationGraphFingerprint(stored);
  if (fp === presentationGraphFingerprint({ nodes: t.nodes, wires: t.wires })) return;
  if (!shipped.includes(fp)) return;
  const carried = JSON.stringify(mergeShippedSeed(stored, t));
  db.prepare('UPDATE workflows SET graph = ?, updated_at = ? WHERE id = ?').run(carried, now, t.id);
}

function applySchemaV42(db) {
  if (!hasSqliteTable(db, 'artifacts')) return;
  db.prepare(`UPDATE OR REPLACE artifacts SET kind = 'deck-asset'
     WHERE kind = 'deck'
       AND rel_path LIKE 'deck/%'
       AND rel_path NOT LIKE 'deck/deck%.html'
       AND rel_path NOT LIKE 'deck/deck%.pdf'`).run();
}

function applySchemaV44(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV45(db) {
  repairSchemaGaps(db, schemaGaps(db));
}

function applySchemaV48(db) {
  db.exec(NIGHT_DECISIONS_DDL);
}

function applySchemaV52(db) {
  repairSchemaGaps(db, schemaGaps(db));
  if (!memberPrBackfillable(db)) return;
  try {
    db.exec(`
      INSERT OR IGNORE INTO pipeline_member_prs (pipeline_id, member_key, pr_url, pr_number, pr_state, pr_checked_at)
      SELECT id, project_key, pr_url, pr_number, COALESCE(pr_state, 'OPEN'), pr_checked_at
      FROM pipelines
      WHERE target = 'workspace' AND pr_url IS NOT NULL AND project_key IS NOT NULL
    `);
  } catch {}
}

function applySchemaV69(db) {
  repairSchemaGaps(db, schemaGaps(db));
  if (!hasSqliteTable(db, 'projects')) return;
  const cols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  if (!['key', 'path', 'vcs'].every((c) => cols.has(c))) return;
  try {
    const set = db.prepare('UPDATE projects SET vcs = ? WHERE key = ? AND vcs IS NULL');
    for (const r of db.prepare('SELECT key, path FROM projects WHERE vcs IS NULL').all()) set.run(vcsAtUpgrade(r.path), r.key);
  } catch {}
}

function applySchemaV81(db, { existing }) {
  if (!existing || !hasSqliteTable(db, 'store_meta')) return;
  db.prepare('INSERT OR IGNORE INTO store_meta (key, kind, data) VALUES (?, ?, ?)')
    .run(GUARDRAILS_DEFAULT_META_KEY, 'setting', JSON.stringify('permissive'));
}

function memberPrBackfillable(db) {
  if (!hasSqliteTable(db, 'pipelines') || !hasSqliteTable(db, 'pipeline_member_prs')) return false;
  const cols = new Set(db.prepare('PRAGMA table_info(pipelines)').all().map((c) => c.name));
  return ['id', 'project_key', 'target', 'pr_url', 'pr_number', 'pr_state', 'pr_checked_at'].every((c) => cols.has(c));
}

function renameStoredModelPins(db, from, to) {
  const hasTable = (t) => hasSqliteTable(db, t);
  const isFrom = (v) => typeof v === 'string' && v.trim().toLowerCase() === from;
  const renameIn = (sel) => {
    if (!sel || typeof sel !== 'object' || !isFrom(sel.model)) return false;
    sel.model = to;
    return true;
  };
  if (hasTable('config_workflow_nodes')) {
    db.prepare('UPDATE config_workflow_nodes SET model = ? WHERE lower(trim(model)) = ?').run(to, from);
  }

  const like = `%${from}%`;
  const setSteps = hasTable('project_config') && db.prepare('UPDATE project_config SET steps = ? WHERE project_key = ?');
  for (const row of setSteps ? db.prepare('SELECT project_key, steps FROM project_config WHERE steps LIKE ?').all(like) : []) {
    let steps;
    try { steps = JSON.parse(row.steps); } catch { continue; }
    if (!steps || typeof steps !== 'object' || Array.isArray(steps)) continue;
    let changed = false;
    for (const sel of Object.values(steps)) changed = renameIn(sel) || changed;
    if (changed) setSteps.run(JSON.stringify(steps), row.project_key);
  }

  const hasGraphColumn = () => db.prepare('PRAGMA table_info(workflows)').all().some((c) => c.name === 'graph');
  const setGraph = hasTable('workflows') && hasGraphColumn()
    && db.prepare('UPDATE workflows SET graph = ? WHERE id = ?');
  for (const row of setGraph ? db.prepare('SELECT id, graph FROM workflows WHERE graph LIKE ?').all(like) : []) {
    let graph;
    try { graph = JSON.parse(row.graph); } catch { continue; }
    if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes)) continue;
    let changed = false;
    for (const node of graph.nodes) {
      if (!node || typeof node !== 'object') continue;
      changed = renameIn(node.config) || changed;
      changed = renameIn(node) || changed;
    }
    if (changed) setGraph.run(JSON.stringify(graph), row.id);
  }
}

const auditV24 = (msg) => console.warn(`[worca] V24: ${msg}`);

export const V1_RUN_RETIRED = 'paused on the v1 engine before the graph rework, so it is not resumable';

// Why: Two starts can race: if the other just wrote the backup, VACUUM fails, and that is fine.
function backupBeforeV24(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current <= 0 || current >= 24) return;
  const file = mainDbFile(db);
  if (!file) return;
  const bak = `${file}.pre-v24.bak`;
  if (usableBackup(bak)) return;
  try {
    db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  } catch (err) {
    // Why: Another worca starting now may have just made it: without this check this one refuses to start.
    if (usableBackup(bak)) return;
    throw new Error(`worca cannot take the pre-v24 database backup at ${bak}: `
      + `${err && err.message ? err.message : err}. The v2 upgrade rewrites saved `
      + 'pipelines, so it refuses to run without one. Free disk space or make '
      + `${dirname(file)} writable and start worca again.`, { cause: err });
  }
}

function applySchemaV24(db, { existing }) {
  repairSchemaGaps(db, schemaGaps(db));
  const report = reconcileV1Workflows(db, { seed: existing });
  report.sweptRuns = sweepV1Runs(db);
  if (!hasSqliteTable(db, 'store_meta')) return;
  db.prepare('INSERT OR IGNORE INTO store_meta (key, kind, data) VALUES (?, ?, ?)')
    .run('migration:v24', 'migration', JSON.stringify(report));
}

export function reconcileV1Workflows(db, { seed = false } = {}) {
  const report = { at: new Date().toISOString(), archived: [], seeded: [], seedsSkipped: [],
    overlayNodes: 0, overlayWires: 0, aliasRemapped: 0, overlaysDisplaced: 0,
    activeReset: [], sweptRuns: [] };
  const cols = new Set(db.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name));
  for (const need of ['version', 'steps', 'feedbacks', 'created_at', 'updated_at', 'graph', 'archived_at']) {
    if (!cols.has(need)) return report;
  }
  const hasTable = (t) => hasSqliteTable(db, t);
  const now = new Date().toISOString();

  const live = db.prepare('SELECT id, name FROM workflows WHERE version = 1 AND archived_at IS NULL').all();
  const archive = db.prepare('UPDATE workflows SET archived_at = ? WHERE id = ? AND version = 1 AND archived_at IS NULL');
  for (const row of live) {
    archive.run(now, row.id);
    report.archived.push(row.id);
    auditV24(`archived v1 workflow ${row.id} (${row.name}): v1 templates are not runnable on the graph engine`);
  }

  if (seed) {
    const find = db.prepare('SELECT id, archived_at FROM workflows WHERE id = ?');
    const insert = db.prepare(`INSERT OR IGNORE INTO workflows
      (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
      VALUES (?, ?, 2, ?, NULL, '[]', '[]', ?, ?, ?, NULL)`);
    for (const t of SEED_TEMPLATES) {
      const row = find.get(t.id);
      if (row) {
        if (row.archived_at) {
          report.seedsSkipped.push(t.id);
          auditV24(`seed ${t.id} skipped: id held by an archived template`);
        }
        continue;
      }
      insert.run(t.id, t.name, t.domain, JSON.stringify({ nodes: t.nodes, wires: t.wires }), t.createdAt, now);
      report.seeded.push(t.id);
    }
  }
  const ALIAS = 'wf_default_v2';
  const DEFAULT_ID = 'wf_default';
  for (const [table, keyCol] of [
    ['config_workflow_nodes', 'node_id'],
    ['config_workflow_wires', 'wire_id'],
  ]) {
    if (!hasTable(table)) continue;
    const colNames = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const colList = colNames.join(', ');
    const sel = colNames.map((c) => (c === 'workflow_id' ? `'${DEFAULT_ID}' AS workflow_id` : c)).join(', ');
    const displaced = db.prepare(
      `SELECT count(*) AS n FROM ${table} a WHERE a.workflow_id = ?
         AND EXISTS (SELECT 1 FROM ${table} b WHERE b.project_key = a.project_key
           AND b.workflow_id = ? AND b.${keyCol} = a.${keyCol})`).get(ALIAS, DEFAULT_ID).n;
    if (displaced) auditV24(`${table}: ${displaced} wf_default overlay row(s) replaced by the newer wf_default_v2 value`);
    report.aliasRemapped += db.prepare(
      `INSERT OR REPLACE INTO ${table} (${colList}) SELECT ${sel} FROM ${table} WHERE workflow_id = ?`).run(ALIAS).changes;
    db.prepare(`DELETE FROM ${table} WHERE workflow_id = ?`).run(ALIAS);
  }
  if (hasTable('project_config')) {
    report.aliasRemapped += db.prepare('UPDATE project_config SET active_workflow_id = ? WHERE active_workflow_id = ?')
      .run(DEFAULT_ID, ALIAS).changes;
  }
  const pipeCols = new Set(db.prepare('PRAGMA table_info(pipelines)').all().map((c) => c.name));
  if (pipeCols.has('resume_point')) {
    report.aliasRemapped += db.prepare(`UPDATE pipelines
        SET resume_point = json_set(resume_point, '$.workflowId', ?)
      WHERE resume_point IS NOT NULL AND json_valid(resume_point)
        AND json_extract(resume_point, '$.version') = 2
        AND json_extract(resume_point, '$.workflowId') = ?`).run(DEFAULT_ID, ALIAS).changes;
  }
  if (report.aliasRemapped) {
    auditV24(`remapped ${report.aliasRemapped} row(s) from the wf_default_v2 alias to wf_default`);
  }

  if (hasTable('config_workflow_nodes')) {
    const remapNode = db.prepare(
      'UPDATE OR IGNORE config_workflow_nodes SET node_id = ? WHERE workflow_id = ? AND node_id = ?');
    const dropStale = db.prepare('DELETE FROM config_workflow_nodes WHERE workflow_id = ? AND node_id = ?');
    for (const [wfId, map] of Object.entries(NODE_ID_MAP)) {
      for (const [oldId, newId] of Object.entries(map)) {
        report.overlayNodes += remapNode.run(newId, wfId, oldId).changes;
        const left = dropStale.run(wfId, oldId).changes;
        if (left) {
          report.overlaysDisplaced += left;
          auditV24(`${wfId}: dropped ${left} stale "${oldId}" overlay row(s); "${newId}" already carries a newer value`);
        }
      }
    }
  }

  if (hasTable('config_workflow_feedbacks') && hasTable('config_workflow_wires')) {
    const copyWire = db.prepare(`INSERT OR IGNORE INTO config_workflow_wires
        (project_key, workflow_id, wire_id, max_cycles)
      SELECT project_key, workflow_id, ?, max_cycles
        FROM config_workflow_feedbacks WHERE workflow_id = ? AND fb_id = ?`);
    for (const [wfId, map] of Object.entries(FB_WIRE_MAP)) {
      for (const [fbId, wireId] of Object.entries(map)) {
        report.overlayWires += copyWire.run(wireId, wfId, fbId).changes;
      }
    }
  }

  const stranded = hasTable('project_config') ? db.prepare(`SELECT project_key, active_workflow_id FROM project_config
    WHERE active_workflow_id IN (SELECT id FROM workflows WHERE archived_at IS NOT NULL)`).all() : [];
  if (stranded.length) {
    const reset = db.prepare('UPDATE project_config SET active_workflow_id = ? WHERE project_key = ?');
    for (const r of stranded) {
      reset.run(DEFAULT_ID, r.project_key);
      report.activeReset.push(r.project_key);
      auditV24(`project ${r.project_key}: active pipeline ${r.active_workflow_id} was archived, reset to wf_default`);
    }
  }
  return report;
}

export function sweepV1Runs(db = getDb()) {
  const cols = new Set(db.prepare('PRAGMA table_info(pipelines)').all().map((c) => c.name));
  if (!cols.has('status') || !cols.has('resume_point')) return [];
  if (!hasSqliteTable(db, 'pipeline_events')) return [];
  const rows = db.prepare(`SELECT id FROM pipelines
    WHERE status IN ('paused', 'interrupted') AND resume_point IS NOT NULL
      AND (json_valid(resume_point) = 0 OR json_extract(resume_point, '$.version') != 2)`).all();
  if (!rows.length) return [];
  const clear = db.prepare("UPDATE pipelines SET status = 'interrupted', resume_point = NULL WHERE id = ?");
  const event = db.prepare('INSERT INTO pipeline_events (pipeline_id, ts, text) VALUES (?, ?, ?)');
  const now = new Date().toISOString();
  for (const r of rows) {
    clear.run(r.id);
    event.run(r.id, now, V1_RUN_RETIRED);
    auditV24(`run ${r.id}: ${V1_RUN_RETIRED}`);
  }
  return rows.map((r) => r.id);
}

function backupBeforeV116(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current <= 0 || current >= 116) return;
  const file = mainDbFile(db);
  if (!file) return;
  if (!oldShaperActs(oldShaperWork(db))) return;
  const bak = `${file}.pre-v116.bak`;
  if (usableBackup(bak, 116)) return;
  try {
    db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  } catch (err) {
    if (usableBackup(bak, 116)) return;
    throw new Error(`worca cannot take the pre-v116 database backup at ${bak}: `
      + `${err && err.message ? err.message : err}. This upgrade closes old Shaper work, so it refuses to run without one. `
      + `Free disk space or make ${dirname(file)} writable and start worca again.`, { cause: err });
  }
}

export function migrate(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= SCHEMA_VERSION) {
    reconcileSchema(db);
    return;
  }

  backupBeforeV24(db);
  backupBeforeV116(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare('PRAGMA user_version').get().user_version;
    if (current >= SCHEMA_VERSION) { db.exec('COMMIT'); reconcileSchema(db); return; }
    // Why: Read this first: the repair below adds the column, and a workflow the user deleted would come back.
    const devStamped113 = current === 113 && hasColumn(db, 'pipelines', 'started_by_source');
    if (current < 1) db.exec(SCHEMA_V1);
    if (current < 2) db.exec(SCHEMA_V2);
    if (current < 3) db.exec(SCHEMA_V3);
    if (current < 4) db.exec(SCHEMA_V4);
    if (current < 5) db.exec(SCHEMA_V5);
    if (current < 6) db.exec(SCHEMA_V6);
    if (current < 7) db.exec(SCHEMA_V7);
    if (current < 8) db.exec(SCHEMA_V8);
    if (current < 9) db.exec(SCHEMA_V9);
    if (current < 10) db.exec(SCHEMA_V10);
    if (current < 11) db.exec(SCHEMA_V11);
    if (current < 12) applySchemaV12(db);
    if (current < 13) applySchemaV13(db);
    if (current < 14) applySchemaV14(db);
    if (current < 15) applySchemaV15(db);
    if (current < 16) applySchemaV16(db);
    if (current < 17) db.exec(MODEL_COST_FLAGS_DDL);
    if (current < 18) db.exec(SOURCE_BINDINGS_DDL);
    if (current < 19) db.exec(ASK_DDL);
    if (current < 20) applySchemaV20(db);
    if (current < 21) db.exec(ASK_WORKTREES_DDL);
    if (current < 22) applySchemaV22(db);
    if (current < 23) applySchemaV23(db);
    if (current < 24) applySchemaV24(db, { existing: current >= 1 });
    if (current < 25) applySchemaV25(db);
    if (current < 26) applySchemaV26(db);
    if (current < 27) applySchemaV27(db);
    if (current < 28) applySchemaV28(db);
    if (current < 29) applySchemaV29(db);
    if (current < 30) applySchemaV30(db);
    if (current < 31) applySchemaV31(db);
    if (current < 32) applySchemaV32(db);
    if (current < 33) applySchemaV33(db);
    if (current < 34) applySchemaV34(db);
    if (current < 35) applySchemaV35(db);
    if (current < 36) applySchemaV36(db);
    if (current < 37) applySchemaV37(db);
    if (current < 38) applySchemaV38(db);
    if (current < 39) applySchemaV39(db);
    if (current < 40) applySchemaV40(db);
    if (current < SCHEMA_VERSION) repairSchemaGaps(db, schemaGaps(db));
    if (current < 41) applySchemaV41(db);
    if (current < 42) applySchemaV42(db);
    if (current < 44) applySchemaV44(db);
    if (current < 45) applySchemaV45(db);
    if (current < 48) applySchemaV48(db);
    if (current < 49) db.exec(PIPELINE_COMMANDS_DDL);
    if (current < 50) db.exec(TERMINAL_DDL);
    if (current < 52) applySchemaV52(db);
    if (current < 55) applySchemaV55(db);
    if (current < 56) db.exec(PR_WATCH_DDL);
    if (current < 59) db.exec(RUN_TAGS_DDL);
    if (current < 60) applySchemaV60(db);
    if (current < 61) db.exec(RUN_PRESETS_DDL);
    if (current < 65) db.exec(RUN_GROUPS_DDL);
    if (current < 67) {
      if (hasColumn(db, 'pipelines', 'branch')) db.exec(ROUND_OF_INDEX_DDL);
    }
    if (current < 68) db.exec(RUN_LABELS_DDL);
    if (current < 69) applySchemaV69(db);
    if (current < 71) db.exec(UTILITY_COST_LEDGER_DDL);
    if (current < 72) db.exec(REQUIREMENTS_DDL);
    if (current < 73) db.exec(REQUIREMENTS_STARTS_DDL);
    if (current < 74) { db.exec(REQUIREMENTS_BRIEFS_DDL); repairSchemaGaps(db, schemaGaps(db)); }
    if (current < 76) db.exec(ASK_CHAT_GROUPS_DDL);
    if (current < 77) { db.exec(REQUIREMENTS_ATTACHMENTS_DDL); repairSchemaGaps(db, schemaGaps(db)); }
    if (current < 78) { db.exec(REQUIREMENTS_HELPER_DDL); repairSchemaGaps(db, schemaGaps(db)); }
    if (current < 80) db.exec(REQUIREMENTS_EXPORT_DDL);
    if (current < 81) applySchemaV81(db, { existing: current >= 1 });
    if (current < 82) db.exec(AUTOMATIONS_DDL);
    if (current < 85) db.exec(CHAT_CONVERSATIONS_DDL);
    if (current < 88) repairSchemaGaps(db, schemaGaps(db));
    if (current < 89) repairSchemaGaps(db, schemaGaps(db));
    if (current < 92) db.exec(DESIGN_DDL);
    if (current < 94) db.exec(DESIGN_PICTURES_DDL);
    if (current < 97) db.exec(TOOL_TABS_DDL);
    if (current < 100) db.exec("UPDATE ask_threads SET mode = NULL WHERE mode = 'design'");
    if (current < 102) db.exec(WORKFLOW_REVISIONS_DDL);
    if (current < 103) db.exec(WORKFLOW_TESTS_DDL);
    if (current < 104) { db.exec(WORKFLOW_TEST_PROJECTS_DDL); repairSchemaGaps(db, schemaGaps(db)); }
    if (current < 105) { db.exec(WORKFLOW_TEST_CRITERIA_DDL); repairSchemaGaps(db, schemaGaps(db)); }
    if (current < 113 || devStamped113) applySchemaV113(db);
    if (current < 114) db.exec(RUN_SEQUENCES_DDL);
    if (current < 115) applySchemaV115(db);
    if (current < 116) {
      closeOldShaperWork(db);
      db.exec('DROP INDEX IF EXISTS idx_scheduled_runs_slice_feature; DROP INDEX IF EXISTS idx_scheduled_runs_verify_feature');
    }
    if (current < 119) backfillResolveRounds(db);
    if (current < SCHEMA_VERSION) for (const { graph, fingerprints } of SHIPPED_SEEDS) refreshShippedSeed(db, graph, fingerprints);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const _closeHooks = new Set();
export function onDbClose(fn) { _closeHooks.add(fn); }

export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
  _stmtCache = new Map();
  _txDepth = 0;
  for (const fn of _closeHooks) {
    try { fn(); } catch {}
  }
}

// Why: fn must be synchronous: an async one is committed at its first await, the later writes run outside.
export function tx(fn) {
  if (_txDepth > 0) throw new Error('tx(): a transaction is already active (nested tx is not supported)');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  _txDepth = 1;
  try {
    const result = fn();
    db.exec('COMMIT');
    _txDepth = 0;
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } finally { _txDepth = 0; }
    throw err;
  }
}

export function prepare(sql) {
  const hit = _stmtCache.get(sql);
  if (hit) return hit;
  const stmt = getDb().prepare(sql);
  _stmtCache.set(sql, stmt);
  return stmt;
}

export function _resetForTests() {
  closeDb();
}
