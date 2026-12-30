from __future__ import annotations

import json
import math
import random
import subprocess
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

import sumolib

# Expanded Greater Wuxi + Xishan Extent (~32.8 km x 18.3 km, ~600 km²):
# Extends west across Wuxi Downtown (Liangxi), Wuqiao, Sheng'an, Qianqiao, Rongxiang, Binhu (Xinan/Jinxing/Luzhuang),
# Xizhang/Liutan, and east across full Xishan District (Dongting, Dongbeitang, Xibei, Donggang, Xishan EDZ, Livat, Xidong New Town, Wuxi East Station, Anzhen, Zhaqiao, Houqiao, Ehu & Yangjian)
BBOX = (31.500, 120.200, 31.665, 120.545)  # (south, west, north, east)
CORE_BBOX = (31.564, 120.348, 31.616, 120.472)  # dense street-level residential core in Xishan

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

REPO_ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = REPO_ROOT / "data" / "sumo-cities" / "wuxi-xishan"


def find_sumo_bin(tool: str) -> str:
    import sumo  # type: ignore

    bin_dir = Path(sumo.__file__).resolve().parent / "bin"
    for ext in (".exe", ""):
        cand = bin_dir / f"{tool}{ext}"
        if cand.exists():
            return str(cand)
    return tool


