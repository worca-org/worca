// src/core/exec-env/shell.mjs
/** POSIX single-quote a word for `bash -c` inside the sandbox. */
export function shq(s) { return `'${String(s).replaceAll("'", `'\\''`)}'`; }
export function shellJoin(words) { return words.map(shq).join(' '); }

// Why: As root, `chown` without `-h` would hand over what a link leads to: an agent can swap one in after the mkdir.
export function mkdirsScript(dirs) {
  return `set -e; u=$(id -u); for d in ${dirs.map(shq).join(' ')}; do p=''; IFS=/ read -ra parts <<< "$d"; `
    + 'for c in "${parts[@]}"; do [ -n "$c" ] || continue; p="$p/$c"; '
    + 'if [ ! -d "$p" ]; then mkdir -p "$p"; if [ "$u" = 0 ]; then chown -h user:user "$p"; fi; fi; done; done';
}
