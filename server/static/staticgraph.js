// Shared loader for the Royal/Outlands connection graph (data/
// static_connections.json, served at /static-connections) — used by the
// Lookup page's "Nearby" panel and the live Map's static-context overlay.
//
// Id-keyed, not name-keyed like the zones list: several distinct zones
// share a display name (e.g. "Smuggler's Den" appears dozens of times), so
// a name-keyed graph would silently merge them. See server/main.py's
// STATIC_CONNECTIONS_PATH comment.

let cache = null;

export async function loadStaticGraph() {
  if (cache) return cache;
  const res = await fetch('/static-connections');
  const data = await res.json();
  const nodes = data.nodes || {}; // id -> {name, type, cat, q, tier, neighbors: [id]}
  const anchors = data.anchors || []; // [{id, name, city}] — the named hubs

  // id -> city name. A "<City> Portal" anchor's `city` is its royal city's
  // plain name — the same place for display purposes, e.g. hop-distance
  // messages should say "Lymhurst", never "Lymhurst Portal".
  const hubCity = new Map(anchors.map((a) => [a.id, a.city || a.name]));

  // lower(name) -> [id, ...]; length > 1 means the name is ambiguous.
  const nameIndex = new Map();
  for (const [id, node] of Object.entries(nodes)) {
    const key = node.name.toLowerCase();
    if (!nameIndex.has(key)) nameIndex.set(key, []);
    nameIndex.get(key).push(id);
  }

  // Multi-source BFS: shortest hop count (and which hub it's shortest to)
  // from every zone to its nearest named hub.
  const dist = {};
  const distHub = {};
  const queue = [];
  for (const a of anchors) {
    dist[a.id] = 0;
    distHub[a.id] = a.id;
    queue.push(a.id);
  }
  let qi = 0;
  while (qi < queue.length) {
    const id = queue[qi++];
    for (const nb of (nodes[id] || {}).neighbors || []) {
      if (!(nb in dist)) {
        dist[nb] = dist[id] + 1;
        distHub[nb] = distHub[id];
        queue.push(nb);
      }
    }
  }

  cache = { nodes, anchors, nameIndex, dist, distHub, hubCity };
  return cache;
}
