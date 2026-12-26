// Why: No table here has a foreign key to workflows: a cascade would delete a person's versions and examples with it.
export const WORKFLOW_REVISIONS_DDL = `
CREATE TABLE IF NOT EXISTS workflow_revisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id TEXT NOT NULL,
  version_no  INTEGER,
  note        TEXT,
  name        TEXT NOT NULL,
  domain      TEXT,
  graph       TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  parts       TEXT NOT NULL DEFAULT '[]',
  source      TEXT NOT NULL,
  made_by     TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflow_revisions_wf ON workflow_revisions (workflow_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_revisions_version ON workflow_revisions (workflow_id, version_no) WHERE version_no IS NOT NULL;`;

export const WORKFLOW_TESTS_DDL = `
CREATE TABLE IF NOT EXISTS wf_test_examples (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id   TEXT NOT NULL,
  name          TEXT NOT NULL,
  request       TEXT NOT NULL DEFAULT '',
  answers       TEXT NOT NULL DEFAULT '[]',
  otherwise     TEXT NOT NULL DEFAULT 'pick',
  basics        TEXT NOT NULL DEFAULT '{}',
  checks        TEXT NOT NULL DEFAULT '[]',
  tries         INTEGER NOT NULL DEFAULT 3,
  note          TEXT,
  from_pipeline TEXT,
  from_use      TEXT,
  from_verdict  TEXT,
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_test_examples_wf ON wf_test_examples (workflow_id, id);
CREATE TABLE IF NOT EXISTS wf_test_example_files (
  example_id INTEGER NOT NULL,
  name       TEXT NOT NULL,
  data       BLOB NOT NULL,
  sha256     TEXT NOT NULL,
  size       INTEGER NOT NULL,
  PRIMARY KEY (example_id, name)
);
CREATE TABLE IF NOT EXISTS wf_test_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'compare',
  a_use       TEXT,
  b_use       TEXT NOT NULL,
  a_fp        TEXT,
  b_fp        TEXT NOT NULL,
  example_ids TEXT NOT NULL DEFAULT '[]',
  tries       INTEGER NOT NULL,
  quick       TEXT,
  cap_usd     REAL,
  connectors  TEXT NOT NULL DEFAULT 'pretend',
  status      TEXT NOT NULL,
  stop_reason TEXT,
  stop_detail TEXT,
  started_by  TEXT,
  created_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_wf_test_runs_wf ON wf_test_runs (workflow_id, id);
CREATE TABLE IF NOT EXISTS wf_test_tries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  example_id  INTEGER NOT NULL,
  use_ref     TEXT NOT NULL,
  fp          TEXT NOT NULL,
  example_fp  TEXT NOT NULL,
  try_no      INTEGER NOT NULL,
  mock        INTEGER NOT NULL DEFAULT 0,
  connectors  TEXT NOT NULL DEFAULT 'pretend',
  status      TEXT NOT NULL,
  run_key     TEXT,
  pipeline_id TEXT,
  verdict     TEXT,
  cost_usd    REAL NOT NULL DEFAULT 0,
  started_at  TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_wf_test_tries_reuse ON wf_test_tries (workflow_id, example_id, use_ref, fp, example_fp);
CREATE INDEX IF NOT EXISTS idx_wf_test_tries_run ON wf_test_tries (run_id);
CREATE TABLE IF NOT EXISTS wf_test_run_tries (
  run_id INTEGER NOT NULL,
  try_id INTEGER NOT NULL,
  side   TEXT NOT NULL,
  PRIMARY KEY (run_id, try_id)
);`;

export const WORKFLOW_TEST_PROJECTS_DDL = `
CREATE TABLE IF NOT EXISTS wf_test_example_projects (
  example_id     INTEGER PRIMARY KEY,
  project_key    TEXT NOT NULL,
  start_sha      TEXT NOT NULL,
  start_ref      TEXT,
  start_at       TEXT NOT NULL,
  start_commit   TEXT NOT NULL,
  changes        BLOB,
  changes_sha256 TEXT,
  setup_cmd      TEXT,
  updated_at     TEXT NOT NULL,
  project_name   TEXT
);`;

