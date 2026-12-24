import type { StyleSpecification } from "maplibre-gl";

export type ActivityChainBasemap = "amap" | "osm";

const AMAP_TILES = [
  "https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
  "https://webrd02.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
  "https://webrd03.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
  "https://webrd04.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
];

const OSM_TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

export function createActivityChainMapStyle(
  isDark: boolean,
  basemap: ActivityChainBasemap = "amap",
): StyleSpecification {
  const tiles = basemap === "amap" ? AMAP_TILES : OSM_TILES;
  return {
    version: 8,
    sources: {
      basemap: {
        type: "raster",
        tiles,
        tileSize: 256,
        attribution: basemap === "amap" ? "© 高德地图" : "© OpenStreetMap contributors",
      },
    },
    layers: [
      {
        id: "canvas-bg",
        type: "background",
        paint: {
          "background-color": isDark ? "#0f172a" : "#eef2f6",
        },
      },
      {
        id: "basemap-layer",
        type: "raster",
        source: "basemap",
        paint: isDark
          ? {
              "raster-opacity": 0.55,
              "raster-saturation": -0.75,
              "raster-brightness-max": 0.55,
              "raster-contrast": 0.15,
            }
          : {
              "raster-opacity": 0.96,
            },
      },
    ],
  };
}
