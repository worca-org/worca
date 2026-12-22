---
name: db-readonly-queries
description: Before writing a sqlite3 query against worca-cc.db (docs readouts, probes): columns that do not exist and the ro-mode trap
updated: 2026-12-22T00:44:37.389Z
author: Bulibas
---

**`artifacts` has only `pipeline_id, kind, rel_path`** (`src/core/db.mjs` `CREATE TABLE artifacts`): no `created_at`,
no time at all. A plan's readout query `order by a.created_at` fails. Order runs by `pipelines.started_at` and skip
archived ones with `p.archived_at is null` (checked 2026-12-22, M1 memory-loads docs).

**`sqlite3 "file:<db>?mode=ro"` fails on a FRESH test DB** with `unable to open database file (14)`: the DB is WAL and
a read-only open cannot create the `-shm`. On the real `~/.worca-cc/worca-cc.db` (server running, `-shm` present) it
works. To check a query's syntax against a fresh schema, open the scratch DB with `?immutable=1` instead.
