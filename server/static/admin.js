// Admin portal: asks for the admin token, then renders /admin/api/stats.
// Charts are hand-built SVG (the site has no build step or chart library):
// thin bars with rounded data-ends, a 2px gap between stacked segments, a
// legend whenever there's more than one series, a per-day hover tooltip, and
// the full numbers in a table view below. Every string from the server (room
// names especially) goes in via textContent, never as HTML.

const TOKEN_KEY = 'avalatte:adminToken';
const RANGE_KEY = 'avalatte:adminRange';
const REFRESH_MS = 60_000;

const el = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  days: Number(localStorage.getItem(RANGE_KEY)) || 30,
  timer: null,
};

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = (n) => Number(n).toLocaleString('en');

function dayLabel(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function ago(iso) {
  if (!iso) return '—';
  const secs = (Date.now() - new Date(iso).getTime()) / 1000;
  if (secs < 90) return 'just now';
  if (secs < 3600) return `${Math.round(secs / 60)} min ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)} h ago`;
  return `${Math.round(secs / 86400)} d ago`;
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
  return node;
}

// --- auth / loading ---

function showLogin(message) {
  clearInterval(state.timer);
  el('dashboard').hidden = true;
  el('admin-controls').hidden = true;
  el('login').hidden = false;
  el('login-error').textContent = message || '';
  el('token-input').focus();
}

async function load() {
  let resp;
  try {
    resp = await fetch(`/admin/api/stats?days=${state.days}`, {
      headers: { 'X-Avalatte-Admin-Token': state.token },
      cache: 'no-store',
    });
  } catch {
    el('updated-at').textContent = 'Server unreachable — retrying';
    return;
  }
  if (resp.status === 403) {
    sessionStorage.removeItem(TOKEN_KEY);
    state.token = '';
    showLogin('That token is wrong.');
    return;
  }
  if (resp.status === 429) {
    showLogin('Too many wrong attempts from here — wait a few minutes.');
    return;
  }
  if (resp.status === 404) {
    showLogin('The admin portal is disabled on this server (AVALATTE_ADMIN_TOKEN isn’t set).');
    return;
  }
  if (!resp.ok) {
    el('updated-at').textContent = `Couldn’t load stats (${resp.status})`;
    return;
  }
  const data = await resp.json();
  el('login').hidden = true;
  el('dashboard').hidden = false;
  el('admin-controls').hidden = false;
  render(data);
}

function start() {
  clearInterval(state.timer);
  load();
  state.timer = setInterval(load, REFRESH_MS);
}

el('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  state.token = el('token-input').value.trim();
  if (!state.token) return;
  sessionStorage.setItem(TOKEN_KEY, state.token);
  el('token-input').value = '';
  start();
});

el('signout-btn').addEventListener('click', () => {
  sessionStorage.removeItem(TOKEN_KEY);
  state.token = '';
  showLogin();
});

el('refresh-btn').addEventListener('click', load);

document.querySelectorAll('.range-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.days = Number(btn.dataset.days);
    localStorage.setItem(RANGE_KEY, String(state.days));
    load();
  });
});

// --- rendering ---

function tile(label, value, sub) {
  const t = make('div', 'tile');
  t.append(make('div', 'tile-label', label), make('div', 'tile-value', value));
  if (sub) t.append(make('div', 'tile-sub', sub));
  return t;
}

const sum = (days, pick) => days.reduce((acc, d) => acc + pick(d), 0);
const peak = (days, pick) => days.reduce((acc, d) => Math.max(acc, pick(d)), 0);

