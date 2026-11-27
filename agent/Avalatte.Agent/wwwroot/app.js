const el = (id) => document.getElementById(id);

async function api(path, options) {
  const resp = await fetch(path, options);
  if (!resp.ok) throw new Error(`${path} -> ${resp.status}`);
  return resp;
}

// --- mute toggle icons ---

const SOUND_ON_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 8a5 5 0 0 1 0 8"/><path d="M19 5a9 9 0 0 1 0 14"/></svg>';
const SOUND_MUTED_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9v6h4l5 5V4L7 9H3z"/><line x1="16" y1="9" x2="22" y2="15"/><line x1="22" y1="9" x2="16" y2="15"/></svg>';

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// --- screen state machine ---
//
// welcome -> setup -> countdown -> crop -> room -> dash
// "Skip for now" in setup jumps straight to room without calibrating.
// "Skip for now" in room jumps straight to dash without joining one.
// From dash, "Recalibrate…" re-enters at countdown and returns to dash
// (not room — that's a first-run-only step by then).

let screen = null; // 'welcome' | 'setup' | 'countdown' | 'crop' | 'room' | 'dash'
let onboarding = false; // true while walking welcome/setup/countdown/crop/room for the first time
let onboardingChecked = false;

const SCREENS = ['welcome', 'setup', 'countdown', 'crop', 'room', 'dash'];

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
  el('topbar-version').textContent = status.agentVersion ? `v${status.agentVersion}` : '';

  if (screen === 'dash') renderDash(status);
}

// Dismissal is per-version so a later release re-shows the banner instead of
// staying silently suppressed forever once someone's clicked past one.
let dismissedUpdateVersion = localStorage.getItem('avalatte:dismissedUpdate') || '';

function renderDash(status) {
  const muteBtn = el('mute-toggle');
  const muted = !status.captureSounds;
  muteBtn.innerHTML = muted ? SOUND_MUTED_ICON : SOUND_ON_ICON;
  muteBtn.classList.toggle('muted', muted);
  muteBtn.title = muted ? t('unmute_sounds_title') : t('mute_sounds_title');
  muteBtn.setAttribute('aria-label', muteBtn.title);

  const updateBanner = el('update-banner');
  if (status.updateAvailable && status.latestVersion !== dismissedUpdateVersion) {
    updateBanner.hidden = false;
    el('update-banner-text').textContent = t('update_available', { version: status.latestVersion });

    const actionBtn = el('update-banner-action');
    const link = el('update-banner-link');

    // In-app update needs a matching release asset (see UpdateChecker) —
    // older/differently-packaged releases fall back to the plain link, same
    // behavior this banner always had.
    if (status.updateAssetAvailable) {
      link.hidden = true;
      actionBtn.hidden = false;
      actionBtn.title = status.updateError || '';
      if (status.updateReady) {
        actionBtn.disabled = false;
        actionBtn.textContent = t('update_restart');
        actionBtn.onclick = applyUpdate;
      } else if (status.updateDownloading) {
        actionBtn.disabled = true;
        actionBtn.textContent = t('update_downloading');
        actionBtn.onclick = null;
      } else {
        actionBtn.disabled = false;
        actionBtn.textContent = status.updateError ? t('update_retry') : t('update_now');
        actionBtn.onclick = startUpdateDownload;
      }
    } else {
      actionBtn.hidden = true;
      link.hidden = false;
      link.href = status.updateUrl;
    }
  } else {
    updateBanner.hidden = true;
  }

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
  el('custom-server-badge').hidden = !status.customServer;

  // Carrying the password in the link means the browser lands straight on
  // the room instead of prompting — the web page scrubs it from the address
  // bar as soon as the join succeeds (see setRoom() in server/static/app.js).
  // The password rides in the #fragment, which browsers never send to the
  // server — a ?query would land in the server's and proxy's access logs.
  const shareLink = status.roomPassword
    ? `${status.serverUrl}/map?room=${encodeURIComponent(status.room)}#password=${encodeURIComponent(status.roomPassword)}`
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

// --- update banner ---

el('update-banner-dismiss').addEventListener('click', () => {
  dismissedUpdateVersion = lastStatus?.latestVersion || '';
  localStorage.setItem('avalatte:dismissedUpdate', dismissedUpdateVersion);
  el('update-banner').hidden = true;
});

// Both calls just kick off server-side work — the button's own label/disabled
// state is entirely driven by the next /api/status poll (updateDownloading/
// updateReady/updateError), not by anything tracked here.
async function startUpdateDownload() {
  el('update-banner-action').disabled = true;
  try {
    await api('/api/update/download', { method: 'POST' });
  } catch {
    // surfaced via status.updateError on the next poll
  }
  refreshStatus();
}

async function applyUpdate() {
  const btn = el('update-banner-action');
  btn.disabled = true;
  btn.textContent = t('update_restarting');
  try {
    await api('/api/update/apply', { method: 'POST' });
  } catch {
    // The agent process is about to exit and relaunch either way — polling
    // just goes quiet (see refreshStatus's catch) until the new one answers.
  }
}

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
  enterRoomStep();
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

// roiFrac is the single source of truth — {x, y, w, h} as fractions of the
// image's *natural* size, exactly the shape the server persists. Screen
// pixels (box position/size, drag deltas) are a rendering detail derived
// from it, recomputed on every zoom change or drag so panning/zooming never
// needs to touch roiFrac itself.
let roiFrac = null;

const wrap = el('roi-wrap');
const box = el('roi-box');
const img = el('calibrate-img');

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
let zoom = 1;
let baseWidth = 0; // wrap's own content width — img's rendered width at zoom 1

// Box position is stored in wrap-relative CSS px (box is absolutely
// positioned inside wrap, which is `position: relative`). getBoundingClientRect
// is viewport-relative (shifts as wrap scrolls internally), but CSS
// left/top on an absolutely positioned child are relative to wrap's
// unscrolled content origin — so wrap.scrollLeft/Top has to be added back in
// to undo that shift, or the box drifts away from the image the moment
// you've scrolled a zoomed-in view.
function imgOffsetInWrap() {
  const imgRect = img.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  return {
    x: imgRect.left - wrapRect.left + wrap.scrollLeft,
    y: imgRect.top - wrapRect.top + wrap.scrollTop,
    imgRect,
  };
}

function renderBox() {
  if (!roiFrac) return;
  const { x: offX, y: offY, imgRect } = imgOffsetInWrap();
  box.style.left = `${offX + roiFrac.x * imgRect.width}px`;
  box.style.top = `${offY + roiFrac.y * imgRect.height}px`;
  box.style.width = `${roiFrac.w * imgRect.width}px`;
  box.style.height = `${roiFrac.h * imgRect.height}px`;
  box.style.display = 'block';
}

function updateZoomLabel() {
  el('zoom-level').textContent = `${Math.round(zoom * 100)}%`;
}

// Zooms so the image point under (clientX, clientY) stays under the cursor —
// standard "zoom to pointer" feel, so you don't lose your place while
// zooming in on the exact spot you're trying to place the box against.
function setZoom(newZoom, clientX, clientY) {
  newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, newZoom));
  if (newZoom === zoom || !baseWidth) return;
  const wrapRect = wrap.getBoundingClientRect();
  const anchorX = (clientX - wrapRect.left) + wrap.scrollLeft;
  const anchorY = (clientY - wrapRect.top) + wrap.scrollTop;
  const scale = newZoom / zoom;
  zoom = newZoom;
  img.style.width = `${baseWidth * zoom}px`;
  wrap.scrollLeft = anchorX * scale - (clientX - wrapRect.left);
  wrap.scrollTop = anchorY * scale - (clientY - wrapRect.top);
  updateZoomLabel();
  renderBox();
}

