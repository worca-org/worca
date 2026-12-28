let last = null;

export function noteLastStatus(status) {
  if (status && typeof status === 'object' && typeof status.state === 'string') {
    last = { state: status.state, label: typeof status.label === 'string' ? status.label : null,
      vault: typeof status.vault === 'string' ? status.vault : 'unknown', checkedAt: typeof status.checkedAt === 'string' ? status.checkedAt : null };
  }
}

export function lastStatus() { return last; }

export function _resetLastStatus() { last = null; }
