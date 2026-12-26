---
name: answers-do-not-say-who-gave-them
description: Read when you are resumed with answers and a text must say who took a decision, the person or Worca
updated: 2026-12-26T02:21:21.999Z
author: Denislav Prinov
---

Checked 2026-12-26 at `21f53d1be`, in the planning run for run stacks.

**The block "Already answered — DO NOT ask these again" does not say who answered.** `questionsPromptBlock`
(`src/core/phases.mjs`) prints question and answer only, and the block of a clarifier even says "The user already
answered". When the person is away, Away mode answers, and its answers look the same. All six answers that Sweep got
back on 2026-12-26 were Away mode's, each the option Sweep had recommended, while the task asked to say so beside every
decision that Worca took in the person's place.

- The run's `live-log.ndjson` tells it: an entry with `source: "night"` and the text
  `Away mode answered questions <question id> → …`. An answer of the person has no such entry.
- The stored row has `answeredBy: 'night-mode'` (see [[run-answers-sources]]). Answers of a `--yes` run have neither mark.
- "The person decided X" in a plan is therefore a guess as long as that entry was not looked for.
