// Colors/labels ported from avalatte/ui/app.py and avalatte/zones.py, so the
// web page matches the (now-retired) desktop app's visual language exactly.

export const BG = '#14161a';
export const NODE_BORDER = '#6f88a8';
export const CENTER_BORDER = '#ffffff';
export const CENTER_HALO = 'rgba(255,255,255,0.235)';
export const TEXT = '#e8e4d8';
export const TEXT_DIM = '#98a2b3';

export const MAP_ZONE_COLORS = {
  blue: '#4a78c4',
  yellow: '#c9a63e',
  red: '#b6473f',
  black: '#3a3a42',
  road: '#c97a2c',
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
export const CHEST_LABELS = {
  avalonian_big: 'Big Avalonian chest',
  avalonian: 'Avalonian chest',
  group_big: 'Big group chest',
  group: 'Group chest',
  solo_big: 'Big solo chest',
  solo: 'Solo chest',
};
export const CHEST_COLOR_KEY = {
  solo: 'green', solo_big: 'green',
  group: 'blue', group_big: 'blue',
  avalonian: 'gold', avalonian_big: 'gold',
};
export function chestIsBig(kind) {
  return kind.endsWith('_big');
}

const ROADS_TYPE_LABELS = {
  TUNNEL_ROYAL: 'Royal road (blue-zone portals)',
  TUNNEL_ROYAL_RED: 'Royal road (red-zone portals)',
  TUNNEL_LOW: 'Roads — low',
  TUNNEL_MEDIUM: 'Roads — medium',
  TUNNEL_HIGH: 'Roads — high',
  TUNNEL_BLACK_LOW: 'Roads (black-zone portals) — low',
  TUNNEL_BLACK_MEDIUM: 'Roads (black-zone portals) — medium',
  TUNNEL_BLACK_HIGH: 'Roads (black-zone portals) — high',
  TUNNEL_HIDEOUT: 'Roads — hideout zone',
  TUNNEL_HIDEOUT_DEEP: 'Deep roads — hideout zone',
  TUNNEL_DEEP: 'Deep roads',
  TUNNEL_DEEP_RAID: 'Deep roads — raid',
};

export function zoneMapColor(type) {
  const t = (type || '').toUpperCase();
  if (t.startsWith('TUNNEL')) return 'road';
  if (t.includes('BLACK')) return 'black';
  if (t.includes('RED')) return 'red';
  if (t.includes('YELLOW')) return 'yellow';
  return 'blue';
}

export function typeLabel(type) {
  const known = ROADS_TYPE_LABELS[(type || '').toUpperCase()];
  if (known) return known;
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
  if (total < 60) return 'now';
  const mins = Math.floor(total / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

export function edgeColor(ms) {
  const mins = ms / 60000;
  if (mins > 60) return '#4caf6d';
  if (mins > 20) return '#d9a441';
  return '#d05050';
}
