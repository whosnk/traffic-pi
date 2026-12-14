"""Build the validated Xinlian network and its GIS/topology exports."""

from collections import Counter, defaultdict
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET


SUMO = Path(__file__).resolve().parent
SITE = SUMO.parent
RAW = SITE / "osm/raw/xinlian-20261211.osm"
SOURCE_HASH = "5e29cf61aed39637178035f6c2784c0cea30958a2e3ac307b9df75a3566e790c"
LICENSE = "https://www.openstreetmap.org/copyright"
S19_CROSSING_WAYS = {"1387163867", "1387163868"}
G15_CROSSING_LONGITUDE = 120.8067

sys.path.insert(0, str(SITE / "audit"))
from inspect_network import PORTALS, distance, osm_audit, path, sumo_audit, traverse


def write_json(filename, data):
    filename.parent.mkdir(parents=True, exist_ok=True)
    filename.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def run(command, directory):
    binary = Path(os.environ["SUMO_HOME"]) / "bin" / (command[0] + ".exe")
    result = subprocess.run([str(binary), *command[1:]], cwd=directory, capture_output=True,
                            encoding="utf-8", errors="replace", timeout=60)
    log = result.stdout + result.stderr
    if result.returncode:
        raise RuntimeError(f"{command[0]} exited {result.returncode}:\n{log}")
    return log


def source_slice(root, expected_ramps):
    nodes = {n.attrib["id"]: n for n in root.findall("node")}
    ways, tags, graphs = {}, {}, {"G15": defaultdict(list), "S19": defaultdict(list)}
    for way in root.findall("way"):
        way_id = way.attrib["id"]
        refs = tuple(n.attrib["ref"] for n in way.findall("nd"))
        way_tags = {t.attrib["k"]: t.attrib["v"] for t in way.findall("tag")}
        ways[way_id], tags[way_id] = refs, way_tags
        if way_tags["highway"] == "motorway":
            for a, b in zip(refs, refs[1:]):
                graphs[way_tags["ref"]][a].append((b, (way_id, a, b)))

    selected = defaultdict(set)
    for origin, destination, ref in (("N", "S", "G15"), ("S", "N", "G15"),
                                     ("W", "E", "S19"), ("E", "W", "S19")):
        segments = path(traverse(graphs[ref], [PORTALS[origin][0]]), PORTALS[destination][1])
        if not segments:
            raise ValueError(f"Missing OSM route {origin} → {destination}")
        for way_id, a, b in segments:
            selected[way_id].add((a, b))

    cropped = {way_id: ways[way_id] for way_id in expected_ramps}
    for way_id, pairs in selected.items():
        refs = ways[way_id]
        indexes = [i for i, pair in enumerate(zip(refs, refs[1:])) if pair in pairs]
        if len(indexes) != len(pairs) or indexes != list(range(min(indexes), max(indexes) + 1)):
            raise ValueError(f"Non-contiguous crop within way {way_id}")
        cropped[way_id] = refs[min(indexes):max(indexes) + 2]
    return nodes, cropped, tags


def write_inputs(stage, root, nodes, cropped, tags, parameters):
    build_root = ET.Element("osm", version="0.6", generator="Traffic Pi Xinlian")
    ET.SubElement(build_root, "note").text = f"© OpenStreetMap contributors, ODbL 1.0: {LICENSE}"
    build_root.append(deepcopy(root.find("meta")))
    used_nodes = {node for refs in cropped.values() for node in refs}
    for node_id in sorted(used_nodes, key=int):
        build_root.append(deepcopy(nodes[node_id]))

    features, provenance = [], {}
    for way_id in sorted(cropped, key=int):
        refs, raw_tags = cropped[way_id], tags[way_id]
        model_class = "ramp" if raw_tags["highway"] == "motorway_link" else raw_tags["ref"]
        if model_class == "S19":
            if way_id in S19_CROSSING_WAYS:
                model_class = "S19_crossing"
            else:
                sides = {float(nodes[node].attrib["lon"]) < G15_CROSSING_LONGITUDE for node in refs}
                if len(sides) != 1:
                    raise ValueError(f"Unclassified S19 crossing way {way_id}")
                model_class = "S19_west" if sides == {True} else "S19_east"
        way = ET.SubElement(build_root, "way", id=way_id)
        for node_id in refs:
            ET.SubElement(way, "nd", ref=node_id)
        values = {}
        for name in ("lanes", "maxspeed"):
            override = parameters[model_class][name]
            if name in raw_tags:
                values[name] = {"value": raw_tags[name], "source": "osm"}
            elif override is not None:
                values[name] = {"value": override["value"], "source": override["source"],
                                "parameter": f"{model_class}.{name}"}
            else:
                raise ValueError(f"No source for {way_id}.{name}")
        provenance[way_id] = values
        model_tags = {**raw_tags, **{k: str(v["value"]) for k, v in values.items()}}
        for k, v in model_tags.items():
            ET.SubElement(way, "tag", k=k, v=v)

        features.append({
            "type": "Feature", "id": f"osm:way:{way_id}",
            "properties": {"osm_way_id": way_id, "data_source": "openstreetmap",
                           "osm_node_ids": list(refs), "osm_tags": raw_tags},
            "geometry": {"type": "LineString", "coordinates": [
                [float(nodes[n].attrib["lon"]), float(nodes[n].attrib["lat"])] for n in refs
            ]},
        })
    ET.indent(build_root)
    ET.ElementTree(build_root).write(stage / "xinlian-import.osm.xml", encoding="utf-8", xml_declaration=True)
    write_json(stage / "gis/roads.geojson", {
        "type": "FeatureCollection", "attribution": "© OpenStreetMap contributors", "license": LICENSE,
        "features": features,
    })
    return provenance