export const WORKFLOW_TEST_CRITERIA_DDL = `
CREATE TABLE IF NOT EXISTS wf_test_judgements (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id  TEXT NOT NULL,
  example_id   INTEGER NOT NULL,
  criterion_id TEXT,
  criterion_fp TEXT NOT NULL,
  model        TEXT NOT NULL,
  purpose      TEXT NOT NULL,
  try_id       INTEGER,
  other_try_id INTEGER,
  round_id     INTEGER,
  card         INTEGER,
  variant      TEXT,
  subject      TEXT,
  met          INTEGER,
  winner       TEXT,
  reason       TEXT,
  proof        TEXT,
  proof_found  INTEGER,
  error        TEXT,
  cost_usd     REAL NOT NULL DEFAULT 0,
  ms           INTEGER,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_test_judgements_try ON wf_test_judgements (try_id, criterion_fp, model);
CREATE INDEX IF NOT EXISTS idx_wf_test_judgements_key ON wf_test_judgements (workflow_id, criterion_fp, model);
CREATE INDEX IF NOT EXISTS idx_wf_test_judgements_round ON wf_test_judgements (round_id);
CREATE TABLE IF NOT EXISTS wf_test_judge_answers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  judgement_id INTEGER NOT NULL,
  by_key       TEXT NOT NULL DEFAULT '',
  agree        INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (judgement_id, by_key)
);
CREATE TABLE IF NOT EXISTS wf_test_checker_rounds (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id  TEXT NOT NULL,
  example_id   INTEGER NOT NULL,
  criterion_id TEXT NOT NULL,
  criterion_fp TEXT NOT NULL,
  model        TEXT NOT NULL,
  source       TEXT NOT NULL,
  status       TEXT NOT NULL,
  detail       TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_wf_test_checker_rounds_key ON wf_test_checker_rounds (workflow_id, criterion_fp, model);
CREATE TABLE IF NOT EXISTS wf_test_liked (
  example_id    INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL,
  name          TEXT NOT NULL,
  data          BLOB NOT NULL,
  sha256        TEXT NOT NULL,
  size          INTEGER NOT NULL,
  from_pipeline TEXT,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wf_test_judge_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id TEXT NOT NULL,
  example_id  INTEGER,
  test_run_id INTEGER,
  round_id    INTEGER,
  purpose     TEXT NOT NULL,
  model       TEXT,
  engine      TEXT,
  amount_usd  REAL NOT NULL,
  cost_kind   TEXT,
  ts          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_test_judge_ledger_ts ON wf_test_judge_ledger (ts);
CREATE INDEX IF NOT EXISTS idx_wf_test_judge_ledger_run ON wf_test_judge_ledger (test_run_id);`;

export const WORKFLOW_TEST_TABLES = Object.freeze({
  workflow_revisions: WORKFLOW_REVISIONS_DDL,
  wf_test_examples: WORKFLOW_TESTS_DDL,
  wf_test_example_files: WORKFLOW_TESTS_DDL,
  wf_test_runs: WORKFLOW_TESTS_DDL,
  wf_test_tries: WORKFLOW_TESTS_DDL,
  wf_test_run_tries: WORKFLOW_TESTS_DDL,
  wf_test_example_projects: WORKFLOW_TEST_PROJECTS_DDL,
  wf_test_judgements: WORKFLOW_TEST_CRITERIA_DDL,
  wf_test_judge_answers: WORKFLOW_TEST_CRITERIA_DDL,
  wf_test_checker_rounds: WORKFLOW_TEST_CRITERIA_DDL,
  wf_test_liked: WORKFLOW_TEST_CRITERIA_DDL,
  wf_test_judge_ledger: WORKFLOW_TEST_CRITERIA_DDL,
});

export const WORKFLOW_TEST_CRITERIA_COLUMNS = Object.freeze({
  wf_test_examples: Object.freeze({ criteria: "TEXT NOT NULL DEFAULT '[]'", judge: 'TEXT' }),
  wf_test_judgements: Object.freeze({ test_run_id: 'INTEGER' }),
});
