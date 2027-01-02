#!/bin/bash
set -euo pipefail

log() { printf 'worca-entrypoint: %s\n' "$*" >&2; }

# Why: an agent can leave a link at its ~/.gitconfig: root writing there would hand it any file of the image.
# So the old name goes, and the agent user writes the new file.
agent_gitconfig() {
  rm -rf -- "$2/.gitconfig"
  setpriv --reuid="$1" --regid=worca-share --clear-groups -- \
    sh -c 'umask 022; printf "[safe]\n\tdirectory = *\n[core]\n\tsharedRepository = group\n" > "$1/.gitconfig"' sh "$2"
}

if [ "${1:-}" = "worca" ] && [ "${2:-}" = "broker" ]; then
  if [ -n "${WORCA_BROKER_DATA_DIR:-}" ] && [ "$(id -u)" = 0 ]; then
    mkdir -p "$WORCA_BROKER_DATA_DIR"
    chown worca:worca "$WORCA_BROKER_DATA_DIR"
    chmod 0700 "$WORCA_BROKER_DATA_DIR"
    exec setpriv --reuid=worca --regid=worca --init-groups -- "$0" "$@"
  fi
  exec "$@"
fi

if [ -n "${WORCA_DATA_DIR:-}" ]; then
  data="$WORCA_DATA_DIR"
  if [ "$(id -u)" = 0 ]; then
    mkdir -p "$data/worca" "$data/projects" "$data/home/.claude"
    if [ "$(stat -c %U "$data")" != worca ]; then chown -R worca:worca "$data"; fi
    chown worca:worca "$data" "$data/worca" "$data/projects" "$data/home" "$data/home/.claude"
    # Why: the image leaves these open to every uid for named volumes; unused here, they must not take agent files.
    for d in /worca /projects /home/worca/.claude /home/worca; do
      if [ -d "$d" ] && ! mountpoint -q "$d" 2>/dev/null; then chmod 0755 "$d"; fi
    done
    if [ "${WORCA_AGENT_ISOLATION:-1}" != 0 ] && id worca-agent >/dev/null 2>&1; then
      wh="$data/worca/.worca-cc"; ah="$data/agent-home"
      mkdir -p "$wh/store" "$wh/runs" "$wh/design" "$ah"
      chown worca:worca "$wh"
      chown worca:worca-share "$wh/store" "$wh/runs" "$wh/design" "$data/projects"
      chown worca-agent:worca-share "$ah"
      chmod 0711 "$data" "$data/worca" "$wh"
      # Why: sticky: an agent must not rename or delete another person's run or design.
      chmod 2770 "$data/projects"
      chmod 3770 "$wh/store" "$wh/runs" "$wh/design"
      chmod 0700 "$ah"
      if [ ! -e "$wh/.agent-isolation" ]; then
        chmod -R o-rwx "$data/worca" "$data/projects" "$data/home"
        chmod 0711 "$data/worca" "$wh"
        for t in "$wh/store" "$wh/runs" "$data/projects"; do
          chgrp -R worca-share "$t"
          chmod -R g+rwX "$t"
          find "$t" -type d -exec chmod g+s {} +
        done
        touch "$wh/.agent-isolation"
        chown worca:worca "$wh/.agent-isolation"
      fi
      # Why: a marker of its own: volumes from before the design library already have .agent-isolation.
      if [ ! -e "$wh/.design-share" ]; then
        chgrp -R worca-share "$wh/design"
        chmod -R g+rwX "$wh/design"
        find "$wh/design" -type d -exec chmod g+s {} +
        find "$wh/design" -mindepth 1 -maxdepth 1 -type d -exec chmod 0700 {} +
        touch "$wh/.design-share"
        chown worca:worca "$wh/.design-share"
      fi
      # Why: root must not follow a link planted under plugins/, and the group comes after the mode, so agents can
      # never write plugin code, not even for a moment.
      mkdir -p "$wh/plugins"
      if [ ! -L "$wh/plugins" ]; then chmod 0710 "$wh/plugins" && chown worca:worca-share "$wh/plugins"; fi
      for p in "$wh/plugins"/*/; do
        [ ! -L "$wh/plugins" ] && [ ! -L "${p%/}" ] && [ ! -L "${p}versions" ] && [ -d "${p}versions" ] || continue
        chmod 0710 "$p" && chgrp worca-share "$p"
        chmod -R g-w,g+rX "${p}versions" && chgrp -R worca-share "${p}versions"
        if [ -d "${p}data" ] && [ ! -L "${p}data" ]; then chmod -R go-rwx "${p}data"; fi
      done
      agent_gitconfig worca-agent "$ah"
      export WORCA_AGENT_USER=worca-agent WORCA_AGENT_HOME="$ah"
      if id worca-plugin >/dev/null 2>&1; then
        ph="$data/plugin-home"
        mkdir -p "$ph"
        chown worca-plugin:worca-share "$ph"
        chmod 0700 "$ph"
        export WORCA_PLUGIN_USER=worca-plugin WORCA_PLUGIN_HOME="$ph"
      fi
      if [ "${WORCA_AGENT_POOL:-1}" != 0 ]; then
        homes="$data/agent-homes"
        mkdir -p "$homes" "$wh/ask" "$wh/tmp/ask"
        chown worca:worca-share "$homes"
        chmod 0711 "$homes"
        pool=""; rungids=""
        for u in $(getent passwd | cut -d: -f1 | grep -E '^worca-agent-[0-9]{2}$' | sort); do
          mkdir -p "$homes/$u"
          chown "$u:worca-share" "$homes/$u"
          chmod 0700 "$homes/$u"
          agent_gitconfig "$u" "$homes/$u"
          pool="$pool${pool:+,}$u"
          g="$(getent group "$u" | cut -d: -f3 || true)"
          if [ -n "$g" ]; then rungids="$rungids${rungids:+,}$u:$g"; fi
        done
        chown worca:worca-share "$wh/ask" "$wh/tmp" "$wh/tmp/ask"
        # Why: sticky: an agent must not replace another person's chat folder or a relay config, which holds a token.
        chmod 3770 "$wh/ask" "$wh/tmp/ask"
        chmod 0751 "$wh/tmp"
        if [ ! -e "$wh/.agent-pool" ]; then
          chgrp -R worca-share "$wh/ask" "$wh/tmp/ask"
          chmod -R g+rwX "$wh/ask" "$wh/tmp/ask"
          find "$wh/ask" "$wh/tmp/ask" -type d -exec chmod g+s {} +
          touch "$wh/.agent-pool"
          chown worca:worca "$wh/.agent-pool"
        fi
        if [ -n "$pool" ]; then export WORCA_AGENT_POOL="$pool" WORCA_AGENT_HOMES="$homes" WORCA_AGENT_RUN_GIDS="$rungids"; else unset WORCA_AGENT_POOL; fi
        if [ ! -g "$wh/tmp/ask" ] || [ ! -g "$wh/runs" ]; then
          log "the shared folders did not keep their setgid bit (the container lacks CAP_FSETID?):"
          log "  agent users may not be able to read files worca writes for them. Add cap FSETID."
        fi
      else
        unset WORCA_AGENT_POOL
      fi
      WORCA_AGENT_GID="$(getent group worca-share | cut -d: -f3)"
      export WORCA_AGENT_GID
      umask 0007
    fi
    exec setpriv --reuid=worca --regid=worca --init-groups -- "$0" "$@"
  fi
  if [ ! -w "$data" ]; then
    log "$data is not writable by uid $(id -u). Start the container as root (on Railway: RAILWAY_RUN_UID=0);"
    log "  the entrypoint prepares the volume and drops to the worca user itself."
    exit 78
  fi
  export HOME="$data/home" WORCA_HOME="$data/worca" WORCA_PROJECTS_ROOT="$data/projects"
  cd "$WORCA_PROJECTS_ROOT"
  if [ -n "${WORCA_AGENT_USER:-}" ]; then
    git config --global core.sharedRepository group
    if sudo -n -u "$WORCA_AGENT_USER" -- true 2>/dev/null; then
      log "agents run as $WORCA_AGENT_USER; they cannot read worca's settings, database or environment"
      if [ -n "${WORCA_PLUGIN_USER:-}" ]; then
        if sudo -n -u "$WORCA_PLUGIN_USER" -- true 2>/dev/null; then
          log "plugin connectors and chat workers run as $WORCA_PLUGIN_USER; they cannot read plugin secrets on disk"
        else
          log "cannot start commands as $WORCA_PLUGIN_USER (sudo refused); plugin connectors run as worca"
          unset WORCA_PLUGIN_USER WORCA_PLUGIN_HOME
        fi
      fi
      if [ -n "${WORCA_AGENT_POOL:-}" ]; then
        first="${WORCA_AGENT_POOL%%,*}"
        if sudo -n -u "$first" -- true 2>/dev/null; then
          log "each signed-in person's agents run as their own user ($(printf '%s\n' "$WORCA_AGENT_POOL" | tr ',' '\n' | wc -l | tr -d ' ') in the pool)"
        else
          log "cannot start commands as $first (sudo refused); every person's agents share $WORCA_AGENT_USER"
          unset WORCA_AGENT_POOL WORCA_AGENT_HOMES
        fi
      fi
    elif [ -n "${WORCA_ALLOWED_HOSTS:-}" ]; then
      log "cannot start commands as $WORCA_AGENT_USER (sudo refused). A hosted worca does not run agents"
      log "  as the server; fix the runtime, or set WORCA_AGENT_ISOLATION=0 to accept it explicitly."
      exit 78
    else
      log "cannot start commands as $WORCA_AGENT_USER (sudo refused); agents run as worca instead"
      unset WORCA_AGENT_USER WORCA_AGENT_HOME WORCA_AGENT_GID WORCA_AGENT_POOL WORCA_AGENT_HOMES WORCA_PLUGIN_USER WORCA_PLUGIN_HOME
    fi
  fi
fi

for d in "${WORCA_HOME:-/worca}" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; do
  if [ -d "$d" ] && [ ! -w "$d" ]; then
    log "$d is not writable by uid $(id -u). On rootful Docker Engine run once:"
    log "  docker compose run --rm --user root worca chown -R $(id -u):$(id -g) $d"
    exit 78
  fi
done
mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

# Why: an agent could make a fixed folder in /tmp first and so choose which certificates git and curl trust.
if [ -n "${WORCA_CA_CERT_FILE:-}" ]; then
  if [ -r "$WORCA_CA_CERT_FILE" ] && grep -q 'BEGIN CERTIFICATE' "$WORCA_CA_CERT_FILE"; then
    cadir="$(mktemp -d /tmp/worca-ca.XXXXXX)"
    cat /etc/ssl/certs/ca-certificates.crt "$WORCA_CA_CERT_FILE" > "$cadir/bundle.pem"
    chmod 0755 "$cadir"
    chmod 0644 "$cadir/bundle.pem"
    export SSL_CERT_FILE="$cadir/bundle.pem" GIT_SSL_CAINFO="$cadir/bundle.pem" \
      CURL_CA_BUNDLE="$cadir/bundle.pem" REQUESTS_CA_BUNDLE="$cadir/bundle.pem"
    log "corporate CA: trusted from $WORCA_CA_CERT_FILE"
  else
    log "corporate CA: $WORCA_CA_CERT_FILE is not a readable PEM certificate; TLS through a re-signing proxy will fail"
  fi
fi

# Why: a global credential helper would hand the GitHub token to every agent.
if git config --global --get-all credential.https://github.com.helper 2>/dev/null | grep -q 'gh auth git-credential'; then
  git config --global --unset-all credential.https://github.com.helper >/dev/null 2>&1 || true
  git config --global --unset-all credential.https://gist.github.com.helper >/dev/null 2>&1 || true
  log "removed the global gh credential helper (worca now passes the token per call)"
fi
if [ -n "${WORCA_GH_APP_ID:-}" ] && [ -n "${WORCA_GH_APP_KEY_FILE:-}${WORCA_GH_APP_KEY_B64:-}" ]; then
  log "GitHub: App ${WORCA_GH_APP_ID}, a short-lived token minted per call"
elif [ -n "${WORCA_GH_READ_TOKEN:-}${WORCA_GH_WRITE_TOKEN:-}" ]; then
  log "GitHub: split read/write tokens, per call"
elif [ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]; then
  log "GitHub: one token for clone, push and PRs, per call"
fi
if [ -n "${WORCA_ADO_READ_TOKEN:-}${WORCA_ADO_WRITE_TOKEN:-}" ]; then
  log "Azure DevOps: split read/write tokens, per call"
elif [ -n "${WORCA_ADO_TOKEN:-}${AZURE_DEVOPS_EXT_PAT:-}" ]; then
  log "Azure DevOps: one token for clone, push and PRs, per call"
fi
if [ -n "${WORCA_BB_READ_TOKEN:-}${WORCA_BB_WRITE_TOKEN:-}" ]; then
  log "Bitbucket: split read/write tokens, per call"
elif [ -n "${WORCA_BB_TOKEN:-}" ]; then
  log "Bitbucket: one token for clone, push and PRs, per call"
fi
if [ -n "${WORCA_BB_SERVER_READ_TOKEN:-}${WORCA_BB_SERVER_WRITE_TOKEN:-}" ]; then
  log "Bitbucket Server: split read/write tokens, per call (host allowlist WORCA_BB_SERVER_HOSTS)"
elif [ -n "${WORCA_BB_SERVER_TOKEN:-}" ]; then
  log "Bitbucket Server: one token for clone, push and PRs, per call (host allowlist WORCA_BB_SERVER_HOSTS)"
fi
if [ -n "${WORCA_GITEA_HOSTS:-}" ]; then
  log "Gitea and Forgejo: hosts ${WORCA_GITEA_HOSTS}, one token per host (WORCA_GITEA_TOKEN_<HOST>), per call"
fi
if [ -n "${WORCA_CODEBERG_READ_TOKEN:-}${WORCA_CODEBERG_WRITE_TOKEN:-}" ]; then
  log "Codeberg: split read/write tokens, per call"
elif [ -n "${WORCA_CODEBERG_TOKEN:-}" ]; then
  log "Codeberg: one token for clone, push and PRs, per call"
fi
if [ -z "${GIT_AUTHOR_NAME:-}" ] && ! git config --global user.name >/dev/null 2>&1; then
  log "no git identity: set GIT_AUTHOR_NAME/GIT_AUTHOR_EMAIL in .env or agents cannot commit"
fi

auth="none"
if [ -n "${WORCA_BROKER_URL:-}" ]; then auth="credential broker (${WORCA_BROKER_URL}); worca holds no model key"
elif [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then auth="CLAUDE_CODE_OAUTH_TOKEN"
elif [ -n "${ANTHROPIC_API_KEY:-}" ]; then auth="ANTHROPIC_API_KEY"
elif [ -n "${ANTHROPIC_AUTH_TOKEN:-}" ]; then auth="ANTHROPIC_AUTH_TOKEN"
elif [ "${CLAUDE_CODE_USE_BEDROCK:-}" = "1" ]; then auth="Bedrock"
elif [ "${CLAUDE_CODE_USE_VERTEX:-}" = "1" ]; then auth="Vertex"
elif [ "${CLAUDE_CODE_USE_FOUNDRY:-}" = "1" ]; then auth="Foundry"
elif [ -f "/run/secrets/anthropic_api_key" ]; then auth="compose secret via apiKeyHelper"
elif [ -f "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json" ]; then auth="stored login"
fi
if [ "$auth" = "none" ]; then
  log "Claude Code is not logged in (mock runs still work). To log in once:"
  log "  docker compose run --rm worca claude"
else
  log "Claude Code auth: $auth"
fi
if [ -n "${WORCA_AGENT_USER:-}" ] && [ "$auth" = "stored login" ]; then
  log "agents run as $WORCA_AGENT_USER and cannot use worca's stored login;"
  log "  set CLAUDE_CODE_OAUTH_TOKEN (from 'claude setup-token') or ANTHROPIC_API_KEY instead"
fi

# Why: in an environment variable every agent process could read the key; apiKeyHelper reads the file.
if [ -f "/run/secrets/anthropic_api_key" ] && [ -z "${ANTHROPIC_API_KEY:-}" ]; then
  cfg="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
  if [ ! -f "$cfg" ]; then
    printf '{ "apiKeyHelper": "cat /run/secrets/anthropic_api_key" }\n' > "$cfg"
  elif ! grep -q apiKeyHelper "$cfg"; then
    log "$cfg exists without apiKeyHelper; add: \"apiKeyHelper\": \"cat /run/secrets/anthropic_api_key\""
  fi
fi

exec "$@"
