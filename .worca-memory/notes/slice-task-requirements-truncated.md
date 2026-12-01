---
name: slice-task-requirements-truncated
description: A slice task's "Satisfies" block can cut requirement text off at a colon; where the full text lives. Read before judging a slice plan against its requirement id
updated: 2026-12-01T11:35:02.188Z
author: Denislav Prinov
---

A slice run of an approved outline (task header "This is one slice of an approved outline") quotes the requirements it
satisfies under `Satisfies:`. That quote keeps each requirement's first line only. A requirement written as an intro plus
a bullet list stops at the colon. Seen on 2026-12-01, slice 2 of the compact proposal cards: "R-arch-6 Chats saved
before this change show their proposals in the new design without loss:" with nothing after it, and R-qa-6 the same.
The slice's `task.md` port has the same cut text.

Do not raise a cut-off requirement as a `requirement` concern, and do not guess its list. The full text is in the
outline run's pipeline folder in the store:
`<store>/pipelines/<date>-<outline-slug>-<id>/<outline-slug>-requirements.md` (decisions in `…-requirements-decisions.json`).
Find it with `grep -rl "R-qa-6" <store>/pipelines/*/ | grep -v <this run id>`; it is the run whose slug is the outline's
title (slice 1's run, e.g. `30-11-26-compact-run-proposal-cards-in-chat-76a0e74c`). It also holds requirement ids that a
later slice delivers (R-arch-1, R-arch-4, R-sec-2 and so on), which slice plans cite as "delivered here in part".