def export_network(stage, root, source_nodes, cropped, tags, provenance, core_ramps, log):
    network = ET.parse(stage / "xinlian.net.xml").getroot()
    nodes = [{"node_id": n.attrib["id"], "x": float(n.attrib["x"]), "y": float(n.attrib["y"]),
              "node_type": n.attrib["type"]}
             for n in network.findall("junction") if n.get("type") != "internal"]
    edges, mapping = [], []
    road_edges = defaultdict(set)
    geometric_pairs = set()
    for edge in network.findall("edge"):
        if edge.get("function") == "internal":
            continue
        data = edge.attrib
        edge_id, origin, destination = data["id"], data["from"], data["to"]
        lanes = edge.findall("lane")
        original = {i for holder in [edge, *lanes] for item in holder.findall("param[@key='origId']")
                    for i in item.attrib["value"].split()}
        if not original or not original <= cropped.keys():
            raise ValueError(f"Unresolved origId mapping for {edge_id}: {original}")
        road_types = {tags[w]["highway"] for w in original}
        road_names = {tags[w].get("ref", "ramp") for w in original}
        if len(road_types) != 1 or len(road_names) != 1:
            raise ValueError(f"Mixed types or route refs for edge {edge_id}")
        road_type, road_name = next(iter(road_types)), next(iter(road_names))
        road_edges[road_name].add(edge_id)
        for way_id in sorted(original, key=int):
            mapping.append({
                "road_segment_id": f"xinlian:{edge_id}", "gis_feature_id": f"osm:way:{way_id}",
                "sumo_edge_id": edge_id, "topology_edge_id": edge_id, "osm_way_id": way_id,
                "attribute_provenance": provenance[way_id],
            })
        if len(original) != 1:
            raise ValueError(f"Conservative import unexpectedly merged {original}")
        way_id = next(iter(original))
        refs = cropped[way_id]
        if origin not in refs or destination not in refs or refs.index(origin) >= refs.index(destination):
            raise ValueError(f"Wrong way direction or unexpected nodes for {edge_id}")
        span = refs[refs.index(origin):refs.index(destination) + 1]
        geometric_pairs.update((way_id, a, b) for a, b in zip(span, span[1:]))
        speeds = {float(l.attrib["speed"]) for l in lanes}
        lengths = {float(l.attrib["length"]) for l in lanes}
        expected = provenance[way_id]
        if len(lanes) != int(expected["lanes"]["value"]) or len(speeds) != 1 or len(lengths) != 1:
            raise ValueError(f"Unexpected SUMO lane attributes on {edge_id}")
        speed, length = next(iter(speeds)), next(iter(lengths))
        if abs(speed - float(expected["maxspeed"]["value"]) / 3.6) > 0.006 or length <= 0:
            raise ValueError(f"Unexpected speed or length on {edge_id}")
        edges.append({"edge_id": edge_id, "from_node": origin, "to_node": destination,
                      "length": length, "lane_count": len(lanes), "speed_limit": speed,
                      "road_type": road_type, "road_ref": road_name if road_type == "motorway" else None})

    expected_pairs = {(w, a, b) for w, refs in cropped.items() for a, b in zip(refs, refs[1:])}
    if geometric_pairs != expected_pairs:
        raise ValueError("Incomplete geometric coverage of the cropped OSM ways")
    node_ids = {n["node_id"] for n in nodes}
    if {e[k] for e in edges for k in ("from_node", "to_node")} != node_ids:
        raise ValueError("Missing or unreferenced topology nodes")
    starts = defaultdict(list)
    ends = defaultdict(list)
    for edge in edges:
        starts[edge["from_node"]].append(edge["edge_id"])
        ends[edge["to_node"]].append(edge["edge_id"])
    if starts.keys() - ends.keys() != {entry for entry, _ in PORTALS.values()}:
        raise ValueError("Unexpected source nodes")
    if ends.keys() - starts.keys() != {exit_node for _, exit_node in PORTALS.values()}:
        raise ValueError("Unexpected sink nodes")
    portals = {name: (starts[entry][0], ends[exit_node][0]) for name, (entry, exit_node) in PORTALS.items()}
    checks = sumo_audit(network, cropped, portals, road_edges)
    uncovered = set(cropped) - set(checks["passenger_routes_cover_osm_ways"])
    if (uncovered or checks["missing_osm_highway_ways"] or checks["passenger_uncovered_external_edges"]
            or not all(checks["passenger_lane_connections"].values())
            or not all(checks["passenger_mainline_only"].values())):
        raise ValueError(f"Passenger route check failed; uncovered OSM ways: {sorted(uncovered)}")

    location = network.find("location").attrib
    # Convert with SUMO/PROJ itself and compare every external junction to WGS84 input.
    run(["netconvert", "-s", "xinlian.net.xml", "--plain-output-prefix", "inverse",
         "--proj.plain-geo", "true", "--precision.geo", "8", "-o", "inverse.net.xml"], stage)
    back = {n.attrib["id"]: (float(n.attrib["y"]), float(n.attrib["x"]))
            for n in ET.parse(stage / "inverse.nod.xml").getroot().findall("node")}
    max_error = max(distance(back[i], (float(source_nodes[i].attrib["lat"]),
                                      float(source_nodes[i].attrib["lon"]))) for i in node_ids)
    if max_error > 0.05:
        raise ValueError(f"Projected coordinates differ by up to {max_error:.3f} m")
    zone = int(re.search(r"\+zone=(\d+)", location["projParameter"])[1])
    north = "+south" not in location["projParameter"]
    write_json(stage / "topology/coordinates.json", {
        "gis": {"epsg": 4326, "axis_order": ["longitude", "latitude"], "unit": "degree"},
        "sumo": {"projected_epsg": (32600 if north else 32700) + zone,
                 "axis_order": ["x_easting", "y_northing"], "unit": "m",
                 "offset_applied_to_projected_xy": [float(v) for v in location["netOffset"].split(",")],
                 "xy_to_utm": "Subtract the corresponding netOffset component from SUMO x and y.",
                 "location": location},
        "edge_units": {"length": "m", "speed_limit": "m/s", "lane_count": "count"},
        "scope": "External junctions and road edges; internal turning lanes remain in SUMO net.xml.",
    })
    write_json(stage / "topology/nodes.json", nodes)
    write_json(stage / "topology/edges.json", edges)
    write_json(stage / "mapping/road_mapping.json", mapping)
    write_json(stage / "audit/sumo-network-checks.json", {
        "osm_base": root.find("meta").attrib["osm_base"], "osm_sha256": SOURCE_HASH,
        "sumo_version": "1.28.0", "external_nodes": len(nodes),
        "internal_edges": sum(e.get("function") == "internal" for e in network.findall("edge")),
        "source_ways_by_type": dict(Counter(tags[w]["highway"] for w in cropped)),
        "core_ramp_ways": sorted(core_ramps, key=int), "source_geometry_segments": len(expected_pairs),
        "max_projected_node_round_trip_error_m": round(max_error, 4),
        "mapping_rows": len(mapping), "netconvert_log": log.splitlines(), **checks,
    })


