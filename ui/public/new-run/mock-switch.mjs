// ui/public/new-run/mock-switch.mjs — the New run form's Mock switch, and the lock a server started in mock mode puts on it.
import { $ } from '../page-util.mjs';

// The server's mock mode (WS hello `serverMock`, server.mjs#serverMockMode): a server started
// with WORCA_MOCK=1 / ORCH_MOCK=1 mocks EVERY run whatever body.mock says, so the switch is
// locked on and the sidebar shows the MOCK pill. `choice` keeps the per-run pick the lock
// covered, restored when a restarted server comes back without it.
const SERVER_MOCK_TITLE = 'Server started with WORCA_MOCK=1, so all runs are mock.';

export function createMockSwitch({ host: el, form }) {
  // Mock switch. The visible .switch mirrors the hidden #mock checkbox, which is
  // what the submit handler reads (el.mock.checked).
  const mockSwitch = $('#mock-switch');
  function paintMock(on) {
    el.mock.checked = on;
    mockSwitch.classList.toggle('on', on);
    mockSwitch.setAttribute('aria-checked', String(on));
    form.paintSessionNotes();   // a mock run's sessions run as sub-agents (C13)
  }
  function toggleMock() {
    if (serverMock.on) return;                 // locked on: the server mocks every run anyway
    paintMock(!el.mock.checked);
  }

  const serverMock = { on: false, choice: false };
  function applyServerMock(on) {
    on = on === true;
    const pill = document.getElementById('side-mock-pill');
    if (pill) pill.hidden = !on;
    if (!mockSwitch || on === serverMock.on) return;
    if (on) serverMock.choice = el.mock.checked;
    serverMock.on = on;
    paintMock(on || serverMock.choice);
    mockSwitch.classList.toggle('disabled', on);
    const mockWhy = mockSwitch.parentElement.querySelector('.switch-why');
    if (on) {
      mockSwitch.setAttribute('aria-disabled', 'true');
      mockSwitch.title = SERVER_MOCK_TITLE;
      if (!mockWhy) mockSwitch.parentElement.appendChild(Object.assign(document.createElement('span'), { className: 'switch-why', textContent: 'Set by the server (mock mode)' }));
    } else {
      mockSwitch.removeAttribute('aria-disabled');
      mockSwitch.removeAttribute('title');
      if (mockWhy) mockWhy.remove();
    }
  }

  function wireMockSwitch() {
    if (mockSwitch) {
      mockSwitch.addEventListener('click', toggleMock);
      mockSwitch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          toggleMock();
        }
      });
    }
  }

  return { serverMock, applyServerMock, wireMockSwitch };
}
