"""Build the local display-only GIS background from the archived OSM response."""

import argparse
import json
from math import asin, cos, radians, sin, sqrt
from pathlib import Path
import xml.etree.ElementTree as ET


SITE = Path(__file__).resolve().parents[1]
SOURCE = SITE / "osm/context/xinlian-context-20261211.json"
BOUNDS = (120.765, 32.178, 120.873, 32.255)
PERIPHERY_BOUNDS = (120.726, 32.153, 120.916, 32.279)
LICENSE = "https://www.openstreetmap.org/copyright"


def clipped_line(points, bounds=BOUNDS):
    lines = []
    for a, b in zip(points, points[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        start, stop = 0, 1
        checks = ((-dx, a[0] - bounds[0]), (dx, bounds[2] - a[0]),
                  (-dy, a[1] - bounds[1]), (dy, bounds[3] - a[1]))
        for d, allowance in checks:
            if d < 0:
                start = max(start, allowance / d)
            elif d > 0:
                stop = min(stop, allowance / d)
            elif allowance < 0:
                start = 2
        if start >= stop:
            continue
        first = a if start == 0 else (round(a[0] + start * dx, 8), round(a[1] + start * dy, 8))
        last = b if stop == 1 else (round(a[0] + stop * dx, 8), round(a[1] + stop * dy, 8))
        if first == last:
            continue
        if lines and lines[-1][-1] == first:
            lines[-1].append(last)
        else:
            lines.append([first, last])
    return lines


def clipped_ring(points, bounds=BOUNDS):
    ring = points[:-1]
    for axis, limit, direction in ((0, bounds[0], 1), (0, bounds[2], -1),
                                   (1, bounds[1], 1), (1, bounds[3], -1)):
        output = []
        for a, b in zip(ring[-1:] + ring[:-1], ring):
            enters = (b[axis] - limit) * direction >= 0
            if enters != ((a[axis] - limit) * direction >= 0):
                other = 1 - axis
                t = (limit - a[axis]) / (b[axis] - a[axis])
                intersection = [0, 0]
                intersection[axis] = limit
                intersection[other] = round(a[other] + t * (b[other] - a[other]), 8)
                output.append(tuple(intersection))
            if enters:
                output.append(b)
        ring = [p for i, p in enumerate(output) if i == 0 or p != output[i - 1]]
    return ring + ring[:1] if len(set(ring)) >= 3 else []


def length_m(points):
    def distance(a, b):
        lon1, lat1 = map(radians, a)
        lon2, lat2 = map(radians, b)
        return 12_742_000 * asin(sqrt(sin((lat2 - lat1) / 2) ** 2
                                       + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2))

    return round(sum(distance(a, b) for a, b in zip(points, points[1:])), 1)


def feature(element, bounds=BOUNDS):
    tags = element["tags"]
    osm_id = str(element["id"])
    id_ = f"osm:{element['type']}:{osm_id}"
    properties = {"gis_feature_id": id_, "osm_id": osm_id, "name": tags.get("name:zh") or tags.get("name"),
                  "ref": tags.get("ref"), "data_source": "openstreetmap"}
    if element["type"] == "node":
        geometry = {"type": "Point", "coordinates": (element["lon"], element["lat"])}
        properties.update(kind="place", importance=tags["place"])
    elif element["type"] == "way":
        points = [(node["lon"], node["lat"]) for node in element["geometry"]]
        if "highway" in tags or "waterway" in tags or "railway" in tags:
            lines = clipped_line(points, bounds)
            if not lines:
                return None
            geometry = ({"type": "LineString", "coordinates": lines[0]} if len(lines) == 1 else
                        {"type": "MultiLineString", "coordinates": lines})
            if "highway" in tags:
                road_type = tags["highway"]
                major = road_type.split("_")[0] in {"trunk", "primary", "secondary", "tertiary"}
                start, *_, end = element["nodes"]
                if tags.get("oneway") == "-1":
                    start, end = end, start
                properties.update(kind="major" if major else "minor", road_type=road_type,
                                  osm_way_id=osm_id, oneway=tags.get("oneway"),
                                  lanes=tags.get("lanes"), maxspeed=tags.get("maxspeed"),
                                  length_m=length_m(points), from_node=str(start), to_node=str(end))
            elif "waterway" in tags:
                properties.update(kind="waterway", importance=tags["waterway"])
            else:
                properties.update(kind="railway")
        else:
            if len(points) < 4 or points[0] != points[-1]:
                return None
            ring = clipped_ring(points, bounds)
            if not ring:
                return None
            geometry = {"type": "Polygon", "coordinates": [ring]}
            land = tags.get("landuse")
            kind = ("water" if tags.get("natural") in ("water", "wetland") or land in ("reservoir", "basin")
                    else "residential" if land == "residential"
                    else "agricultural" if land in ("farmland", "orchard")
                    else "building" if "building" in tags else "green")
            properties.update(kind=kind)
    else:
        return None
    return {"type": "Feature", "id": id_, "properties": properties, "geometry": geometry}


def main():
    snapshot = json.loads(SOURCE.read_text(encoding="utf-8"))
    features = [f for item in snapshot["elements"] if (f := feature(item)) is not None]
    # The named motorway junction is in the original highway snapshot, which is read only.
    root = ET.parse(SITE / "osm/raw/xinlian-20261211.osm").getroot()
    junction = root.find("node[@id='6004390553']")
    name = junction.find("tag[@k='name']").attrib["v"]
    junction_id = "osm:node:6004390553"
    features.append({"type": "Feature", "id": junction_id, "properties": {
        "kind": "junction_label", "name": name, "osm_id": "6004390553", "data_source": "openstreetmap",
    }, "geometry": {"type": "Point", "coordinates": [float(junction.attrib[k]) for k in ("lon", "lat")]}})
    collection = {
        "type": "FeatureCollection", "bbox": list(BOUNDS), "attribution": "© OpenStreetMap contributors",
        "license": LICENSE, "osm_base": snapshot["osm3s"]["timestamp_osm_base"], "features": features,
    }
    (SITE / "gis/context.geojson").write_text(json.dumps(collection, ensure_ascii=False, separators=(",", ":")) + "\n",
                                               encoding="utf-8")


def export_buildings():
    snapshot = json.loads((SITE / "osm/context/xinlian-surface-20261211.json").read_text(encoding="utf-8"))
    features = []
    for item in snapshot["elements"]:
        if "building" not in item["tags"]:
            continue
        points = [(node["lon"], node["lat"]) for node in item["geometry"]]
        if points[0] != points[-1] or not (ring := clipped_ring(points)):
            continue
        osm_id = str(item["id"])
        features.append({"type": "Feature", "id": f"osm:way:{osm_id}", "properties": {
            "kind": "building", "osm_id": osm_id, "data_source": "openstreetmap", "building": item["tags"]["building"],
        }, "geometry": {"type": "Polygon", "coordinates": [ring]}})
    collection = {
        "type": "FeatureCollection", "bbox": list(BOUNDS), "attribution": "© OpenStreetMap contributors",
        "license": LICENSE, "osm_base": snapshot["osm3s"]["timestamp_osm_base"], "features": features,
    }
    (SITE / "gis/buildings.geojson").write_text(json.dumps(collection, ensure_ascii=False, separators=(",", ":")) + "\n",
                                                encoding="utf-8")


def export_periphery():
    snapshot = json.loads((SITE / "osm/context/xinlian-periphery-20261211.json").read_text(encoding="utf-8"))
    # This snapshot has no matching multipolygon relations. Fail on a future change
    # so the import never silently drops relation geometry.
    if any(item["type"] == "relation" for item in snapshot["elements"]):
        raise ValueError("Multipolygon relations need ring assembly before import")
    features = [f for item in snapshot["elements"] if (f := feature(item, PERIPHERY_BOUNDS)) is not None]
    collection = {
        "type": "FeatureCollection", "bbox": list(PERIPHERY_BOUNDS), "attribution": "© OpenStreetMap contributors",
        "license": LICENSE, "osm_base": snapshot["osm3s"]["timestamp_osm_base"], "features": features,
    }
    (SITE / "gis/periphery.geojson").write_text(json.dumps(collection, ensure_ascii=False, separators=(",", ":")) + "\n",
                                                encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--buildings", action="store_true", help="Export only the supplemental building footprints")
    group.add_argument("--periphery", action="store_true", help="Export the separate expanded background")
    args = parser.parse_args()
    if args.buildings:
        export_buildings()
    elif args.periphery:
        export_periphery()
    else:
        main()
