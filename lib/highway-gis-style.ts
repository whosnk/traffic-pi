import type { Feature, FeatureCollection, LineString, Point, Position } from "geojson";
import type { ExpressionSpecification, FilterSpecification, LineLayerSpecification, StyleSpecification, SymbolLayerSpecification } from "maplibre-gl";
import { geographicDistance, type GisRoad } from "./highway-gis";

export const highwaySource = "xinlian-roads";
export const contextSource = "xinlian-context";
export const contextNameSource = "xinlian-context-names";
export const roadHitLayers = ["highway-mainlines", "highway-ramps", "context-major", "context-minor"];
export const directionArrow = "highway-direction-arrow";
const selectedColor = "#c65a37";
const attribution = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>';
const category = (kind: string): ExpressionSpecification => ["==", ["get", "kind"], kind];
const roadType = (type: string): FilterSpecification => ["==", ["get", "road_type"], type];
export const selectedFeature = (id = ""): FilterSpecification => ["==", ["get", "gis_feature_id"], id];

function labelPoint(coords: Position[], name: string, ref?: string | null, kind?: string) {
  const lengths = coords.slice(1).map((b, i) => geographicDistance(coords[i], b));
  let offset = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (length && offset <= length) {
      const [a, b] = [coords[i], coords[i + 1]];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const angle = Math.atan2(-dy, dx * Math.cos(a[1] * Math.PI / 180)) * 180 / Math.PI;
      return {
        type: "Feature", properties: { name, ref, kind, angle: ((angle + 270) % 180) - 90 },
        geometry: { type: "Point", coordinates: [a[0] + dx * offset / length, a[1] + dy * offset / length] },
      } satisfies Feature<Point>;
    }
    offset -= length;
  }
}

function areaLabel(ring: Position[], name: string, kind: string): Feature<Point> | undefined {
  const latitudes = ring.map(point => point[1]);
  const latitude = (Math.min(...latitudes) + Math.max(...latitudes)) / 2;
  // Choose the widest interior interval intersected by the mid-latitude scanline.
  const crossings = ring.slice(1).flatMap((b, index) => {
    const a = ring[index];
    return (a[1] > latitude) !== (b[1] > latitude)
      ? [a[0] + (b[0] - a[0]) * (latitude - a[1]) / (b[1] - a[1])] : [];
  }).sort((a, b) => a - b);
  let width = 0;
  let longitude = 0;
  for (let index = 1; index < crossings.length; index += 2) {
    const span = crossings[index] - crossings[index - 1];
    if (span <= width) continue;
    width = span;
    longitude = crossings[index - 1] + span / 2;
  }
  return width ? { type: "Feature", properties: { name, kind },
    geometry: { type: "Point", coordinates: [longitude, latitude] } } : undefined;
}

export function contextNames(background: FeatureCollection): FeatureCollection<Point> {
  // Each name gets one representative point at overview zooms.
  const best = new Map<string, { length: number; feature: Feature<Point> }>();
  const areas: Feature<Point>[] = [];
  for (const item of background.features) {
    const name = item.properties?.name;
    const kind = item.properties?.kind;
    if (typeof name !== "string") continue;
    if (item.geometry.type === "Polygon" && ["green", "residential", "water"].includes(kind)) {
      const point = areaLabel(item.geometry.coordinates[0], name, kind);
      if (point && !areas.some(other => other.properties?.name === name &&
        geographicDistance(point.geometry.coordinates, other.geometry.coordinates) < 600)) areas.push(point);
    }
    if (kind !== "major") continue;
    const lines = item.geometry.type === "LineString" ? [item.geometry.coordinates]
      : item.geometry.type === "MultiLineString" ? item.geometry.coordinates : [];
    for (const line of lines) {
      const length = line.slice(1).reduce((sum, point, i) => sum + geographicDistance(line[i], point), 0);
      if (length <= (best.get(name)?.length ?? 0)) continue;
      const point = labelPoint(line, name, null, kind);
      if (point) best.set(name, { length, feature: point });
    }
  }
  return { type: "FeatureCollection", features: [...[...best.values()].map(({ feature }) => feature), ...areas] };
}