wrap.addEventListener('wheel', (e) => {
  if (!roiFrac) return;
  e.preventDefault();
  setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
}, { passive: false });

el('zoom-in').addEventListener('click', () => {
  const r = wrap.getBoundingClientRect();
  setZoom(zoom * 1.5, r.left + r.width / 2, r.top + r.height / 2);
});
el('zoom-out').addEventListener('click', () => {
  const r = wrap.getBoundingClientRect();
  setZoom(zoom / 1.5, r.left + r.width / 2, r.top + r.height / 2);
});

async function captureFrame() {
  showScreen('crop');
  el('calibrate-status').textContent = t('capturing');
  el('test-read').hidden = true;
  el('calibrate-warning').hidden = true;
  roiFrac = null;
  el('roi-box').style.display = 'none';
  el('calibrate-save').disabled = true;
  el('calibrate-cancel').textContent = t('cancel'); // reset from a prior "Done" until this capture is saved

  const resp = await api('/api/calibrate/frame');
  const fallbackUsed = resp.headers.get('X-Capture-Fallback') === 'true';
  el('calibrate-warning').hidden = !fallbackUsed;
  if (fallbackUsed) el('calibrate-warning').textContent = t('window_not_found_warning');
  const blob = await resp.blob();
  img.onload = () => {
    el('crop-dims').textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
    const rect = lastStatus?.mapTitleRect ?? [0.35, 0.02, 0.30, 0.06];

    baseWidth = wrap.clientWidth;
    zoom = 1;
    img.style.width = `${baseWidth}px`;
    wrap.scrollLeft = 0;
    wrap.scrollTop = 0;
    updateZoomLabel();

    // The box always exists, seeded from whatever calibration is already
    // saved (even the untouched default is a reasonable starting box) —
    // calibrating is now "adjust this box" rather than "draw a new one".
    roiFrac = { x: rect[0], y: rect[1], w: rect[2], h: rect[3] };
    renderBox();
    el('calibrate-save').disabled = false;
  };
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
  if (onboarding) {
    enterRoomStep();
  } else {
    showScreen('dash');
    refreshStatus();
  }
});

