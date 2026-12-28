# Why: E2B's converter refuses multi-stage files, ignores SHELL and turns ARG into a lasting ENV.
FROM node:22-bookworm@sha256:0e5f906573693feaa1e21057ebdcfdb5bd5021f050b2dc7c9deceb629c7da2a8

# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq less procps ripgrep sudo tar unzip xz-utils \
      python3 python3-pip python3-venv pipx build-essential pkg-config \
 && rm -rf /var/lib/apt/lists/*

RUN npm install -g "@anthropic-ai/claude-code@__CLAUDE_CODE_VERSION__" \
 && npm cache clean --force

RUN npm install -g "@openai/codex@__CODEX_VERSION__" "@github/copilot@__COPILOT_VERSION__" \
 && npm cache clean --force \
 && codex --version \
 && copilot --version --no-auto-update

RUN arch="$(uname -m)"; case "$arch" in x86_64|amd64) arch=x64;; aarch64|arm64) arch=arm64;; *) echo "unsupported arch $arch" >&2; exit 1;; esac \
 && mkdir -p /opt/cursor-agent \
 && curl -fsSL "https://downloads.cursor.com/lab/__CURSOR_AGENT_VERSION__/linux/${arch}/agent-cli-package.tar.gz" \
    | tar --strip-components=1 -xzf - -C /opt/cursor-agent \
 && ln -s /opt/cursor-agent/cursor-agent /usr/local/bin/cursor-agent \
 && cursor-agent --version

RUN PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin pipx install "graphifyy==0.9.32" \
 && graphify --version

# Why: E2B's builder creates `user` itself, and each agent has a VM of its own, so sudo needs no password.
RUN printf 'user ALL=(ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/user \
 && chmod 0440 /etc/sudoers.d/user \
 && git config --system user.name "worca agent" \
 && git config --system user.email "agent@worca.invalid" \
 && git config --system --add safe.directory '*'

ENV DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    TZ=UTC

USER user
WORKDIR /home/user
