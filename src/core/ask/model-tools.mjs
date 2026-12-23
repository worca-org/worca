// src/core/ask/model-tools.mjs
// The chat's model and provider tools (docs/models.md "Chat"): read the catalog and the providers, test one, list what an
// endpoint or Copilot offers, and a card for every change.
// No imports: the readers and the check of a change come in through deps.models (model-deps.mjs).

/** The model tools: there with deps.models. */
export function modelToolFamily({ deps, SCHEMA, str, AskToolError, wrapErr }) {
  const defs = [
    { name: 'list_models',
      description: 'The model catalog every picker, workflow node and Ask chat draws from: id, label, source (built-in | user | plugin | team policy), editable (a user entry — the only kind propose_model_change edits or removes), engine (claude | codex | cursor | copilot | goose | opencode: the engine it belongs to; a copilot built-in\'s id is copilot/<the id the Copilot CLI takes>), harnesses (every engine that can run it, preferred first — a run\'s models must be ones its engine runs), efforts, connection ("default" = the CLI\'s own login; "env" = the entry\'s ANTHROPIC_BASE_URL/… env points the claude CLI at an endpoint that speaks the Messages API; "provider" = worca\'s bridge forwards to a provider, or on a codex model, codex connects to the OpenAI-compatible endpoint itself), and for a bridged model its provider, upstreamApi (anthropic passes through; openai-chat and openai-responses are translated), upstreamModel, capabilities (maxPromptTokens / maxOutputTokens / reasoningEfforts …) and ready / notReady. A user entry adds its own config under entry: env (credential values masked; ${VAR} references readable), upstream (baseUrl, apiKey masked or ${VAR}, headers, capabilities) and cost. Every model also carries its picking facts (docs/models.md "Per-agent models for one run"): vendor (anthropic | openai | other — who makes it), tier (its price tier by output list price per million tokens: premium from $40, top from $20, strong from $8, mid from $2, else economy; null when unpriced), price ({input, output} USD per million tokens: the list price, or the entry\'s own cost), free (a Copilot import is not: it carries billing "copilot" — Copilot bills premium requests — with no price and no tier unless the entry sets its own cost), and context (its prompt window in tokens: the pinned maxPromptTokens, a built-in\'s known window, else the CLI\'s 200k). Read-only.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'get_providers',
      description: 'The providers that bridged models share (Models › Providers): copilot (connected, login, accountType, enterpriseHost — the GHE.com tenant when accountType is ghe-com, githubHost, maxConcurrent), openrouter — the OpenRouter row, used by OpenAI-compatible models on an openrouter.ai base URL (keySet — the key resolves now, keySource "env" | "stored", keyRef when it is a ${VAR} reference, legacyKey — the key is the OpenAI-compatible row\'s, lent while that row points at openrouter.ai and this row has none, maxConcurrent, order, sort, allowFallbacks), openai and anthropic (baseUrl, keySet, keySource "env" | "stored", keyRef when it is a ${VAR} reference, keyOptional — a local OpenAI-compatible endpoint needs no key, configured — the key resolves now, maxConcurrent). Never a key. Read-only.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'test_provider',
      description: 'Check one provider now: openai / anthropic GET the endpoint\'s models list with the configured key (reachability + auth, and how many models it lists); openrouter checks the OpenRouter row\'s key (or the one it borrows) with openrouter.ai; copilot exchanges the sign-in for a Copilot token. Returns {ok:true, models?} or {ok:false, message}. The endpoint is contacted.',
      inputSchema: SCHEMA.obj({ provider: SCHEMA.s('copilot | openrouter | openai | anthropic') }, ['provider']) },
    { name: 'list_copilot_models',
      description: 'The chat models GitHub Copilot offers the signed-in account, for import: id (pass it to propose_model_change kind "import_copilot"), name, vendor, context and output limits, whether it is enabled in the account\'s Copilot settings, and inCatalog / catalogId (imports land as copilot-<id>), and api — the wire protocol an import uses (anthropic, openai-chat or openai-responses). Fails when Copilot is not signed in. GitHub is contacted.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'list_endpoint_models',
      description: 'Ask an OpenAI-compatible endpoint what it serves — llama.cpp\'s llama-server, Ollama, LM Studio, vLLM, a gateway, or a hosted API: Google Gemini (https://generativelanguage.googleapis.com/v1beta/openai, apiKey "${GEMINI_API_KEY}") or Alibaba Model Studio for Qwen (https://dashscope-intl.aliyuncs.com/compatible-mode/v1, or dashscope.aliyuncs.com in mainland China; apiKey "${DASHSCOPE_API_KEY}") — so a model can be added without typing ids or limits. baseUrl defaults to the openai provider\'s (get_providers); pass one to browse another server without saving it first. apiKey: the endpoint\'s own key as a ${VAR} reference, for an endpoint that is not on the provider\'s host (the provider\'s key is never sent to another host); pass the same to import_endpoint. Returns server (llama.cpp | ollama | lmstudio | vllm | openrouter | gemini | qwen | openai-compatible), baseUrl, warnings, and per model: id (pass it to propose_model_change kind "import_endpoint"), catalogId, inCatalog, kind (llm | embedding), servedContext — the window ONE request really gets, the only number a prompt limit may come from — trainedContext (what the model supports, often far larger), toolCalls, vision, reasoning, loaded, and importable / blocked. Read the warnings out: Ollama serves 4096 tokens by default whatever the model supports, and llama-server splits its -c across --parallel slots. The endpoint is contacted.',
      inputSchema: SCHEMA.obj({ baseUrl: SCHEMA.s('the endpoint\'s OpenAI base URL, e.g. http://127.0.0.1:11434/v1 (default: the openai provider\'s)'),
        apiKey: SCHEMA.s('the endpoint\'s own key, as a ${VAR} reference (never the key itself) — e.g. ${GEMINI_API_KEY}') }) },
    { name: 'propose_model_change',
      description: 'Propose a model catalog or provider change for the user to confirm — it never changes anything itself; the user sees a card with the before → after and applies or declines it. kind: "add_model" (model: {id, label?, engine?: claude | codex | cursor | goose | opencode (fixed once added), efforts?, env?, cost?, upstream?} — a cursor model takes no env, no upstream and no efforts (cursor-agent\'s own sign-in); a goose model\'s id is provider/model, it takes no env and no upstream (Goose\'s own providers), and its efforts are GOOSE_THINKING_EFFORT values; an opencode model\'s id is provider/model, it takes no env and no upstream (OpenCode\'s own providers), and its efforts are OpenCode variants; a codex model takes no env, and as upstream only an OpenAI-compatible Responses endpoint {provider: openai, api: openai-responses, model, baseUrl?, apiKey?: "${VAR}", headers?}, which codex reaches directly with no sign-in of its own; a Messages-API endpoint by env: {ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN:"${VAR}", …}; through a provider by upstream: {provider: openai | anthropic | copilot, api: anthropic | openai-chat | openai-responses, model: <the id the endpoint expects>, baseUrl?, apiKey?: "${VAR}", headers?, capabilities?: {maxPromptTokens, maxOutputTokens, reasoning, reasoningEfforts?: the effort levels the model lists, …}}; cost: {free:true} or {perMtok:{input, output, …}}), "edit_model" (id + model: the fields to change — env merges per key, null deletes a key; upstream merges into the current block, a null field removes it, capabilities merge per key; upstream:null drops the bridge), "remove_model" (id — workflow nodes that name it fall back to the default model), "provider" (provider + set: {baseUrl?, apiKey?: "${VAR}", maxConcurrent?, accountType?: individual | business | enterprise | ghe-com, enterpriseHost? (copilot; accountType ghe-com needs enterpriseHost, the tenant host <tenant>.ghe.com — changing the GitHub host signs the user out of Copilot)}; provider "openrouter" — the OpenRouter row — takes set: {apiKey?: "${VAR}", maxConcurrent?, order?, sort?, allowFallbacks?}; null or "" clears a field), "import_copilot" (ids from list_copilot_models), "import_endpoint" (ids from list_endpoint_models, with its baseUrl and apiKey when you passed them — each becomes an entry carrying the window the server reports: free and keyless from a server the user runs, unpriced and with that ${VAR} key from Gemini or Qwen). Credentials are ${VAR} references to variables in worca\'s environment, never the value: a literal key is refused — the user pastes one on its row under Models › Providers. The Copilot sign-in is the user\'s, under Models › Providers › GitHub Copilot. Returns {ok:true, card} (card.warnings: what will still stop the model working) or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens.',
      inputSchema: SCHEMA.obj({ kind: SCHEMA.s('add_model | edit_model | remove_model | provider | import_copilot'),
        id: SCHEMA.s('edit_model / remove_model: the catalog model id'),
        model: { type: 'object', description: 'add_model: the entry; edit_model: the fields to change', additionalProperties: true },
        provider: SCHEMA.s('provider: copilot | openrouter | openai | anthropic'),
        set: { type: 'object', description: 'provider: {baseUrl?, apiKey?, maxConcurrent?, accountType?, enterpriseHost?}; copilot accountType ghe-com needs enterpriseHost (<tenant>.ghe.com); openrouter: {apiKey?, maxConcurrent?, order?, sort?, allowFallbacks?}', additionalProperties: true },
        ids: { type: 'array', items: { type: 'string' }, description: 'import_copilot / import_endpoint: the model ids that listing reported' },
        baseUrl: SCHEMA.s('import_endpoint: the endpoint listed, when it is not the provider\'s own'),
        apiKey: SCHEMA.s('import_endpoint: the endpoint\'s own key as a ${VAR} reference, as passed to list_endpoint_models'),
        note: SCHEMA.s('one line shown on the card: why this change (≤ 200 chars)') }, ['kind']) },
  ];

  const handlers = {
    async list_models() { return deps.models.list(); },
    async get_providers() { return deps.models.providers(); },
    async test_provider(input) {
      const name = str(input.provider);
      if (!['copilot', 'openrouter', 'openai', 'anthropic'].includes(name)) throw new AskToolError('test_provider: provider must be copilot, openrouter, openai or anthropic');
      return deps.models.test(name);
    },
    async list_copilot_models() {
      return wrapErr('list_copilot_models', async () => ({ models: await deps.models.copilotModels() }));
    },
    async list_endpoint_models(input) {
      const apiKey = str(input.apiKey);
      if (apiKey && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(apiKey)) throw new AskToolError('list_endpoint_models: apiKey must be a ${VAR} reference to a variable set in worca\'s environment — never the key itself');
      return wrapErr('list_endpoint_models', () => deps.models.endpointModels(str(input.baseUrl), apiKey));
    },
    async propose_model_change(input) { return deps.models.validateChange(input); },
  };

  return {
    when: () => !!deps.models,
    off: (tool) => `${tool}: models are unavailable`,
    defs, handlers,
  };
}
