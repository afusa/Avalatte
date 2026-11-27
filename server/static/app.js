import { GraphView } from './graph.js';
import {
  BG,
  CHEST_KINDS, chestLabel, CHEST_COLORS, CHEST_COLOR_KEY, chestIsBig,
  RESOURCE_COLORS, resourceLabel, MAP_ZONE_COLORS, PRESENCE_STALE_MS, playerColor, fmtTd, fmtAge,
  typeLabel, zoneMapColor, edgeColor, mapTemplateSrc, mapMarkerIcon, mapMarkerLabel, MAP_IMAGE_SIZE,
} from './constants.js';
import { t, plural } from './i18n.js';
import { loadStaticGraph } from './staticgraph.js';

// Royal/Outlands connection graph for the live map's faded-context overlay
// (see buildStaticOverlay() below) — loaded once, independent of any room.
let staticGraph = { nodes: {}, anchors: [], nameIndex: new Map(), dist: {}, distHub: {}, hubCity: new Map() };

const LS_ROOM = 'avalatte:room';
const LS_ROOM_PW = 'avalatte:roomPasswords';
const LS_SELF = 'avalatte:selfName';

const state = {
  room: '',
  roomPassword: '',
  // room name -> password, remembered locally only — the server never lists
  // rooms (they're not publicly readable), so this is also what drives the
  // "recent rooms" list in the join dialog.
  roomPasswords: JSON.parse(localStorage.getItem(LS_ROOM_PW) || '{}'),
  selfName: localStorage.getItem(LS_SELF) || '',
  followName: '',
  selectedZone: '',
  showAll: true,
  showLabels: true,
  autoCenter: false,
  partyWide: false,
  zones: new Map(), // lower(name) -> zone dict
  graph: { connections: [], presence: [] },
  positions: {},
  ws: null,
  wsBackoff: 1000,
};

const el = (id) => document.getElementById(id);

function initials(name) {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// --- API ---

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.room) headers['X-Avalatte-Room-Password'] = state.roomPassword;
  const resp = await fetch(path, { ...options, headers });
  if (resp.status === 403) {
    const err = new Error(`${path} -> 403`);
    err.status = 403;
    throw err;
  }
  if (!resp.ok) throw new Error(`${path} -> ${resp.status}`);
  return resp.status === 204 ? null : resp.json();
}

// --- rooms ---
//
// Rooms aren't publicly readable: the server never lists them, and each one
// is gated by its own password (set by whoever gets there first). We only
// ever learn about a room by having joined it ourselves, so "recent rooms"
// is purely a local list of ones we already know the password to.

function rememberRoomPassword(room, password) {
  delete state.roomPasswords[room]; // bump to most-recent on re-join
  state.roomPasswords[room] = password;
  localStorage.setItem(LS_ROOM_PW, JSON.stringify(state.roomPasswords));
}

function renderRoomList() {
  const box = el('room-list');
  box.innerHTML = '';
  const names = Object.keys(state.roomPasswords).reverse();
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'room-row' + (name === state.room ? ' current' : '');
    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = name === state.room ? t('room_current') : '';
    row.append(nameEl, meta);
    row.onclick = async () => {
      if (await joinRoom(name, state.roomPasswords[name])) el('rooms-dialog').close();
    };
    box.appendChild(row);
  }
}

// Validates (and, the first time anyone's used this room, creates) the room
// against the server before switching to it — a wrong or missing password
// never gets as far as changing state.room.
async function joinRoom(room, password) {
  room = room.trim().toLowerCase(); // room names are case-insensitive, server-side and here
  el('room-error').textContent = '';
  let resp;
  try {
    resp = await fetch(`/rooms/${encodeURIComponent(room)}/graph`, {
      headers: { 'X-Avalatte-Room-Password': password },
    });
  } catch {
    el('room-error').textContent = t('could_not_reach_server');
    return false;
  }
  if (resp.status === 403) {
    el('room-error').textContent = t('wrong_password');
    return false;
  }
  if (resp.status === 422) {
    el('room-error').textContent = t('room_needs_password');
    return false;
  }
  if (!resp.ok) {
    el('room-error').textContent = t('could_not_join_room', { status: resp.status });
    return false;
  }
  rememberRoomPassword(room, password);
  setRoom(room);
  return true;
}

// The map (graph, rail, sidebar) is meaningless without a room to show, so
// it's pointer-events-blocked and dimmed until one's joined — but this only
// gates <main>, not the topbar, so the site nav and room-pill stay reachable
// even while locked out (see .no-room in style.css).
function updateRoomGate() {
  el('app').classList.toggle('no-room', !state.room);
}