def download_osm(osm_path: Path) -> None:
    if osm_path.exists() and osm_path.stat().st_size > 200_000:
        print(f"[build] Reusing cached OSM file: {osm_path} ({osm_path.stat().st_size // 1024} KB)")
        return

    s, w, n, e = BBOX
    cs, cw, cn, ce = CORE_BBOX
    query = f"""
[out:xml][timeout:140];
(
  way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link)$"]({s},{w},{n},{e});
  way["highway"~"^(residential|unclassified)$"]({cs},{cw},{cn},{ce});
  way["natural"="water"]({s},{w},{n},{e});
  relation["natural"="water"]({s},{w},{n},{e});
  way["waterway"~"^(riverbank|canal|river)$"]({s},{w},{n},{e});
  way["leisure"~"^(park|garden)$"]({s},{w},{n},{e});
  way["landuse"~"^(grass|forest|meadow|recreation_ground)$"]({cs},{cw},{cn},{ce});
);
(._;>;);
out body;
""".strip()

    encoded = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err = None
    for url in OVERPASS_ENDPOINTS:
        print(f"[build] Fetching Wuxi Xishan OSM from {url} ...")
        try:
            req = urllib.request.Request(
                url,
                data=encoded,
                headers={"User-Agent": "BeTrend-CityBuilder/1.0 (Academic Research)"},
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                raw = resp.read()
            if len(raw) < 100_000 or b"<osm" not in raw[:1024]:
                raise RuntimeError(f"Unexpected small/invalid OSM payload ({len(raw)} bytes)")
            osm_path.write_bytes(raw)
            print(f"[build] Saved OSM: {osm_path} ({len(raw) // 1024} KB)")
            return
        except Exception as exc:
            print(f"[build] Endpoint {url} failed: {exc}")
            last_err = exc
    raise RuntimeError(f"All Overpass endpoints failed: {last_err}")


def extract_context_geojson(osm_path: Path, water_path: Path, parks_path: Path) -> tuple[int, int]:
    print("[build] Extracting local water & parks GeoJSON from OSM...")
    nodes: dict[str, tuple[float, float]] = {}
    ways: dict[str, tuple[list[str], dict[str, str]]] = {}
    relations: list[tuple[list[tuple[str, str]], dict[str, str]]] = []

    for _event, elem in ET.iterparse(str(osm_path), events=("end",)):
        tag = elem.tag
        if tag == "node":
            nid = elem.attrib.get("id")
            lat = elem.attrib.get("lat")
            lon = elem.attrib.get("lon")
            if nid and lat and lon:
                nodes[nid] = (round(float(lon), 6), round(float(lat), 6))
            elem.clear()
        elif tag == "way":
            wid = elem.attrib.get("id")
            nds = [c.attrib["ref"] for c in elem if c.tag == "nd" and "ref" in c.attrib]
            tags = {c.attrib["k"]: c.attrib["v"] for c in elem if c.tag == "tag" and "k" in c.attrib and "v" in c.attrib}
            if wid:
                ways[wid] = (nds, tags)
            elem.clear()
        elif tag == "relation":
            members = [
                (c.attrib.get("ref", ""), c.attrib.get("role", ""))
                for c in elem
                if c.tag == "member" and c.attrib.get("type") == "way"
            ]
            tags = {c.attrib["k"]: c.attrib["v"] for c in elem if c.tag == "tag" and "k" in c.attrib and "v" in c.attrib}
            if tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
                relations.append((members, tags))
            elem.clear()

    water_features = []
    park_features = []

    def way_coords(nds: list[str]) -> list[list[float]]:
        return [list(nodes[r]) for r in nds if r in nodes]

    for wid, (nds, tags) in ways.items():
        if len(nds) < 4:
            continue
        is_water = tags.get("natural") == "water" or tags.get("waterway") == "riverbank"
        is_park = (
            tags.get("leisure") in ("park", "garden")
            or tags.get("landuse") in ("grass", "forest", "meadow", "recreation_ground")
            or tags.get("natural") == "wood"
        )
        if not is_water and not is_park:
            continue
        pts = way_coords(nds)
        if len(pts) < 4:
            continue
        if pts[0] != pts[-1]:
            pts.append(pts[0])
        feat = {
            "type": "Feature",
            "properties": {"id": wid, "name": tags.get("name", ""), "kind": "water" if is_water else "park"},
            "geometry": {"type": "Polygon", "coordinates": [pts]},
        }
        if is_water:
            water_features.append(feat)
        else:
            park_features.append(feat)

    for members, tags in relations:
        outer_chains: list[list[str]] = []
        for ref, role in members:
            if role not in ("outer", "") or ref not in ways:
                continue
            nds = ways[ref][0]
            if len(nds) >= 2:
                outer_chains.append(list(nds))

        rings: list[list[str]] = []
        while outer_chains:
            chain = outer_chains.pop(0)
            changed = True
            while changed and chain[0] != chain[-1]:
                changed = False
                for i, other in enumerate(outer_chains):
                    if other[0] == chain[-1]:
                        chain.extend(other[1:])
                        outer_chains.pop(i)
                        changed = True
                        break
                    if other[-1] == chain[-1]:
                        chain.extend(reversed(other[:-1]))
                        outer_chains.pop(i)
                        changed = True
                        break
                    if other[-1] == chain[0]:
                        chain = other[:-1] + chain
                        outer_chains.pop(i)
                        changed = True
                        break
                    if other[0] == chain[0]:
                        chain = list(reversed(other[1:])) + chain
                        outer_chains.pop(i)
                        changed = True
                        break
            if len(chain) >= 4:
                rings.append(chain)

        for ring in rings:
            pts = way_coords(ring)
            if len(pts) < 4:
                continue
            if pts[0] != pts[-1]:
                pts.append(pts[0])
            water_features.append(
                {
                    "type": "Feature",
                    "properties": {"name": tags.get("name", ""), "kind": "water"},
                    "geometry": {"type": "Polygon", "coordinates": [pts]},
                }
            )

    water_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": water_features}, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    parks_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": park_features}, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"[build] Context extracted: {len(water_features)} water polygons, {len(park_features)} park polygons")
    return len(water_features), len(park_features)


