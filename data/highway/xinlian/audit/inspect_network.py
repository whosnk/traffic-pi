"""Audit the saved OSM snapshot and, optionally, a netconvert trial network."""

import argparse
from collections import Counter, defaultdict, deque
import csv
import hashlib
import json
from math import asin, cos, radians, sin, sqrt
from pathlib import Path
import xml.etree.ElementTree as ET


# Each portal uses separate OSM nodes for its inbound and outbound carriageways.
PORTALS = {
    "N": ("2345262590", "2345262591"),
    "S": ("9290376374", "9290376373"),
    "W": ("6004376844", "6004376996"),
    "E": ("9320004043", "9320004051"),
}
# OSM shape nodes at the cuts may be retained as geometry only. These edge IDs
# contain the corresponding cuts in the tested, unjoined SUMO conversion.
SUMO_PORTALS = {
    "N": ("225771024#0", "225771825#1"),
    "S": ("225773416", "225771834"),
    "W": ("1379176357", "1379176356"),
    "E": ("1176383755", "1176383756"),
}
HIGHWAY_TYPES = {"motorway", "motorway_link"}
BBOX = (32.164, 120.732, 32.282, 120.875)


def distance(a, b):
    lat1, lon1 = map(radians, a)
    lat2, lon2 = map(radians, b)
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 12_742_000 * asin(sqrt(h))


def traverse(graph, starts):
    """Map each reached vertex to its predecessor and the traversed edge."""
    queue = deque(starts)
    visited = dict.fromkeys(starts)
    while queue:
        start = queue.popleft()
        for end, edge in graph.get(start, ()):
            if end not in visited:
                visited[end] = start, edge
                queue.append(end)
    return visited


def path(visited, end):
    if end not in visited:
        return []
    edges = []
    while visited[end] is not None:
        end, edge = visited[end]
        edges.append(edge)
    return edges[::-1]


def route_ways(edges):
    return list(dict.fromkeys(way for _, _, way in edges))


