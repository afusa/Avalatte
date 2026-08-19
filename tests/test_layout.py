import math

from server.layout import connected_components, full_layout, radial_layout


def _graph(edges):
    adj = {}
    for a, b in edges:
        adj.setdefault(a, []).append(b)
        adj.setdefault(b, []).append(a)
    return lambda z: adj.get(z, [])


def test_center_at_origin():
    pos = radial_layout("A", _graph([("A", "B")]))
    assert pos["A"] == (0.0, 0.0)


def test_depth_sets_radius():
    pos = radial_layout("A", _graph([("A", "B"), ("B", "C")]), ring_gap=100)
    assert math.isclose(math.hypot(*pos["B"]), 100, abs_tol=1e-6)
    assert math.isclose(math.hypot(*pos["C"]), 200, abs_tol=1e-6)


def test_respects_max_depth():
    edges = [("A", "B"), ("B", "C"), ("C", "D"), ("D", "E")]
    pos = radial_layout("A", _graph(edges), max_depth=2)
    assert set(pos) == {"A", "B", "C"}


def test_siblings_do_not_share_a_position():
    edges = [("A", "B"), ("A", "C"), ("A", "D"), ("B", "E"), ("B", "F")]
    pos = radial_layout("A", _graph(edges))
    assert len(set(pos.values())) == len(pos)


def test_children_stay_near_their_parent_branch():
    # Two branches off the centre; each branch's grandchild should sit on the
    # same side as its parent, which is what stops edges crossing the middle.
    edges = [("A", "B"), ("A", "C"), ("B", "B1"), ("C", "C1")]
    pos = radial_layout("A", _graph(edges))
    ang = lambda z: math.atan2(pos[z][1], pos[z][0])

    def sep(z1, z2):
        d = abs(ang(z1) - ang(z2)) % (2 * math.pi)
        return min(d, 2 * math.pi - d)

    assert sep("B", "B1") < sep("B", "C1")
    assert sep("C", "C1") < sep("C", "B1")


def test_bigger_branch_gets_more_room():
    # B carries three leaves, C carries one -> B's subtree spans a wider arc.
    edges = [("A", "B"), ("A", "C"), ("B", "B1"), ("B", "B2"), ("B", "B3")]
    pos = radial_layout("A", _graph(edges))
    ang = lambda z: math.atan2(pos[z][1], pos[z][0])
    spread = max(ang(z) for z in ("B1", "B2", "B3")) - min(ang(z) for z in ("B1", "B2", "B3"))
    assert spread > 0.5


def test_empty_center_is_safe():
    assert radial_layout("", _graph([("A", "B")])) == {}


def test_isolated_center():
    assert radial_layout("A", _graph([])) == {"A": (0.0, 0.0)}


# --- full_layout: everything, including maps you can't reach from here ---

EDGES_TWO_ISLANDS = [("A", "B"), ("B", "C"), ("X", "Y"), ("Y", "Z")]
NODES_TWO_ISLANDS = ["A", "B", "C", "X", "Y", "Z"]


def test_components_are_found():
    comps = connected_components(NODES_TWO_ISLANDS, _graph(EDGES_TWO_ISLANDS))
    assert sorted(sorted(c) for c in comps) == [["A", "B", "C"], ["X", "Y", "Z"]]


def test_full_layout_includes_unreachable_maps():
    # The focused view can only ever show A's island…
    focused = radial_layout("A", _graph(EDGES_TWO_ISLANDS))
    assert "X" not in focused
    # …while the full view shows every scouted map.
    pos = full_layout(NODES_TWO_ISLANDS, _graph(EDGES_TWO_ISLANDS), center="A")
    assert set(pos) == set(NODES_TWO_ISLANDS)


def test_islands_do_not_overlap():
    pos = full_layout(NODES_TWO_ISLANDS, _graph(EDGES_TWO_ISLANDS), center="A")

    def box(nodes):
        xs = [pos[n][0] for n in nodes]
        ys = [pos[n][1] for n in nodes]
        return min(xs), min(ys), max(xs), max(ys)

    ax0, ay0, ax1, ay1 = box(["A", "B", "C"])
    bx0, by0, bx1, by1 = box(["X", "Y", "Z"])
    separated = ax1 < bx0 or bx1 < ax0 or ay1 < by0 or by1 < ay0
    assert separated, "island bounding boxes must not overlap"


def test_full_layout_reaches_past_the_focused_depth_limit():
    # A long chain would be truncated at depth 3 by the focused view.
    chain = [(f"N{i}", f"N{i+1}") for i in range(8)]
    nodes = [f"N{i}" for i in range(9)]
    assert len(radial_layout("N0", _graph(chain))) == 4
    assert len(full_layout(nodes, _graph(chain), center="N0")) == 9


def test_full_layout_without_a_center():
    # Works before the scanner knows where you are.
    pos = full_layout(NODES_TWO_ISLANDS, _graph(EDGES_TWO_ISLANDS), center="")
    assert set(pos) == set(NODES_TWO_ISLANDS)


def test_full_layout_handles_lone_maps():
    pos = full_layout(["A", "B"], _graph([]), center="A")
    assert set(pos) == {"A", "B"}
    assert pos["A"] != pos["B"]


def test_full_layout_empty():
    assert full_layout([], _graph([]), center="") == {}
