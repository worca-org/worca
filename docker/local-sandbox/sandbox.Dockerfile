FROM node:22-bookworm@sha256:0e5f906573693feaa1e21057ebdcfdb5bd5021f050b2dc7c9deceb629c7da2a8

# Why: no sudo: a container shares the host's kernel, so an agent with root is one kernel bug from the host.
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq less procps ripgrep tar unzip xz-utils \
      python3 python3-pip python3-venv pipx build-essential pkg-config \
 && { apt-get purge -y --auto-remove sudo 2>/dev/null || true; } \
 && ! command -v sudo \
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

# Why: worca (uid 990) runs the watchdog and the relay, so an agent (uid 1000) can neither stop nor extend them.
RUN usermod -l user -d /home/user -m node \
 && groupmod -n user node \
 && groupadd --system --gid 990 worca \
 && useradd --system --uid 990 --gid 990 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin worca \
 && install -d -o worca -g worca -m 0755 /run/worca \
 && git config --system user.name "worca agent" \
 && git config --system user.email "agent@worca.invalid" \
 && git config --system --add safe.directory '*'

ENV DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    TZ=UTC

USER user
WORKDIR /home/user
