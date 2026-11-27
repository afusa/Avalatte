// Canvas port of avalatte/ui/app.py's GraphView: animated radial map with
// pan/zoom, chest/resource/party markers, and click-to-select /
// right-click-to-delete edges.

import {
  BG, NODE_BORDER, CENTER_BORDER, CENTER_HALO, TEXT, TEXT_DIM,
  MAP_ZONE_COLORS, CHEST_COLORS, RESOURCE_COLORS, YOU_HERE, STATIC_CAT_COLORS,
  CHEST_KINDS, CHEST_COLOR_KEY, chestIsBig,
  playerColor, fmtTd, fmtAge, edgeColor, zoneMapColor,
} from './constants.js';
import { t, plural } from './i18n.js';

const NODE_R = 11;
const CENTER_R = 15;
const EASE = 0.28;
const SETTLED = 0.5;
// Radius (world units) of the static-connections "satellite" ring drawn
// around a live zone that also happens to be a Royal/Outlands zone — small
// on purpose, a fringe of context rather than a second graph to read.
const STATIC_SATELLITE_R = 60;

export class GraphView {
  constructor(canvas, { onSelect, onDeleteEdge } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelect = onSelect || (() => {});
    this.onDeleteEdge = onDeleteEdge || (() => {});

    this.center = '';
    this.ownZone = '';
    this.party = []; // [{player_name, zone, updated_at}]
    this.connections = []; // [{zone_a, zone_b, expires_at}]
    this.zones = new Map(); // lower(name) -> zone detail dict
    // Static Royal/Outlands context around live zones — see
    // app.js's buildStaticOverlay(). Null when nothing matched.
    this.staticOverlay = null;

    this.targets = {}; // zone -> [x, y]
    this.pos = {}; // zone -> [x, y], eased toward targets
    this._needsFit = false;
    this.userMoved = false;

    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.showLabels = true;

    this._hitRegions = []; // rebuilt each draw: {kind, shape, x, y, r, tooltip, data}
    this._tooltipEl = document.createElement('div');
    this._tooltipEl.className = 'graph-tooltip';
    this._tooltipEl.hidden = true;
    canvas.parentElement.appendChild(this._tooltipEl);

    this._bindEvents();
    this._resizeToParent();
    window.addEventListener('resize', () => this._resizeToParent());
    requestAnimationFrame(this._tick.bind(this));
  }

  // --- public API ---

  setData({ center, ownZone, party, connections, zones, positions, staticOverlay = null }) {
    const prevKeys = Object.keys(this.targets).sort().join(',');
    const nextKeys = Object.keys(positions).sort().join(',');
    const nodeSetChanged = prevKeys !== nextKeys || center !== this.center;

    this.center = center;
    this.ownZone = ownZone;
    this.party = party;
    this.connections = connections;
    this.zones = zones;
    this.targets = positions;
    this.staticOverlay = staticOverlay;

    for (const zone of Object.keys(positions)) {
      if (!(zone in this.pos)) {
        this.pos[zone] = this.pos[center] ? [...this.pos[center]] : [0, 0];
      }
    }
    for (const zone of Object.keys(this.pos)) {
      if (!(zone in positions)) delete this.pos[zone];
    }

    if (nodeSetChanged) this._needsFit = true;
    this._draw();
  }

  resetView() {
    this.userMoved = false;
    this._fit();
    this._draw();
  }

  setShowLabels(show) {
    this.showLabels = show;
    this._draw();
  }

  zoomBy(factor) {
    const dpr = window.devicePixelRatio || 1;
    const cx = this.canvas.width / dpr / 2, cy = this.canvas.height / dpr / 2;
    const [wx, wy] = this._screenToWorld(cx, cy);
    this.scale *= factor;
    const [nsx, nsy] = this._worldToScreen(wx, wy);
    this.offsetX += cx - nsx;
    this.offsetY += cy - nsy;
    this.userMoved = true;
    this._draw();
  }

  // --- animation ---

  _tick() {
    let moved = false;
    for (const [zone, [tx, ty]] of Object.entries(this.targets)) {
      const [x, y] = this.pos[zone] || [tx, ty];
      const dx = tx - x, dy = ty - y;
      if (Math.abs(dx) < SETTLED && Math.abs(dy) < SETTLED) {
        if (x !== tx || y !== ty) {
          this.pos[zone] = [tx, ty];
          moved = true;
        }
        continue;
      }
      this.pos[zone] = [x + dx * EASE, y + dy * EASE];
      moved = true;
    }
    if (moved) {
      this._draw();
    } else if (this._needsFit) {
      if (!this.userMoved) this._fit();
      this._needsFit = false;
    }
    requestAnimationFrame(this._tick.bind(this));
  }