def run_netconvert(osm_path: Path, net_path: Path) -> None:
    netconvert = find_sumo_bin("netconvert")
    cmd = [
        netconvert,
        "--osm-files",
        str(osm_path),
        "--output-file",
        str(net_path),
        "--default.spreadtype",
        "center",
        "--geometry.remove",
        "--ramps.guess",
        "--junctions.join",
        "--tls.guess",
        "true",
        "--tls.guess.threshold",
        "13",
        "--tls.guess-signals",
        "true",
        "--tls.join",
        "true",
        "--keep-edges.by-vclass",
        "passenger",
        "--remove-edges.isolated",
        "--no-warnings",
        "true",
    ]
    print("[build] Running netconvert on Wuxi Xishan OSM...")
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not net_path.exists():
        raise RuntimeError(f"netconvert failed: {res.stderr.strip() or res.stdout.strip()}")
    print(f"[build] Built network: {net_path} ({net_path.stat().st_size // 1024} KB)")


def generate_city_demand(net_path: Path, rou_path: Path, target_trips: int = 4500) -> int:
    print("[build] Generating realistic peak demand routes for expanded Wuxi + Xishan...")
    net = sumolib.net.readNet(str(net_path))
    edges = [
        e
        for e in net.getEdges()
        if not e.getID().startswith(":") and e.getLength() >= 25.0 and e.allows("passenger")
    ]
    arterials = [e for e in edges if e.getLaneNumber() >= 2 or e.getSpeed() >= 11.0]
    pool = arterials if len(arterials) >= 80 else edges

    rng = random.Random(42)
    valid_routes: list[list[str]] = []
    attempts = 0
    max_attempts = 3200
    while len(valid_routes) < 520 and attempts < max_attempts:
        attempts += 1
        src = rng.choice(pool)
        dst = rng.choice(pool)
        if src.getID() == dst.getID():
            continue
        path, cost = net.getShortestPath(src, dst)
        if path and 5 <= len(path) <= 65 and math.isfinite(cost):
            valid_routes.append([e.getID() for e in path])

    if not valid_routes:
        raise RuntimeError("Failed to find connected routes in Wuxi Xishan network")

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<routes>",
        '  <vType id="car" accel="2.4" decel="4.5" sigma="0.5" length="4.7" minGap="2.2" maxSpeed="16.67" color="0.22,0.51,0.96"/>',
        '  <vType id="taxi" accel="2.6" decel="4.5" sigma="0.5" length="4.6" minGap="2.0" maxSpeed="16.67" color="0.96,0.75,0.09"/>',
        '  <vType id="bus" accel="1.3" decel="3.5" sigma="0.4" length="11.5" minGap="3.0" maxSpeed="12.5" color="0.06,0.72,0.51"/>',
    ]

    trips: list[tuple[float, str, str, list[str]]] = []
    for i in range(target_trips):
        route_edges = valid_routes[i % len(valid_routes)]
        depart = max(0.0, min(1500.0, rng.gauss(520.0, 340.0)))
        r = rng.random()
        vtype = "bus" if r < 0.08 else ("taxi" if r < 0.24 else "car")
        trips.append((round(depart, 1), f"wx_{i}", vtype, route_edges))

    trips.sort(key=lambda item: item[0])
    for depart, vid, vtype, route_edges in trips:
        lines.append(
            f'  <vehicle id="{vid}" type="{vtype}" depart="{depart:.1f}" departLane="best" departSpeed="max">'
            f'<route edges="{" ".join(route_edges)}"/></vehicle>'
        )
    lines.append("</routes>")
    rou_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"[build] Generated {len(trips)} city trips across {len(valid_routes)} corridors -> {rou_path}")
    return len(trips)


