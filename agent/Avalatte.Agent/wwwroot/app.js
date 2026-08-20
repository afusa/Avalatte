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
  el('share-discord').hidden = screen !== 'dash';
  el('dash-tabs').hidden = screen !== 'dash';
  if (screen !== 'dash') setTab('settings');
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
    el('room-input').value = status.room;
    el('room-password-input').value = status.roomPassword;
  }

  el('hotkey-badge').textContent = status.captureHotkey || '—';

  if (screen === 'dash') renderDash(status);
}

function renderDash(status) {
  const banner = el('status-banner');
  banner.classList.toggle('paused', !status.running);
  el('status-title').textContent = status.running ? t('agent_running') : t('agent_paused');
  el('status-sub').textContent = status.running
    ? t('status_sub_running')
    : t('status_sub_paused');
  el('pause-toggle').textContent = status.running ? t('pause') : t('resume');

  el('status-zone-name').textContent = status.currentZone || '—';
  el('status-zone-sub').textContent = status.currentZone
    ? t('current_zone', { ago: agoText(status.currentZoneSeenAt) })
    : t('no_zone_yet');

  const stats = [
    [t('stat_frames'), String(status.framesScanned)],
    [t('stat_last_reading'), status.lastReading ? agoText(status.lastReadingAt) : t('stat_none_yet')],
    [t('stat_server'), status.serverReachable ? t('reachable') : t('unreachable')],
  ];
  const playerTile = `<div class="stat-tile stat-tile-player">
    <button id="edit-name-btn" class="stat-edit-btn" type="button" title="${escapeHtml(t('edit_name_title'))}" aria-label="${escapeHtml(t('edit_name_title'))}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
    </button>
    <div class="stat-label">${escapeHtml(t('stat_player'))}</div>
    <div class="stat-value">${escapeHtml(status.playerName || '—')}</div>
  </div>`;
  el('stat-grid').innerHTML = playerTile + stats
    .map(([k, v]) => `<div class="stat-tile"><div class="stat-label">${escapeHtml(k)}</div><div class="stat-value">${escapeHtml(v)}</div></div>`)
    .join('');

  const dot = el('server-dot');
  dot.classList.toggle('off', !status.serverReachable);
  el('server-line-text').textContent = t('server_line', {
    url: status.serverUrl,
    reachable: status.serverReachable ? t('reachable') : t('unreachable'),
    room: status.room,
  });

  // Carrying the password in the link means the browser lands straight on
  // the room instead of prompting — the web page scrubs it from the address
  // bar as soon as the join succeeds (see setRoom() in server/static/app.js).
  const shareLink = status.roomPassword
    ? `${status.serverUrl}/map?room=${encodeURIComponent(status.room)}&password=${encodeURIComponent(status.roomPassword)}`
    : `${status.serverUrl}/map?room=${encodeURIComponent(status.room)}`;
  el('open-shared-map').href = shareLink;
  el('share-discord').dataset.link = shareLink;
  el('share-discord').dataset.room = status.room;
  setMapLink(shareLink);

  const [x, y, w, h] = status.mapTitleRect;
  el('crop-summary').textContent = t('crop_summary', { x: x.toFixed(2), y: y.toFixed(2), w: w.toFixed(2), h: h.toFixed(2) });

  const uploadStateLabel = { sent: 'upload_sent', skipped: 'upload_skipped', failed: 'upload_failed' };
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
          <span class="upload-state" style="color:${color}">${escapeHtml(t(uploadStateLabel[c.state] || c.state))}</span>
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
  if (!iso) return t('just_now');
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 2) return t('just_now');
  if (secs < 60) return t('secs_ago', { n: secs });
  const mins = Math.round(secs / 60);
  if (mins < 60) return t('mins_ago', { n: mins });
  return t('hours_ago', { n: Math.round(mins / 60) });
}

setInterval(refreshStatus, 1000);
refreshStatus();

// --- language switcher ---

el('lang-switch').addEventListener('click', (e) => {
  const btn = e.target.closest('.lang-btn');
  if (btn) setLang(btn.dataset.lang);
});

document.addEventListener('i18nchange', () => {
  if (lastStatus && screen === 'dash') renderDash(lastStatus);
});

// --- welcome (name) ---

el('welcome-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('welcome-continue').click();
});

el('welcome-continue').addEventListener('click', async () => {
  const name = el('welcome-name').value.trim();
  const errEl = el('welcome-error');
  if (!name) {
    errEl.textContent = t('welcome_err_empty');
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
      errEl.textContent = err.error || t('failed_status', { status: resp.status });
      return;
    }
  } catch {
    errEl.textContent = t('agent_unreachable');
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
  el('calibrate-status').textContent = t('capturing');
  el('test-read').hidden = true;
  roi = null;
  el('roi-box').style.display = 'none';
  el('calibrate-save').disabled = true;
  el('calibrate-cancel').textContent = t('cancel'); // reset from a prior "Done" until this capture is saved

  const resp = await api('/api/calibrate/frame');
  const blob = await resp.blob();
  const img = el('calibrate-img');
  img.onload = () => { el('crop-dims').textContent = `${img.naturalWidth} × ${img.naturalHeight}`; };
  img.src = URL.createObjectURL(blob);
  el('calibrate-status').textContent = t('crop_drag_hint');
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
    el('test-read-text').innerHTML = t('test_read', { zone: `<span style="font-family:'JetBrains Mono',monospace;color:var(--text)">${escapeHtml(result.matchedZone)}</span>` });
  } else if (result.lines && result.lines.length) {
    testRead.classList.add('bad');
    el('test-read-text').textContent = t('test_read_no_match', { lines: JSON.stringify(result.lines) });
  } else {
    testRead.classList.add('bad');
    el('test-read-text').textContent = t('test_read_no_text');
  }

  // The crop is already saved server-side at this point — relabel so the
  // only way off this screen doesn't still say "Cancel".
  el('calibrate-cancel').textContent = t('done');

  onboarding = false;
  refreshStatus();
});