  _resizeToParent() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    this._draw();
  }

  _fit() {
    const zones = Object.keys(this.pos);
    if (!zones.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const z of zones) {
      const [x, y] = this.pos[z];
      minX = Math.min(minX, x - 60); maxX = Math.max(maxX, x + 60);
      minY = Math.min(minY, y - 60); maxY = Math.max(maxY, y + 60);
    }
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr, h = this.canvas.height / dpr;
    const boxW = Math.max(1, maxX - minX), boxH = Math.max(1, maxY - minY);
    this.scale = Math.min(w / boxW, h / boxH);
    this.offsetX = w / 2 - ((minX + maxX) / 2) * this.scale;
    this.offsetY = h / 2 - ((minY + maxY) / 2) * this.scale;
  }

  // --- coordinate transforms ---

  _worldToScreen(x, y) {
    return [x * this.scale + this.offsetX, y * this.scale + this.offsetY];
  }

  _screenToWorld(px, py) {
    return [(px - this.offsetX) / this.scale, (py - this.offsetY) / this.scale];
  }

  _canvasPoint(evt) {
    const rect = this.canvas.getBoundingClientRect();
    return [evt.clientX - rect.left, evt.clientY - rect.top];
  }

  // --- drawing ---

  _draw() {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width / dpr, this.canvas.height / dpr);

    this._hitRegions = [];

    if (!Object.keys(this.pos).length) {
      ctx.fillStyle = TEXT_DIM;
      ctx.font = '14px Barlow, "Segoe UI", sans-serif';
      const msg = this.connections.length
        ? t('graph_empty_filtered')
        : t('graph_empty');
      msg.split('\n').forEach((line, i) => ctx.fillText(line, 20, 30 + i * 20));
      ctx.restore();
      return;
    }

    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    this._drawStaticSatellites(ctx);
    this._drawEdges(ctx);
    this._drawNodes(ctx);
    this._drawHopLabels(ctx);

    ctx.restore();
  }

  // --- static Royal/Outlands overlay ---
  //
  // A light fringe of context around any live zone that's also a real
  // static zone: its direct static neighbors, faded, plus (for whichever
  // matched zone sits closest to a named hub) a running "N hops from
  // <hub>" callout — the fastest way back to safety from what's on screen.

  _drawStaticSatellites(ctx) {
    if (!this.staticOverlay) return;
    for (const [liveZone, satellites] of Object.entries(this.staticOverlay.satellites)) {
      const base = this.pos[liveZone];
      if (!base) continue;
      const n = satellites.length;
      satellites.forEach((sat, i) => {
        const angle = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const sx = base[0] + STATIC_SATELLITE_R * Math.cos(angle);
        const sy = base[1] + STATIC_SATELLITE_R * Math.sin(angle);
        ctx.strokeStyle = MAP_ZONE_COLORS.road;
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = 1.2 / this.scale;
        ctx.beginPath();
        ctx.moveTo(base[0], base[1]);
        ctx.lineTo(sx, sy);
        ctx.stroke();

        ctx.globalAlpha = 0.6;
        ctx.fillStyle = STATIC_CAT_COLORS[sat.cat] || STATIC_CAT_COLORS.safe;
        ctx.strokeStyle = NODE_BORDER;
        ctx.lineWidth = 1 / this.scale;
        ctx.beginPath();
        ctx.arc(sx, sy, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = TEXT_DIM;
        ctx.font = `${11 / this.scale}px Barlow, "Segoe UI", sans-serif`;
        ctx.fillText(sat.name, sx + 9 / this.scale, sy + 3 / this.scale);
        ctx.globalAlpha = 1;
      });
    }
  }

  _drawHopLabels(ctx) {
    const hopLabels = this.staticOverlay && this.staticOverlay.hopLabels;
    if (!hopLabels) return;

    for (const [liveZone, info] of Object.entries(hopLabels)) {
      const base = this.pos[liveZone];
      if (!base) continue;

      const label = info.hops === 0
        ? t('this_is_a_hub', { name: info.hubName })
        : plural(info.hops, 'n_hop_from', 'n_hops_from', { hub: info.hubName });

      const radius = liveZone === this.center ? CENTER_R : NODE_R;
      ctx.font = `600 ${12 / this.scale}px Barlow, "Segoe UI", sans-serif`;
      const metrics = ctx.measureText(label);
      const lx = base[0] - metrics.width / 2;
      const ly = base[1] - radius / this.scale - 14 / this.scale;

      ctx.fillStyle = 'rgba(20,17,14,0.92)';
      ctx.fillRect(lx - 6 / this.scale, ly - 14 / this.scale, metrics.width + 12 / this.scale, 19 / this.scale);
      ctx.strokeStyle = CENTER_BORDER;
      ctx.lineWidth = 1 / this.scale;
      ctx.strokeRect(lx - 6 / this.scale, ly - 14 / this.scale, metrics.width + 12 / this.scale, 19 / this.scale);
      ctx.fillStyle = CENTER_BORDER;
      ctx.fillText(label, lx, ly);
    }
  }

  _drawEdges(ctx) {
    const now = Date.now();
    for (const conn of this.connections) {
      const a = this.pos[conn.zone_a], b = this.pos[conn.zone_b];
      if (!a || !b) continue;
      const msLeft = new Date(conn.expires_at).getTime() - now;
      const color = edgeColor(msLeft);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 / this.scale;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();

      if (this.showLabels) {
        ctx.fillStyle = color;
        ctx.font = `${9 / this.scale}px "JetBrains Mono", monospace`;
        ctx.fillText(fmtTd(msLeft), (a[0] + b[0]) / 2 + 4 / this.scale, (a[1] + b[1]) / 2 - 6 / this.scale);
      }

      this._hitRegions.push({
        kind: 'edge', shape: 'segment', x1: a[0], y1: a[1], x2: b[0], y2: b[1],
        tooltip: `${conn.zone_a} ↔ ${conn.zone_b}\n${t('right_click_delete')}`, data: conn,
      });
    }
  }

  _drawNodes(ctx) {
    for (const [zone, [x, y]] of Object.entries(this.pos)) {
      const isCenter = zone === this.center;
      const radius = isCenter ? CENTER_R : NODE_R;
      const info = this.zones.get(zone.toLowerCase());
      const color = info ? MAP_ZONE_COLORS[zoneMapColor(info.type)] : MAP_ZONE_COLORS.blue;

      if (isCenter) {
        ctx.strokeStyle = CENTER_HALO;
        ctx.lineWidth = 4 / this.scale;
        ctx.beginPath();
        ctx.arc(x, y, radius + 6, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = color;
      ctx.strokeStyle = isCenter ? CENTER_BORDER : NODE_BORDER;
      ctx.lineWidth = (isCenter ? 3 : 1.5) / this.scale;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      this._hitRegions.push({ kind: 'node', shape: 'circle', x, y, r: radius, tooltip: zone, data: zone });

      const hasResourceRow = this._drawZoneMarkers(ctx, zone, x, y, radius, info);
      this._drawPlayerPresence(ctx, zone, x, y, radius);

      const label = info && info.tier ? `${zone} · T${info.tier}` : zone;
      const labelSize = isCenter ? 15 : 13;
      ctx.font = `${isCenter ? '600 ' : '500 '}${labelSize / this.scale}px Barlow, "Segoe UI", sans-serif`;
      const metrics = ctx.measureText(label);
      const lx = x - metrics.width / 2;
      const ly = y + radius / this.scale + 4 / this.scale + (hasResourceRow ? 14 / this.scale : 0) + labelSize / this.scale;

      ctx.fillStyle = 'rgba(20,17,14,0.85)';
      ctx.fillRect(
        lx - 4 / this.scale,
        ly - (labelSize + 4) / this.scale,
        metrics.width + 8 / this.scale,
        (labelSize + 6) / this.scale,
      );
      ctx.fillStyle = isCenter ? TEXT : TEXT_DIM;
      ctx.fillText(label, lx, ly);
    }
  }

  _drawMarkerArc(ctx, items, x, y, nodeR, centerAngle) {
    const step = (24 * Math.PI) / 180;
    const start = centerAngle - (step * (items.length - 1)) / 2;
    const ringR = nodeR / this.scale + 11 / this.scale;
    items.forEach(([color, big, tooltip], i) => {
      const angle = start + i * step;
      const mx = x + ringR * Math.cos(angle);
      const my = y + ringR * Math.sin(angle);
      ctx.fillStyle = color;
      ctx.strokeStyle = '#0f0d0b';
      ctx.lineWidth = 1.2 / this.scale;
      if (big) {
        const size = 9 / this.scale;
        ctx.fillRect(mx - size / 2, my - size / 2, size, size);
        ctx.strokeRect(mx - size / 2, my - size / 2, size, size);
        this._hitRegions.push({ kind: 'marker', shape: 'circle', x: mx, y: my, r: size / 2, tooltip });
      } else {
        const r = 3.4 / this.scale;
        ctx.beginPath();
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        this._hitRegions.push({ kind: 'marker', shape: 'circle', x: mx, y: my, r, tooltip });
      }
    });
  }

  _drawZoneMarkers(ctx, zone, x, y, nodeR, info) {
    if (!info) return false;
    const chests = [];
    for (const kind of CHEST_KINDS) {
      const n = (info.chests && info.chests[kind]) || 0;
      for (let i = 0; i < n; i++) {
        chests.push([CHEST_COLORS[CHEST_COLOR_KEY[kind]], chestIsBig(kind), t('chest_tooltip', { zone })]);
      }
    }
    if (chests.length) this._drawMarkerArc(ctx, chests, x, y, nodeR, -Math.PI / 2);

    const resources = [];
    for (const spot of info.resource_spots || []) {
      for (let i = 0; i < spot.count; i++) {
        const color = RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888';
        resources.push([color, false, `${spot.name} — ${zone}`]);
      }
    }
    if (resources.length) this._drawMarkerArc(ctx, resources, x, y, nodeR, Math.PI / 2);
    return resources.length > 0;
  }

  _drawPlayerPresence(ctx, zone, x, y, nodeR) {
    if (zone === this.ownZone) {
      const ringR = nodeR / this.scale + 3 / this.scale;
      ctx.strokeStyle = YOU_HERE;
      ctx.lineWidth = 2.5 / this.scale;
      ctx.beginPath();
      ctx.arc(x, y, ringR, 0, Math.PI * 2);
      ctx.stroke();
      this._hitRegions.push({ kind: 'marker', shape: 'circle', x, y, r: ringR, tooltip: t('you_are_here') });
    }

    const here = this.party.filter((p) => p.zone === zone);
    if (!here.length) return;
    const items = here.map((p) => [
      playerColor(p.player_name),
      false,
      `${p.player_name || '?'} — ${zone} (${fmtAge(Date.now() - new Date(p.updated_at).getTime())})`,
    ]);
    this._drawMarkerArc(ctx, items, x, y, nodeR, Math.PI);
  }

  // --- interaction ---

  _bindEvents() {
    const canvas = this.canvas;
    let dragStart = null;

    canvas.addEventListener('wheel', (evt) => {
      evt.preventDefault();
      const factor = evt.deltaY < 0 ? 1.15 : 1 / 1.15;
      const [px, py] = this._canvasPoint(evt);
      const [wx, wy] = this._screenToWorld(px, py);
      this.scale *= factor;
      const [nsx, nsy] = this._worldToScreen(wx, wy);
      this.offsetX += px - nsx;
      this.offsetY += py - nsy;
      this.userMoved = true;
      this._draw();
    }, { passive: false });

    canvas.addEventListener('mousedown', (evt) => {
      if (evt.button !== 0) return;
      dragStart = { x: evt.clientX, y: evt.clientY, offsetX: this.offsetX, offsetY: this.offsetY, moved: false };
    });

    window.addEventListener('mousemove', (evt) => {
      if (dragStart) {
        const dx = evt.clientX - dragStart.x, dy = evt.clientY - dragStart.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragStart.moved = true;
        if (dragStart.moved) {
          this.offsetX = dragStart.offsetX + dx;
          this.offsetY = dragStart.offsetY + dy;
          this.userMoved = true;
          this._draw();
        }
      }
      this._updateTooltip(evt);
    });

    window.addEventListener('mouseup', (evt) => {
      if (dragStart && !dragStart.moved) {
        const [px, py] = this._canvasPoint(evt);
        const hit = this._hitAt(px, py, 'node');
        if (hit) this.onSelect(hit.data);
      }
      dragStart = null;
    });

    canvas.addEventListener('contextmenu', (evt) => {
      evt.preventDefault();
      const [px, py] = this._canvasPoint(evt);
      const hit = this._hitAt(px, py, 'edge');
      if (hit) this.onDeleteEdge(hit.data);
    });

    canvas.addEventListener('mouseleave', () => {
      this._tooltipEl.hidden = true;
    });
  }

  _updateTooltip(evt) {
    const [px, py] = this._canvasPoint(evt);
    const hit = this._hitAt(px, py);
    if (!hit) {
      this._tooltipEl.hidden = true;
      return;
    }
    this._tooltipEl.textContent = hit.tooltip;
    this._tooltipEl.style.left = `${px + 14}px`;
    this._tooltipEl.style.top = `${py + 14}px`;
    this._tooltipEl.hidden = false;
  }

  _hitAt(px, py, onlyKind) {
    const [wx, wy] = this._screenToWorld(px, py);
    // Later-drawn regions (markers, nodes) are checked first — reverse order
    // matches visual stacking, so a marker sitting on top of an edge wins.
    for (let i = this._hitRegions.length - 1; i >= 0; i--) {
      const r = this._hitRegions[i];
      if (onlyKind && r.kind !== onlyKind) continue;
      if (r.shape === 'circle') {
        const d = Math.hypot(wx - r.x, wy - r.y);
        if (d <= r.r + 2 / this.scale) return r;
      } else if (r.shape === 'segment') {
        const d = this._distToSegment(wx, wy, r.x1, r.y1, r.x2, r.y2);
        if (d <= 6 / this.scale) return r;
      }
    }
    return null;
  }

  _distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = x1 + t * dx, cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  }
}