function setRoom(room) {
  if (!room) return;
  state.room = room;
  state.roomPassword = state.roomPasswords[room] || '';
  updateRoomGate();
  localStorage.setItem(LS_ROOM, room);
  const url = new URL(location.href);
  url.searchParams.set('room', room);
  // Don't leave a room password sitting in the address bar/history.
  url.searchParams.delete('password');
  url.hash = '';
  history.replaceState(null, '', url);
  el('room-pill-name').textContent = room;
  el('conn-status-text').textContent = t('reconnecting');
  renderRoomList();
  connectWebSocket();
  refreshAll();
}

// Closable only when already in a room (room-pill re-opening it to switch)
// — if you haven't joined one yet, joining isn't optional, so there's no
// dismissing your way out of it.
function openRoomsDialog() {
  el('rooms-close').hidden = !state.room;
  el('rooms-dialog').show();
}

el('room-pill').addEventListener('click', () => {
  el('room-error').textContent = '';
  renderRoomList();
  openRoomsDialog();
});
el('rooms-close').addEventListener('click', () => {
  if (!state.room) return;
  el('rooms-dialog').close();
});
el('room-join').addEventListener('click', async () => {
  const name = el('room-new').value.trim();
  const password = el('room-password').value;
  if (!name) return;
  if (await joinRoom(name, password)) {
    el('room-new').value = '';
    el('room-password').value = '';
    el('rooms-dialog').close();
  }
});

// On load: rejoin automatically if we know how to — either a `?room=` link
// carries its own `?password=` (e.g. the agent dashboard's "Open shared
// map" link), or we already know this room's password from a past session.
// Otherwise prompt.
async function autoJoin() {
  const params = new URLSearchParams(location.search);
  const urlRoom = params.get('room') || '';
  // Preferred in the #fragment, which browsers never send to the server (so
  // it stays out of access logs); ?password= is still read so links from
  // older agent builds keep working.
  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
  const urlPassword = hashParams.get('password') || params.get('password');
  const preferred = (urlRoom || localStorage.getItem(LS_ROOM) || '').trim().toLowerCase();
  renderRoomList();

  if (urlRoom && urlPassword && (await joinRoom(urlRoom, urlPassword))) return;
  if (preferred && Object.prototype.hasOwnProperty.call(state.roomPasswords, preferred)) {
    if (await joinRoom(preferred, state.roomPasswords[preferred])) return;
  }
  el('room-new').value = preferred;
  el('room-password').value = '';
  el('room-error').textContent = '';
  openRoomsDialog();
}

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
  // The password goes in the first message, not the URL — a URL (query
  // string included) ends up in the server's and any proxy's access logs.
  const url = `${proto}://${location.host}/rooms/${encodeURIComponent(state.room)}/ws`;
  const ws = new WebSocket(url);
  state.ws = ws;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'auth', password: state.roomPassword }));
  };
  ws.onmessage = (ev) => {
    let msg = null;
    try { msg = JSON.parse(ev.data); } catch { /* not JSON — handled below as "resync" */ }
    if (msg && msg.type === 'ready') {
      state.wsBackoff = 1000;
      setConnStatus(true);
    }
    applyLiveEvent(msg);
  };
  ws.onclose = (ev) => {
    setConnStatus(false);
    if (state.ws !== ws) return;
    if (ev.code === 4003) {
      // Password refused — retrying with the same one would only rack up
      // failed attempts (the server rate-limits those). A REST refresh hits
      // the same 403 and reopens the room dialog instead.
      state.ws = null;
      doRefresh();
      return;
    }
    setTimeout(() => { if (state.room) connectWebSocket(); }, state.wsBackoff);
    state.wsBackoff = Math.min(state.wsBackoff * 2, 30000);
  };
  ws.onerror = () => ws.close();
}

function setConnStatus(connected) {
  const box = el('conn-status');
  box.classList.toggle('live', connected);
  box.classList.toggle('dim', !connected);
  el('conn-status-text').textContent = connected ? t('live') : t('reconnecting');
}

// --- data refresh ---

let refreshTimer = null;
function refreshAll() {
  clearTimeout(refreshTimer);
  clearTimeout(layoutTimer); // a full refresh fetches the layout too
  layoutTimer = null;
  refreshTimer = setTimeout(() => { refreshTimer = null; doRefresh(); }, 120);
}

// Layout only — for changes whose data already arrived over the WebSocket.
let layoutTimer = null;
function refreshLayout() {
  if (refreshTimer) return; // a pending full refresh already covers it
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => { layoutTimer = null; doRefreshLayout(); }, 120);
}

