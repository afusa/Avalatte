import { GraphView } from './graph.js';
import {
  CHEST_KINDS, CHEST_LABELS, CHEST_COLORS, CHEST_COLOR_KEY, chestIsBig,
  RESOURCE_COLORS, PRESENCE_STALE_MS, playerColor, fmtTd, fmtAge, typeLabel,
} from './constants.js';

const LS_TOKEN = 'avalatte:token';
const LS_ROOM = 'avalatte:room';
const LS_SELF = 'avalatte:selfName';

const state = {
  token: localStorage.getItem(LS_TOKEN) || '',
  room: '',
  selfName: localStorage.getItem(LS_SELF) || '',
  followName: '',
  selectedZone: '',
  showAll: true,
  zones: new Map(), // lower(name) -> zone dict
  graph: { connections: [], presence: [] },
  positions: {},
  ws: null,
  wsBackoff: 1000,
};

const el = (id) => document.getElementById(id);

// --- API ---

async function api(path, options = {}) {
  const resp = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), 'X-Avalatte-Token': state.token },
  });
  if (resp.status === 401) {
    showTokenGate('That token was rejected.');
    throw new Error('unauthorized');
  }
  if (!resp.ok) throw new Error(`${path} -> ${resp.status}`);
  return resp.status === 204 ? null : resp.json();
}

// --- token gate ---

function showTokenGate(error) {
  el('app').hidden = true;
  el('token-gate').hidden = false;
  el('token-error').textContent = error || '';
  localStorage.removeItem(LS_TOKEN);
  state.token = '';
}

async function verifyToken(token) {
  const resp = await fetch('/rooms', { headers: { 'X-Avalatte-Token': token } });
  return resp.ok;
}

el('token-submit').addEventListener('click', async () => {
  const token = el('token-input').value.trim();
  if (!token) return;
  if (!(await verifyToken(token))) {
    el('token-error').textContent = 'That token was rejected.';
    return;
  }
  state.token = token;
  localStorage.setItem(LS_TOKEN, token);
  startApp();
});
el('token-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('token-submit').click();
});

// --- rooms ---

async function loadRooms() {
  const data = await api('/rooms');
  const select = el('room-select');
  select.innerHTML = '';
  for (const name of data.rooms) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    select.appendChild(opt);
  }
  const urlRoom = new URLSearchParams(location.search).get('room');
  const preferred = urlRoom || localStorage.getItem(LS_ROOM) || data.rooms[0] || '';
  if (preferred) {
    if (![...select.options].some((o) => o.value === preferred)) {
      const opt = document.createElement('option');
      opt.value = preferred;
      opt.textContent = preferred;
      select.appendChild(opt);
    }
    select.value = preferred;
  }
  return preferred;
}

function setRoom(room) {
  if (!room) return;
  state.room = room;
  localStorage.setItem(LS_ROOM, room);
  const url = new URL(location.href);
  url.searchParams.set('room', room);
  history.replaceState(null, '', url);
  connectWebSocket();
  refreshAll();
}

el('room-select').addEventListener('change', (e) => setRoom(e.target.value));
el('room-join').addEventListener('click', () => {
  const name = el('room-new').value.trim();
  if (!name) return;
  el('room-new').value = '';
  loadRooms().then(() => setRoom(name));
});

// --- zones ---

async function loadZones() {
  const data = await api('/zones');
  state.zones = new Map(data.zones.map((z) => [z.name.toLowerCase(), z]));
  const list = el('zone-list');
  list.innerHTML = '';
  for (const z of data.zones) {
    const opt = document.createElement('option');
    opt.value = z.name;
    list.appendChild(opt);
  }
}

// --- websocket ---

