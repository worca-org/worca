import { normalizeEnvSpec } from './env-spec.mjs';

export const MISE_VERSION = '2026.10.7';
export const MISE_SHA256 = Object.freeze({
  x64: '6eb1b890e90818417ca34c90dbbd47881917d5cd199f31b63b062ea9c6b18d85',
  arm64: 'c7108d85a32ba17e4747d31d4a42f39f0c134f16211e204e8ef0a49d4f518fe1',
});
export const MISE_ROOT = '/opt/mise';

// Why: A copy on purpose: a looser rule for the stored spec must not reach a RUN line that runs as root.
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,127}$/;
const TOOL_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const APT_NAME = /^[a-z0-9][a-z0-9+.-]{1,63}$/;
const SPEC_HASH = /^sha256:[0-9a-f]{64}$/;
const PATH_TAIL = /^(?:\$PATH|\/[A-Za-z0-9._/-]*(?::\/[A-Za-z0-9._/-]*)*)$/;

export class SpecDockerfileError extends Error {
  constructor(message) { super(message); this.name = 'SpecDockerfileError'; this.code = 'EXEC_ENV_SPEC_RENDER'; }
}

export function shellWord(s) { return `'${String(s).replaceAll("'", "'\\''")}'`; }

function must(re, value, what) {
  if (typeof value !== 'string' || !re.test(value)) throw new SpecDockerfileError(`${what} ${JSON.stringify(value)} cannot go into a Dockerfile`);
  return value;
}

export function renderSpecLayers(spec, { pathTail = '$PATH' } = {}) {
  if (!spec || typeof spec !== 'object') throw new SpecDockerfileError('the environment spec must be an object');
  let canonical;
  try { canonical = normalizeEnvSpec({ version: spec.version, tools: spec.tools, apt: spec.apt }); } catch (err) { throw new SpecDockerfileError(err.message); }
  must(SPEC_HASH, spec.hash, 'spec hash');
  if (canonical.hash !== spec.hash) throw new SpecDockerfileError('the spec is not in its stored form (its hash does not match its content)');
  must(PATH_TAIL, pathTail, 'PATH tail');
  const tools = canonical.tools.map((t) => {
    must(TOOL_NAME, t.name, 'tool name');
    must(TOOL_VERSION, t.version, `tool ${t.name}: version`);
    return shellWord(`${t.name}@${t.version}`);
  });
  const apt = canonical.apt.map((p) => shellWord(must(APT_NAME, p, 'apt package')));

  const lines = [`# worca: project environment ${canonical.hash}`];
  if (apt.length) {
    lines.push('RUN apt-get update \\\n'
      + ` && apt-get install -y --no-install-recommends ${apt.join(' ')} \\\n`
      + ' && rm -rf /var/lib/apt/lists/*');
  }
  if (tools.length) {
    lines.push(
      `RUN case "$(uname -m)" in x86_64) a=x64; s=${MISE_SHA256.x64};; aarch64|arm64) a=arm64; s=${MISE_SHA256.arm64};; *) echo "no mise for $(uname -m)" >&2; exit 1;; esac \\\n`
        + ` && curl -fsSL -o /usr/local/bin/mise "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-$a" \\\n`
        + ' && echo "$s  /usr/local/bin/mise" | sha256sum -c - \\\n'
        + ' && chmod 0755 /usr/local/bin/mise',
      `ENV MISE_DATA_DIR=${MISE_ROOT} MISE_CONFIG_DIR=${MISE_ROOT}/config PATH=${MISE_ROOT}/shims:${pathTail}`,
      `RUN mise use --global ${tools.join(' ')} \\\n`
        + ' && mise reshim \\\n'
        // Why: A login shell resets PATH from /etc/profile: without this file it does not find the tools.
        + ` && printf 'export MISE_DATA_DIR=${MISE_ROOT} MISE_CONFIG_DIR=${MISE_ROOT}/config PATH="${MISE_ROOT}/shims:$PATH"\\n' > /etc/profile.d/mise.sh \\\n`
        + ` && chmod -R a+rX ${MISE_ROOT}`,
    );
  }
  return lines;
}