def render_portal_hero_svgs(net_path: Path, water_path: Path, parks_path: Path, out_dir: Path) -> None:
    """Render subtle, high-craft day & night vector road network hero backdrops for TrafficPortal."""
    print("[build] Rendering Wuxi Xishan portal hero SVGs (day & night)...")
    net = sumolib.net.readNet(str(net_path))
    s, w, n, e = BBOX
    W, H = 1920, 720

    def project(lng: float, lat: float) -> tuple[float, float]:
        x = (lng - w) / (e - w) * W
        y = (1.0 - (lat - s) / (n - s)) * H
        return (round(x, 1), round(y, 1))

    water_fc = json.loads(water_path.read_text(encoding="utf-8"))
    parks_fc = json.loads(parks_path.read_text(encoding="utf-8"))

    water_polys = []
    for feat in water_fc.get("features", []):
        ring = feat.get("geometry", {}).get("coordinates", [[]])[0]
        if len(ring) >= 3:
            pts = " ".join(f"{project(p[0], p[1])[0]},{project(p[0], p[1])[1]}" for p in ring)
            water_polys.append(pts)

    park_polys = []
    for feat in parks_fc.get("features", []):
        ring = feat.get("geometry", {}).get("coordinates", [[]])[0]
        if len(ring) >= 3:
            pts = " ".join(f"{project(p[0], p[1])[0]},{project(p[0], p[1])[1]}" for p in ring)
            park_polys.append(pts)

    major_paths = []
    minor_paths = []
    for edge in net.getEdges():
        if edge.getID().startswith(":"):
            continue
        shape = edge.getShape()
        if len(shape) < 2:
            continue
        pts = [project(*net.convertXY2LonLat(x, y)) for x, y in shape]
        d = "M " + " L ".join(f"{px} {py}" for px, py in pts)
        if edge.getLaneNumber() >= 2 or edge.getSpeed() >= 13.0:
            major_paths.append(d)
        else:
            minor_paths.append(d)

    themes = {
        "xishan-day.svg": {
            "bg": "#f5fafa",
            "water": "#d8eef5",
            "park": "#e2f3ea",
            "minor": "#cde0e2",
            "major": "#9bc6c9",
            "glow": "#0d9488",
        },
        "xishan-night.svg": {
            "bg": "#0b171b",
            "water": "#0f2730",
            "park": "#0e2220",
            "minor": "#18333a",
            "major": "#1f4d57",
            "glow": "#2dd4bf",
        },
    }

    for fname, pal in themes.items():
        parts = [
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
            f'<rect width="{W}" height="{H}" fill="{pal["bg"]}"/>',
        ]
        for pts in park_polys:
            parts.append(f'<polygon points="{pts}" fill="{pal["park"]}" opacity="0.85"/>')
        for pts in water_polys:
            parts.append(f'<polygon points="{pts}" fill="{pal["water"]}" opacity="0.92"/>')
        if minor_paths:
            parts.append(f'<path d="{" ".join(minor_paths)}" fill="none" stroke="{pal["minor"]}" stroke-width="1.1" stroke-linecap="round" opacity="0.72"/>')
        if major_paths:
            parts.append(f'<path d="{" ".join(major_paths)}" fill="none" stroke="{pal["major"]}" stroke-width="2.2" stroke-linecap="round" opacity="0.88"/>')
        parts.append("</svg>")
        (out_dir / fname).write_text("\n".join(parts), encoding="utf-8")


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    osm_path = OUT_DIR / "xishan.osm"
    net_path = OUT_DIR / "xishan.net.xml"
    rou_path = OUT_DIR / "xishan.rou.xml"
    water_path = OUT_DIR / "water.geojson"
    parks_path = OUT_DIR / "parks.geojson"
    manifest_path = OUT_DIR / "manifest.json"

    download_osm(osm_path)
    water_count, park_count = extract_context_geojson(osm_path, water_path, parks_path)
    run_netconvert(osm_path, net_path)
    trip_count = generate_city_demand(net_path, rou_path, target_trips=4500)
    render_portal_hero_svgs(net_path, water_path, parks_path, OUT_DIR)

    net = sumolib.net.readNet(str(net_path))
    edges = [e for e in net.getEdges() if not e.getID().startswith(":")]
    tls_count = len(net.getTrafficLights())
    manifest = {
        "id": "wuxi-xishan",
        "name": "无锡锡山区（城市级路网）",
        "bbox": BBOX,
        "edgeCount": len(edges),
        "signalCount": tls_count,
        "tripCount": trip_count,
        "waterPolygons": water_count,
        "parkPolygons": park_count,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[build] DONE:", json.dumps(manifest, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