function layoutPath() {
  return `/rooms/${encodeURIComponent(state.room)}/layout?center=${encodeURIComponent(shownZone())}&show_all=${state.showAll}`;
}

// Shared by both refreshes.
function handleRefreshError(err) {
  if (err.status === 403) {
    // The room's password no longer matches ours — most likely it emptied
    // out, expired, and got recreated by someone else with a new one.
    state.room = '';
    updateRoomGate();
    el('room-pill-name').textContent = '—';
    el('room-error').textContent = t('room_password_changed');
    el('room-new').value = '';
    el('room-password').value = '';
    renderRoomList();
    openRoomsDialog();
    return;
  }
  // Server unreachable or briefly erroring (e.g. mid-redeploy): keep showing
  // what we have — the WebSocket reconnect and the periodic fallback refresh
  // both retry on their own, so there's nothing to do here but not throw.
  console.warn('Map refresh failed, will retry:', err);
}

async function doRefresh() {
  if (!state.room) return;
  let graph, layout;
  try {
    [graph, layout] = await Promise.all([
      api(`/rooms/${encodeURIComponent(state.room)}/graph`),
      api(layoutPath()),
    ]);
  } catch (err) {
    handleRefreshError(err);
    return;
  }
  state.graph = graph;
  state.positions = layout.positions;
  render();
}

async function doRefreshLayout() {
  if (!state.room) return;
  let layout;
  try {
    layout = await api(layoutPath());
  } catch (err) {
    handleRefreshError(err);
    return;
  }
  state.positions = layout.positions;
  render();
}

function sameLink(c, a, b) {
  return (c.zone_a === a && c.zone_b === b) || (c.zone_a === b && c.zone_b === a);
}

// Applies one WebSocket event to the local copy of the room instead of
// refetching the whole graph: every viewer used to make two requests per
// sighting anyone in the room pushed. Positions are still computed
// server-side, so a change to the set of links (or to which zone the view is
// centred on) fetches just the layout; anything unrecognised, and every
// (re)connect, falls back to a full resync.
function applyLiveEvent(msg) {
  const graph = state.graph;
  switch (msg && msg.type) {
    case 'upsert': {
      const c = msg.connection;
      const i = graph.connections.findIndex((x) => sameLink(x, c.zone_a, c.zone_b));
      if (i >= 0) {
        graph.connections[i] = c; // same link, new timer — positions unchanged
        render();
      } else {
        graph.connections.push(c);
        refreshLayout();
      }
      return;
    }
    case 'remove':
      graph.connections = graph.connections.filter((x) => !sameLink(x, msg.zone_a, msg.zone_b));
      refreshLayout();
      return;
    case 'presence': {
      const p = msg.presence;
      const i = graph.presence.findIndex((x) => x.player_name === p.player_name);
      const movedZone = i < 0 || graph.presence[i].zone !== p.zone;
      if (i >= 0) graph.presence[i] = p; else graph.presence.push(p);
      // Positions only depend on presence when "show all" adds presence-only
      // islands, or when we're following this player (the view recentres).
      const affectsLayout = movedZone && (
        (state.showAll && !(p.zone in state.positions)) || state.followName === p.player_name
      );
      if (affectsLayout) refreshLayout(); else render();
      return;
    }
    default:
      refreshAll(); // 'ready' after (re)connecting, or anything unexpected
  }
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

function clearShown() {
  state.selectedZone = '';
  state.followName = '';
  el('follow-select').value = '';
  refreshAll();
}

// --- hop distance (party panel, wide mode) ---

function bfsHops(start) {
  const dist = new Map();
  if (!start) return dist;
  dist.set(start, 0);
  const adjacency = new Map();
  for (const c of state.graph.connections) {
    if (!adjacency.has(c.zone_a)) adjacency.set(c.zone_a, []);
    if (!adjacency.has(c.zone_b)) adjacency.set(c.zone_b, []);
    adjacency.get(c.zone_a).push(c.zone_b);
    adjacency.get(c.zone_b).push(c.zone_a);
  }
  const queue = [start];
  while (queue.length) {
    const z = queue.shift();
    const d = dist.get(z);
    for (const n of adjacency.get(z) || []) {
      if (!dist.has(n)) { dist.set(n, d + 1); queue.push(n); }
    }
  }
  return dist;
}

// --- static Royal/Outlands overlay ---
//
// For every zone currently on screen (i.e. part of the live, temporary
// connection graph) that's also an unambiguous static Royal/Outlands zone,
// surface its direct static neighbors as faded context, and call out its
// hop count to the nearest named hub — the fastest route back to safety
// from what's currently mapped. Avalon Roads zones never match a static
// node (they're a disjoint namespace from Royal/Outlands), so this label
// naturally never appears on them; every other matched zone gets its own.
function buildStaticOverlay(positions) {
  if (!staticGraph.anchors.length) return null;

  const satellites = {};
  const hopLabels = {};
  for (const liveZone of Object.keys(positions)) {
    const ids = staticGraph.nameIndex.get(liveZone.toLowerCase());
    if (!ids || ids.length !== 1) continue;
    const [id] = ids;
    const node = staticGraph.nodes[id];
    if (!node) continue;

    if (node.neighbors.length) {
      satellites[liveZone] = node.neighbors.map((nbId) => {
        const nb = staticGraph.nodes[nbId];
        return { name: nb.name, cat: nb.cat };
      });
    }

    const hops = staticGraph.dist[id];
    if (hops !== undefined) {
      const hubId = hops === 0 ? id : staticGraph.distHub[id];
      hopLabels[liveZone] = { hops, hubName: staticGraph.hubCity.get(hubId) };
    }
  }

  if (!Object.keys(satellites).length && !Object.keys(hopLabels).length) return null;
  return { satellites, hopLabels };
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
    staticOverlay: buildStaticOverlay(state.positions),
  });

  renderTopbarCounts();
  renderParty(shown);
  renderZoneDetail(shown);
  renderFollowOptions();
  syncAutoCenterCheckbox();

  el('reset-view').onclick = () => graphView.resetView();
}

