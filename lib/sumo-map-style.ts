import type { StyleSpecification } from "maplibre-gl";
import type {
  SumoCanvasTheme,
  SumoMacroNetwork,
  SumoMicroGeometry,
} from "./sumo-canvas-types";

export type ThemePalette = {
  bg: string;
  landGrid: string;
  buildingFill: string;
  buildingOpacity: number;
  roadCasing: string;
  roadBase: string;
  asphalt: string;
  junctionAsphalt: string;
  laneDivider: string;
  turnArc: string;
  subnetworkHalo: string;
  signalDot: string;
  junctionDot: string;
  labelText: string;
  labelHalo: string;
};

export const THEME_PALETTES: Record<SumoCanvasTheme, ThemePalette> = {
  dark: {
    bg: "#09111c",
    landGrid: "#122033",
    buildingFill: "#263c57",
    buildingOpacity: 0.48,
    roadCasing: "#050b13",
    roadBase: "#1e324a",
    asphalt: "#1b2636",
    junctionAsphalt: "#212e42",
    laneDivider: "rgba(226, 238, 255, 0.55)",
    turnArc: "rgba(96, 189, 255, 0.24)",
    subnetworkHalo: "#38bdf8",
    signalDot: "#22d3ee",
    junctionDot: "#64748b",
    labelText: "#dce9f8",
    labelHalo: "#09111c",
  },
  paper: {
    bg: "#eef2f5",
    landGrid: "#dde4ea",
    buildingFill: "#cbd5e1",
    buildingOpacity: 0.55,
    roadCasing: "#b8c4d0",
    roadBase: "#ffffff",
    asphalt: "#4a5565",
    junctionAsphalt: "#3f4a5a",
    laneDivider: "rgba(255, 255, 255, 0.78)",
    turnArc: "rgba(14, 116, 144, 0.28)",
    subnetworkHalo: "#0284c7",
    signalDot: "#0d9488",
    junctionDot: "#94a3b8",
    labelText: "#1e293b",
    labelHalo: "#f8fafc",
  },
};

export function createBaseMapStyle(
  theme: SumoCanvasTheme,
  options: { showOsmUnderlay?: boolean; synthetic?: boolean } = {},
): StyleSpecification {
  const palette = THEME_PALETTES[theme];
  const useOsm = Boolean(options.showOsmUnderlay && !options.synthetic);

  return {
    version: 8,
    sources: useOsm
      ? {
          osm: {
            type: "raster",
            tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "© OpenStreetMap contributors",
          },
        }
      : {},
    layers: [
      {
        id: "canvas-bg",
        type: "background",
        paint: {
          "background-color": palette.bg,
        },
      },
      ...(useOsm
        ? [
            {
              id: "osm-underlay",
              type: "raster" as const,
              source: "osm",
              paint:
                theme === "dark"
                  ? {
                      "raster-opacity": 0.24,
                      "raster-saturation": -0.85,
                      "raster-brightness-max": 0.45,
                      "raster-contrast": 0.2,
                    }
                  : {
                      "raster-opacity": 0.42,
                      "raster-saturation": -0.65,
                      "raster-brightness-min": 0.25,
                    },
            },
          ]
        : []),
    ],
  };
}

export function buildJunctionsGeoJson(macro: SumoMacroNetwork | null) {
  return {
    type: "FeatureCollection" as const,
    features: (macro?.junctions ?? []).map((j) => ({
      type: "Feature" as const,
      properties: {
        id: j.id,
        signalized: j.signalized ? 1 : 0,
        degree: j.degree,
        name: j.name || j.id,
        congestion: 0,
      },
      geometry: {
        type: "Point" as const,
        coordinates: [j.lon, j.lat] as [number, number],
      },
    })),
  };
}

export function buildMicroGeoJsons(micro: SumoMicroGeometry | null) {
  const junctionPolygons = {
    type: "FeatureCollection" as const,
    features: (micro?.junctionPolygons ?? [])
      .filter((j) => j.ring.length >= 3)
      .map((j) => {
        const ring = j.ring;
        const first = ring[0];
        const last = ring[ring.length - 1];
        const closed =
          first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
        return {
          type: "Feature" as const,
          properties: { id: j.id, signalized: j.signalized ? 1 : 0 },
          geometry: {
            type: "Polygon" as const,
            coordinates: [closed],
          },
        };
      }),
  };

  const lanes = {
    type: "FeatureCollection" as const,
    features: (micro?.lanes ?? [])
      .filter((l) => l.coords.length >= 2)
      .map((l) => ({
        type: "Feature" as const,
        properties: {
          id: l.id,
          edgeId: l.edgeId,
          index: l.index,
          width: l.width,
          speedLimitMps: l.speedLimitMps,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: l.coords,
        },
      })),
  };

  // Compute dashed lane-divider centerlines between adjacent lanes on the same edge
  const lanesByEdge = new Map<string, SumoMicroGeometry["lanes"]>();
  for (const lane of micro?.lanes ?? []) {
    const bucket = lanesByEdge.get(lane.edgeId);
    if (bucket) bucket.push(lane);
    else lanesByEdge.set(lane.edgeId, [lane]);
  }
  const dividerFeatures: {
    type: "Feature";
    properties: { edgeId: string };
    geometry: { type: "LineString"; coordinates: [number, number][] };
  }[] = [];

  for (const [edgeId, edgeLanes] of lanesByEdge.entries()) {
    if (edgeLanes.length < 2) continue;
    edgeLanes.sort((a, b) => a.index - b.index);
    for (let i = 0; i < edgeLanes.length - 1; i++) {
      const a = edgeLanes[i].coords;
      const b = edgeLanes[i + 1].coords;
      const n = Math.min(a.length, b.length);
      if (n < 2) continue;
      const mid: [number, number][] = [];
      for (let k = 0; k < n; k++) {
        mid.push([(a[k][0] + b[k][0]) * 0.5, (a[k][1] + b[k][1]) * 0.5]);
      }
      dividerFeatures.push({
        type: "Feature",
        properties: { edgeId },
        geometry: { type: "LineString", coordinates: mid },
      });
    }
  }

  const laneDividers = {
    type: "FeatureCollection" as const,
    features: dividerFeatures,
  };

  const turnArcs = {
    type: "FeatureCollection" as const,
    features: (micro?.turnArcs ?? [])
      .filter((a) => a.coords.length >= 2)
      .map((a) => ({
        type: "Feature" as const,
        properties: { viaLaneId: a.viaLaneId, dir: a.dir },
        geometry: {
          type: "LineString" as const,
          coordinates: a.coords,
        },
      })),
  };

  // Subzone bounding polygon highlight
  const subzoneBox =
    micro && micro.bounds.length === 4
      ? {
          type: "FeatureCollection" as const,
          features: [
            {
              type: "Feature" as const,
              properties: { kind: "subzone-bounds" },
              geometry: {
                type: "Polygon" as const,
                coordinates: [
                  [
                    [micro.bounds[0], micro.bounds[1]],
                    [micro.bounds[2], micro.bounds[1]],
                    [micro.bounds[2], micro.bounds[3]],
                    [micro.bounds[0], micro.bounds[3]],
                    [micro.bounds[0], micro.bounds[1]],
                  ],
                ],
              },
            },
          ],
        }
      : { type: "FeatureCollection" as const, features: [] };

  return { junctionPolygons, lanes, laneDividers, turnArcs, subzoneBox };
}
