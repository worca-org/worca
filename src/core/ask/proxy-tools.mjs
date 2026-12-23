// src/core/ask/proxy-tools.mjs
// The chat's corporate proxy tools (docs/network-proxy.md "From Chat"): read it, test it, and two cards.
// No imports: the status, the test and the checks of a change come in through deps.proxy (proxy-deps.mjs).

/** The corporate proxy tools: there with deps.proxy. */
export function proxyToolFamily({ deps, SCHEMA }) {
  const defs = [
    { name: 'get_network_proxy',
      description: 'Read the corporate proxy: enabled (true | false; networkProxy.enabled, off by default), state and line (the sentence Settings shows), upstream {hostPort, source "settings" | "env" (HTTP(S)_PROXY at start), auth, authLabel}, the stored settings (upstream, auth, noProxy, timeouts, fixedPort), local {url, running, error}, login {present, account DOMAIN\\user, savedAt, rejected, tripped, error} — never a password or hash —, connector (the running proxy\'s upstream, auth, state none | unverified | verified | tripped) and warnings. Read-only.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'test_network_proxy',
      description: 'Test the saved corporate proxy values now (no arguments: never other values), as the Test button does for saved values: connects through it to github.com and api.anthropic.com. Returns {ok, upstream, results:[{host, ok, via "upstream" | "direct", ms, status?, needsLogin?, error?}]} or {ok:false, code, error} with code NOT_CONFIGURED, UPSTREAM_INVALID, TEST_RUNNING or PROXY_AGENT_BLOCKED. A rejected login (407 after the login) is marked "needs login" — the user logs in again themselves. The proxy is contacted.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'propose_network_proxy_change',
      description: 'Propose a change to the stored corporate proxy settings (Settings › General › Network proxy). Fields, each optional, null unsets: upstream ("host:port", http only, never a user name or password), auth (auto | ntlm — NTLMv2, also inside Negotiate — | digest | basic | none), noProxy (comma-separated hosts that go direct), timeouts {connectMs, authMs, idleMs} (500 to 3600000, null for the default), fixedPort (1024 to 65535; pins the local proxy port). Validated exactly as Settings saves it. It never changes anything itself: the user sees a card with each value before → after and applies or declines it; on Apply, Worca tests a new proxy first, and new connections use it at once; a new fixedPort is listened on at once (the old port keeps answering until Worca restarts). Returns {ok:true, card} or {ok:false, errors} to fix and retry. Never claim it was applied — the card says so. There is no login field: never ask for a password.',
      inputSchema: SCHEMA.obj({
        upstream: { type: ['string', 'null'], description: 'proxy host:port (null: none)' },
        auth: { type: ['string', 'null'], description: 'auto | ntlm | digest | basic | none (null: default)' },
        noProxy: { type: ['string', 'null'], description: 'comma-separated hosts that go direct (null: default)' },
        timeouts: { type: ['object', 'null'], description: '{connectMs?, authMs?, idleMs?} in ms; a null value returns one to its default', additionalProperties: false,
          properties: { connectMs: { type: ['integer', 'null'] }, authMs: { type: ['integer', 'null'] }, idleMs: { type: ['integer', 'null'] } } },
        fixedPort: { type: ['integer', 'null'], description: 'local proxy port 1024-65535 (null: any free port)' },
        note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }) },
    { name: 'propose_corporate_proxy_on',
      description: 'When get_network_proxy says enabled false: propose turning the corporate proxy on (networkProxy.enabled). A card the user applies; new connections use it at once. Returns {ok:true, card} or {ok:false, errors} (already on).',
      inputSchema: SCHEMA.obj({ note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }) },
  ];

  const handlers = {
    async get_network_proxy() {
      const p = deps.proxy;
      if (typeof p.status !== 'function') {
        return { available: false, text: 'The proxy status cannot be read from this chat turn. Ask again in a new message, or open Settings › General › Network proxy.' };
      }
      const s = await p.status();
      // Operator-managed (docs/network-proxy.md "A login the operator manages"): nobody logs in from Worca or the chat.
      return s && s.managed ? { ...s, operatorManaged: 'The proxy login is managed by the operator: nobody logs in or out from Worca, and the proxy settings are not changed here. When the proxy rejects the login, the operator must replace the login file (WORCA_EGRESS_LOGIN_FILE).' } : s;
    },
    async test_network_proxy() {
      const p = deps.proxy;
      if (typeof p.test !== 'function') {
        return { ok: false, code: p.testOff ? 'PROXY_AGENT_BLOCKED' : 'UNAVAILABLE',
          error: p.testOff || 'The proxy cannot be tested from this chat turn. Ask again in a new message, or use Test on Settings › General › Network proxy.' };
      }
      return p.test();
    },
    async propose_network_proxy_change(input) { return deps.proxy.validateChange(input); },
    async propose_corporate_proxy_on(input) { return deps.proxy.validateFlagOn(input); },
  };

  return {
    when: () => !!deps.proxy,
    off: (tool) => `${tool}: the corporate proxy tools are unavailable`,
    defs, handlers,
  };
}
