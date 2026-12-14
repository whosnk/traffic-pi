"""Recheck the south return path and west merge without modifying the released network."""

import csv
import ctypes
from math import atan2, ceil, cos, degrees, dist, radians
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from contextlib import contextmanager


OUT = Path(__file__).resolve().parent
sys.path.insert(0, str(OUT.parent / "acceptance"))
from check_existing_network import (
    NET, RAW, SITE, SUMO_HOME, inspect_mapping, read_json, readNet, require, run,
    write_xml,
)


class Coord(ctypes.Structure):
    _fields_ = [(name, ctypes.c_double) for name in ("x", "y", "z", "t")]


@contextmanager
def projector(location):
    """Use the PROJ installation shipped with SUMO, with its local CRS database."""
    offset = tuple(map(float, location["netOffset"].split(",")))
    require("+zone=51" in location["projParameter"], "Unexpected SUMO UTM zone")
    with os.add_dll_directory(str(SUMO_HOME / "bin")):
        dll = ctypes.CDLL(str(SUMO_HOME / "bin/proj_9.dll"))
        pointer = ctypes.c_void_p

        def bind(name, result, *args):
            fn = getattr(dll, name)
            fn.restype, fn.argtypes = result, args
            return fn

        context = bind("proj_context_create", pointer)()
        destroy_context = bind("proj_context_destroy", None, pointer)
        release = bind("proj_destroy", pointer, pointer)
        search = bind("proj_context_set_search_paths", None, pointer, ctypes.c_int,
                      ctypes.POINTER(ctypes.c_char_p))
        search(context, 1, (ctypes.c_char_p * 1)(os.fsencode(SUMO_HOME / "data/proj")))
        create = bind("proj_create_crs_to_crs", pointer, pointer, ctypes.c_char_p, ctypes.c_char_p, pointer)
        normalize = bind("proj_normalize_for_visualization", pointer, pointer, pointer)
        transform = bind("proj_trans", Coord, pointer, ctypes.c_int, Coord)
        operation = create(context, b"EPSG:4326", b"EPSG:32651", None)
        normalized = normalize(context, operation) if operation else None
        try:
            require(normalized, "Failed to initialize SUMO PROJ transformation")

            def project(lon, lat):
                result = transform(normalized, 1, Coord(lon, lat, 0, 0))
                return result.x + offset[0], result.y + offset[1]

            def unproject(x, y):
                result = transform(normalized, -1, Coord(x - offset[0], y - offset[1], 0, 0))
                return result.x, result.y

            yield project, unproject
        finally:
            if normalized:
                release(normalized)
            if operation:
                release(operation)
            destroy_context(context)


def path_details(temporary, edges, attributes, osm_ways, coordinates):
    recorded = read_json("audit/acceptance/results.json")["diagnostic_return_probes"][0]
    start, finish = recorded["from_edge"], recorded["to_edge"]
    request = ET.Element("routes")
    ET.SubElement(request, "vType", id="auditPassenger", vClass="passenger")
    ET.SubElement(request, "trip", id="SS", type="auditPassenger", depart="0",
                  attrib={"from": start, "to": finish})
    write_xml(request, temporary / "input.trips.xml")
    log = run(temporary, "duarouter", "-n", NET, "-r", "input.trips.xml", "-o", "output.rou.xml",
              "--routing-algorithm", "dijkstra", "--no-step-log", "true")
    output = ET.parse(temporary / "output.rou.xml").getroot()
    route = output.find("vehicle[@id='SS']/route").attrib["edges"].split()
    require(route == recorded["route_edges"], "South route changed since acceptance")
    osm = {r["edge_id"]: r for r in attributes}
    rows, turns, restriction_tags = [], [], {}
    lanes = {lane for lane in edges[start].getLanes() if lane.allows("passenger")}
    for index, edge_id in enumerate(route, 1):
        row = osm[edge_id]
        a, b = row["from_node"], row["to_node"]
        way_id = row["osm_way_id"]
        refs, tags = osm_ways[way_id]
        require(refs.index(a) < refs.index(b) and tags.get("oneway") == "yes", "Reversed source way")
        lon1, lat1 = coordinates[a]
        lon2, lat2 = coordinates[b]
        bearing = degrees(atan2((lon2 - lon1) * cos(radians((lat1 + lat2) / 2)), lat2 - lat1)) % 360
        rows.append({"order": index, "sumo_edge_id": edge_id, "osm_way_id": way_id,
                     "from_node": a, "to_node": b, "length_m": row["sumo_length_m"],
                     "road_type": row["osm_highway"], "lanes": row["lane_count"],
                     "osm_oneway": row["osm_oneway"], "endpoint_bearing_deg": round(bearing, 1)})
        if index < len(route):
            next_id = route[index]
            next_row = osm[next_id]
            require(b == next_row["from_node"] and b in osm_ways[next_row["osm_way_id"]][0],
                    f"Missing raw OSM shared node at {edge_id} → {next_id}")
            legal = [c for lane in lanes for c in lane.getOutgoing()
                     if c.getTo().getID() == next_id and c.getToLane().allows("passenger")
                     and c.allows("passenger")]
            require(legal and all(c.getDirection() not in ("t", "T") for c in legal),
                    f"Invalid SUMO turn at {edge_id} → {next_id}")
            turns.append({"from_edge": edge_id, "to_edge": next_id, "shared_osm_node": b,
                          "passenger_lane_pairs": [[c.getFromLane().getID(), c.getToLane().getID()] for c in legal]})
            lanes = {c.getToLane() for c in legal}
        restriction_tags[way_id] = {k: v for k, v in tags.items()
                                    if k.startswith(("access", "vehicle", "motor_vehicle", "motorcar", "restriction"))}
    return rows, {
        "from": {"edge": start, "node": rows[0]["from_node"], "lon_lat": coordinates[rows[0]["from_node"]]},
        "to": {"edge": finish, "node": rows[-1]["to_node"], "lon_lat": coordinates[rows[-1]["to_node"]]},
        "external_length_m": round(sum(row["length_m"] for row in rows), 2),
        "edge_ids": route, "ramp_edge_ids": [r["sumo_edge_id"] for r in rows if r["road_type"] == "motorway_link"],
        "transitions": turns, "explicit_restrictive_way_tags": {k: v for k, v in restriction_tags.items() if v},
        "duarouter_log": log,
    }


