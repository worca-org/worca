ARG NODE_BASE_IMAGE=node-base

FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS node-base

# hadolint ignore=DL3006
FROM ${NODE_BASE_IMAGE}

ARG WORCA_TARBALL
ARG CLAUDE_CODE_VERSION
ARG VARIANT=slim
# Why: CI changes this value when Debian publishes; without it the cached OS layer keeps old security holes.
ARG APT_REFRESH=

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Why: the node image lags behind Debian's security fixes, so the upgrade stays.
# hadolint ignore=DL3005,DL3008
RUN echo "apt refresh: ${APT_REFRESH:-none}" \
 && apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git gnupg jq less openssh-client procps ripgrep sudo tini \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

# Why: Docker blocks the sandbox Chromium needs and /dev/shm is 64 MB; the container is the boundary.
# hadolint ignore=DL3008,SC2016
RUN if [ "${VARIANT}" = "full" ]; then \
      apt-get update \
   && apt-get install -y --no-install-recommends \
        python3 python3-pip python3-venv pipx build-essential pkg-config \
        libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
        libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 \
        libcairo2 libatspi2.0-0 libx11-xcb1 libxcursor1 libgtk-3-0 fonts-liberation \
        chromium \
   && printf '%s\n' 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --disable-dev-shm-usage"' \
        > /etc/chromium.d/worca-container \
   && rm -rf /var/lib/apt/lists/*; \
    fi

RUN test -n "${CLAUDE_CODE_VERSION}" || { echo "CLAUDE_CODE_VERSION build arg is required" >&2; exit 1; } \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force

# hadolint ignore=DL3010
COPY ${WORCA_TARBALL} /tmp/worca.tgz
# Why: npm install -g of a local tarball ignores npm-shrinkwrap.json; npm ci installs what it locks.
RUN app="$(npm root -g)/@worca/app" \
 && mkdir -p "${app}" \
 && tar -xzf /tmp/worca.tgz -C "${app}" --strip-components=1 --no-same-owner \
 && npm ci --prefix "${app}" --omit=dev --no-audit --no-fund \
 && ln -s "${app}/src/cli/worca-cc.mjs" /usr/local/bin/worca \
 && rm /tmp/worca.tgz \
 && npm cache clean --force \
 && install -m 755 "${app}/src/core/egress-proxy.mjs" /usr/local/lib/worca-egress-proxy.mjs

# Why: uid 1000 is the first user on Linux and WSL2, so bind-mounted files keep their owner.
# Why: 0777: a fresh named volume copies this mode, and compose may run the box under any uid.
RUN usermod -l worca -d /home/worca -m node \
 && groupmod -n worca node \
 && mkdir -p /worca /projects /home/worca/.claude \
 && chown -R worca:worca /worca /projects /home/worca \
 && chmod 0777 /worca /projects /home/worca /home/worca/.claude

# Why: one user per person and one for plugins, so no agent reads another person's processes, worca's home or a
# plugin's secrets. The sudo rule reaches these users only, never root.
RUN groupadd -g 1001 worca-share \
 && useradd -l -u 1001 -g worca-share -M -d /nonexistent -s /bin/bash worca-agent \
 && useradd -l -u 1002 -g worca-share -M -d /nonexistent -s /bin/bash worca-plugin \
 && for i in $(seq -w 1 16); do groupadd -g "11$i" "worca-agent-$i" && useradd -l -u "11$i" -g worca-share -G "worca-agent-$i" -M -d /nonexistent -s /bin/bash "worca-agent-$i" && usermod -aG "worca-agent-$i" worca; done \
 && usermod -aG worca-share worca \
 && printf '%s\n' \
      'Defaults:worca !lecture, !syslog, !secure_path, umask=0007, umask_override' \
      "Runas_Alias WORCA_AGENTS = worca-agent, worca-plugin, $(seq -w 1 16 | sed 's/^/worca-agent-/' | paste -sd, - | sed 's/,/, /g')" \
      'worca ALL=(WORCA_AGENTS) NOPASSWD:SETENV: ALL' \
      > /etc/sudoers.d/worca-agent \
 && chmod 0440 /etc/sudoers.d/worca-agent \
 && visudo -cf /etc/sudoers.d/worca-agent

COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/worca-entrypoint

# Why: a uid with no passwd entry would get HOME=/, where Claude Code cannot write its config.
ENV HOME=/home/worca \
    WORCA_HOST=0.0.0.0 \
    PORT=4317 \
    WORCA_HOME=/worca \
    WORCA_PROJECTS_ROOT=/projects \
    WORCA_NO_NATIVE_DIALOG=1 \
    WORCA_CONTAINER=1 \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    TZ=UTC

LABEL org.opencontainers.image.title="Worca" \
      org.opencontainers.image.description="Worca — deterministic multi-agent pipeline that drives Claude Code, in a container" \
      org.opencontainers.image.source="https://github.com/worca-org/worca" \
      org.opencontainers.image.licenses="MIT" \
      dev.worca.claude-code.version="${CLAUDE_CODE_VERSION}" \
      dev.worca.variant="${VARIANT}" \
      dev.worca.egress-sidecar="1" \
      dev.worca.hardened-box="1"

# hadolint ignore=DL3066
USER worca
WORKDIR /projects
EXPOSE 4317

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["curl", "-fsS", "-H", "Host: localhost", "http://127.0.0.1:4317/api/health"]

# Why: no -g: tini would kill the agents before the server pauses their runs.
# Why: -e 143: Railway keeps a stopped deployment RUNNING when its container exits non-zero.
ENTRYPOINT ["tini", "-s", "-e", "143", "--", "worca-entrypoint"]
CMD ["worca", "ui"]
