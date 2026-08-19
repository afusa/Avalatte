"""Radial tree layout for the connection graph.

The naive approach — put every node of depth N on a circle at equal angles —
scatters siblings away from their parent and crosses edges badly once a few
maps are mapped. This instead allocates each node an angular *sector* sized by
how much subtree it carries, and places its children only inside that sector,
so branches stay visually grouped and edges don't cross.

Pure geometry, no rendering — the server computes positions here and hands
them to the web frontend, which only needs to draw dots at (x, y) rather than
re-implement this in JS.
"""

from __future__ import annotations

import math
from typing import Callable, Iterable

Pos = tuple[float, float]


def radial_layout(
    center: str,
    neighbors: Callable[[str], Iterable[str]],
    max_depth: int = 3,
    ring_gap: float = 210.0,
    min_arc: float = 150.0,
) -> dict[str, Pos]:
    """Lay out the graph around `center`, which sits at the origin.

    `neighbors(zone)` returns the zones linked to `zone`. Nodes further than
    `max_depth` hops away are omitted.

    `min_arc` is the arc length each node wants for its name label; a ring
    holding more nodes than fit at `depth * ring_gap` is pushed outward so
    labels stop colliding.
    """
    if not center:
        return {}

    # 1. BFS spanning tree — first path to a node wins, so each node has one
    #    parent and the tree structure drives the sectors.
    parent: dict[str, str | None] = {center: None}
    children: dict[str, list[str]] = {center: []}
    depth: dict[str, int] = {center: 0}
    order: list[str] = [center]

    queue = [center]
    while queue:
        node = queue.pop(0)
        if depth[node] >= max_depth:
            continue
        for other in sorted(neighbors(node)):
            if other in parent:
                continue
            parent[other] = node
            depth[other] = depth[node] + 1
            children[node].append(other)
            children[other] = []
            order.append(other)
            queue.append(other)

    # 2. Weight each node by how many leaves hang off it, so a branch with many
    #    maps gets a proportionally wider slice of the circle.
    weight: dict[str, int] = {}
    for node in reversed(order):
        kids = children[node]
        weight[node] = sum(weight[k] for k in kids) if kids else 1

    # 3. Ring radii: widen any ring too crowded to fit its labels.
    per_depth: dict[int, int] = {}
    for node in order:
        per_depth[depth[node]] = per_depth.get(depth[node], 0) + 1
    radius_at: dict[int, float] = {0: 0.0}
    for d, count in per_depth.items():
        if d:
            radius_at[d] = max(d * ring_gap, count * min_arc / (2 * math.pi))

    # 4. Hand each child a slice of its parent's sector.
    pos: dict[str, Pos] = {center: (0.0, 0.0)}

    def assign(node: str, start: float, end: float) -> None:
        kids = children[node]
        if not kids:
            return
        total = sum(weight[k] for k in kids)
        cursor = start
        for kid in kids:
            span = (end - start) * weight[kid] / total
            mid = cursor + span / 2
            radius = radius_at[depth[kid]]
            pos[kid] = (radius * math.cos(mid), radius * math.sin(mid))
            assign(kid, cursor, cursor + span)
            cursor += span

    # Start at -90° so the first branch grows upward.
    assign(center, -math.pi / 2, 3 * math.pi / 2)
    return pos


def connected_components(
    nodes: Iterable[str], neighbors: Callable[[str], Iterable[str]]
) -> list[set[str]]:
    """Group nodes into islands of mutually reachable maps."""
    seen: set[str] = set()
    components: list[set[str]] = []
    for start in sorted(nodes):
        if start in seen:
            continue
        component: set[str] = set()
        stack = [start]
        while stack:
            node = stack.pop()
            if node in component:
                continue
            component.add(node)
            seen.add(node)
            stack.extend(n for n in neighbors(node) if n not in component)
        components.append(component)
    return components


def _pick_root(component: set[str], neighbors: Callable[[str], Iterable[str]]) -> str:
    """Most-connected map in the island — the natural hub to fan out from."""
    return max(sorted(component), key=lambda z: len(list(neighbors(z))))


def _pack(layouts: list[dict[str, Pos]], gap: float) -> dict[str, Pos]:
    """Lay islands out in wrapped rows using their bounding boxes, so no two
    ever overlap however many there are."""
    boxes = []
    for pos in layouts:
        xs = [p[0] for p in pos.values()]
        ys = [p[1] for p in pos.values()]
        boxes.append((min(xs), min(ys), max(xs), max(ys)))

    widths = [b[2] - b[0] for b in boxes]
    # Roughly square overall, so the whole map stays readable when zoomed to fit.
    per_row = max(1, math.ceil(math.sqrt(len(layouts))))
    target_width = max(widths + [1.0]) * per_row

    out: dict[str, Pos] = {}
    cursor_x = 0.0
    row_y = 0.0
    row_height = 0.0
    for pos, (x0, y0, x1, y1) in zip(layouts, boxes):
        width, height = x1 - x0, y1 - y0
        if cursor_x > 0 and cursor_x + width > target_width:
            cursor_x = 0.0
            row_y += row_height + gap
            row_height = 0.0
        dx, dy = cursor_x - x0, row_y - y0
        for zone, (px, py) in pos.items():
            out[zone] = (px + dx, py + dy)
        cursor_x += width + gap
        row_height = max(row_height, height)
    return out


def full_layout(
    nodes: Iterable[str],
    neighbors: Callable[[str], Iterable[str]],
    center: str = "",
    ring_gap: float = 210.0,
    min_arc: float = 150.0,
    gap: float = 160.0,
) -> dict[str, Pos]:
    """Lay out *every* mapped zone, including islands unreachable from the
    current one. Each island becomes its own radial tree; islands are then
    packed side by side.
    """
    nodes = list(nodes)
    if not nodes:
        return {}

    components = connected_components(nodes, neighbors)
    # The island holding the current zone comes first, then biggest first.
    components.sort(key=lambda c: (0 if center in c else 1, -len(c), min(c)))

    layouts = []
    for component in components:
        root = center if center in component else _pick_root(component, neighbors)

        def within(zone: str, _c=component) -> list[str]:
            return [n for n in neighbors(zone) if n in _c]

        layouts.append(
            radial_layout(
                root, within, max_depth=len(component), ring_gap=ring_gap, min_arc=min_arc
            )
        )
    return _pack(layouts, gap)