// --- room ---

let profileInputsTouched = false;
el('room-input').addEventListener('input', () => { profileInputsTouched = true; });
el('room-password-input').addEventListener('input', () => { profileInputsTouched = true; });
for (const id of ['room-input', 'room-password-input']) {
  el(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el('profile-save').click();
  });
}

el('profile-save').addEventListener('click', async () => {
  const room = el('room-input').value.trim();
  const roomPassword = el('room-password-input').value;
  const resultEl = el('profile-result');
  resultEl.textContent = '';
  resultEl.classList.remove('error-text');
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, roomPassword }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      resultEl.textContent = err.error || t('failed_status', { status: resp.status });
      resultEl.classList.add('error-text');
      return;
    }
    profileInputsTouched = false;
    resultEl.textContent = t('profile_saved', { room });
    refreshStatus();
  } catch {
    resultEl.textContent = t('agent_unreachable');
    resultEl.classList.add('error-text');
  }
});

// --- display name (edit popup on the Player stat tile) ---
//
// The tile's HTML is rebuilt on every status poll, so the edit button can't
// hold its own listener — stat-grid itself persists across renders, so the
// click is delegated through it instead. Only playerName is sent to the
// partial-update endpoint, leaving room/roomPassword untouched.

const editNameDialog = el('edit-name-dialog');

el('stat-grid').addEventListener('click', (e) => {
  if (!e.target.closest('#edit-name-btn')) return;
  el('edit-name-error').textContent = '';
  el('edit-name-input').value = lastStatus?.playerName || '';
  editNameDialog.showModal();
  el('edit-name-input').select();
});

editNameDialog.addEventListener('click', (e) => {
  if (e.target === editNameDialog) editNameDialog.close();
});

el('edit-name-cancel').addEventListener('click', () => editNameDialog.close());

el('edit-name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('edit-name-save').click();
});

el('edit-name-save').addEventListener('click', async () => {
  const playerName = el('edit-name-input').value.trim();
  const errorEl = el('edit-name-error');
  errorEl.textContent = '';
  if (!playerName) {
    errorEl.textContent = t('edit_name_err_empty');
    return;
  }
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      errorEl.textContent = err.error || t('failed_status', { status: resp.status });
      return;
    }
    editNameDialog.close();
    refreshStatus();
  } catch {
    errorEl.textContent = t('agent_unreachable');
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

// --- share to discord ---
//
// The link already carries the room password as a query param (see
// shareLink in renderDash), so whoever clicks it in Discord lands straight
// on the room with no password prompt. There's no Discord bot/webhook here
// — this just copies a ready-to-paste invite message to the clipboard.

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
}

// --- dash tabs (settings / map) ---
//
// The map tab's iframe points at the same room+password link as "Open
// shared map" — there's no separate rendering here, just the server's
// existing web app loaded inline, given the full window instead of a
// cramped card so the graph has room to breathe. src is only set while
// the tab is active, and cleared when you switch away or the room/password
// changes underneath it, so an unviewed or stale embed isn't sitting there
// holding a websocket open for no reason.

let activeTab = 'settings';
let mapLink = '';

function setMapLink(link) {
  const changed = link !== mapLink;
  mapLink = link;
  if (activeTab === 'map' && changed) el('map-frame').src = mapLink;
}

function setTab(tab) {
  activeTab = tab;
  el('tab-settings').hidden = tab !== 'settings';
  el('tab-map').hidden = tab !== 'map';
  el('page').classList.toggle('map-mode', tab === 'map');
  el('tab-btn-settings').classList.toggle('active', tab === 'settings');
  el('tab-btn-map').classList.toggle('active', tab === 'map');
  el('map-frame').src = tab === 'map' && mapLink ? mapLink : 'about:blank';
}

el('dash-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab-btn');
  if (btn) setTab(btn.dataset.tab);
});

el('share-discord').addEventListener('click', async () => {
  const btn = el('share-discord');
  const label = el('share-discord-label');
  const { link, room } = btn.dataset;
  if (!link) return;
  const ok = await copyText(t('discord_invite', { room, link }));
  const prevText = label.textContent;
  label.textContent = ok ? t('share_discord_copied') : t('share_discord_failed');
  btn.classList.toggle('copied', ok);
  setTimeout(() => {
    label.textContent = prevText;
    btn.classList.remove('copied');
  }, 1800);
});
