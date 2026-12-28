# Why: a zsh started inside this one must load only the person's own files.
ZDOTDIR=${WORCA_USER_ZDOTDIR:-$HOME}
unset WORCA_USER_ZDOTDIR
[[ -z ${WORCA_TERMINAL_NORC-} && -f $ZDOTDIR/.zshrc ]] && source $ZDOTDIR/.zshrc
unset WORCA_TERMINAL_NORC

__worca_b64() { builtin printf '%s' "$1" | base64 | tr -d '\n'; }
__worca_preexec() { builtin printf '\033]133;C;%s;%s\007' "$__worca_nonce" "$(__worca_b64 "$1")"; }
__worca_precmd() {
  local ec=$?
  builtin printf '\033]133;D;%s;%s\007\033]133;W;%s;%s\007\033]133;A;%s\007' \
    "$__worca_nonce" "$ec" "$__worca_nonce" "$(__worca_b64 "$PWD")" "$__worca_nonce"
}
typeset -ga preexec_functions precmd_functions
preexec_functions+=(__worca_preexec)
# Why: first, so $? is still the command's.
precmd_functions=(__worca_precmd $precmd_functions)