function renderTopbarCounts() {
  el('zone-portal-count').textContent = t('n_zones_portals', { zones: state.zones.size, portals: state.graph.connections.length });
  el('room-pill-count').textContent = t('n_linked', { n: state.graph.presence.length });
}

function renderParty(shown) {
  const rows = el('party-rows');
  rows.innerHTML = '';

  const hops = state.partyWide ? bfsHops(ownZone()) : null;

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
    row.className = 'party-row' + (entry.isSelf ? ' is-self' : '');

    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.color = entry.isSelf ? '#43e0c5' : playerColor(entry.name);
    swatch.textContent = '●';

    const nameZone = document.createElement('div');
    nameZone.className = 'name-zone';
    const nameEl = document.createElement('div');
    nameEl.className = 'p-name';
    nameEl.textContent = entry.name;
    const zoneEl = document.createElement('div');
    zoneEl.className = 'p-zone';
    zoneEl.textContent = entry.zone || t('unknown_zone');
    nameZone.append(nameEl, zoneEl);

    const age = document.createElement('span');
    age.className = 'dim';
    if (entry.isSelf) {
      age.textContent = entry.offline ? t('offline') : t('now');
    } else {
      age.textContent = fmtAge(entry.age);
      if (entry.age > PRESENCE_STALE_MS) age.classList.add('stale');
    }

    row.append(swatch, nameZone);

    if (hops && !entry.isSelf) {
      const hopBox = document.createElement('div');
      const d = entry.zone ? hops.get(entry.zone) : undefined;
      const hopVal = document.createElement('div');
      hopVal.className = 'p-hops';
      hopVal.textContent = d === undefined ? '—' : String(d);
      const hopLabel = document.createElement('div');
      hopLabel.className = 'p-hops-label';
      hopLabel.textContent = t('from_me');
      hopBox.append(hopVal, hopLabel);
      row.append(hopBox);
    }

    row.append(age);

    if (!entry.isSelf) {
      const goto = document.createElement('button');
      goto.textContent = t('go_to');
      goto.disabled = !entry.zone;
      goto.onclick = () => selectZone(entry.zone);
      row.append(goto);
    }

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
    opt.textContent = n || t('no_self');
    selfSelect.appendChild(opt);
  }
  selfSelect.value = names.includes(prevValue) ? prevValue : state.selfName;

  el('party-count').textContent = t('n_online', { online: entries.filter((e) => e.zone).length, total: entries.length });
  el('rail-avatar').textContent = initials(state.selfName);
  el('rail-avatar').title = state.selfName || t('no_self_set');
}

el('self-select').addEventListener('change', (e) => {
  state.selfName = e.target.value;
  localStorage.setItem(LS_SELF, state.selfName);
  if (state.autoCenter) applyAutoCenter();
  render();
});

el('party-toggle').addEventListener('click', () => {
  state.partyWide = !state.partyWide;
  el('sidebar').classList.toggle('wide', state.partyWide);
  el('party-toggle').textContent = state.partyWide ? t('compact') : t('expand');
  render();
});

