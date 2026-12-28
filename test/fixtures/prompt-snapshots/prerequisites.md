# Task: Prerequisites

Project directory (your cwd): <PROJECT_DIR>
Pipeline directory (shared artifacts): <PIPELINE_DIR>

Project and personal skills (.claude/skills in this project and ~/.claude/skills) are available via the Skill tool — invoke any that fit (e.g. design, framework-pattern, or knowledge-graph skills) rather than guessing conventions.

## Upstream input

Your input is the output of the preceding step(s); the file paths to read are named below.

## What to do

You are a pipeline agent. Read every input below, do your job exactly as your role instructions describe, and write EVERY declared output to its exact path.

Pipeline directory: <PIPELINE_DIR>. The steps of this run's workflow (read each Definition file for what that step uses):
(the steps of this run's workflow are not available; work from the request alone)

## Ports (this run)

### Inputs

- **task** (md) -> /abs/task.md

### Outputs

- Write **requirements** to: <PIPELINE_DIR>/prerequisites-needs.json

MOCK_ROLE: generic-producer
MOCK_CYCLE: 2
MOCK_BASE: feature
MOCK_OUT: <PIPELINE_DIR>/prerequisites-needs.json
MOCK_IN: /abs/task.md
