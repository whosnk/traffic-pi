"""Read just the Xinlian window from the public ESA WorldCover COG and style it."""

import argparse
import json
import math
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import zlib

from PIL import Image

from import_context import PERIPHERY_BOUNDS, SITE


SOURCE = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N30E120_Map.tif"
AUTHORS = "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium"
ARCHIVE = SITE / "osm/context/worldcover-2021-index.png"
METADATA = SITE / "osm/context/worldcover-2021.json"
PALETTE = {
    0: "#f5f2e8",    # no data
    10: "#dee8cc",   # tree cover
    20: "#e8ead4",   # shrubland
    30: "#e5ead4",   # grassland
    40: "#f3efdc",   # cropland
    50: "#ece2ce",   # built-up
    60: "#eee9dc",   # bare / sparse vegetation
    70: "#f8f8f4",   # snow and ice
    80: "#d3e4e8",   # permanent water bodies
    90: "#dce8df",   # herbaceous wetland
    95: "#dae7d4",   # mangroves
    100: "#eee9de",  # moss and lichen
}


def read_range(first, size):
    last = first + size - 1
    with tempfile.TemporaryDirectory() as temporary:
        header = Path(temporary) / "headers"
        data = subprocess.run(
            ["curl.exe", "-fsSL", "--max-time", "28", "--max-filesize", str(size),
             "--range", f"{first}-{last}", "-D", str(header), f"{SOURCE}?range={first}-{last}"],
            capture_output=True, check=True,
        ).stdout
        match = re.search(r"content-range:\s*bytes (\d+)-(\d+)/\d+", header.read_text(), re.I)
        if not match or tuple(map(int, match.groups())) != (first, last) or len(data) != size:
            raise ValueError(f"Invalid byte range for {first}-{last}")
        return data


def archive_window():
    header = read_range(0, 24012)
    if header[:4] != b"II*\0":
        raise ValueError("Expected a little-endian TIFF")
    ifd = struct.unpack_from("<I", header, 4)[0]
    entries = struct.unpack_from("<H", header, ifd)[0]
    tags = {tag: (fmt, count, value) for tag, fmt, count, value in (
        struct.unpack_from("<HHII", header, ifd + 2 + 12 * i) for i in range(entries)
    )}
    width, bands, bits = (tags[k][2] for k in (256, 277, 258))
    compression, predictor = (tags[k][2] for k in (259, 317))
    tile_width, tile_height = (tags[k][2] for k in (322, 323))
    if (bands, bits, compression, predictor) != (1, 8, 8, 1):
        raise ValueError("Unsupported WorldCover TIFF tile encoding")
    offsets, counts = [
        struct.unpack_from(f"<{tags[k][1]}I", header, tags[k][2]) for k in (324, 325)
    ]
    dx, dy, _ = struct.unpack_from("<3d", header, tags[33550][2])
    ix, iy, _, longitude, latitude, _ = struct.unpack_from("<6d", header, tags[33922][2])
    if ix or iy:
        raise ValueError("Unsupported WorldCover tie point")
    west, south, east, north = PERIPHERY_BOUNDS
    x0, y0 = math.floor((west - longitude) / dx + 1e-8), math.floor((latitude - north) / dy + 1e-8)
    x1, y1 = math.ceil((east - longitude) / dx - 1e-8), math.ceil((latitude - south) / dy - 1e-8)
    grid_width = math.ceil(width / tile_width)
    result = Image.new("L", (x1 - x0, y1 - y0))
    for y in range(y0 // tile_height, math.ceil(y1 / tile_height)):
        for x in range(x0 // tile_width, math.ceil(x1 / tile_width)):
            index = y * grid_width + x
            raw = zlib.decompress(read_range(offsets[index], counts[index]))
            tile = Image.frombytes("L", (tile_width, tile_height), raw)
            result.paste(tile, (x * tile_width - x0, y * tile_height - y0))
    metadata = {
        "source": SOURCE, "license": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": AUTHORS, "crs": "EPSG:4326",
        "bounds": [longitude + dx * x0, latitude - dy * y1, longitude + dx * x1, latitude - dy * y0],
        "size": list(result.size), "classes": [
            value for value, count in enumerate(result.histogram()) if count
        ],
    }
    result.save(ARCHIVE, optimize=True)
    METADATA.write_text(json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def style_window():
    metadata = json.loads(METADATA.read_text(encoding="utf-8"))
    source = Image.open(ARCHIVE)
    if set(metadata["classes"]) - PALETTE.keys():
        raise ValueError("Missing WorldCover style for a source class")
    indexed = Image.frombytes("P", source.size, source.tobytes())
    indexed.putpalette([int(PALETTE.get(i, PALETTE[0])[c:c+2], 16) for i in range(256) for c in (1, 3, 5)])
    source = indexed.convert("RGB")
    west, south, east, north = PERIPHERY_BOUNDS
    out_width, out_height = 1200, 941
    s_west, s_south, s_east, s_north = metadata["bounds"]
    left = round((west - s_west) / (s_east - s_west) * source.width)
    right = round((east - s_west) / (s_east - s_west) * source.width)
    top, bottom = [math.asinh(math.tan(math.radians(lat))) for lat in (north, south)]
    result = Image.new("RGB", (out_width, out_height))
    for y in range(out_height):
        latitude = math.degrees(math.atan(math.sinh(top + (bottom - top) * (y + .5) / out_height)))
        row = math.floor((s_north - latitude) / (s_north - s_south) * source.height)
        row = min(source.height - 1, max(0, row))
        strip = source.crop((left, row, right, row + 1)).resize((out_width, 1), Image.Resampling.BOX)
        result.paste(strip, (0, y))
    result.save(SITE / "gis/land-cover.webp", lossless=True)
    metadata.update(
        pixel_size_degrees=[(s_east - s_west) / source.width, (s_north - s_south) / source.height],
        display_bounds=list(PERIPHERY_BOUNDS), display_crs="EPSG:3857",
    )
    METADATA.write_text(json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="fetch the source window before styling")
    if parser.parse_args().fetch:
        archive_window()
    style_window()
