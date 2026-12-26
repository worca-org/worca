import { $ } from '../page-util.mjs';

const SERVER_MOCK_TITLE = 'Server started with WORCA_MOCK=1, so all runs are mock.';

export function createMockSwitch({ host: el, form }) {
  const mockSwitch = $('#mock-switch');
  function paintMock(on) {
    el.mock.checked = on;
    mockSwitch.classList.toggle('on', on);
    mockSwitch.setAttribute('aria-checked', String(on));
    form.paintSessionNotes();
  }
  function toggleMock() {
    if (serverMock.on) return;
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
