import {
  CHEST_KINDS, chestLabel, CHEST_COLORS, CHEST_COLOR_KEY, chestIsBig,
  RESOURCE_COLORS, resourceLabel, MAP_ZONE_COLORS, typeLabel, zoneMapColor,
  mapTemplateSrc, mapMarkerIcon, mapMarkerLabel, MAP_IMAGE_SIZE,
  STATIC_CAT_COLORS, staticCatLabel,
} from './constants.js';
import { t, plural } from './i18n.js';
import { loadStaticGraph } from './staticgraph.js';

const el = (id) => document.getElementById(id);

let zones = new Map(); // lower(name) -> zone dict

async function loadZones() {
  const res = await fetch('/zones');
  const data = await res.json();
  zones = new Map(data.zones.map((z) => [z.name.toLowerCase(), z]));
}

let staticGraph = { nodes: {}, anchors: [], nameIndex: new Map(), dist: {}, distHub: {}, hubCity: new Map() };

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

let currentZoneName = null;

function showDetail(zoneName) {
  const info = zones.get(zoneName.toLowerCase());
  const panel = el('lookup-detail');
  currentZoneName = zoneName;
  if (!info) { panel.hidden = true; return; }

  panel.innerHTML = '';
  panel.hidden = false;
  panel.scrollTop = 0;

  const header = document.createElement('div');
  header.className = 'zone-detail-header';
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
  const close = document.createElement('button');
  close.className = 'icon-btn';
  close.title = t('close');
  close.textContent = '×';
  close.onclick = () => { panel.hidden = true; };
  header.append(dot, titleBox, close);
  panel.appendChild(header);

  const chestTotal = Object.values(info.chests || {}).reduce((a, b) => a + b, 0);
  const resourceTotal = (info.resource_spots || []).reduce((a, s) => a + (s.count || 0), 0);
  const chips = document.createElement('div');
  chips.className = 'zone-detail-chips';
  if (chestTotal) chips.appendChild(makeChip(plural(chestTotal, 'n_chest', 'n_chests')));
  if (resourceTotal) chips.appendChild(makeChip(plural(resourceTotal, 'n_resource_spot', 'n_resource_spots')));
  if (!chestTotal && !resourceTotal) chips.appendChild(makeChip(t('nothing_tracked')));
  panel.appendChild(chips);

  if (info.map_template) {
    const section = document.createElement('div');
    section.id = 'zone-map-section';
    section.className = 'zone-section';
    const map = document.createElement('div');
    map.id = 'zone-map';
    map.className = 'zone-map';
    map.style.backgroundImage = `url("${mapTemplateSrc(info.map_template)}")`;
    for (const marker of info.map_markers || []) {
      const icon = mapMarkerIcon(marker.kind);
      if (!icon) continue;
      const img = document.createElement('img');
      img.className = 'zone-map-icon' + (icon.big ? ' big' : '');
      img.src = icon.src;
      img.style.left = `${(marker.x / MAP_IMAGE_SIZE) * 100}%`;
      img.style.top = `${(marker.y / MAP_IMAGE_SIZE) * 100}%`;
      img.title = mapMarkerLabel(marker.kind);
      map.appendChild(img);
    }
    section.appendChild(map);
    panel.appendChild(section);
  }

  const body = document.createElement('div');
  body.className = 'zone-detail-body';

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
      section.appendChild(kvRow('●', RESOURCE_COLORS[(spot.name || '').toLowerCase()] || '#888888', resourceLabel(spot.name), spot.count));
    }
    body.appendChild(section);
  }

  const nearby = renderNearbySection(info.name);
  if (nearby) body.appendChild(nearby);

  panel.appendChild(body);
}

// Only rendered when `zoneName` resolves to exactly one node in the static
// graph — a name shared by several distinct zones (e.g. "Smuggler's Den")
// can't be disambiguated from a name alone, so it's skipped rather than
// risk showing the wrong zone's neighbors.
function renderNearbySection(zoneName) {
  const { nodes: staticNodes, dist: staticDist, distHub: staticDistHub, nameIndex: staticNameIndex, hubCity } = staticGraph;
  const ids = staticNameIndex.get(zoneName.toLowerCase());
  if (!ids || ids.length !== 1) return null;
  const [id] = ids;
  const node = staticNodes[id];
  if (!node || !node.neighbors.length) return null;

  const section = document.createElement('div');
  section.className = 'zone-section';
  const title = document.createElement('div');
  title.className = 'floating-title';
  title.textContent = t('nearby_title');
  section.appendChild(title);

  const hopBox = document.createElement('div');
  hopBox.className = 'hop-callout';
  if (id in staticDist) {
    const d = staticDist[id];
    if (d === 0) {
      hopBox.textContent = t('this_is_a_hub', { name: hubCity.get(id) || node.name });
    } else {
      const hubName = hubCity.get(staticDistHub[id]);
      const num = document.createElement('span');
      num.className = 'hop-num mono';
      num.textContent = d;
      hopBox.appendChild(num);
      const label = document.createElement('span');
      label.className = 'hop-label';
      label.textContent = plural(d, 'n_hop_from', 'n_hops_from', { hub: hubName });
      hopBox.appendChild(label);
    }
  } else {
    hopBox.textContent = t('not_connected_to_hub');
  }
  section.appendChild(hopBox);

  const rows = document.createElement('div');
  rows.className = 'rows';
  for (const nbId of node.neighbors) {
    const nb = staticNodes[nbId];
    if (!nb) continue;
    const row = document.createElement('div');
    row.className = 'portal-row nearby-row';
    const dot = document.createElement('span');
    dot.className = 'zone-dot';
    dot.style.background = STATIC_CAT_COLORS[nb.cat];
    const textBox = document.createElement('div');
    textBox.className = 'grow';
    const to = document.createElement('div');
    to.className = 'to';
    to.textContent = nb.name;
    const kind = document.createElement('div');
    kind.className = 'kind';
    kind.textContent = nb.tier ? `${staticCatLabel(nb.cat, nb.q)} · T${nb.tier}` : staticCatLabel(nb.cat, nb.q);
    textBox.append(to, kind);
    row.append(dot, textBox);
    row.onmousedown = (e) => {
      e.preventDefault();
      showDetail(nb.name);
    };
    rows.appendChild(row);
  }
  section.appendChild(rows);
  return section;
}

el('lookup-search').addEventListener('input', (e) => {
  el('lookup-detail').hidden = true;
  renderResults(e.target.value);
});

document.addEventListener('i18nchange', () => renderResults(el('lookup-search').value));

loadZones().then(() => renderResults(el('lookup-search').value));
loadStaticGraph().then((g) => {
  staticGraph = g;
  if (currentZoneName && !el('lookup-detail').hidden) showDetail(currentZoneName);
});
