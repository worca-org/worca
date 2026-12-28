typeset -g __worca_nonce=${WORCA_TERMINAL_NONCE-}
# Why: a program that knows the nonce could print marks that worca would believe.
unset WORCA_TERMINAL_NONCE
__worca_zdot=$ZDOTDIR
ZDOTDIR=${WORCA_USER_ZDOTDIR:-$HOME}
[[ -z ${WORCA_TERMINAL_NORC-} && -f $ZDOTDIR/.zshenv ]] && source $ZDOTDIR/.zshenv
export WORCA_USER_ZDOTDIR=$ZDOTDIR
# Why: zsh reads .zshrc from ZDOTDIR next, and worca's is in this folder.
ZDOTDIR=$__worca_zdot
unset __worca_zdot
