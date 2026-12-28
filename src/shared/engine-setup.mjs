export const MODELS_DOCS = 'https://github.com/worca-org/worca/blob/dev/docs/models.md';

export const ENGINE_SETUP = Object.freeze({
  claude: entry({
    docsAnchor: 'claude-code', binVar: 'WORCA_CLAUDE_BIN',
    install: ['npm install -g @anthropic-ai/claude-code'],
    signIn: {
      commands: ['claude'],
    },
  }),
  codex: entry({
    docsAnchor: 'codex', binVar: 'WORCA_CODEX_BIN',
    install: ['npm install -g @openai/codex'],
    signIn: {
      commands: ['codex login'],
    },
  }),
  copilot: entry({
    docsAnchor: 'github-copilot-cli', binVar: 'WORCA_COPILOT_BIN',
    install: ['npm install -g @github/copilot'],
    signIn: {
      commands: ['copilot login'],
    },
  }),
  goose: entry({
    docsAnchor: 'goose', binVar: 'WORCA_GOOSE_BIN',
    install: ['brew install block-goose-cli'],
    signIn: {
      commands: ['goose configure'],
    },
  }),
  opencode: entry({
    docsAnchor: 'opencode', binVar: 'WORCA_OPENCODE_BIN',
    install: ['npm install -g @opencode/cli'],
    signIn: {
      commands: ['opencode auth login'],
    },
  }),
  qwen: entry({
    docsAnchor: 'qwen-code', binVar: 'WORCA_QWEN_BIN',
    install: ['npm i -g @qwen-code/qwen-code'],
    signIn: {
      commands: ['qwen'],
    },
  }),
});

export function engineSetup(engine) {
  return typeof engine === 'string' && Object.hasOwn(ENGINE_SETUP, engine) ? ENGINE_SETUP[engine] : null;
}

const CLI_ONLY_SIGN_IN = Object.freeze({ cursor: 'cursor-agent login', gemini: 'agy login' });

export function signInCommand(engine) {
  return engineSetup(engine)?.signIn.commands[0]
    ?? (typeof engine === 'string' && Object.hasOwn(CLI_ONLY_SIGN_IN, engine) ? CLI_ONLY_SIGN_IN[engine] : null);
}

export function engineSetupDocs(engine) {
  const e = engineSetup(engine);
  const anchor = e ? e.docsAnchor : typeof engine === 'string' && /^[a-z][a-z0-9-]*$/.test(engine) ? engine : '';
  return anchor ? `${MODELS_DOCS}#${anchor}` : MODELS_DOCS;
}

function entry({ docsAnchor, binVar, install, signIn }) {
  return Object.freeze({
    docsAnchor, binVar, install: Object.freeze([...install]),
    signIn: Object.freeze({ commands: Object.freeze([...signIn.commands]) }),
  });
}