function renderFollowOptions() {
  const select = el('follow-select');
  const prev = select.value;
  select.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = t('follow_none');
  select.appendChild(noneOpt);
  const names = new Set(state.graph.presence.map((p) => p.player_name).filter(Boolean));
  for (const n of names) {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n === state.selfName ? t('you_suffix', { n }) : n;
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

function applyAutoCenter() {
  if (!state.selfName) return;
  state.followName = state.selfName;
  state.selectedZone = '';
  graphView.userMoved = false;
}

function syncAutoCenterCheckbox() {
  el('auto-center').checked = state.autoCenter && !!state.selfName && state.followName === state.selfName;
}

el('auto-center').addEventListener('change', (e) => {
  state.autoCenter = e.target.checked;
  if (state.autoCenter) {
    applyAutoCenter();
    refreshAll();
  } else {
    render();
  }
});

function setShowAll(value) {
  state.showAll = value;
  el('show-all').checked = value;
  el('rail-layers').classList.toggle('on', value);
  graphView.userMoved = false;
  refreshAll();
}

el('show-all').addEventListener('change', (e) => setShowAll(e.target.checked));
el('rail-layers').addEventListener('click', () => setShowAll(!state.showAll));

el('rail-timers').addEventListener('click', () => {
  state.showLabels = !state.showLabels;
  el('rail-timers').classList.toggle('on', state.showLabels);
  graphView.setShowLabels(state.showLabels);
});

el('rail-fit').addEventListener('click', () => graphView.resetView());
el('zoom-in').addEventListener('click', () => graphView.zoomBy(1.25));
el('zoom-out').addEventListener('click', () => graphView.zoomBy(1 / 1.25));

// --- export as image ---
//
// Snapshots exactly the current view (pan/zoom, visible timers, whichever
// zones are shown) onto an opaque copy of the canvas — the live canvas itself
// stays transparent (the dotted grid behind it is a separate DOM layer), so a
// straight toBlob() of it would drop straight to whatever background the
// viewer's app/theme happens to have. Filling BG in first is what makes the
// result look right pasted into Discord regardless of their theme.
el('rail-export').addEventListener('click', () => {
  const canvas = el('graph-canvas');
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0);

  out.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `avalatte-${state.room || 'map'}-${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');

  const btn = el('rail-export');
  btn.classList.add('flash');
  setTimeout(() => btn.classList.remove('flash'), 400);
});

// --- zone detail slide panel ---

function renderZoneDetail(zone) {
  const panel = el('zone-detail');
  const info = zone ? state.zones.get(zone.toLowerCase()) : null;
  if (!zone || !info) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  el('zone-detail-dot').style.background = MAP_ZONE_COLORS[zoneMapColor(info.type)];
  el('zone-detail-name').textContent = zone;
  let typeLine = typeLabel(info.type);
  if (info.tier) typeLine += ` · T${info.tier}`;
  el('zone-detail-type').textContent = typeLine;

  const conns = state.graph.connections
    .filter((c) => c.zone_a === zone || c.zone_b === zone)
    .sort((a, b) => new Date(a.expires_at) - new Date(b.expires_at));
  const chestTotal = Object.values(info.chests || {}).reduce((a, b) => a + b, 0);
  const crewHere = state.graph.presence.filter((p) => p.zone === zone).length
    + (ownZone() === zone ? 1 : 0);

  const chips = el('zone-detail-chips');
  chips.innerHTML = '';
  chips.appendChild(makeChip(plural(conns.length, 'n_exit', 'n_exits')));
  if (chestTotal) chips.appendChild(makeChip(plural(chestTotal, 'n_chest', 'n_chests')));
  if (crewHere) chips.appendChild(makeChip(t('n_crew_here', { n: crewHere }), true));

  renderPortals(zone, conns);
  renderZoneMap(info);
  renderZoneChests(info);
  renderZoneResources(info);

  el('zone-add-from-here').onclick = () => {
    el('add-from').value = zone;
    el('add-to').value = '';
    openAddDialog();
  };
}

function makeChip(text, crew) {
  const span = document.createElement('span');
  span.className = 'chip' + (crew ? ' crew' : '');
  span.textContent = text;
  return span;
}

function renderPortals(zone, conns) {
  const section = el('zone-portals-section');
  section.hidden = !conns.length;
  if (!conns.length) return;
  const box = el('zone-portals');
  box.innerHTML = '';
  for (const conn of conns) {
    const other = conn.zone_a === zone ? conn.zone_b : conn.zone_a;
    const otherInfo = state.zones.get(other.toLowerCase());
    const msLeft = new Date(conn.expires_at) - Date.now();

    const row = document.createElement('div');
    row.className = 'portal-row';

    const dot = document.createElement('span');
    dot.className = 'zone-dot';
    dot.style.background = otherInfo ? MAP_ZONE_COLORS[zoneMapColor(otherInfo.type)] : MAP_ZONE_COLORS.blue;

    const mid = document.createElement('div');
    mid.className = 'grow';
    const toEl = document.createElement('div');
    toEl.className = 'to';
    toEl.textContent = otherInfo && otherInfo.tier ? `${other} · T${otherInfo.tier}` : other;
    const kindEl = document.createElement('div');
    kindEl.className = 'kind';
    kindEl.textContent = conn.reported_by ? t('reported_by', { name: conn.reported_by }) : t('manually_added');
    mid.append(toEl, kindEl);

    const right = document.createElement('div');
    const leftEl = document.createElement('div');
    leftEl.className = 'left mono';
    leftEl.style.color = edgeColor(msLeft);
    leftEl.textContent = fmtTd(msLeft);
    const closesEl = document.createElement('div');
    closesEl.className = 'closes';
    const d = new Date(conn.expires_at);
    closesEl.textContent = t('closes_at', { time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` });
    right.append(leftEl, closesEl);

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = t('delete_connection_title');
    del.onclick = () => deleteConnection(conn);

    row.append(dot, mid, right, del);
    box.appendChild(row);
  }
}