function render(data) {
  document.querySelectorAll('.range-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === state.days));
  el('updated-at').textContent = `Updated ${new Date(data.generated_at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}`;
  el('history-note').hidden = data.history_kept;
  el('range-heading').textContent = `Last ${state.days} days`;

  const days = data.days;
  const today = days[days.length - 1];

  const live = el('live-tiles');
  live.replaceChildren(
    tile('Open rooms', fmt(data.live.rooms)),
    tile('Map viewers', fmt(data.live.viewers), 'map pages open now'),
    tile('Players online', fmt(data.live.players_online), 'position updated in the last 5 min'),
    tile('Live portals', fmt(data.live.live_connections), 'across all open rooms'),
  );

  const agentCaptures = sum(days, (d) => d.captures_agent);
  const manual = sum(days, (d) => d.captures_web);
  const pageTotals = { home: 0, lookup: 0, map: 0, tutorial: 0 };
  for (const d of days) for (const k of Object.keys(pageTotals)) pageTotals[k] += d.pages[k];
  const visits = Object.values(pageTotals).reduce((a, b) => a + b, 0);
  const topPage = Object.entries(pageTotals).sort((a, b) => b[1] - a[1])[0];
  const distinctRooms = data.rooms.filter((r) => r.active_days > 0).length;

  el('range-tiles').replaceChildren(
    tile('Players today', fmt(today.players), `peak ${fmt(peak(days, (d) => d.players))} in a day`),
    tile('Portals recorded', fmt(agentCaptures + manual), `${fmt(agentCaptures)} by agent · ${fmt(manual)} by hand`),
    tile('Rooms used', fmt(distinctRooms), `peak ${fmt(peak(days, (d) => d.rooms))} in a day`),
    tile('Page visits', fmt(visits), visits ? `most: ${PAGE_LABELS[topPage[0]]}` : 'none yet'),
    tile('Wrong passwords', fmt(sum(days, (d) => d.auth_failures)), 'room and admin attempts'),
  );

  barChart(el('chart-players'), days, [{ label: 'Players', color: css('--series-1'), value: (d) => d.players }]);
  barChart(el('chart-rooms'), days, [{ label: 'Rooms', color: css('--series-1'), value: (d) => d.rooms }]);
  barChart(el('chart-captures'), days, [
    { label: 'Agent captures', color: css('--series-1'), value: (d) => d.captures_agent },
    { label: 'Manual adds', color: css('--series-2'), value: (d) => d.captures_web },
  ]);
  barChart(el('chart-pages'), days, ['home', 'lookup', 'map', 'tutorial'].map((page, i) => ({
    label: PAGE_LABELS[page],
    color: css(`--series-${i + 1}`),
    value: (d) => d.pages[page],
  })));
  barChart(el('chart-viewers'), days, [{ label: 'Peak viewers', color: css('--series-1'), value: (d) => d.peak_viewers }]);
  renderVersions(data.versions, data.today);
  renderRooms(data.rooms);
  renderDaysTable(days);
}

const PAGE_LABELS = { home: 'Home', lookup: 'Lookup', map: 'Map', tutorial: 'Tutorial' };

// --- bar chart ---

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

function barChart(container, days, series) {
  container.replaceChildren();
  const totals = days.map((d) => series.reduce((acc, s) => acc + s.value(d), 0));
  const maxTotal = Math.max(...totals);

  if (series.length > 1) {
    const legend = make('div', 'legend');
    for (const s of series) {
      const item = make('span', 'legend-item');
      const sw = make('span', 'legend-swatch');
      sw.style.background = s.color;
      item.append(sw, document.createTextNode(s.label));
      legend.append(item);
    }
    container.append(legend);
  }
  if (maxTotal === 0) {
    container.append(make('div', 'chart-empty', 'No activity in this range yet.'));
    return;
  }

  const W = 560;
  const H = 190;
  const M = { top: 8, right: 6, bottom: 22, left: 34 };
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  const step = niceStep(Math.max(1, maxTotal / 4));
  const top = Math.max(step, Math.ceil(maxTotal / step) * step);
  const y = (v) => M.top + plotH - (v / top) * plotH;
  const band = plotW / days.length;
  const barW = Math.max(2, Math.min(18, band * 0.62));

  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map((s) => s.label).join(', ') });

  for (let v = 0; v <= top; v += step) {
    root.append(svg('line', { class: 'grid-line', x1: M.left, x2: W - M.right, y1: y(v), y2: y(v) }));
    const label = svg('text', { class: 'axis-label', x: M.left - 6, y: y(v) + 3.5, 'text-anchor': 'end' });
    label.textContent = fmt(v);
    root.append(label);
  }

  const labelEvery = Math.max(1, Math.ceil(days.length / 6));
  days.forEach((d, i) => {
    const cx = M.left + band * i + band / 2;
    if (i % labelEvery === 0 || i === days.length - 1) {
      if (i === days.length - 1 || days.length - 1 - i >= labelEvery / 2) {
        const label = svg('text', { class: 'axis-label', x: cx, y: H - 6, 'text-anchor': 'middle' });
        label.textContent = dayLabel(d.day);
        root.append(label);
      }
    }

    // Stacked from the baseline up; only the topmost segment gets rounded
    // corners, and segments are separated by a 2px gap in the surface colour.
    const segments = series.map((s) => ({ color: s.color, v: s.value(d) })).filter((s) => s.v > 0);
    let base = 0;
    segments.forEach((seg, j) => {
      const y0 = y(base);
      const y1 = y(base + seg.v);
      base += seg.v;
      const gap = j > 0 ? 2 : 0;
      const h = Math.max(1, y0 - y1 - gap);
      const x = cx - barW / 2;
      const isTop = j === segments.length - 1;
      const r = isTop ? Math.min(4, barW / 2, h) : 0;
      const yTop = y0 - gap - h;
      const d0 = `M${x},${y0 - gap} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${y0 - gap} Z`;
      root.append(svg('path', { d: d0, fill: seg.color }));
    });

    // Hit target: the whole day column, not just the (often tiny) bar.
    const hit = svg('rect', { class: 'hit', x: M.left + band * i, y: M.top, width: band, height: plotH });
    hit.addEventListener('mousemove', (e) => showTooltip(e, d, series, totals[i]));
    hit.addEventListener('mouseleave', hideTooltip);
    root.append(hit);
  });

  container.append(root);
}

