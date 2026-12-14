import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FeatureCollection } from "geojson";

export async function GET() {
  try {
    const root = join(process.cwd(), "data", "highway", "xinlian", "gis");
    const [body, buildings, periphery, landCover] = await Promise.all([
      readFile(join(root, "context.geojson"), "utf8"),
      readFile(join(root, "buildings.geojson"), "utf8").catch(() => null),
      readFile(join(root, "periphery.geojson"), "utf8").catch(() => null),
      readFile(join(root, "..", "osm", "context", "worldcover-2021.json"), "utf8").catch(() => null),
    ]);
    const context = JSON.parse(body) as FeatureCollection;
    const footprints = buildings ? (JSON.parse(buildings) as FeatureCollection).features : [];
    const expanded = periphery ? JSON.parse(periphery) as FeatureCollection : null;
    // Expanded lines replace their earlier clipped copies by OSM ID.
    const features = new Map([...context.features, ...footprints, ...(expanded?.features ?? [])]
      .map(feature => [feature.id, feature]));
    return Response.json({
      ...context,
      bbox: expanded?.bbox ?? context.bbox,
      features: [...features.values()],
      land_cover: landCover ? {
        bounds: JSON.parse(landCover).display_bounds ?? null,
        url: "/api/highway/xinlian/land-cover",
      } : null,
    }, {
      headers: { "Content-Type": "application/geo+json", "Cache-Control": "no-cache" },
    });
  } catch (error) {
    console.error("Unable to load Xinlian GIS context", error);
    return Response.json({ error: "新联枢纽地理背景暂不可用" }, { status: 500 });
  }
}