function renderZoneMap(info) {
  const section = el('zone-map-section');
  section.hidden = !info.map_template;
  if (!info.map_template) return;
  const box = el('zone-map');
  box.innerHTML = '';
  box.style.backgroundImage = `url("${mapTemplateSrc(info.map_template)}")`;
  for (const marker of info.map_markers || []) {
    const icon = mapMarkerIcon(marker.kind);
    if (!icon) continue;
    const img = document.createElement('img');
    img.className = 'zone-map-icon' + (icon.big ? ' big' : '');
    img.src = icon.src;
    img.style.left = `${(marker.x / MAP_IMAGE_SIZE) * 100}%`;
    img.style.top = `${(marker.y / MAP_IMAGE_SIZE) * 100}%`;
    img.title = mapMarkerLabel(marker.kind);
    box.appendChild(img);
  }
}

function renderZoneChests(info) {
  const section = el('zone-chests-section');
  const chests = info.chests || {};
  const rows = CHEST_KINDS.filter((k) => chests[k]);
  section.hidden = !rows.length;
  if (!rows.length) return;
  const box = el('zone-chests');
  box.innerHTML = '';
  for (const kind of rows) {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.color = CHEST_COLORS[CHEST_COLOR_KEY[kind]];
    swatch.textContent = chestIsBig(kind) ? '◼' : '●';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = chestLabel(kind);
    const count = document.createElement('span');
    count.textContent = `×${chests[kind]}`;
    row.append(swatch, label, count);
    box.appendChild(row);
  }
}

function renderZoneResources(info) {
  const section = el('zone-resources-section');
  const spots = info.resource_spots || [];
  section.hidden = !spots.length;
  if (!spots.length) return;
  const box = el('zone-resources');
  box.innerHTML = '';
  for (const spot of spots) {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.color = RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888';
    swatch.textContent = '●';
    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = resourceLabel(spot.name);
    const count = document.createElement('span');
    count.textContent = `×${spot.count}`;
    row.append(swatch, label, count);
    box.appendChild(row);
  }
}

el('zone-detail-close').addEventListener('click', clearShown);

// --- connection mutation ---

async function deleteConnection(conn) {
  if (!confirm(t('delete_connection_confirm', { a: conn.zone_a, b: conn.zone_b }))) return;
  await api(
    `/rooms/${encodeURIComponent(state.room)}/connections?zone_a=${encodeURIComponent(conn.zone_a)}&zone_b=${encodeURIComponent(conn.zone_b)}`,
    { method: 'DELETE' },
  );
  refreshAll();
}

// --- add connection dialog ---

const PRESETS = [['30m', 30], ['1h', 60], ['3h', 180], ['6h', 360], ['12h', 720]];

function renderAddPresets() {
  const box = el('add-presets');
  box.innerHTML = '';
  const total = (Number(el('add-hours').value) || 0) * 60 + (Number(el('add-minutes').value) || 0);
  for (const [label, mins] of PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.className = total === mins ? 'on' : '';
    btn.onclick = () => {
      el('add-hours').value = Math.floor(mins / 60);
      el('add-minutes').value = mins % 60;
      renderAddPresets();
      updateClosesAt();
    };
    box.appendChild(btn);
  }
}

