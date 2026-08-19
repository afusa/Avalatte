const el = (id) => document.getElementById(id);

async function api(path, options) {
  const resp = await fetch(path, options);
  if (!resp.ok) throw new Error(`${path} -> ${resp.status}`);
  return resp;
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// --- screen state machine ---
//
// welcome -> setup -> countdown -> crop -> dash
// "Skip for now" in setup jumps straight to dash without calibrating.
// From dash, "Recalibrate…" re-enters at countdown and returns to dash.

let screen = null; // 'welcome' | 'setup' | 'countdown' | 'crop' | 'dash'
let onboarding = false; // true while walking welcome/setup/countdown/crop for the first time
let onboardingChecked = false;

const SCREENS = ['welcome', 'setup', 'countdown', 'crop', 'dash'];

function showScreen(next) {
  screen = next;
  for (const id of SCREENS) el(`screen-${id}`).hidden = id !== screen;
  el('open-shared-map').hidden = screen !== 'dash';
}

// --- status polling ---

let lastStatus = null;

async function refreshStatus() {
  let status;
  try {
    status = await (await api('/api/status')).json();
  } catch {
    return; // agent unreachable — leave the last known view up rather than blanking it
  }
  lastStatus = status;

  if (!onboardingChecked) {
    onboardingChecked = true;
    if (!status.playerName) {
      onboarding = true;
      showScreen('welcome');
    } else {
      showScreen('dash');
    }
  }

  if (!profileInputsTouched) {
    el('player-input').value = status.playerName;
    el('room-input').value = status.room;
    el('room-password-input').value = status.roomPassword;
  }

  el('hotkey-badge').textContent = status.captureHotkey || '—';

  if (screen === 'dash') renderDash(status);
}

function renderDash(status) {
  const banner = el('status-banner');
  banner.classList.toggle('paused', !status.running);
  el('status-title').textContent = status.running ? 'Agent running' : 'Agent paused';
  el('status-sub').textContent = status.running
    ? 'Capture via hotkey or the button below · nothing scans on its own'
    : 'Hotkey capture is off — press Resume to arm it again';
  el('pause-toggle').textContent = status.running ? 'Pause' : 'Resume';

  el('status-zone-name').textContent = status.currentZone || '—';
  el('status-zone-sub').textContent = status.currentZone
    ? `current zone · ${agoText(status.currentZoneSeenAt)}`
    : 'no zone read yet';

  const stats = [
    ['Player', status.playerName || '—'],
    ['Frames scanned', String(status.framesScanned)],
    ['Last reading', status.lastReading ? agoText(status.lastReadingAt) : '(none yet)'],
    ['Server', status.serverReachable ? 'reachable' : 'unreachable'],
  ];
  el('stat-grid').innerHTML = stats
    .map(([k, v]) => `<div class="stat-tile"><div class="stat-label">${escapeHtml(k)}</div><div class="stat-value">${escapeHtml(v)}</div></div>`)
    .join('');

  const dot = el('server-dot');
  dot.classList.toggle('off', !status.serverReachable);
  el('server-line-text').textContent =
    `Server ${status.serverUrl} ${status.serverReachable ? 'reachable' : 'unreachable'} · pushing to room "${status.room}"`;

  // Carrying the password in the link means the browser lands straight on
  // the room instead of prompting — the web page scrubs it from the address
  // bar as soon as the join succeeds (see setRoom() in server/static/app.js).
  el('open-shared-map').href = status.roomPassword
    ? `${status.serverUrl}/?room=${encodeURIComponent(status.room)}&password=${encodeURIComponent(status.roomPassword)}`
    : `${status.serverUrl}/?room=${encodeURIComponent(status.room)}`;

  const [x, y, w, h] = status.mapTitleRect;
  el('crop-summary').textContent = `crop x${x.toFixed(2)} y${y.toFixed(2)} · ${w.toFixed(2)}×${h.toFixed(2)}`;

  const uploadsPanel = el('uploads-panel');
  if (status.recentCaptures && status.recentCaptures.length) {
    uploadsPanel.hidden = false;
    el('uploads-list').innerHTML = status.recentCaptures
      .map((c) => {
        const color = c.state === 'sent' ? 'var(--green)' : c.state === 'failed' ? 'var(--red)' : 'var(--gold)';
        return `<div class="upload-row">
          <span class="upload-time">${escapeHtml(c.time)}</span>
          <span class="dot" style="background:${color}"></span>
          <span class="upload-label">${escapeHtml(c.label)}</span>
          <span class="upload-state" style="color:${color}">${escapeHtml(c.state)}</span>
        </div>`;
      })
      .join('');
  } else {
    uploadsPanel.hidden = true;
  }

  const errTitle = el('errors-panel');
  if (status.errors && status.errors.length) {
    errTitle.hidden = false;
    el('error-list').innerHTML = status.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('');
  } else {
    errTitle.hidden = true;
  }
}

function agoText(iso) {
  if (!iso) return 'just now';
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 2) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.round(mins / 60)}h ago`;
}

setInterval(refreshStatus, 1000);
refreshStatus();

// --- welcome (name) ---

el('welcome-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('welcome-continue').click();
});

el('welcome-continue').addEventListener('click', async () => {
  const name = el('welcome-name').value.trim();
  const errEl = el('welcome-error');
  if (!name) {
    errEl.textContent = 'Enter a name first.';
    return;
  }
  errEl.textContent = '';
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName: name }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      errEl.textContent = err.error || `Failed (${resp.status})`;
      return;
    }
  } catch {
    errEl.textContent = 'Could not reach the local agent.';
    return;
  }
  showScreen('setup');
  refreshStatus();
});

// --- setup (step 2 intro) ---

el('setup-start').addEventListener('click', () => {
  showScreen('countdown');
  beginCountdown();
});

el('setup-skip').addEventListener('click', () => {
  onboarding = false;
  showScreen('dash');
  refreshStatus();
});

// --- countdown ---

const COUNTDOWN_SECS = 3;
let countdownTimer = null;

function beginCountdown() {
  let remaining = COUNTDOWN_SECS;
  el('countdown-num').textContent = String(remaining);
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(countdownTimer);
      captureFrame();
    } else {
      el('countdown-num').textContent = String(remaining);
    }
  }, 1000);
}

el('countdown-cancel').addEventListener('click', () => {
  clearInterval(countdownTimer);
  showScreen(onboarding ? 'setup' : 'dash');
});

// --- crop ---

let roi = null; // {left, top, width, height} in displayed-image CSS pixels

async function captureFrame() {
  showScreen('crop');
  el('calibrate-status').textContent = 'Capturing…';
  el('test-read').hidden = true;
  roi = null;
  el('roi-box').style.display = 'none';
  el('calibrate-save').disabled = true;
  el('calibrate-cancel').textContent = 'Cancel'; // reset from a prior "Done" until this capture is saved

  const resp = await api('/api/calibrate/frame');
  const blob = await resp.blob();
  const img = el('calibrate-img');
  img.onload = () => { el('crop-dims').textContent = `${img.naturalWidth} × ${img.naturalHeight}`; };
  img.src = URL.createObjectURL(blob);
  el('calibrate-status').textContent = 'Drag a box around the current zone name, then Save.';
}

el('calibrate-start').addEventListener('click', () => {
  showScreen('countdown');
  beginCountdown();
});

el('calibrate-recapture').addEventListener('click', () => {
  showScreen('countdown');
  beginCountdown();
});

el('calibrate-cancel').addEventListener('click', () => {
  onboarding = false;
  showScreen('dash');
  refreshStatus();
});

const wrap = el('roi-wrap');
const box = el('roi-box');
let dragStart = null;

wrap.addEventListener('mousedown', (e) => {
  const rect = wrap.getBoundingClientRect();
  dragStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  box.style.left = `${dragStart.x}px`;
  box.style.top = `${dragStart.y}px`;
  box.style.width = '0px';
  box.style.height = '0px';
  box.style.display = 'block';
});

window.addEventListener('mousemove', (e) => {
  if (!dragStart) return;
  const rect = wrap.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  const left = Math.min(dragStart.x, x), top = Math.min(dragStart.y, y);
  const width = Math.abs(x - dragStart.x), height = Math.abs(y - dragStart.y);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  box.style.width = `${width}px`;
  box.style.height = `${height}px`;
  roi = { left, top, width, height };
});

window.addEventListener('mouseup', () => {
  if (dragStart && roi && roi.width > 3 && roi.height > 3) {
    el('calibrate-save').disabled = false;
  }
  dragStart = null;
});

el('calibrate-save').addEventListener('click', async () => {
  if (!roi) return;
  const img = el('calibrate-img');
  const displayRect = img.getBoundingClientRect();
  const scaleX = displayRect.width / img.naturalWidth || 1;
  const scaleY = displayRect.height / img.naturalHeight || 1;
  const fraction = {
    x: roi.left / (img.naturalWidth * scaleX),
    y: roi.top / (img.naturalHeight * scaleY),
    w: roi.width / (img.naturalWidth * scaleX),
    h: roi.height / (img.naturalHeight * scaleY),
  };

  const resp = await api('/api/calibrate/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fraction),
  });
  const result = await resp.json();
  const testRead = el('test-read');
  testRead.hidden = false;
  if (result.matchedZone) {
    testRead.classList.remove('bad');
    el('test-read-text').innerHTML = `Test read: <span style="font-family:'JetBrains Mono',monospace;color:var(--text)">${escapeHtml(result.matchedZone)}</span>`;
  } else if (result.lines && result.lines.length) {
    testRead.classList.add('bad');
    el('test-read-text').textContent = `Read ${JSON.stringify(result.lines)} but no zone matched — try a tighter box.`;
  } else {
    testRead.classList.add('bad');
    el('test-read-text').textContent = 'No text found in that box — try a tighter box.';
  }

  // The crop is already saved server-side at this point — relabel so the
  // only way off this screen doesn't still say "Cancel".
  el('calibrate-cancel').textContent = 'Done';

  onboarding = false;
  refreshStatus();
});

// --- player & room ---

let profileInputsTouched = false;
el('player-input').addEventListener('input', () => { profileInputsTouched = true; });
el('room-input').addEventListener('input', () => { profileInputsTouched = true; });
el('room-password-input').addEventListener('input', () => { profileInputsTouched = true; });
for (const id of ['player-input', 'room-input', 'room-password-input']) {
  el(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el('profile-save').click();
  });
}

el('profile-save').addEventListener('click', async () => {
  const playerName = el('player-input').value.trim();
  const room = el('room-input').value.trim();
  const roomPassword = el('room-password-input').value;
  const resultEl = el('profile-result');
  resultEl.textContent = '';
  resultEl.classList.remove('error-text');
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName, room, roomPassword }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      resultEl.textContent = err.error || `Failed (${resp.status})`;
      resultEl.classList.add('error-text');
      return;
    }
    profileInputsTouched = false;
    resultEl.textContent = `Saved — "${playerName}" in room "${room}".`;
    refreshStatus();
  } catch {
    resultEl.textContent = 'Could not reach the local agent.';
    resultEl.classList.add('error-text');
  }
});

// --- capture now ---

el('capture-now').addEventListener('click', async () => {
  const btn = el('capture-now');
  btn.disabled = true;
  try {
    await api('/api/capture-now', { method: 'POST' });
  } finally {
    btn.disabled = false;
    refreshStatus();
  }
});

// --- pause / resume ---

el('pause-toggle').addEventListener('click', async () => {
  const btn = el('pause-toggle');
  btn.disabled = true;
  try {
    await api('/api/pause', { method: 'POST' });
  } finally {
    btn.disabled = false;
    refreshStatus();
  }
});
