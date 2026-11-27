// Colors/labels ported from avalatte/ui/app.py and avalatte/zones.py, so the
// web page matches the (now-retired) desktop app's visual language exactly.

import { t } from './i18n.js';

export const BG = '#0f0d0b';
export const NODE_BORDER = '#4a3d29';
export const CENTER_BORDER = '#e6c98b';
export const CENTER_HALO = 'rgba(230,201,139,0.30)';
export const TEXT = '#e8e0d1';
export const TEXT_DIM = '#8d8272';

export const MAP_ZONE_COLORS = {
  blue: '#4a78c4',
  yellow: '#c9a63e',
  red: '#b6473f',
  black: '#55525f',
  road: '#c98a4b',
};

export const CHEST_COLORS = { green: '#4caf6d', blue: '#4a90d9', gold: '#e0b13c' };

export const RESOURCE_COLORS = {
  fiber: '#c3d94e',
  hide: '#d1795c',
  wood: '#96612f',
  ore: '#6d93b8',
  rock: '#a8b0b8',
};

export const PLAYER_PALETTE = [
  '#b07cf0', '#f07cc4', '#7cf0e0', '#f0a67c', '#9adf5c', '#7cb0f0', '#f0e07c', '#e07c9a',
];
export const YOU_HERE = '#43e0c5';

export const CHEST_KINDS = ['avalonian_big', 'avalonian', 'group_big', 'group', 'solo_big', 'solo'];
const CHEST_LABEL_KEYS = {
  avalonian_big: 'chest_avalonian_big',
  avalonian: 'chest_avalonian_reg',
  group_big: 'chest_group_big',
  group: 'chest_group_reg',
  solo_big: 'chest_solo_big',
  solo: 'chest_solo_reg',
};
export function chestLabel(kind) {
  return t(CHEST_LABEL_KEYS[kind]);
}
export const CHEST_COLOR_KEY = {
  solo: 'green', solo_big: 'green',
  group: 'blue', group_big: 'blue',
  avalonian: 'gold', avalonian_big: 'gold',
};
export function chestIsBig(kind) {
  return kind.endsWith('_big');
}

// resource_spots entries carry the raw marker name ("Ore", "Wood", ...) from
// zonedata.RESOURCE_MARKERS, which is English-only — translate for display.
export function resourceLabel(name) {
  return t(`resource_${(name || '').toLowerCase()}`) || name;
}

// Zone map background tiles: one static image per Roads template id
// (mapdata.json's `_id`, e.g. "TNL-100"), shared by every zone that rolls
// that template — see [[avalatte-map-title-recognition]]/zonedata.py.
export function mapTemplateSrc(templateId) {
  return `/mapimages/${templateId}.webp`;
}
export const MAP_IMAGE_SIZE = 1024; // native px both axes; posX/posY share this scale

// marker `kind` (as written by zonedata.merge_mapdata) -> overlay icon.
// Big/small chests share one icon per class, just drawn larger.
const ICON_FILES = {
  chest_solo: 'green-chest.png', chest_solo_big: 'green-chest.png',
  chest_group: 'blue-chest.png', chest_group_big: 'blue-chest.png',
  chest_avalonian: 'avalonian-chest.png', chest_avalonian_big: 'avalonian-chest.png',
  dungeon_solo: 'solo-dungeon.png',
  dungeon_group: 'group-dungeon.png',
  dungeon_avalonian: 'avalonian-dungeon.png',
  resource_wood: 'wood.png',
  resource_ore: 'ore.png',
  resource_fiber: 'fiber.png',
  resource_hide: 'hide.png',
  resource_rock: 'stone.png',
};
export function mapMarkerIcon(kind) {
  const file = ICON_FILES[kind];
  return file ? { src: `/icons/${file}`, big: kind.endsWith('_big') } : null;
}
// Chest labels are keyed without the "chest_" prefix (see CHEST_LABEL_KEYS
// above); resource/dungeon i18n keys already match the marker kind exactly.
export function mapMarkerLabel(kind) {
  if (kind.startsWith('chest_')) return chestLabel(kind.slice('chest_'.length));
  return t(kind);
}

const ROADS_TYPE_LABEL_KEYS = {
  TUNNEL_ROYAL: 'road_tunnel_royal',
  TUNNEL_ROYAL_RED: 'road_tunnel_royal_red',
  TUNNEL_LOW: 'road_tunnel_low',
  TUNNEL_MEDIUM: 'road_tunnel_medium',
  TUNNEL_HIGH: 'road_tunnel_high',
  TUNNEL_BLACK_LOW: 'road_tunnel_black_low',
  TUNNEL_BLACK_MEDIUM: 'road_tunnel_black_medium',
  TUNNEL_BLACK_HIGH: 'road_tunnel_black_high',
  TUNNEL_HIDEOUT: 'road_tunnel_hideout',
  TUNNEL_HIDEOUT_DEEP: 'road_tunnel_hideout_deep',
  TUNNEL_DEEP: 'road_tunnel_deep',
  TUNNEL_DEEP_RAID: 'road_tunnel_deep_raid',
};

// Colors for the static-connections graph's own `cat` field (safe/yellow/
// red/black/portal) — a coarser grouping than zoneMapColor's zone `type`
// strings, since the graph already classifies each node itself.
export const STATIC_CAT_COLORS = {
  safe: MAP_ZONE_COLORS.blue,
  yellow: MAP_ZONE_COLORS.yellow,
  red: MAP_ZONE_COLORS.red,
  black: MAP_ZONE_COLORS.black,
  portal: '#e6c98b',
};

export function staticCatLabel(cat, q) {
  if (cat === 'portal') return t('zone_black_portal');
  if (cat === 'black') return q ? t('zone_black_quality', { n: q }) : t('zone_black');
  if (cat === 'red') return t('zone_red');
  if (cat === 'yellow') return t('zone_yellow');
  return t('zone_blue');
}

export function zoneMapColor(type) {
  const t = (type || '').toUpperCase();
  if (t.startsWith('TUNNEL')) return 'road';
  if (t.includes('BLACK')) return 'black';
  if (t.includes('RED')) return 'red';
  if (t.includes('YELLOW')) return 'yellow';
  return 'blue';
}

export function typeLabel(type) {
  const upper = (type || '').toUpperCase();
  const key = ROADS_TYPE_LABEL_KEYS[upper];
  if (key) return t(key);
  const blackQuality = upper.match(/^OPENPVP_BLACK_(\d+)$/);
  if (blackQuality) return t('zone_black_quality', { n: blackQuality[1] });
  if (upper === 'OPENPVP_RED') return t('zone_red');
  if (upper === 'OPENPVP_YELLOW') return t('zone_yellow');
  return (type || '')
    .replace(/_/g, ' ')
    .replace(/\S+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export const PRESENCE_STALE_MS = 5 * 60 * 1000;

export function playerColor(name) {
  if (!name) return PLAYER_PALETTE[0];
  let sum = 0;
  for (const ch of name) sum += ch.codePointAt(0);
  return PLAYER_PALETTE[sum % PLAYER_PALETTE.length];
}

export function fmtTd(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function fmtAge(ms) {
  const total = Math.floor(ms / 1000);
  if (total < 60) return t('ago_now');
  const mins = Math.floor(total / 60);
  if (mins < 60) return t('ago_mins', { n: mins });
  return t('ago_hours', { n: Math.floor(mins / 60) });
}

export function edgeColor(ms) {
  const mins = ms / 60000;
  if (mins > 60) return '#7fc08a';
  if (mins > 20) return '#d6b778';
  return '#d67f6b';
}
