import {
  CHEST_KINDS, chestLabel, CHEST_COLORS, CHEST_COLOR_KEY, chestIsBig,
  RESOURCE_COLORS, MAP_ZONE_COLORS, typeLabel, zoneMapColor,
} from './constants.js';
import { t, plural } from './i18n.js';

const el = (id) => document.getElementById(id);

let zones = new Map(); // lower(name) -> zone dict

async function loadZones() {
  const res = await fetch('/zones');
  const data = await res.json();
  zones = new Map(data.zones.map((z) => [z.name.toLowerCase(), z]));
}

// Same grouping as the Map page's search overlay: one swatch per chest kind
// / resource type present, collapsed to a single swatch + "×N" badge.
function zoneMarkers(z) {
  const chests = [];
  for (const kind of CHEST_KINDS) {
    const count = (z.chests && z.chests[kind]) || 0;
    if (count) chests.push({ glyph: chestIsBig(kind) ? '◼' : '●', color: CHEST_COLORS[CHEST_COLOR_KEY[kind]], count });
  }
  const resources = [];
  for (const spot of z.resource_spots || []) {
    if (spot.count) resources.push({ glyph: '●', color: RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888', count: spot.count });
  }
  return { chests, resources };
}

function renderResults(query) {
  const box = el('lookup-results');
  const hint = el('lookup-hint');
  const empty = el('lookup-empty');
  const q = query.trim().toLowerCase();
  box.innerHTML = '';

  if (!q) {
    hint.hidden = false;
    empty.hidden = true;
    return;
  }
  hint.hidden = true;

  const matches = [...zones.values()].filter((z) => z.name.toLowerCase().includes(q)).slice(0, 20);
  empty.hidden = matches.length > 0;
  if (!matches.length) return;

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
      showDetail(z.name);
    };
    box.appendChild(row);
  }
}

function makeChip(text) {
  const span = document.createElement('span');
  span.className = 'chip';
  span.textContent = text;
  return span;
}

function kvRow(swatchGlyph, swatchColor, label, count) {
  const row = document.createElement('div');
  row.className = 'kv-row';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.color = swatchColor;
  swatch.textContent = swatchGlyph;
  const lbl = document.createElement('span');
  lbl.className = 'grow';
  lbl.textContent = label;
  const cnt = document.createElement('span');
  cnt.textContent = `×${count}`;
  row.append(swatch, lbl, cnt);
  return row;
}

function showDetail(zoneName) {
  const info = zones.get(zoneName.toLowerCase());
  const panel = el('lookup-detail');
  if (!info) { panel.hidden = true; return; }

  panel.innerHTML = '';
  panel.hidden = false;

  const card = document.createElement('div');
  card.className = 'panel';

  const header = document.createElement('div');
  header.className = 'lookup-detail-header';
  const dot = document.createElement('span');
  dot.className = 'zone-dot';
  dot.style.background = MAP_ZONE_COLORS[zoneMapColor(info.type)];
  const titleBox = document.createElement('div');
  titleBox.className = 'grow';
  const nameEl = document.createElement('div');
  nameEl.className = 'zone-detail-name';
  nameEl.textContent = info.name;
  const typeEl = document.createElement('div');
  typeEl.className = 'zone-detail-type';
  typeEl.textContent = info.tier ? `${typeLabel(info.type)} · T${info.tier}` : typeLabel(info.type);
  titleBox.append(nameEl, typeEl);
  header.append(dot, titleBox);
  card.appendChild(header);

  const chestTotal = Object.values(info.chests || {}).reduce((a, b) => a + b, 0);
  const resourceTotal = (info.resource_spots || []).reduce((a, s) => a + (s.count || 0), 0);
  const chips = document.createElement('div');
  chips.className = 'zone-detail-chips';
  if (chestTotal) chips.appendChild(makeChip(plural(chestTotal, 'n_chest', 'n_chests')));
  if (resourceTotal) chips.appendChild(makeChip(plural(resourceTotal, 'n_resource_spot', 'n_resource_spots')));
  if (!chestTotal && !resourceTotal) chips.appendChild(makeChip(t('nothing_tracked')));
  card.appendChild(chips);

  const body = document.createElement('div');
  body.className = 'zone-detail-body';
  body.style.padding = '4px 0 0';

  const chestRows = CHEST_KINDS.filter((k) => (info.chests || {})[k]);
  if (chestRows.length) {
    const section = document.createElement('div');
    section.className = 'zone-section';
    const title = document.createElement('div');
    title.className = 'floating-title';
    title.textContent = t('chests');
    section.appendChild(title);
    for (const kind of chestRows) {
      section.appendChild(kvRow(chestIsBig(kind) ? '◼' : '●', CHEST_COLORS[CHEST_COLOR_KEY[kind]], chestLabel(kind), info.chests[kind]));
    }
    body.appendChild(section);
  }

  const spots = info.resource_spots || [];
  if (spots.length) {
    const section = document.createElement('div');
    section.className = 'zone-section';
    const title = document.createElement('div');
    title.className = 'floating-title';
    title.textContent = t('resources');
    section.appendChild(title);
    for (const spot of spots) {
      section.appendChild(kvRow('●', RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888', spot.name, spot.count));
    }
    body.appendChild(section);
  }

  card.appendChild(body);
  panel.appendChild(card);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

el('lookup-search').addEventListener('input', (e) => {
  el('lookup-detail').hidden = true;
  renderResults(e.target.value);
});

document.addEventListener('i18nchange', () => renderResults(el('lookup-search').value));

loadZones().then(() => renderResults(el('lookup-search').value));
