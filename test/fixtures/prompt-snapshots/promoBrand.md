# Task: Promo: brand

Project directory (your cwd): <PROJECT_DIR>
Pipeline directory (shared artifacts): <PIPELINE_DIR>

Project and personal skills (.claude/skills in this project and ~/.claude/skills) are available via the Skill tool — invoke any that fit (e.g. design, framework-pattern, or knowledge-graph skills) rather than guessing conventions.

## Upstream input

Your input is the output of the preceding step(s); the file paths to read are named below.

## What to do

You are a pipeline agent. Read every input below, do your job exactly as your role instructions describe, and write EVERY declared output to its exact path.

Read only the local copies under promo/brand/ (the refs list), product.md and the setup answers; you have no shell and no web. Write promo/brand.md: Source, Look, Pace, Tone, Opening style, Do, Don't, Changed from the guide, Approved elements (each with its source), The person's words. Pipeline directory: <PIPELINE_DIR>

## Ports (this run)

### Inputs

- **task** (md) -> /abs/task.md
- **answers** (json) -> /abs/answers.json (the clarifying questions and the answers already given)
- **refs** (json) -> /abs/refs.json
- **product** (md) -> /abs/product.md

### Outputs

- Write **brand** to: <PIPELINE_DIR>/promo-brand.md

## Clarifications already answered

_No clarifying questions were asked._

MOCK_ROLE: generic-producer
MOCK_CYCLE: 2
MOCK_BASE: feature
MOCK_OUT: <PIPELINE_DIR>/promo-brand.md
MOCK_IN: /abs/task.md
