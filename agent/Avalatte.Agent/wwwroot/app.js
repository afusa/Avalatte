const el = (id) => document.getElementById(id);

async function api(path, options) {
  const resp = await fetch(path, options);
  if (!resp.ok) throw new Error(`${path} -> ${resp.status}`);
  return resp;
}

// --- onboarding ---
//
// First run (no player name yet) walks through: name -> calibration -> done.
// Reuses the exact same calibrate elements/logic as the normal dashboard
// section below — onboarding just hides the other dashboard panels and adds
// its own framing text above the same Calibrate panel, rather than
// duplicating that whole flow.

let onboardingStep = null; // null | 'name' | 'calibrate'
let onboardingChecked = false;

function applyOnboardingView() {
  el('onboarding-name').hidden = onboardingStep !== 'name';
  el('onboarding-calibrate-banner').hidden = onboardingStep !== 'calibrate';
  el('status-panel').hidden = onboardingStep !== null;
  el('profile-panel').hidden = onboardingStep !== null;
  el('capture-panel').hidden = onboardingStep !== null;
  el('calibrate-panel').hidden = onboardingStep === 'name';
}

el('onboarding-name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('onboarding-name-continue').click();
});

el('onboarding-name-continue').addEventListener('click', async () => {
  const name = el('onboarding-name-input').value.trim();
  const errEl = el('onboarding-name-error');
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
  onboardingStep = 'calibrate';
  applyOnboardingView();
  el('calibrate-stage').hidden = false;
  beginCountdown();
  refreshStatus();
});

el('onboarding-finish').addEventListener('click', () => {
  onboardingStep = null;
  applyOnboardingView();
  refreshStatus();
});

// --- status ---

function fmtAgo(ok) {
  return ok ? 'yes' : 'no';
}

async function refreshStatus() {
  try {
    const status = await (await api('/api/status')).json();

    if (!onboardingChecked) {
      onboardingChecked = true;
      if (!status.playerName) {
        onboardingStep = 'name';
        applyOnboardingView();
      }
    }

    if (!profileInputsTouched) {
      el('player-input').value = status.playerName;
      el('room-input').value = status.room;
    }

    const rows = [
      ['Player', status.playerName || '(not set)'],
      ['Server', status.serverUrl],
      ['Hotkey', status.captureHotkey],
      ['Current zone', status.currentZone || '?'],
      ['Last reading', status.lastReading || '(none yet)'],
      ['Frames scanned', String(status.framesScanned)],
      ['Running', fmtAgo(status.running)],
    ];
    el('status-rows').innerHTML = rows
      .map(([label, value]) => `<div class="status-row"><span class="label">${label}</span><span>${escapeHtml(String(value))}</span></div>`)
      .join('');

    const errTitle = el('errors-title');
    const errList = el('error-list');
    if (status.errors && status.errors.length) {
      errTitle.hidden = false;
      errList.innerHTML = status.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('');
    } else {
      errTitle.hidden = true;
      errList.innerHTML = '';
    }
  } catch {
    el('status-rows').innerHTML = '<div class="status-row">Could not reach the local agent.</div>';
  }
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

setInterval(refreshStatus, 1000);
refreshStatus();

// --- player & room ---

// Once the user starts typing either field, stop overwriting both from the
// 1s status poll — otherwise an in-progress edit gets clobbered mid-keystroke.
let profileInputsTouched = false;
el('player-input').addEventListener('input', () => { profileInputsTouched = true; });
el('room-input').addEventListener('input', () => { profileInputsTouched = true; });
for (const id of ['player-input', 'room-input']) {
  el(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el('profile-save').click();
  });
}

el('profile-save').addEventListener('click', async () => {
  const playerName = el('player-input').value.trim();
  const room = el('room-input').value.trim();
  const resultEl = el('profile-result');
  resultEl.textContent = '';
  resultEl.classList.remove('error');
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName, room }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      resultEl.textContent = err.error || `Failed (${resp.status})`;
      resultEl.classList.add('error');
      return;
    }
    profileInputsTouched = false;
    resultEl.textContent = `Saved — "${playerName}" in room "${room}".`;
    refreshStatus();
  } catch {
    resultEl.textContent = 'Could not reach the local agent.';
    resultEl.classList.add('error');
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

// --- calibrate ---

const COUNTDOWN_SECS = 5;
let roi = null; // {left, top, width, height} in displayed-image CSS pixels

el('calibrate-start').addEventListener('click', () => {
  el('calibrate-stage').hidden = false;
  beginCountdown();
});

el('calibrate-cancel').addEventListener('click', () => {
  el('calibrate-stage').hidden = true;
  el('calibrate-result').textContent = '';
  roi = null;
  el('roi-box').style.display = 'none';
  el('calibrate-save').disabled = true;
});

el('calibrate-recapture').addEventListener('click', () => beginCountdown());

function beginCountdown() {
  el('calibrate-result').textContent = '';
  roi = null;
  el('roi-box').style.display = 'none';
  el('calibrate-save').disabled = true;

  let remaining = COUNTDOWN_SECS;
  el('calibrate-status').textContent = `Switch to the game and open the map — capturing in ${remaining}…`;
  const timer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(timer);
      captureFrame();
    } else {
      el('calibrate-status').textContent = `Switch to the game and open the map — capturing in ${remaining}…`;
    }
  }, 1000);
}

async function captureFrame() {
  el('calibrate-status').textContent = 'Capturing…';
  const resp = await api('/api/calibrate/frame');
  const blob = await resp.blob();
  const img = el('calibrate-img');
  img.src = URL.createObjectURL(blob);
  el('calibrate-status').textContent = 'Drag a box around the CURRENT ZONE NAME, then Save.';
}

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
  const wrapRect = wrap.getBoundingClientRect();
  // roi is relative to `wrap`; the image may be letterboxed by max-width, but
  // starts at the wrap's own origin, so displayRect/wrapRect share an origin.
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
  if (result.matchedZone) {
    el('calibrate-result').textContent = `OCR read ${JSON.stringify(result.lines)} -> recognized zone "${result.matchedZone}". Looks good!`;
  } else if (result.lines && result.lines.length) {
    el('calibrate-result').textContent = `OCR read ${JSON.stringify(result.lines)} but no zone matched — the box may be off, or the map wasn't open.`;
  } else {
    el('calibrate-result').textContent = 'No text found in that box — try a tighter box.';
  }
});