def length(points):
    return sum(dist(a, b) for a, b in zip(points, points[1:]))


def sampled_separation(a, b):
    """Estimate the symmetric point-to-polyline separation with <=1 m spacing."""
    def from_segment(p, x, y):
        dx, dy = y[0] - x[0], y[1] - x[1]
        squared = dx * dx + dy * dy
        if not squared:
            return dist(p, x)
        t = max(0, min(1, ((p[0] - x[0]) * dx + (p[1] - x[1]) * dy) / squared))
        return dist(p, (x[0] + t * dx, x[1] + t * dy))

    def directed(first, second):
        greatest = 0
        for x, y in zip(first, first[1:]):
            samples = max(ceil(dist(x, y)), 1)
            for index in range(samples + 1):
                p = tuple(a + (b - a) * index / samples for a, b in zip(x, y))
                greatest = max(greatest, min(from_segment(p, a, b) for a, b in zip(second, second[1:])))
        return greatest

    return round(max(directed(a, b), directed(b, a)), 3)


def west_geometry(net, xml, coordinates, attributes):
    id_ = "636778917"
    row = next(r for r in attributes if r["edge_id"] == id_)
    feature_id = f"osm:way:{row['osm_way_id']}"
    feature = next(f for f in read_json("gis/roads.geojson")["features"] if f["id"] == feature_id)
    geographic = feature["geometry"]["coordinates"]
    require(feature["properties"]["osm_node_ids"][0] == row["from_node"], "Unexpected split in west merge GIS")
    edge = net.getEdge(id_)
    merge = edge.getFromNode()
    xml_edge = xml.find(f"edge[@id='{id_}']")
    stored = [tuple(map(float, xy.split(","))) for xy in xml_edge.attrib["shape"].split()]
    render = edge.getShape()
    reconstructed = edge.getShape(includeJunctions=True)
    with projector(xml.find("location").attrib) as (project, unproject):
        source = [project(*xy) for xy in geographic]
        check_nodes = [dist(project(*coordinates[n.getID()]), n.getCoord()) for n in net.getNodes()
                       if n.getType() != "internal"]
        max_node_difference = max(check_nodes)
        require(max_node_difference < 0.05, "Bad CRS or offset")
        dx, dy = (source[1][i] - source[0][i] for i in range(2))
        ox, oy = (render[0][i] - source[0][i] for i in range(2))
        unit = dist(source[0], source[1])
        internal = []
        for e in merge.getIncoming():
            if e.getFunction() == "internal":
                continue
            for c in e.getOutgoing().get(edge, []):
                lane = net.getLane(c.getViaLaneID())
                internal.append({"approach_edge": e.getID(), "from_lane": c.getFromLane().getID(),
                                 "internal_lane": lane.getID(), "to_lane": c.getToLane().getID(),
                                 "length_m": lane.getLength()})
        lines = {"original_gis": source, "stored_sumo_edge_shape": stored,
                 "sumo_lane_midline": render, "sumo_midline_with_junction_centers": reconstructed}
        shapes = []
        for name, xy in lines.items():
            shapes.append({"type": "Feature", "id": name,
                           "properties": {"sumo_edge_id": id_, "gis_feature_id": feature_id,
                                          "length_in_projected_metres": round(length(xy), 3)},
                           "geometry": {"type": "LineString", "coordinates": [unproject(*p) for p in xy]}})
        boundary = xml.find(f"junction[@id='{merge.getID()}']").attrib["shape"].split()
        polygon = [unproject(*map(float, xy.split(","))) for xy in boundary]
        shapes.append({"type": "Feature", "id": "sumo_generated_merge_polygon",
                       "properties": {"node_id": merge.getID()},
                       "geometry": {"type": "Polygon", "coordinates": [polygon + [polygon[0]]]}})
    return {
        "osm_way_id": row["osm_way_id"], "gis_feature_id": feature_id, "sumo_edge_id": id_,
        "source_node": row["from_node"], "target_node": row["to_node"],
        "source_geographic_length_m": row["osm_span_length_m"], "source_projected_length_m": round(length(source), 3),
        "stored_xml_shape_length_m": round(length(stored), 3),
        "sumo_lane_length_m": edge.getLength(), "lane_midline_length_m": round(length(render), 3),
        "lane_midline_plus_centers_length_m": round(length(reconstructed), 3),
        "reported_length_difference_m": round(length(reconstructed) - row["osm_span_length_m"], 2),
        "sampled_max_stored_xml_to_gis_separation_m": sampled_separation(source, stored),
        "sampled_max_lane_midline_to_gis_separation_m": sampled_separation(source, render),
        "midline_start_distance_from_osm_node_m": round(dist(render[0], source[0]), 3),
        "midline_start_station_relative_to_osm_node_m": round((ox * dx + oy * dy) / unit, 3),
        "midline_start_lateral_offset_from_first_osm_segment_m": round(abs(dx * oy - dy * ox) / unit, 3),
        "external_node_projection_max_difference_m": round(max_node_difference, 4),
        "connections_across_merge": internal,
    }, {"type": "FeatureCollection", "attribution": "© OpenStreetMap contributors", "features": shapes}


