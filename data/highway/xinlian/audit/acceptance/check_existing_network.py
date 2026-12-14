"""Read-only acceptance checks for the released Xinlian network."""

import csv
import hashlib
import json
from math import dist
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict


OUT = Path(__file__).resolve().parent
SITE = OUT.parent.parent
SUMO_HOME = Path(os.environ["SUMO_HOME"])
NET = SITE / "sumo/xinlian.net.xml"
RAW = SITE / "osm/raw/xinlian-20261211.osm"

sys.path.insert(0, str(SUMO_HOME / "tools"))
sys.path.insert(0, str(SITE / "audit"))
from sumolib.net import readNet
from inspect_network import PORTALS, distance, traverse


STRAIGHT = {"NS": "G15", "SN": "G15", "WE": "S19", "EW": "S19"}
PURPOSES = {
    "osm/raw/xinlian-20261211.osm": "Original Overpass OSM snapshot",
    "gis/roads.geojson": "Clipped OSM road geometry and raw attributes",
    "sumo/build_network.py": "Previous-stage network build and export program",
    "sumo/capture_gui.py": "Previous-stage GUI screenshot program",
    "sumo/parameters.json": "Design references and modeling assumptions",
    "sumo/xinlian-import.osm.xml": "Clipped and parameterized netconvert input",
    "sumo/xinlian.net.xml": "Released SUMO network and internal lane connections",
    "sumo/xinlian.netccfg": "Previous-stage netconvert settings",
    "sumo/xinlian.sumocfg": "SUMO network-only smoke-test configuration",
    "topology/nodes.json": "External junction coordinates and types",
    "topology/edges.json": "External edge and lane attributes",
    "topology/coordinates.json": "CRS, offset and units",
    "mapping/road_mapping.json": "Source GIS to SUMO and topology mapping with provenance",
    "audit/checks.json": "Previous raw OSM quality audit",
    "audit/inspect_network.py": "Previous OSM quality audit program",
    "audit/link-connections.csv": "Previous inventory of OSM connector topology",
    "audit/missing-attributes.csv": "Previous inventory of missing OSM tags",
    "audit/sumo-network-checks.json": "Previous-stage network build verification",
    "audit/way-attributes.csv": "Previous-stage raw OSM way attributes",
    "audit/xinlian-sumo-gui.png": "Previous-stage network overview",
    "audit/xinlian-sumo-gui-detail.png": "Previous-stage interchange detail",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(name):
    return json.loads((SITE / name).read_text(encoding="utf-8"))


def inventory():
    files = sorted(file for file in SITE.rglob("*") if file.is_file() and OUT not in file.parents)
    rows = []
    for file in files:
        name = file.relative_to(SITE).as_posix()
        rows.append({"path": f"data/highway/xinlian/{name}", "size_bytes": file.stat().st_size,
                     "sha256": hashlib.sha256(file.read_bytes()).hexdigest(),
                     "purpose": PURPOSES.get(name, "Existing file outside the expected baseline")})
    require(PURPOSES.keys() <= {f.relative_to(SITE).as_posix() for f in files}, "Incomplete file inventory")
    return rows


def run(directory, executable, *arguments):
    result = subprocess.run([str(SUMO_HOME / "bin" / (executable + ".exe")), *map(str, arguments)],
                            cwd=directory, capture_output=True, encoding="utf-8", errors="replace", timeout=60)
    require(result.returncode == 0, f"{executable} exited {result.returncode}: {result.stderr}")
    return (result.stdout + result.stderr).splitlines()


def write_xml(root, filename):
    ET.ElementTree(root).write(filename, encoding="utf-8", xml_declaration=True)


def write_csv(name, rows):
    with (OUT / name).open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def portal_edges(edges):
    portals = {}
    for name, (source, sink) in PORTALS.items():
        start = [e.getID() for e in edges.values() if e.getFromNode().getID() == source]
        end = [e.getID() for e in edges.values() if e.getToNode().getID() == sink]
        require(len(start) == len(end) == 1, f"Ambiguous portal {name}")
        portals[name] = (start[0], end[0])
    return portals


def inspect_graph(net, edges, portals, edge_roads):
    junctions = {n.getID() for n in net.getNodes() if n.getType() != "internal"}
    starts = {e.getFromNode().getID() for e in edges.values()}
    ends = {e.getToNode().getID() for e in edges.values()}
    require(junctions == starts | ends, "Isolated or missing external junction")
    require(starts - ends == {a for a, _ in PORTALS.values()}, "Unexpected source junction")
    require(ends - starts == {b for _, b in PORTALS.values()}, "Unexpected sink junction")
    entry_edges = {entry for entry, _ in portals.values()}
    exit_edges = {exit_edge for _, exit_edge in portals.values()}
    outgoing, incoming, internal_errors, banned, turns = defaultdict(list), defaultdict(list), [], [], []
    key_nodes = {"6004376801", "9320004034", "621223038", "6004390553"}
    key_connections = defaultdict(list)
    for edge_id, edge in edges.items():
        for followers in edge.getOutgoing().values():
            for connection in followers:
                target = connection.getTo()
                origin_lane, destination_lane = connection.getFromLane(), connection.getToLane()
                junction = edge.getToNode().getID()
                require(junction == target.getFromNode().getID(), f"Different endpoints on {connection}")
                if connection.getDirection() in ("t", "T") or edge.getFromNode() == target.getToNode():
                    turns.append(str(connection))
                if not all(item.allows("passenger") for item in (origin_lane, destination_lane, connection)):
                    banned.append(str(connection))
                    continue
                via_id = connection.getViaLaneID()
                # Check the links that SUMO uses inside the junction, including multi-part turns.
                visited = set()
                while via_id:
                    via = net.getLane(via_id)
                    next_steps = [follow for follow in via.getOutgoing()
                                  if follow.getToLane() == destination_lane and follow.allows("passenger")]
                    if via_id in visited or not via.allows("passenger") or len(next_steps) != 1:
                        internal_errors.append(str(connection))
                        break
                    visited.add(via_id)
                    via_id = next_steps[0].getViaLaneID()
                outgoing[edge_id].append(target.getID())
                incoming[target.getID()].append(edge_id)
                if junction in key_nodes:
                    key_connections[junction].append((origin_lane.getID(), destination_lane.getID()))
    require(not (turns or internal_errors or banned), "Unexpected turnaround or unusable lane connection")
    forward = {edge: [(target, target) for target in targets] for edge, targets in outgoing.items()}
    backward = {edge: [(source, source) for source in sources] for edge, sources in incoming.items()}
    through_edges = traverse(forward, entry_edges).keys() & traverse(backward, exit_edges).keys()
    disconnected = sorted(edges.keys() - through_edges)
    require(not disconnected, f"Disconnected internal road edges: {disconnected}")
    require(key_nodes == key_connections.keys(), "Missing key merge or diverge")
    direct_crossovers = [(origin, target) for origin, followers in outgoing.items() for target in set(followers)
                         if {edge_roads[origin], edge_roads[target]} == {"G15", "S19"}]
    require(not direct_crossovers, "Unexpected direct G15/S19 connection without a ramp")
    return_paths = {}
    for name, (start, finish) in portals.items():
        route, _ = net.getShortestPath(edges[start], edges[finish], vClass="passenger")
        if route is not None:
            return_paths[name] = {
                "edges": [edge.getID() for edge in route],
                "ramp_edges": sum(edge_roads[edge.getID()] == "ramp" for edge in route),
                "external_length_m": round(sum(edge.getLength() for edge in route), 2),
            }
    return {"junctions": len(junctions), "lane_connections": sum(map(len, outgoing.values())),
            "portal_edges": portals, "isolated_junctions": [], "disconnected_edges": disconnected,
            "passenger_blocked_connections": banned, "invalid_internal_lane_chains": internal_errors,
            "direct_turnarounds": turns, "same_portal_return_paths": return_paths,
            "direct_highway_crossovers": direct_crossovers, "key_junction_connections": key_connections}


def route_probes(directory, net, edges, portals, edge_roads, return_paths):
    trips = ET.Element("routes")
    ET.SubElement(trips, "vType", id="probePassenger", vClass="passenger")
    requests = {}
    for start, (entry, _) in portals.items():
        for end, (_, exit_edge) in portals.items():
            if start != end or start in return_paths:
                probe = start + end
                requests[probe] = (entry, exit_edge)
                ET.SubElement(trips, "trip", id=probe, type="probePassenger",
                              depart="0", attrib={"from": entry, "to": exit_edge})
    write_xml(trips, directory / "probe.trips.xml")
    log = run(directory, "duarouter", "-n", NET, "-r", "probe.trips.xml",
              "-o", "probe.rou.xml", "--routing-algorithm", "dijkstra", "--no-step-log", "true")
    solved = {v.attrib["id"]: v.find("route").attrib["edges"].split()
              for v in ET.parse(directory / "probe.rou.xml").getroot().findall("vehicle")}
    require(solved.keys() == requests.keys(), "Missing duarouter solutions")
    results, diagnostic_returns = [], []
    for probe, (entry, exit_edge) in requests.items():
        route = solved[probe]
        require((route[0], route[-1]) == (entry, exit_edge), f"Wrong boundaries for {probe}")
        independent, _ = net.getShortestPath(edges[entry], edges[exit_edge], vClass="passenger")
        require(independent is not None, f"SUMO graph found no passenger path for {probe}")
        roads = [edge_roads[e] for e in route]
        if probe in STRAIGHT:
            require(set(roads) == {STRAIGHT[probe]}, f"Mainline probe {probe} leaves its highway")
        elif probe[0] != probe[1]:
            require(roads[0] != roads[-1] and "ramp" in roads, f"Invalid cross-highway probe {probe}")
        else:
            require(roads[0] == roads[-1] and "ramp" in roads, f"Unexpected return route {probe}")
        # Propagate reachable lane indices without assuming a lane change between edges.
        lanes = {l for l in edges[entry].getLanes() if l.allows("passenger")}
        for edge_id in route[1:]:
            lanes = {c.getToLane() for lane in lanes for c in lane.getOutgoing()
                     if c.getTo().getID() == edge_id and c.allows("passenger") and c.getToLane().allows("passenger")}
        require(lanes, f"No continuous passenger lane chain on routed path {probe}")
        group = diagnostic_returns if probe[0] == probe[1] else results
        group.append({"probe": probe, "from_edge": entry, "to_edge": exit_edge,
                      "length_m_external_edges": round(sum(edges[e].getLength() for e in route), 2),
                      "ramp_edge_count": roads.count("ramp"), "continuous_lane_chain": bool(lanes),
                      "route_edges": route})
    return results, diagnostic_returns, log


def inspect_mapping(directory, net, edges):
    raw = ET.parse(RAW).getroot()
    osm_nodes = {n.attrib["id"]: (float(n.attrib["lon"]), float(n.attrib["lat"])) for n in raw.findall("node")}
    osm_ways = {w.attrib["id"]: (tuple(n.attrib["ref"] for n in w.findall("nd")),
                               {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")})
                for w in raw.findall("way")}
    topo_edges = {x["edge_id"]: x for x in read_json("topology/edges.json")}
    topo_nodes = {x["node_id"]: x for x in read_json("topology/nodes.json")}
    features = {x["id"]: x for x in read_json("gis/roads.geojson")["features"]}
    mapping = read_json("mapping/road_mapping.json")
    params = read_json("sumo/parameters.json")["parameters"]
    records = defaultdict(list)
    pairs = Counter((r["gis_feature_id"], r["sumo_edge_id"]) for r in mapping)
    require(all(v == 1 for v in pairs.values()), "Duplicate GIS–SUMO pair")
    require({a for a, _ in pairs} == features.keys(), "Missing or extraneous GIS mapping")
    require({b for _, b in pairs} == topo_edges.keys() == edges.keys(), "Incomplete edge IDs")
    require(len(topo_nodes) == len(read_json("topology/nodes.json"))
            and len(topo_edges) == len(read_json("topology/edges.json"))
            and len(features) == len(read_json("gis/roads.geojson")["features"]), "Duplicate exported ID")
    require(topo_nodes.keys() == {n.getID() for n in net.getNodes() if n.getType() != "internal"},
            "Missing or extraneous topology junction")
    for name, row in topo_nodes.items():
        n = net.getNode(name)
        require((row["x"], row["y"]) == n.getCoord() and row["node_type"] == n.getType(),
                f"Wrong topology node {name}")
    for row in mapping:
        edge_id, gis_id, osm_id = row["sumo_edge_id"], row["gis_feature_id"], row["osm_way_id"]
        require(row["topology_edge_id"] == edge_id and row["road_segment_id"] == f"xinlian:{edge_id}",
                f"Invalid mapping IDs for {edge_id}")
        feature = features[gis_id]
        props = feature["properties"]
        refs, tags = osm_ways[osm_id]
        require(gis_id == f"osm:way:{osm_id}" and props["osm_way_id"] == osm_id and props["osm_tags"] == tags,
                f"Wrong GIS provenance for {gis_id}")
        selected = props["osm_node_ids"]
        start = refs.index(selected[0])
        require(tuple(selected) == refs[start:start + len(selected)], f"Noncontiguous GIS geometry for {gis_id}")
        require(feature["geometry"]["type"] == "LineString" and
                feature["geometry"]["coordinates"] == [list(osm_nodes[n]) for n in selected],
                f"Changed coordinates for {gis_id}")
        records[edge_id].append(row)

    attribute_rows, missing, roads = [], [], {}
    covered_segments = Counter()
    for edge_id, edge in edges.items():
        from_id, to_id = edge.getFromNode().getID(), edge.getToNode().getID()
        length, lane_count, speed = edge.getLength(), edge.getLaneNumber(), edge.getSpeed()
        require(length > 0 and speed > 0 and lane_count > 0, f"Nonpositive road attribute on {edge_id}")
        current = topo_edges[edge_id]
        require((from_id, to_id, length, lane_count, speed) ==
                tuple(current[k] for k in ("from_node", "to_node", "length", "lane_count", "speed_limit")),
                f"SUMO and topology disagree on {edge_id}")
        originals = {value for holder in [edge, *edge.getLanes()]
                     for value in holder.getParam("origId", "").split()}
        require(originals == {row["osm_way_id"] for row in records[edge_id]}, f"Bad origId for {edge_id}")
        roads[edge_id] = current["road_ref"] or "ramp"
        for row in records[edge_id]:
            osm_id = row["osm_way_id"]
            selected = features[row["gis_feature_id"]]["properties"]["osm_node_ids"]
            tags = osm_ways[osm_id][1]
            require(tags["highway"] == current["road_type"] and edge.getType() == f"highway.{tags['highway']}"
                    and (tags.get("ref") == current["road_ref"] or tags["highway"] == "motorway_link"),
                    f"OSM road type mismatch for {edge_id}")
            require(tags["oneway"] == "yes" and selected.index(from_id) < selected.index(to_id),
                    f"Reversed road {edge_id}")
            span = selected[selected.index(from_id):selected.index(to_id) + 1]
            covered_segments.update((osm_id, a, b) for a, b in zip(span, span[1:]))
            span_length = sum(distance(tuple(reversed(osm_nodes[a])), tuple(reversed(osm_nodes[b])))
                              for a, b in zip(span, span[1:]))
            full_shape = edge.getShape(includeJunctions=True)
            full_length = sum(dist(a, b) for a, b in zip(full_shape, full_shape[1:]))
            provenance = row["attribute_provenance"]
            for tag, effective in (("lanes", lane_count), ("maxspeed", speed * 3.6)):
                item = provenance[tag]
                require(abs(float(item["value"]) - effective) <= 0.021, f"Bad effective {tag} for {edge_id}")
                if tag in tags:
                    require(item["source"] == "osm" and item["value"] == tags[tag], f"Bad OSM {tag} on {edge_id}")
                else:
                    group, property_name = item["parameter"].split(".")
                    declared = params[group][property_name]
                    require((item["value"], item["source"]) == (declared["value"], declared["source"]),
                            f"Untracked model parameter on {edge_id}")
                    missing.append({"edge_id": edge_id, "osm_way_id": osm_id, "missing_osm_tag": tag,
                                    "model_value": item["value"], "model_value_source": item["source"],
                                    "parameter_id": item["parameter"]})
            attribute_rows.append({
                "edge_id": edge_id, "from_node": from_id, "to_node": to_id, "osm_way_id": osm_id,
                "osm_ref": tags.get("ref", ""), "osm_highway": tags["highway"], "osm_oneway": tags["oneway"],
                "sumo_length_m": length, "osm_span_length_m": round(span_length, 2),
                "sumo_minus_osm_length_m": round(length - span_length, 2),
                "sumo_centerline_including_junction_centers_m": round(full_length, 2),
                "osm_lanes": tags.get("lanes", ""), "lane_count": lane_count,
                "lane_source": provenance["lanes"]["source"], "osm_maxspeed": tags.get("maxspeed", ""),
                "speed_m_s": speed, "speed_source": provenance["maxspeed"]["source"],
                "incoming_edges": " ".join(sorted(e.getID() for e in edge.getIncoming() if e.getID() in edges)),
                "outgoing_edges": " ".join(sorted(e.getID() for e in edge.getOutgoing() if e.getID() in edges)),
            })
    expected_segments = Counter((f["properties"]["osm_way_id"], a, b) for f in features.values()
                                for ns in [f["properties"]["osm_node_ids"]] for a, b in zip(ns, ns[1:]))
    require(covered_segments == expected_segments, "Gaps or duplicates in directional GIS geometry coverage")

    # Read the network and export plain geographic nodes only to the disposable audit directory.
    run(directory, "netconvert", "-s", NET, "--plain-output-prefix", "inverse",
        "--proj.plain-geo", "true", "--precision.geo", "8")
    inverse = {n.attrib["id"]: (float(n.attrib["y"]), float(n.attrib["x"]))
               for n in ET.parse(directory / "inverse.nod.xml").getroot().findall("node")}
    coords = read_json("topology/coordinates.json")
    location = ET.parse(NET).getroot().find("location").attrib
    require(coords["gis"]["epsg"] == 4326 and coords["sumo"]["projected_epsg"] == 32651
            and coords["sumo"]["location"] == location and "+zone=51" in location["projParameter"]
            and coords["sumo"]["offset_applied_to_projected_xy"] ==
            list(map(float, location["netOffset"].split(","))), "CRS metadata mismatch")
    errors = [distance(inverse[n], tuple(reversed(osm_nodes[n]))) for n in topo_nodes]
    require(max(errors) < 0.05, "Coordinate error exceeds five centimeters")
    per_feature = Counter(a for a, _ in pairs)
    return attribute_rows, missing, roads, {
        "external_edges": len(edges), "gis_features": len(features), "mapping_rows": len(mapping),
        "one_to_many_features": {a: v for a, v in per_feature.items() if v > 1},
        "missing_mappings": [], "duplicate_pairs": [], "osm_geometry_segments": sum(covered_segments.values()),
        "inverse_checked_nodes": len(errors), "max_inverse_error_m": round(max(errors), 4),
    }


def screenshots(directory, net, edges, roads):
    (x0, y0), (x1, y1) = net.getBBoxXY()
    center = net.getNode("12395312110").getCoord()
    polygons = ET.Element("additional")
    for edge_id, edge in edges.items():
        if roads[edge_id] in ("G15", "S19"):
            color = "30,81,185" if roads[edge_id] == "G15" else "191,62,22"
            ET.SubElement(polygons, "poly", id=edge_id, color=color, layer="100", fill="false", lineWidth="11",
                          shape=" ".join(f"{x},{y}" for x, y in edge.getShape()))
    overlay = directory / "mainlines.add.xml"
    write_xml(polygons, overlay)
    overview = (85, (x0 + x1) / 2, (y0 + y1) / 2)
    names = []
    for name, viewport, extra in (
        ("network-overview.png", overview, []),
        ("g15-s19-mainlines.png", overview, ["--additional-files", overlay]),
        ("interchange-ramps.png", (330, *center), []),
    ):
        zoom, x, y = viewport
        view = ET.Element("viewsettings")
        ET.SubElement(view, "scheme", name="standard")
        ET.SubElement(view, "viewport", zoom=str(zoom), x=str(x), y=str(y), angle="0")
        snapshot = directory / name
        ET.SubElement(view, "snapshot", file=str(snapshot), time="1")
        settings = directory / "view.xml"
        write_xml(view, settings)
        run(directory, "sumo-gui", "-n", NET, "--gui-settings-file", settings,
            "--window-size", "1400,1050", "--end", "2", "--delay", "150",
            "--start", "--quit-on-end", "--no-step-log", "true", *extra)
        image = snapshot.read_bytes()
        require(image.startswith(b"\x89PNG\r\n\x1a\n") and len(image) > 5000, f"Invalid GUI capture {name}")
        (OUT / name).write_bytes(image)
        names.append(name)
    return names


def main():
    before = inventory()
    net = readNet(str(NET), withInternal=True)
    edges = {e.getID(): e for e in net.getEdges() if e.getFunction() != "internal"}
    portals = portal_edges(edges)
    with TemporaryDirectory(prefix="xinlian-acceptance-") as temp:
        directory = Path(temp)
        attributes, missing, roads, mapping = inspect_mapping(directory, net, edges)
        graph = inspect_graph(net, edges, portals, roads)
        results, diagnostic_returns, log = route_probes(directory, net, edges, portals, roads,
                                                       graph["same_portal_return_paths"])
        images = screenshots(directory, net, edges, roads)
        version = {tool: run(directory, tool, "--version")[0]
                   for tool in ("sumo", "duarouter", "sumo-gui")}
    require(inventory() == before, "Existing project files changed during validation")
    write_csv("file-inventory.csv", before)
    write_csv("edge-attributes.csv", attributes)
    write_csv("missing-osm-attributes.csv", missing)
    summary = {"versions": version, "network_sha256": hashlib.sha256(NET.read_bytes()).hexdigest(),
               "osm_sha256": hashlib.sha256(RAW.read_bytes()).hexdigest(), "protected_files_identical": True,
               "graph": graph, "routing_probes": results, "diagnostic_return_probes": diagnostic_returns,
               "duarouter_log": log, "mapping": mapping,
               "attribute_rows": len(attributes), "missing_tag_counts": dict(Counter(r["missing_osm_tag"] for r in missing)),
               "provenance_counts": {k: dict(Counter(r[k] for r in attributes))
                                     for k in ("lane_source", "speed_source")}, "gui_snapshots": images}
    (OUT / "results.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: summary[key] for key in ("versions", "protected_files_identical", "attribute_rows",
                                                   "missing_tag_counts", "mapping", "gui_snapshots")}, indent=2))


if __name__ == "__main__":
    main()
