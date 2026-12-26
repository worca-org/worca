__worca_nonce=${WORCA_TERMINAL_NONCE-}
__worca_norc=${WORCA_TERMINAL_NORC-}
# Why: a program that knows the nonce could print marks that worca would believe.
unset WORCA_TERMINAL_NONCE WORCA_TERMINAL_NORC
if [ -r /etc/bash.bashrc ]; then . /etc/bash.bashrc; fi
if [ -z "$__worca_norc" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi

__worca_ready=0
__worca_hist=

__worca_trim() { local s="$1"; s="${s#"${s%%[![:space:]]*}"}"; builtin printf '%s' "$s"; }
__worca_b64() { builtin printf '%s' "$1" | base64 | tr -d '\n'; }
# Why: $PWD may be /c/Users/… in Git Bash, but worca compares folders as Windows paths.
if [ -n "${MSYSTEM-}" ] && builtin pwd -W >/dev/null 2>&1; then
  __worca_cwd() { builtin pwd -W; }
else
  __worca_cwd() { builtin printf '%s' "$PWD"; }
fi

# Why: DEBUG also fires for PROMPT_COMMAND's own commands; only the first after a prompt was typed.
__worca_preexec() {
  [ "$__worca_ready" = 1 ] || return 0
  __worca_ready=0
  case "$BASH_COMMAND" in __worca_precmd*) return 0 ;; esac
  local line num cmd
  line=$(__worca_trim "$(HISTTIMEFORMAT= builtin history 1)")
  num=${line%%[!0-9]*}
  if [ -n "$num" ] && [ "$num" != "$__worca_hist" ]; then
    __worca_hist=$num
    cmd=$(__worca_trim "${line#"$num"}")
  else
    cmd=$BASH_COMMAND
  fi
  builtin printf '\033]133;C;%s;%s\007' "$__worca_nonce" "$(__worca_b64 "$cmd")"
}

__worca_precmd() {
  local ec=$?
  builtin printf '\033]133;D;%s;%s\007\033]133;W;%s;%s\007\033]133;A;%s\007' \
    "$__worca_nonce" "$ec" "$__worca_nonce" "$(__worca_b64 "$(__worca_cwd)")" "$__worca_nonce"
}

trap '__worca_preexec' DEBUG
# Why: __worca_precmd reads $?, so it runs first; what runs after __worca_ready=1 counts as typed.
# Why: bash 5.1+ runs every element of an array, and a plain assignment replaces only the first.
if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) \
   && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
  PROMPT_COMMAND=(__worca_precmd "${PROMPT_COMMAND[@]}" '__worca_ready=1')
else
  PROMPT_COMMAND="__worca_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __worca_ready=1"
fi
