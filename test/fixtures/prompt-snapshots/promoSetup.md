# Task: Promo: setup

Project directory (your cwd): <PROJECT_DIR>
Pipeline directory (shared artifacts): <PIPELINE_DIR>

Project and personal skills (.claude/skills in this project and ~/.claude/skills) are available via the Skill tool — invoke any that fit (e.g. design, framework-pattern, or knowledge-graph skills) rather than guessing conventions.

## Upstream input

Your input is the output of the preceding step(s); the file paths to read are named below.

## What to do

Identify the decisions you cannot safely resolve from the task text or the real codebase — including things a downstream agent would otherwise silently assume. For each, produce one conceptual question with 2 to 4 options and a free-text fallback. Ask only what materially changes the plan (up to 8 questions); never pad, and never split one decision. For low-impact details, pick a sensible default rather than asking. If you have no material open questions, write { "questions": [] } to that same path.

## Forms you may ask with

A `file` value is a path relative to your working directory or the pipeline dir. You will be resumed with {"form","version","values"}.

### `promo-setup` — Promo video: tone, length and sound (version 2)

data you must supply:
```json
{
  "type": "object",
  "properties": {
    "defaultBrand": {
      "type": "string",
      "enum": [
        "My brand guide or reference"
      ]
    },
    "defaultReference": {
      "type": "string",
      "maxLength": 2000
    }
  }
}
```

answer you will receive:
```json
{
  "type": "object",
  "required": [
    "tone",
    "length",
    "pace",
    "audio"
  ],
  "properties": {
    "tone": {
      "type": "string",
      "enum": [
        "Playful",
        "Professional",
        "Bold",
        "Calm"
      ],
      "default": "Playful"
    },
    "length": {
      "type": "string",
      "enum": [
        "30 s",
        "60 s",
        "90 s",
        "2.5 min"
      ],
      "default": "60 s"
    },
    "pace": {
      "type": "string",
      "enum": [
        "Relaxed",
        "Lively",
        "Fast"
      ],
      "default": "Lively"
    },
    "brand": {
      "type": "string",
      "enum": [
        "Creative freedom",
        "My brand guide or reference"
      ],
      "default": "Creative freedom",
      "defaultFrom": "data.defaultBrand"
    },
    "brandReference": {
      "type": "string",
      "maxLength": 2000,
      "defaultFrom": "data.defaultReference"
    },
    "brandNotes": {
      "type": "string",
      "maxLength": 4000
    },
    "audio": {
      "type": "string",
      "enum": [
        "Narrated (ElevenLabs)",
        "Silent video"
      ],
      "default": "Silent video"
    },
    "apiKey": {
      "type": "string",
      "maxLength": 256
    },
    "voiceGender": {
      "type": "string",
      "enum": [
        "Female",
        "Male",
        "Either"
      ],
      "default": "Either"
    },
    "music": {
      "type": "boolean",
      "default": true
    }
  }
}
```

example data:
```json
{}
```


List the brand guide or reference attachments as data.defaultReference when there are any, write {"form":"promo-setup","data":{…}} to the answers path and stop. Never ask for, read or write the ElevenLabs key: the engine resolves it.

## Ports (this run)

### Inputs

- **task** (md) -> /abs/task.md

### Outputs

- Write **answers** to: <PIPELINE_DIR>/promo-setup.json

MOCK_ROLE: clarify
MOCK_CYCLE: 2
MOCK_BASE: feature
MOCK_OUT: <PIPELINE_DIR>/promo-setup.json
MOCK_PRIOR: 0
MOCK_IN: /abs/task.md