// The box always exists once a frame is loaded (seeded in captureFrame's
// img.onload) — calibrating is drag-to-move and drag-the-handle-to-resize,
// never "draw a new box from nothing". Drag math works in image-fraction
// space throughout (not screen px) so it stays correct at any zoom level —
// only imgRect.width/height (the current *displayed* size, not affected by
// scroll) are needed to turn a mouse-px delta into a fraction delta.
const handle = el('roi-handle');
let dragMode = null; // 'move' | 'resize'
let dragStart = null; // {x, y, roiFrac, imgRect} mouse position + snapshot at mousedown

box.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  dragMode = 'move';
  dragStart = { x: e.clientX, y: e.clientY, roiFrac: { ...roiFrac }, imgRect: img.getBoundingClientRect() };
});

handle.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  dragMode = 'resize';
  dragStart = { x: e.clientX, y: e.clientY, roiFrac: { ...roiFrac }, imgRect: img.getBoundingClientRect() };
});

window.addEventListener('mousemove', (e) => {
  if (!dragMode) return;
  const dxFrac = (e.clientX - dragStart.x) / dragStart.imgRect.width;
  const dyFrac = (e.clientY - dragStart.y) / dragStart.imgRect.height;

  if (dragMode === 'move') {
    const x = Math.min(Math.max(dragStart.roiFrac.x + dxFrac, 0), 1 - dragStart.roiFrac.w);
    const y = Math.min(Math.max(dragStart.roiFrac.y + dyFrac, 0), 1 - dragStart.roiFrac.h);
    roiFrac = { ...roiFrac, x, y };
  } else {
    // Resize keeps the top-left corner anchored; width and height each
    // follow their own drag axis independently (no locked shape) — dragging
    // right/left only changes width, up/down only changes height, and a
    // diagonal drag changes both at once. Each is capped by the image's own
    // remaining width/height.
    const minW = 20 / dragStart.imgRect.width; // never smaller than ~20 displayed px
    const minH = 20 / dragStart.imgRect.height;
    const w = Math.min(Math.max(minW, dragStart.roiFrac.w + dxFrac), 1 - dragStart.roiFrac.x);
    const h = Math.min(Math.max(minH, dragStart.roiFrac.h + dyFrac), 1 - dragStart.roiFrac.y);
    roiFrac = { ...roiFrac, w, h };
  }
  renderBox();
});

window.addEventListener('mouseup', () => {
  dragMode = null;
  dragStart = null;
});

el('calibrate-save').addEventListener('click', async () => {
  if (!roiFrac) return;
  const fraction = { x: roiFrac.x, y: roiFrac.y, w: roiFrac.w, h: roiFrac.h };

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

  refreshStatus();
});

// --- room (onboarding step 3) ---
//
// Prefilled from lastStatus so re-entering this step (e.g. after "Capture
// again" mid-calibration) doesn't lose a room already typed in earlier.

function enterRoomStep() {
  el('room-onboard-input').value = lastStatus?.room || '';
  el('room-onboard-password-input').value = lastStatus?.roomPassword || '';
  el('room-onboard-error').textContent = '';
  showScreen('room');
}

for (const id of ['room-onboard-input', 'room-onboard-password-input']) {
  el(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el('room-onboard-continue').click();
  });
}

el('room-onboard-continue').addEventListener('click', async () => {
  const room = el('room-onboard-input').value.trim();
  const roomPassword = el('room-onboard-password-input').value;
  const errEl = el('room-onboard-error');
  if (!room) {
    errEl.textContent = t('room_err_empty');
    return;
  }
  errEl.textContent = '';
  try {
    const resp = await fetch('/api/config/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, roomPassword }),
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
  onboarding = false;
  showScreen('dash');
  refreshStatus();
});

el('room-onboard-skip').addEventListener('click', () => {
  onboarding = false;
  showScreen('dash');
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

// --- mute sounds ---

el('mute-toggle').addEventListener('click', async () => {
  const btn = el('mute-toggle');
  btn.disabled = true;
  try {
    await api('/api/mute-sounds', { method: 'POST' });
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

// The dashboard already has its own topbar, so tell the embedded page to
// hide its own (see the `embed` param handling in server/static/app.js) —
// otherwise the "Open shared map" link, which opens in a real browser tab
// and should keep its topbar, would end up sharing this same URL.
function embedSrc(link) {
  if (!link) return 'about:blank';
  // Via URL rather than string-appending, so embed=1 lands in the query and
  // not after the #password fragment.
  const url = new URL(link);
  url.searchParams.set('embed', '1');
  return url.toString();
}

function setMapLink(link) {
  const changed = link !== mapLink;
  mapLink = link;
  if (activeTab === 'map' && changed) el('map-frame').src = embedSrc(mapLink);
}

function setTab(tab) {
  activeTab = tab;
  el('tab-settings').hidden = tab !== 'settings';
  el('tab-map').hidden = tab !== 'map';
  el('page').classList.toggle('map-mode', tab === 'map');
  el('tab-btn-settings').classList.toggle('active', tab === 'settings');
  el('tab-btn-map').classList.toggle('active', tab === 'map');
  el('map-frame').src = tab === 'map' && mapLink ? embedSrc(mapLink) : 'about:blank';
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