function updateClosesAt() {
  const hours = Number(el('add-hours').value) || 0;
  const minutes = Number(el('add-minutes').value) || 0;
  const total = hours * 60 + minutes;
  const d = new Date(Date.now() + total * 60000);
  el('add-closes-at').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  renderAddPresets();
}

el('add-hours').addEventListener('input', updateClosesAt);
el('add-minutes').addEventListener('input', updateClosesAt);

function openAddDialog() {
  el('add-error').textContent = '';
  if (!el('add-from').value) el('add-from').value = '';
  el('add-hours').value = 3;
  el('add-minutes').value = 0;
  el('add-room-name').textContent = state.room;
  updateClosesAt();
  el('add-connection-dialog').showModal();
  el('add-to').focus();
}

el('add-connection').addEventListener('click', () => {
  el('add-from').value = '';
  el('add-to').value = '';
  openAddDialog();
});
el('rail-add').addEventListener('click', () => {
  el('add-from').value = '';
  el('add-to').value = '';
  openAddDialog();
});

el('add-confirm').addEventListener('click', async (e) => {
  e.preventDefault();
  const a = state.zones.get(el('add-from').value.trim().toLowerCase());
  const b = state.zones.get(el('add-to').value.trim().toLowerCase());
  if (!a || !b) {
    el('add-error').textContent = t('pick_valid_zones');
    return;
  }
  if (a.name === b.name) {
    el('add-error').textContent = t('from_to_different');
    return;
  }
  const hours = Number(el('add-hours').value) || 0;
  const minutes = Number(el('add-minutes').value) || 0;
  const ms = (hours * 60 + minutes) * 60000;
  if (ms <= 0) {
    el('add-error').textContent = t('duration_positive');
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

// --- search overlay ---

// One swatch per chest kind / resource type present on the zone — a count
// of the same kind collapses to a single swatch plus a "×N" badge instead
// of repeating it, since the search row has nowhere near the room the
// graph's marker arc does to draw one dot per instance. Chests and
// resources are returned as separate groups so a separator can sit between
// them in the row.
function zoneMarkers(z) {
  const chests = [];
  for (const kind of CHEST_KINDS) {
    const count = (z.chests && z.chests[kind]) || 0;
    if (count) {
      chests.push({ glyph: chestIsBig(kind) ? '◼' : '●', color: CHEST_COLORS[CHEST_COLOR_KEY[kind]], count });
    }
  }
  const resources = [];
  for (const spot of z.resource_spots || []) {
    if (spot.count) {
      resources.push({ glyph: '●', color: RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888', count: spot.count });
    }
  }
  return { chests, resources };
}

function renderSearchResults(query) {
  const box = el('search-results');
  const q = query.trim().toLowerCase();
  if (!q) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const matches = [...state.zones.values()]
    .filter((z) => z.name.toLowerCase().includes(q))
    .slice(0, 8);
  box.innerHTML = '';
  if (!matches.length) {
    box.hidden = true;
    return;
  }
  for (const z of matches) {
    const row = document.createElement('div');
    row.className = 'search-result';
    const dot = document.createElement('span');
    dot.className = 'zone-dot';
    dot.style.background = MAP_ZONE_COLORS[zoneMapColor(z.type)];
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = z.name;
    const markers = document.createElement('span');
    markers.className = 'search-result-markers';
    const { chests, resources } = zoneMarkers(z);
    const appendMarker = ({ glyph, color, count }) => {
      const marker = document.createElement('span');
      marker.className = 'search-result-marker';
      const swatch = document.createElement('span');
      swatch.style.color = color;
      swatch.textContent = glyph;
      marker.appendChild(swatch);
      if (count > 1) {
        const badge = document.createElement('span');
        badge.className = 'count';
        badge.textContent = `×${count}`;
        marker.appendChild(badge);
      }
      markers.appendChild(marker);
    };
    chests.forEach(appendMarker);
    if (chests.length && resources.length) {
      const sep = document.createElement('span');
      sep.className = 'search-result-marker-sep';
      markers.appendChild(sep);
    }
    resources.forEach(appendMarker);
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = z.tier ? `T${z.tier}` : typeLabel(z.type);
    row.append(dot, name, markers, meta);
    row.onmousedown = (e) => {
      e.preventDefault();
      selectZone(z.name);
      el('zone-search').value = '';
      box.hidden = true;
    };
    box.appendChild(row);
  }
  box.hidden = false;
}

el('zone-search').addEventListener('input', (e) => renderSearchResults(e.target.value));
el('zone-search').addEventListener('focus', (e) => renderSearchResults(e.target.value));
el('zone-search').addEventListener('blur', () => {
  setTimeout(() => { el('search-results').hidden = true; }, 120);
});
el('zone-search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const first = el('search-results').querySelector('.search-result');
    if (first) first.dispatchEvent(new MouseEvent('mousedown'));
  } else if (e.key === 'Escape') {
    el('zone-search').value = '';
    el('search-results').hidden = true;
    el('zone-search').blur();
  }
});
el('rail-search').addEventListener('click', () => el('zone-search').focus());

// --- legend (static, derived from the real color constants) ---

function renderLegend() {
  const zoneRows = [
    ['blue', t('zone_blue')],
    ['yellow', t('zone_yellow')],
    ['red', t('zone_red')],
    ['black', t('zone_black')],
    ['road', t('zone_road')],
  ];
  const zonesBox = el('legend-zones');
  zonesBox.innerHTML = '';
  for (const [key, label] of zoneRows) {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = MAP_ZONE_COLORS[key];
    const text = document.createElement('span');
    text.textContent = label;
    row.append(dot, text);
    zonesBox.appendChild(row);
  }

  const edgeRows = [
    [edgeColor(61 * 60000), t('edge_60')],
    [edgeColor(30 * 60000), t('edge_20_60')],
    [edgeColor(10 * 60000), t('edge_soon')],
  ];
  const edgesBox = el('legend-edges');
  edgesBox.innerHTML = '';
  for (const [color, label] of edgeRows) {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const line = document.createElement('span');
    line.className = 'swatch-line';
    line.style.background = color;
    const text = document.createElement('span');
    text.textContent = label;
    row.append(line, text);
    edgesBox.appendChild(row);
  }

  el('legend-static-note').textContent = t('static_map_note');
  el('legend-static-note').title = t('static_map_note_detail');

  // Chests encode two independent things — colour (class) and shape
  // (size) — so they're taught as two separate mini-groups rather than
  // spelling out all six kind/size combinations.
  const legendRow = (box, glyph, color, label) => {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.color = color;
    swatch.textContent = glyph;
    const text = document.createElement('span');
    text.textContent = label;
    row.append(swatch, text);
    box.appendChild(row);
  };

  const chestColorsBox = el('legend-chest-colors');
  chestColorsBox.innerHTML = '';
  for (const [kind, label] of [['solo', t('chest_solo')], ['group', t('chest_group')], ['avalonian', t('chest_avalonian')]]) {
    legendRow(chestColorsBox, '●', CHEST_COLORS[CHEST_COLOR_KEY[kind]], label);
  }

  const chestShapesBox = el('legend-chest-shapes');
  chestShapesBox.innerHTML = '';
  legendRow(chestShapesBox, '●', 'var(--text-dim)', t('chest_shape_chest'));
  legendRow(chestShapesBox, '◼', 'var(--text-dim)', t('chest_shape_cathedral'));

  const resourcesBox = el('legend-resources');
  resourcesBox.innerHTML = '';
  for (const [name, color] of Object.entries(RESOURCE_COLORS)) {
    legendRow(resourcesBox, '●', color, resourceLabel(name));
  }
}

graphView = null; // assigned in startApp

async function startApp() {
  el('app').hidden = false;
  // Embedded in the agent dashboard's iframe (see setMapLink() in the agent's
  // app.js) — the dashboard already has its own topbar, so this page's would
  // just be a redundant second one stacked on top.
  if (new URLSearchParams(location.search).get('embed') === '1') {
    el('app').classList.add('embed');
  }
  updateRoomGate();

  graphView = new GraphView(el('graph-canvas'), {
    onSelect: (zone) => selectZone(zone),
    onDeleteEdge: (conn) => deleteConnection(conn),
  });

  el('rail-timers').classList.toggle('on', state.showLabels);
  el('rail-layers').classList.toggle('on', state.showAll);
  renderLegend();

  await loadZones();
  loadStaticGraph().then((g) => { staticGraph = g; render(); });
  await autoJoin();

  setInterval(render, 1000); // ticks countdowns/ages without a refetch
  setInterval(refreshAll, 20000); // fallback in case a websocket event was missed
}

document.addEventListener('i18nchange', () => {
  if (!graphView) return;
  renderLegend();
  render();
  if (state.room) setConnStatus(state.ws && state.ws.readyState === WebSocket.OPEN);
});

startApp();