def strict_cross(a, b, c, d):
    def side(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0


def osm_audit(root):
    nodes = {n.attrib["id"]: (float(n.attrib["lat"]), float(n.attrib["lon"])) for n in root.findall("node")}
    ways = {
        w.attrib["id"]: (
            tuple(n.attrib["ref"] for n in w.findall("nd")),
            {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")},
        )
        for w in root.findall("way")
    }
    missing = sorted({node for refs, _ in ways.values() for node in refs} - nodes.keys())
    if missing:
        raise ValueError(f"Unresolved OSM node references: {missing}")
    active = {way for way, (_, tags) in ways.items() if tags["highway"] in HIGHWAY_TYPES}
    if any(ways[way][1].get("oneway") != "yes" for way in active):
        raise ValueError("This snapshot audit expects explicitly forward-only highway ways")

    forward, reverse, undirected = defaultdict(list), defaultdict(list), defaultdict(list)
    edges = []
    pairs = defaultdict(list)
    coordinate_pairs = defaultdict(list)
    for way, (refs, _) in ways.items():
        for a, b in zip(refs, refs[1:]):
            pairs[tuple(sorted((a, b)))].append(way)
            coordinate_pairs[tuple(sorted((nodes[a], nodes[b])))].append(way)
            if way in active:
                edge = a, b, way
                edges.append(edge)
                forward[a].append((b, edge))
                reverse[b].append((a, edge))
                undirected[a].append((b, edge))
                undirected[b].append((a, edge))

    components = []
    remaining = set(undirected)
    while remaining:
        component = set(traverse(undirected, [min(remaining)]))
        components.append({
            "nodes": len(component),
            "ways": sorted({edge[2] for a in component for _, edge in undirected[a]}),
        })
        remaining -= component

    def inside(xy):
        return BBOX[0] <= xy[0] <= BBOX[2] and BBOX[1] <= xy[1] <= BBOX[3]
    terminals = []
    for node in sorted(undirected):
        if not forward.get(node) or not reverse.get(node):
            terminals.append({
                "node": node, "coordinates": nodes[node], "inside_bbox": inside(nodes[node]),
                "kind": "source" if not reverse.get(node) else "sink",
                "ways": route_ways(edge for _, edge in undirected[node]),
            })

    routes = {}
    for start, (entry, _) in PORTALS.items():
        reachable = traverse(forward, [entry])
        for end, (_, exit_node) in PORTALS.items():
            if start == end:
                continue
            segments = path(reachable, exit_node)
            routes[start + end] = {
                "reachable": exit_node in reachable,
                "length_m": round(sum(distance(nodes[a], nodes[b]) for a, b, _ in segments), 1),
                "ways": route_ways(segments),
                "link_ways": [w for w in route_ways(segments) if ways[w][1]["highway"] == "motorway_link"],
            }

    entry_reach = set(traverse(forward, [entry for entry, _ in PORTALS.values()]))
    exit_reach = set(traverse(reverse, [exit_node for _, exit_node in PORTALS.values()]))
    link_ids = {way for way in active if ways[way][1]["highway"] == "motorway_link"}
    portal_link_ids = {way for a, b, way in edges if way in link_ids and a in entry_reach and b in exit_reach}
    main_at_node = defaultdict(set)
    for way in sorted(active - link_ids):
        for node in ways[way][0]:
            main_at_node[node].add(way)

    crossings = Counter()
    shared_layer_conflicts = set()
    for index, (a, b, first) in enumerate(edges):
        for c, d, second in edges[index + 1:]:
            if first == second:
                continue
            t1, t2 = ways[first][1], ways[second][1]
            shared = {a, b} & {c, d}
            layer1, layer2 = t1.get("layer", "0"), t2.get("layer", "0")
            if shared:
                if layer1 != layer2:
                    shared_layer_conflicts.update(shared)
            elif strict_cross(nodes[a], nodes[b], nodes[c], nodes[d]):
                crossings[(min(first, second), max(first, second), layer1 != layer2)] += 1

    rows = []
    connection_rows = []
    used_links = {link for route in routes.values() for link in route["link_ways"]}
    for way, (refs, tags) in ways.items():
        length = round(sum(distance(nodes[a], nodes[b]) for a, b in zip(refs, refs[1:])), 1)
        fields = ("highway", "ref", "name", "oneway", "lanes", "maxspeed", "bridge", "layer",
                  "turn:lanes", "maxspeed:lanes", "destination", "destination:ref", "construction", "proposed")
        rows.append({
            "way_id": way, "source_node_id": refs[0], "target_node_id": refs[-1],
            "geometry_length_m": length, "data_source": "openstreetmap",
            **{field: tags.get(field, "") for field in fields},
            "missing_core_tags": " ".join(key for key in ("oneway", "lanes", "maxspeed") if key not in tags),
        })
        if way in link_ids:
            a, b = refs[0], refs[-1]
            connection_rows.append({
                "link_way_id": way, "source_node_id": a, "target_node_id": b,
                "predecessor_ways": " ".join(sorted({edge[2] for _, edge in reverse[a]} - {way})),
                "successor_ways": " ".join(sorted({edge[2] for _, edge in forward[b]} - {way})),
                "shared_mainline_ways": " ".join(sorted({main for node in refs for main in main_at_node[node]})),
                "geometry_length_m": length,
                "portal_to_portal": way in portal_link_ids,
                "on_selected_portal_path": way in used_links,
            })

    summary = {
        "osm_base": root.find("meta").attrib["osm_base"],
        "nodes": len(nodes), "ways_by_class": dict(Counter(t["highway"] for _, t in ways.values())),
        "components": components, "terminals": terminals,
        "reused_node_pairs": [{"nodes": k, "ways": v} for k, v in sorted(pairs.items()) if len(v) > 1],
        "reused_coordinate_pairs": [{"points": k, "ways": v} for k, v in sorted(coordinate_pairs.items()) if len(v) > 1],
        "zero_length_geometry_segments": [k for k in coordinate_pairs if k[0] == k[1]],
        "crossings": [
            {"ways": [a, b], "different_layer": grade, "intersections": count}
            for (a, b, grade), count in sorted(crossings.items())
        ],
        "shared_nodes_at_layer_transitions": sorted(shared_layer_conflicts),
        "portals": {key: {"entry": entry, "exit": exit_node, "coordinates": [nodes[entry], nodes[exit_node]]}
                    for key, (entry, exit_node) in PORTALS.items()},
        "portal_routes": routes,
        "portal_to_portal_link_ids": sorted(portal_link_ids),
        "unused_portal_link_ids": sorted(portal_link_ids - used_links),
    }
    return rows, connection_rows, summary


def sumo_audit(root, expected_way_ids, portal_edges=SUMO_PORTALS, mainline_edges=None):
    edges = {e.attrib["id"]: e for e in root.findall("edge") if e.get("function") != "internal"}
    lanes = {(edge_id, lane.attrib["index"]): lane for edge_id, edge in edges.items()
             for lane in edge.findall("lane")}
    original_ids_by_edge = {
        edge_id: {i for holder in [edge, *edge.findall("lane")]
                  for p in holder.findall("param[@key='origId']") for i in p.attrib["value"].split()}
        for edge_id, edge in edges.items()
    }
    original_ids = set().union(*original_ids_by_edge.values())

    def passenger(lane):
        allow = lane.get("allow", "").split()
        disallow = lane.get("disallow", "").split()
        return (not allow or "all" in allow or "passenger" in allow) and not {"all", "passenger"}.intersection(disallow)

    connections, reverse_connections = defaultdict(list), defaultdict(list)
    for link in root.findall("connection"):
        a = link.attrib["from"], link.attrib["fromLane"]
        b = link.attrib["to"], link.attrib["toLane"]
        if a in lanes and b in lanes and passenger(lanes[a]) and passenger(lanes[b]):
            connections[a].append((b, b[0]))
            reverse_connections[b].append((a, a[0]))

    def portal_lanes(edge):
        candidates = [key for key, lane in lanes.items() if key[0] == edge and passenger(lane)]
        if not candidates:
            raise ValueError(f"No passenger lanes for SUMO portal edge {edge}")
        return candidates

    results = {}
    covered_ways = set()
    covered_edges = set()
    for source, (entry, _) in portal_edges.items():
        visited = traverse(connections, portal_lanes(entry))
        for target, (_, exit_edge) in portal_edges.items():
            if target != source:
                exits = portal_lanes(exit_edge)
                results[source + target] = any(lane in visited for lane in exits)
                to_exit = traverse(reverse_connections, exits)
                through_edges = {edge for edge, _ in visited.keys() & to_exit.keys()}
                covered_edges.update(through_edges)
                covered_ways.update(i for edge in through_edges for i in original_ids_by_edge[edge])
    summary = {
        "external_edges": len(edges), "external_lanes": len(lanes),
        "mapped_osm_highway_ways": len(set(expected_way_ids) & original_ids),
        "missing_osm_highway_ways": sorted(set(expected_way_ids) - original_ids),
        "types_and_effective_attributes": sorted(set(
            (e.get("type", ""), len(e.findall("lane")), l.get("speed"))
            for e in edges.values() for l in e.findall("lane")
        )),
        "portal_edges": portal_edges,
        "passenger_lane_connections": results,
        "passenger_routes_cover_osm_ways": sorted(covered_ways),
    }
    if mainline_edges is not None:
        summary["passenger_uncovered_external_edges"] = sorted(edges.keys() - covered_edges)
        straight = {}
        for source, target, road in (("N", "S", "G15"), ("S", "N", "G15"),
                                     ("W", "E", "S19"), ("E", "W", "S19")):
            permitted = mainline_edges[road]
            mainline_graph = {lane: [(end, edge) for end, edge in turns if edge in permitted]
                              for lane, turns in connections.items() if lane[0] in permitted}
            visited = traverse(mainline_graph, portal_lanes(portal_edges[source][0]))
            straight[source + target] = any(
                lane in visited for lane in portal_lanes(portal_edges[target][1])
            )
        summary["passenger_mainline_only"] = straight
    return summary


def write_csv(filename, rows):
    with filename.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("osm", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--sumo-net", type=Path)
    args = parser.parse_args()
    root = ET.parse(args.osm).getroot()
    if root.tag != "osm" or root.find("remark") is not None:
        parser.error("Expected a complete OSM XML response")
    attributes, connections, summary = osm_audit(root)
    summary["sha256"] = hashlib.sha256(args.osm.read_bytes()).hexdigest()
    if args.sumo_net:
        summary["sumo_trial"] = sumo_audit(
            ET.parse(args.sumo_net).getroot(),
            [row["way_id"] for row in attributes if row["highway"] in HIGHWAY_TYPES],
        )
        trial = summary["sumo_trial"]
        trial["uncovered_core_links"] = sorted(
            set(summary["portal_to_portal_link_ids"]) - set(trial["passenger_routes_cover_osm_ways"])
        )
    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(args.output_dir / "way-attributes.csv", attributes)
    missing = [
        {key: row[key] for key in ("way_id", "highway", "ref", "missing_core_tags", "data_source")}
        for row in attributes if row["missing_core_tags"]
    ]
    if missing:
        write_csv(args.output_dir / "missing-attributes.csv", missing)
    write_csv(args.output_dir / "link-connections.csv", connections)
    (args.output_dir / "checks.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
