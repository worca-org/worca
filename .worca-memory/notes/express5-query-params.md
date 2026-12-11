---
name: express5-query-params
description: Read before validating req.query in a ui/routes module or writing a 400 row for a bad query parameter.
paths: ui/routes/**, test/api-*.test.mjs
updated: 2026-12-11T23:37:57.448Z
author: Denislav Prinov
---

The server runs Express 5 (`express@5.3.0`), whose default query parser is `simple` (node `querystring`), not `qs`.
- `?limit[]=5` is NOT an array: the key is the literal `limit[]`, so `req.query.limit` is `undefined` and the route
  takes its default (200 in a test that expected 400; seen 2026-12-12, schedule history route).
- Only a REPEATED key makes an array (`?limit=1&limit=2` gives `['1','2']`).
- A `typeof v !== 'string'` guard placed before a `/^\d+$/` test (or before `parseScheduledFor`, which refuses
  non-strings) is therefore an equivalent mutant. The array becomes `"1,2"` and fails the regex anyway. Pin the
  repeated-key 400 as behaviour, and do not chase the guard's mutant.
- An empty value (`?to=`) arrives as `''`, not `undefined`. Treat it as a bad value when the parameter must be an instant.