function showTooltip(e, day, series, total) {
  const tip = el('chart-tooltip');
  tip.replaceChildren(make('div', 'tt-title', dayLabel(day.day)));
  for (const s of series) {
    const row = make('div', 'tt-row');
    const sw = make('span', 'legend-swatch');
    sw.style.background = s.color;
    row.append(sw, document.createTextNode(s.label), make('span', 'tt-value', fmt(s.value(day))));
    tip.append(row);
  }
  if (series.length > 1) {
    const row = make('div', 'tt-row tt-total');
    row.append(document.createTextNode('Total'), make('span', 'tt-value', fmt(total)));
    tip.append(row);
  }
  tip.hidden = false;
  const pad = 14;
  const { width, height } = tip.getBoundingClientRect();
  const left = e.clientX + pad + width > window.innerWidth ? e.clientX - pad - width : e.clientX + pad;
  const topPos = Math.min(e.clientY + pad, window.innerHeight - height - 8);
  tip.style.left = `${left}px`;
  tip.style.top = `${topPos}px`;
}

function hideTooltip() {
  el('chart-tooltip').hidden = true;
}

// --- versions / tables ---

function renderVersions(versions, today) {
  const box = el('chart-versions');
  box.replaceChildren();
  el('versions-sub').textContent = versions.day === today
    ? 'Players by agent version, today'
    : `Players by agent version, ${dayLabel(versions.day)} (nobody has pushed yet today)`;
  if (!versions.counts.length) {
    box.append(make('div', 'chart-empty', 'No agent activity recorded yet.'));
    return;
  }
  const max = Math.max(...versions.counts.map((v) => v.players));
  const list = make('div', 'vbars');
  for (const v of versions.counts) {
    const row = make('div', 'vbar');
    const label = v.version === 'unknown' ? 'older agents' : `v${v.version}`;
    const track = make('div', 'vbar-track');
    const fill = make('div', 'vbar-fill');
    fill.style.width = `${(v.players / max) * 100}%`;
    track.append(fill);
    row.append(make('span', 'vbar-label', label), track, make('span', 'vbar-value', fmt(v.players)));
    row.querySelector('.vbar-label').title = v.version === 'unknown'
      ? 'Agents from before versions were reported (pre-0.2.0)'
      : label;
    list.append(row);
  }
  box.append(list);
}

function renderRooms(rooms) {
  const body = el('rooms-table').querySelector('tbody');
  body.replaceChildren();
  el('rooms-empty').hidden = rooms.length > 0;
  el('rooms-table').hidden = rooms.length === 0;
  for (const r of rooms) {
    const tr = make('tr');
    const name = make('td');
    name.append(make('span', 'room-name', r.room));
    const status = make('td');
    const badge = make('span', `status ${r.live ? 'open' : 'closed'}`);
    badge.append(make('span', 'status-dot'), document.createTextNode(r.live ? 'Open' : 'Closed'));
    status.append(badge);
    const num = (v) => make('td', 'num', v === null || v === undefined ? '—' : fmt(v));
    tr.append(
      name,
      status,
      num(r.live ? r.live.viewers : null),
      num(r.live ? r.live.players_online : null),
      num(r.live ? r.live.live_connections : null),
      num(r.captures),
      num(r.manual),
      num(r.deletes),
      num(r.peak_daily_players),
      num(r.active_days),
      make('td', '', ago(r.last_seen)),
    );
    body.append(tr);
  }
}

function renderDaysTable(days) {
  const body = el('days-table').querySelector('tbody');
  body.replaceChildren();
  for (const d of [...days].reverse()) {
    const tr = make('tr');
    tr.append(make('td', '', d.day));
    for (const v of [
      d.players, d.rooms, d.captures_agent, d.captures_web, d.deletes, d.presence,
      d.rooms_created, d.peak_viewers, d.auth_failures,
      d.pages.home, d.pages.lookup, d.pages.map, d.pages.tutorial,
    ]) tr.append(make('td', 'num', fmt(v)));
    body.append(tr);
  }
}

// --- boot ---

if (state.token) start();
else showLogin();
