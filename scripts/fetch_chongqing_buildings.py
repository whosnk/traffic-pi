from __future__ import annotations

import json
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

BBOX = (29.532, 106.515, 29.585, 106.598)
OVERPASS_ENDPOINTS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

OUT_DIR = Path(__file__).resolve().parents[1] / "data" / "sumo-cities" / "chongqing-yuzhong"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / "buildings.geojson"
    if out_path.exists() and out_path.stat().st_size > 100_000:
        print(f"[buildings] Reusing cached {out_path}")
        return 0

    s, w, n, e = BBOX
    query = f"""
[out:xml][timeout:90];
(
  way["building"]({s},{w},{n},{e});
);
(._;>;);
out skel qt;
""".strip()

    encoded = urllib.parse.urlencode({"data": query}).encode("utf-8")
    raw = None
    last_err = None
    for url in OVERPASS_ENDPOINTS:
        print(f"[buildings] Fetching Chongqing OSM buildings from {url} ...")
        try:
            req = urllib.request.Request(
                url,
                data=encoded,
                headers={"User-Agent": "Traffic-Pi-SUMO-CityBuilder/1.0 (Academic Research)"},
            )
            with urllib.request.urlopen(req, timeout=110) as resp:
                data = resp.read()
            if len(data) > 50_000 and b"<osm" in data[:1024]:
                raw = data
                break
        except Exception as exc:
            print(f"[buildings] {url} failed: {exc}")
            last_err = exc

    if raw is None:
        raise RuntimeError(f"Failed to fetch buildings: {last_err}")

    nodes: dict[str, tuple[float, float]] = {}
    features = []
    root = ET.fromstring(raw)
    for elem in root:
        if elem.tag == "node":
            nid = elem.attrib.get("id")
            if nid:
                nodes[nid] = (round(float(elem.attrib["lon"]), 5), round(float(elem.attrib["lat"]), 5))
        elif elem.tag == "way":
            nds = [c.attrib["ref"] for c in elem if c.tag == "nd" and "ref" in c.attrib]
            if len(nds) < 4:
                continue
            pts = [list(nodes[r]) for r in nds if r in nodes]
            if len(pts) < 4:
                continue
            if pts[0] != pts[-1]:
                pts.append(pts[0])
            features.append(
                {
                    "type": "Feature",
                    "properties": {},
                    "geometry": {"type": "Polygon", "coordinates": [pts]},
                }
            )

    out_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"[buildings] Saved {len(features)} building footprints -> {out_path} ({out_path.stat().st_size // 1024} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