function connectWebSocket() {
  if (state.ws) {
    state.ws.onclose = null;
    state.ws.close();
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/rooms/${encodeURIComponent(state.room)}/ws?token=${encodeURIComponent(state.token)}`;
  const ws = new WebSocket(url);
  state.ws = ws;
  ws.onopen = () => {
    state.wsBackoff = 1000;
    setConnStatus(true);
  };
  ws.onmessage = () => refreshAll();
  ws.onclose = () => {
    setConnStatus(false);
    if (state.ws === ws) {
      setTimeout(() => { if (state.room) connectWebSocket(); }, state.wsBackoff);
      state.wsBackoff = Math.min(state.wsBackoff * 2, 30000);
    }
  };
  ws.onerror = () => ws.close();
}

function setConnStatus(connected) {
  el('conn-status').textContent = connected ? `Live · ${state.room}` : `Reconnecting… · ${state.room}`;
  el('conn-status').className = connected ? '' : 'dim';
}

// --- data refresh ---

let refreshTimer = null;
function refreshAll() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(doRefresh, 120);
}

async function doRefresh() {
  if (!state.room) return;
  const [graph, layout] = await Promise.all([
    api(`/rooms/${encodeURIComponent(state.room)}/graph`),
    api(
      `/rooms/${encodeURIComponent(state.room)}/layout?center=${encodeURIComponent(shownZone())}&show_all=${state.showAll}`,
    ),
  ]);
  state.graph = graph;
  state.positions = layout.positions;
  render();
}

function shownZone() {
  if (state.followName) {
    const p = state.graph.presence.find((x) => x.player_name === state.followName);
    if (p) return p.zone;
  }
  return state.selectedZone;
}

function ownZone() {
  if (!state.selfName) return '';
  const p = state.graph.presence.find((x) => x.player_name === state.selfName);
  return p ? p.zone : '';
}

function selectZone(zone) {
  state.selectedZone = zone;
  state.followName = '';
  el('follow-select').value = '';
  graphView.userMoved = false;
  refreshAll();
}

// --- rendering ---

let graphView;

function render() {
  const shown = shownZone();
  const nonSelf = state.graph.presence.filter((p) => p.player_name !== state.selfName);

  graphView.setData({
    center: shown,
    ownZone: ownZone(),
    party: nonSelf,
    connections: state.graph.connections,
    zones: state.zones,
    positions: state.positions,
  });

  renderParty(shown);
  renderZoneDetail(shown);
  renderChests(shown);
  renderResources(shown);
  renderConnections(shown);
  renderFollowOptions();

  el('reset-view').onclick = () => graphView.resetView();
}

function renderParty(shown) {
  const rows = el('party-rows');
  rows.innerHTML = '';

  const self = state.graph.presence.find((p) => p.player_name === state.selfName);
  const entries = [];
  if (state.selfName) {
    entries.push({ name: state.selfName, zone: self ? self.zone : '', age: null, isSelf: true, offline: !self });
  }
  for (const p of state.graph.presence) {
    if (p.player_name === state.selfName) continue;
    entries.push({ name: p.player_name || '?', zone: p.zone, age: Date.now() - new Date(p.updated_at).getTime(), isSelf: false });
  }

  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'party-row';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.color = entry.isSelf ? '#43e0c5' : playerColor(entry.name);
    swatch.textContent = '●';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = entry.zone ? `${entry.name} — ${entry.zone}` : `${entry.name} — (unknown)`;
    const age = document.createElement('span');
    age.className = 'dim';
    if (entry.isSelf) {
      age.textContent = entry.offline ? 'offline' : 'now';
    } else {
      age.textContent = fmtAge(entry.age);
      if (entry.age > PRESENCE_STALE_MS) age.classList.add('stale');
    }
    const goto = document.createElement('button');
    goto.textContent = 'Go to';
    goto.disabled = !entry.zone;
    goto.onclick = () => selectZone(entry.zone);
    row.append(swatch, label, age, goto);
    rows.appendChild(row);
  }

  const selfSelect = el('self-select');
  const names = ['', ...new Set(state.graph.presence.map((p) => p.player_name).filter(Boolean))];
  if (state.selfName && !names.includes(state.selfName)) names.push(state.selfName);
  const prevValue = selfSelect.value;
  selfSelect.innerHTML = '';
  for (const n of names) {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n || '(none)';
    selfSelect.appendChild(opt);
  }
  selfSelect.value = names.includes(prevValue) ? prevValue : state.selfName;
}

el('self-select').addEventListener('change', (e) => {
  state.selfName = e.target.value;
  localStorage.setItem(LS_SELF, state.selfName);
  render();
});

function renderFollowOptions() {
  const select = el('follow-select');
  const prev = select.value;
  select.innerHTML = '<option value="">— none —</option>';
  const names = new Set(state.graph.presence.map((p) => p.player_name).filter(Boolean));
  for (const n of names) {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n === state.selfName ? `${n} (you)` : n;
    select.appendChild(opt);
  }
  select.value = names.has(prev) ? prev : state.followName;
}

el('follow-select').addEventListener('change', (e) => {
  state.followName = e.target.value;
  state.selectedZone = '';
  graphView.userMoved = false;
  refreshAll();
});

el('show-all').addEventListener('change', (e) => {
  state.showAll = e.target.checked;
  graphView.userMoved = false;
  refreshAll();
});

function renderZoneDetail(zone) {
  const box = el('zone-detail');
  if (!zone) { box.hidden = true; return; }
  const info = state.zones.get(zone.toLowerCase());
  if (!info) { box.hidden = true; return; }
  box.hidden = false;
  const lines = [`<b>${escapeHtml(zone)}</b>`];
  let typeLine = typeLabel(info.type);
  if (info.tier) typeLine += ` · T${info.tier}`;
  lines.push(escapeHtml(typeLine));
  const chestTotal = Object.values(info.chests || {}).reduce((a, b) => a + b, 0);
  if (chestTotal) lines.push(`Chests: ${escapeHtml(chestSummary(info))}`);
  if ((info.resource_spots || []).length) {
    lines.push(`Resources: ${escapeHtml(resourceSpotSummary(info))}`);
  } else if ((info.resources || []).length) {
    lines.push(`Resources: ${escapeHtml(resourceSummary(info))}`);
  }
  if (info.dungeons && Object.keys(info.dungeons).length) {
    lines.push(`Dungeons: ${escapeHtml(dungeonSummary(info))}`);
  }
  box.innerHTML = lines.join('<br>');
}

function chestSummary(info) {
  const parts = CHEST_KINDS.filter((k) => info.chests && info.chests[k]).map(
    (k) => `${info.chests[k]}× ${CHEST_LABELS[k]}`,
  );
  return parts.length ? parts.join(', ') : 'none';
}

function resourceSpotSummary(info) {
  const parts = (info.resource_spots || []).map((s) => `${s.name} ×${s.count}`);
  return parts.length ? parts.join(', ') : 'none';
}

function resourceSummary(info) {
  const byName = new Map();
  for (const r of info.resources || []) {
    if (!byName.has(r.name)) byName.set(r.name, []);
    byName.get(r.name).push(r);
  }
  const parts = [];
  for (const name of [...byName.keys()].sort()) {
    const tiers = byName.get(name).sort((a, b) => a.tier - b.tier).map((r) => `T${r.tier}×${r.count}`);
    parts.push(`${name}: ${tiers.join(', ')}`);
  }
  return parts.join(' · ');
}

function dungeonSummary(info) {
  return Object.entries(info.dungeons || {}).sort().map(([k, n]) => `${n}× ${k}`).join(', ');
}

function renderChests(zone) {
  const panel = el('chest-panel');
  const info = zone ? state.zones.get(zone.toLowerCase()) : null;
  const chests = info ? info.chests || {} : {};
  const rows = CHEST_KINDS.filter((k) => chests[k]);
  panel.hidden = !zone || !rows.length;
  if (panel.hidden) return;
  panel.querySelector('h2').textContent = `Chests in ${zone}`;
  const box = panel.querySelector('.rows');
  box.innerHTML = '';
  for (const kind of rows) {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const swatch = document.createElement('span');
    swatch.style.color = CHEST_COLORS[CHEST_COLOR_KEY[kind]];
    swatch.textContent = chestIsBig(kind) ? '◼' : '●';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = CHEST_LABELS[kind];
    const count = document.createElement('span');
    count.textContent = `×${chests[kind]}`;
    row.append(swatch, label, count);
    box.appendChild(row);
  }
}

function renderResources(zone) {
  const panel = el('resource-panel');
  const info = zone ? state.zones.get(zone.toLowerCase()) : null;
  const spots = info ? info.resource_spots || [] : [];
  panel.hidden = !spots.length;
  if (panel.hidden) return;
  panel.querySelector('h2').textContent = `Resources in ${zone}`;
  const box = panel.querySelector('.rows');
  box.innerHTML = '';
  for (const spot of spots) {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const swatch = document.createElement('span');
    swatch.style.color = RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888';
    swatch.textContent = '●';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = spot.name;
    const count = document.createElement('span');
    count.textContent = `×${spot.count}`;
    row.append(swatch, label, count);
    box.appendChild(row);
  }
}

function renderConnections(zone) {
  const panel = el('connections-panel');
  const conns = zone
    ? state.graph.connections
        .filter((c) => c.zone_a === zone || c.zone_b === zone)
        .sort((a, b) => new Date(a.expires_at) - new Date(b.expires_at))
    : [];
  panel.hidden = !zone;
  if (panel.hidden) return;
  panel.querySelector('h2').textContent = `Connections from ${zone}`;
  const box = panel.querySelector('.rows');
  box.innerHTML = '';
  for (const conn of conns) {
    const other = conn.zone_a === zone ? conn.zone_b : conn.zone_a;
    const row = document.createElement('div');
    row.className = 'kv-row';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = `${other} — ${fmtTd(new Date(conn.expires_at) - Date.now())}`;
    const del = document.createElement('button');
    del.textContent = '×';
    del.title = 'Delete this connection';
    del.onclick = () => deleteConnection(conn);
    row.append(label, del);
    box.appendChild(row);
  }
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// --- connection mutation ---

async function deleteConnection(conn) {
  if (!confirm(`Delete the connection between ${conn.zone_a} and ${conn.zone_b}?`)) return;
  await api(
    `/rooms/${encodeURIComponent(state.room)}/connections?zone_a=${encodeURIComponent(conn.zone_a)}&zone_b=${encodeURIComponent(conn.zone_b)}`,
    { method: 'DELETE' },
  );
  refreshAll();
}

el('add-connection').addEventListener('click', () => {
  el('add-error').textContent = '';
  el('add-from').value = '';
  el('add-to').value = '';
  el('add-hours').value = 1;
  el('add-minutes').value = 0;
  el('add-connection-dialog').showModal();
});

el('add-confirm').addEventListener('click', async (e) => {
  e.preventDefault();
  const a = state.zones.get(el('add-from').value.trim().toLowerCase());
  const b = state.zones.get(el('add-to').value.trim().toLowerCase());
  if (!a || !b) {
    el('add-error').textContent = 'Pick a valid zone for both From and To.';
    return;
  }
  if (a.name === b.name) {
    el('add-error').textContent = 'From and To must be different zones.';
    return;
  }
  const hours = Number(el('add-hours').value) || 0;
  const minutes = Number(el('add-minutes').value) || 0;
  const ms = (hours * 60 + minutes) * 60000;
  if (ms <= 0) {
    el('add-error').textContent = 'Duration must be greater than zero.';
    return;
  }
  await api(`/rooms/${encodeURIComponent(state.room)}/connections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      zone_a: a.name,
      zone_b: b.name,
      expires_at: new Date(Date.now() + ms).toISOString(),
      reported_by: state.selfName,
    }),
  });
  el('add-connection-dialog').close();
  selectZone(a.name);
});

// --- zone search ---

el('zone-search').addEventListener('change', (e) => {
  const zone = state.zones.get(e.target.value.trim().toLowerCase());
  if (zone) {
    selectZone(zone.name);
    e.target.value = '';
  }
});

graphView = null; // assigned in startApp

// --- graph delete callback wiring happens after graphView is created ---

async function startApp() {
  el('token-gate').hidden = true;
  el('app').hidden = false;

  graphView = new GraphView(el('graph-canvas'), {
    onSelect: (zone) => selectZone(zone),
    onDeleteEdge: (conn) => deleteConnection(conn),
  });

  await loadZones();
  const room = await loadRooms();
  if (room) setRoom(room);

  setInterval(render, 1000); // ticks countdowns/ages without a refetch
  setInterval(refreshAll, 20000); // fallback in case a websocket event was missed
}

if (state.token) {
  verifyToken(state.token).then((ok) => {
    if (ok) startApp();
    else showTokenGate('Saved token was rejected — enter it again.');
  });
} else {
  showTokenGate();
}