function line(
  id: string, source: string, filter: FilterSpecification,
  color: string, widths: [number, number, number], minzoom?: number,
): LineLayerSpecification {
  return {
    id, source, filter, type: "line", minzoom,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": color,
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, widths[0], 13, widths[1], 17, widths[2]],
    },
  };
}

function labels(
  id: string, source: string, filter: FilterSpecification, minzoom: number,
  placement: "point" | "line" | "line-center", text: SymbolLayerSpecification["layout"],
  color: string, haloWidth = 1.25,
): SymbolLayerSpecification {
  return {
    id, source, filter, type: "symbol", minzoom,
    layout: { "symbol-placement": placement, "text-font": ["Arial"], ...text },
    paint: { "text-color": color, "text-halo-color": "#f9fbfb", "text-halo-width": haloWidth },
  };
}

export function createHighwayGisStyle(roads: FeatureCollection<LineString, GisRoad>): StyleSpecification {
  const emptyPoints: FeatureCollection<Point> = { type: "FeatureCollection", features: [] };
  const names = roads.features.flatMap(({ geometry, properties }) => {
    if (!properties.corridor_label || !properties.road_name) return [];
    const label = labelPoint(geometry.coordinates, properties.road_name, properties.ref);
    return label ? [label] : [];
  });
  return {
    version: 8,
    sources: {
      [contextSource]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      [contextNameSource]: { type: "geojson", data: emptyPoints },
      [highwaySource]: { type: "geojson", data: roads, tolerance: 0, attribution },
      "highway-names": { type: "geojson", data: { ...emptyPoints, features: names } },
    },
    layers: [
      { id: "gis-background", type: "background", paint: { "background-color": "#f5f2e8" } },
      { id: "context-agricultural", source: contextSource, type: "fill", filter: category("agricultural"), paint: { "fill-color": "#efe9d7" } },
      { id: "context-residential", source: contextSource, type: "fill", filter: category("residential"), paint: { "fill-color": "#eddfc3", "fill-outline-color": "#e5d5b5" } },
      { id: "context-green", source: contextSource, type: "fill", filter: category("green"), paint: { "fill-color": "#dce8ce", "fill-outline-color": "#cbdcbf" } },
      { id: "context-water", source: contextSource, type: "fill", filter: category("water"), paint: { "fill-color": "#c5dfe8", "fill-outline-color": "#b4d1df" } },
      { id: "context-buildings", source: contextSource, type: "fill", filter: category("building"), paint: { "fill-color": "#d8c9b3", "fill-outline-color": "#d0c1aa" } },
      line("context-waterway", contextSource, category("waterway"), "#a7ccd9", [0.85, 1.95, 3.9]),
      { id: "context-railway", source: contextSource, type: "line", filter: category("railway"), minzoom: 11,
        paint: { "line-color": "#a39f95", "line-width": 1.3, "line-dasharray": [3, 2.5] } },
      line("context-minor-casing", contextSource, category("minor"), "#ddd9ce", [0.9, 1.9, 4.5], 11),
      line("context-minor", contextSource, category("minor"), "#fffdf7", [0.5, 1.25, 3.5], 11),
      line("context-major-casing", contextSource, category("major"), "#ccc9bf", [1.7, 3.7, 7.8]),
      line("context-major", contextSource, category("major"), "#fdfbf4", [1.0, 2.6, 6.1]),
      line("highway-ramp-casing", highwaySource, roadType("motorway_link"), "#fafbf8", [2.4, 4, 7.1]),
      line("highway-ramps", highwaySource, roadType("motorway_link"), "#5c829d", [1.3, 2.55, 5.05]),
      line("highway-mainline-casing", highwaySource, roadType("motorway"), "#fbfcf9", [3.9, 6.5, 11]),
      line("highway-mainlines", highwaySource, roadType("motorway"), "#174d75", [2.7, 4.5, 8.1]),
      line("context-selected", contextSource, selectedFeature(), selectedColor, [2.5, 4.4, 6.4]),
      line("highway-selected", highwaySource, selectedFeature(), selectedColor, [3.2, 5.1, 8.4]),
      {
        id: "highway-directions", type: "symbol", source: highwaySource, minzoom: 13.4,
        filter: ["all", ["match", ["get", "oneway"], ["yes", "-1"], true, false],
          [">=", ["get", "length_m"], ["case", ["==", ["get", "road_type"], "motorway"], 260, 170]]],
        layout: {
          "symbol-placement": "line", "symbol-spacing": 150,
          "icon-image": directionArrow, "icon-size": 0.85,
          "icon-rotation-alignment": "map", "icon-keep-upright": false,
          "icon-rotate": ["case", ["==", ["get", "oneway"], "-1"], 180, 0],
          "icon-allow-overlap": true, "icon-ignore-placement": true,
        },
      },
      { ...labels("context-overview-labels", contextNameSource, category("major"), 11.5, "point", {
        "text-field": ["get", "name"], "text-rotate": ["get", "angle"], "text-size": 10,
        "text-padding": 4, "text-offset": [0, -0.8],
      }, "#637d8c"), maxzoom: 13.4 },
      labels("context-area-labels", contextNameSource, ["match", ["get", "kind"], ["green", "residential", "water"], true, false], 12.55,
        "point", { "text-field": ["get", "name"], "text-size": 11, "text-max-width": 9, "text-padding": 5 }, "#6b735b"),
      labels("context-water-labels", contextSource, ["all", category("waterway"),
        ["match", ["get", "importance"], ["river", "canal"], true, false]], 11.75,
        "line", { "text-field": ["coalesce", ["get", "name"], ""], "text-size": 11, "symbol-spacing": 360 }, "#527d90"),
      labels("context-road-labels", contextSource, ["all", category("major"), ["has", "name"]], 13.4,
        "line", { "text-field": ["coalesce", ["get", "name"], ""], "text-size": 10, "symbol-spacing": 420, "text-padding": 9 }, "#637683"),
      labels("context-town-labels", contextSource, ["all", category("place"), ["==", ["get", "importance"], "town"]], 10.4,
        "point", { "text-field": ["get", "name"], "text-size": 15, "text-padding": 8 }, "#4a564f", 1.65),
      labels("context-place-labels", contextSource,
        ["all", category("place"), ["match", ["get", "importance"], ["village", "suburb"], true, false]], 11.45, "point", {
        "text-field": ["get", "name"],
        "text-size": 12,
        "text-padding": 7,
        "text-optional": true,
      }, "#61737a"),
      labels("context-locality-labels", contextSource,
        ["all", category("place"), ["match", ["get", "importance"], ["town", "village", "suburb"], false, true]], 12.5,
        "point", { "text-field": ["get", "name"], "text-size": 11, "text-padding": 5 }, "#6c756e"),
      labels("highway-ramp-labels", highwaySource, ["all", ["==", ["get", "road_type"], "motorway_link"],
        ["!=", ["get", "road_name"], null]], 15, "line-center", {
        "text-field": ["get", "road_name"], "text-size": 11,
      }, "#506f86"),
      { ...labels("highway-labels", "highway-names", true, 10.5, "point", {
        "text-field": ["format", ["get", "ref"], { "font-scale": 1.15 }, "  ", {},
          ["get", "name"], {}],
        "text-size": 12,
        "text-offset": [0, -1.1],
        "text-rotate": ["get", "angle"],
        "text-padding": 5,
        "text-allow-overlap": true,
      }, "#174d75", 1.6), maxzoom: 13.4 },
      labels("highway-local-labels", highwaySource, ["all", ["==", ["get", "road_type"], "motorway"],
        [">=", ["get", "length_m"], 600]], 13.4, "line", {
        "text-field": ["concat", ["get", "ref"], "  ", ["coalesce", ["get", "road_name"], ""]],
        "text-size": 12,
        "text-offset": [0, -1.2],
        "text-padding": 10,
        "symbol-spacing": 420,
      }, "#174d75", 1.6),
      labels("junction-label", contextSource, category("junction_label"), 11.5, "point", {
        "text-field": ["get", "name"],
        "text-size": 13,
        "text-anchor": "top-left",
        "text-offset": [0.7, 0.55],
        "text-padding": 6,
      }, "#1c435e", 1.8),
    ],
  };
}