def main():
    import hashlib

    protected = (RAW, NET, SITE / "gis/roads.geojson", SITE / "mapping/road_mapping.json")
    hashes = {p.relative_to(SITE).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in protected}
    root = ET.parse(RAW).getroot()
    coordinates = {n.attrib["id"]: (float(n.attrib["lon"]), float(n.attrib["lat"])) for n in root.findall("node")}
    ways = {w.attrib["id"]: (tuple(n.attrib["ref"] for n in w.findall("nd")),
                            {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")})
            for w in root.findall("way")}
    net = readNet(str(NET), withInternal=True)
    edges = {e.getID(): e for e in net.getEdges() if e.getFunction() != "internal"}
    with TemporaryDirectory(prefix="xinlian-final-review-") as temp:
        temporary = Path(temp)
        attributes, _, _, mapping = inspect_mapping(temporary, net, edges)
        rows, return_path = path_details(temporary, edges, attributes, ways, coordinates)
    return_path["restriction_relations_in_snapshot"] = sum(
        r.find("tag[@k='type'][@v='restriction']") is not None for r in root.findall("relation")
    )
    geometry, comparison = west_geometry(net, ET.parse(NET).getroot(), coordinates, attributes)
    mapped = defaultdict(list)
    for row in attributes:
        mapped[row["osm_way_id"]].append(row)
    for way, spans in mapped.items():
        refs = ways[way][0]
        spans.sort(key=lambda s: refs.index(s["from_node"]))
        require(all(a["to_node"] == b["from_node"] for a, b in zip(spans, spans[1:])),
                f"Disjoint mapped spans for OSM {way}")
    reverse_pairs = defaultdict(set)
    features = read_json("gis/roads.geojson")["features"]
    for feature in features:
        sequence = tuple(map(tuple, feature["geometry"]["coordinates"]))
        reverse_pairs[min(sequence, sequence[::-1])].add(feature["id"])
    mapping["exact_duplicate_or_reversed_feature_shapes"] = [sorted(v) for v in reverse_pairs.values() if len(v) > 1]
    mapping["many_to_one_edges"] = sorted(k for k, count in Counter(r["edge_id"] for r in attributes).items() if count > 1)
    mapping["one_to_many_spans"] = {
        way: [{k: row[k] for k in ("edge_id", "from_node", "to_node")} for row in spans]
        for way, spans in mapped.items() if len(spans) > 1
    }
    require(hashes == {p.relative_to(SITE).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in protected},
            "Protected input changed")
    with (OUT / "south-return-edges.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    for name, data in (
        ("west-merge-comparison.geojson", comparison),
        ("findings.json", {"protected_sha256": hashes, "south_return": return_path,
                           "west_merge": geometry, "mapping": mapping}),
    ):
        (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(geometry, indent=2))


if __name__ == "__main__":
    main()