def main():
    if hashlib.sha256(RAW.read_bytes()).hexdigest() != SOURCE_HASH:
        raise ValueError("Unexpected original OSM checksum")
    root = ET.parse(RAW).getroot()
    _, _, audit = osm_audit(root)
    core_ramps = set(audit["portal_to_portal_link_ids"])
    if len(core_ramps) != 34:
        raise ValueError("Expected 34 OSM ramp ways in the validated scope")
    nodes, cropped, tags = source_slice(root, core_ramps)
    parameters = json.loads((SUMO / "parameters.json").read_text(encoding="utf-8"))["parameters"]
    with TemporaryDirectory(prefix="traffic-pi-xinlian-build-") as temporary:
        stage = Path(temporary)
        version = run(["netconvert", "--version"], stage)
        if not re.search(r"\bnetconvert 1\.28\.0\b", version):
            raise ValueError(f"Expected netconvert 1.28.0: {version.splitlines()[0]}")
        for name in ("xinlian.netccfg", "xinlian.sumocfg"):
            shutil.copyfile(SUMO / name, stage / name)
        provenance = write_inputs(stage, root, nodes, cropped, tags, parameters)
        log = run(["netconvert", "-c", "xinlian.netccfg"], stage)
        print(log, end="")
        run(["sumo", "-c", "xinlian.sumocfg"], stage)
        export_network(stage, root, nodes, cropped, tags, provenance, core_ramps, log)
        for name in ("xinlian-import.osm.xml", "xinlian.net.xml"):
            shutil.copyfile(stage / name, SUMO / name)
        for folder in ("gis", "topology", "mapping", "audit"):
            (SITE / folder).mkdir(exist_ok=True)
            for source in (stage / folder).iterdir():
                shutil.copyfile(source, SITE / folder / source.name)


if __name__ == "__main__":
    main()
