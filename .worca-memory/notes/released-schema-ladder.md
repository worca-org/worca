---
name: released-schema-ladder
description: Before changing the schema or a migration step in src/core/db.mjs, reading a red upgrade ladder, or deleting a db-migrate-v* test because the ladder covers it
paths: src/core/db.mjs, src/core/migrations/**, test/db-*.test.mjs, test/fixtures/db-released.json, tools/record-released-schema.mjs
updated: 2026-12-26T16:19:39.566Z
author: Denislav Prinov
---

`test/db-migrate-ladder.test.mjs` upgrades a database built from each stable release's own tables (`test/fixtures/db-released.json`, 1.2.0 on).

- **Green there is no proof for a schema number that no stable release shipped.** Measured 2026-12-26 by dropping each entry of `INCREMENTAL_COLUMNS`,
  `INCREMENTAL_TABLES` and `INCREMENTAL_INDEXES` in turn: 37 of 242 stay green. A column added to a table between two unreleased numbers
  (`run_sequences.grow`, `tool_tabs.target`, `scheduled_runs.after_*`) and the `DROP INDEX` of step 116 matter only to a development checkout's
  database, and only a `db-migrate-v*` or `db.test.mjs` row holds them. Before deleting such a file, drop the entry it is about in a scratch copy and run the ladder.
- **Dropping a column that is in no `CREATE TABLE` (most `pipelines` columns) removes it from the fresh database too.** The ladder then says "pipelines has
  run_setup, a fresh database does not" for the newer releases, not "lacks". Both mean the same mistake.
- **An upgraded database is not always equal to a fresh one:** 1.12.0 to 1.22.0 keep the old Shaper's tables and columns on purpose (`accepted` in the fixture,
  pinned by `test/db-schema-lists.test.mjs`). `accepted` excuses leftovers and a different index definition, never something missing.
- **`git tag | grep -v rc` prints nothing:** every tag starts with `worca-app-v`, and "worca" contains "rc". Filter on `-rc.`.
