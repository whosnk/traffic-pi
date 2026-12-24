export type SumoBasemapId = "liberty" | "positron" | "dark";

export interface SumoBasemapOption {
  id: SumoBasemapId;
  label: string;
  shortLabel: string;
  styleUrl: string;
  isDark: boolean;
  attribution: string;
}

export const SUMO_BASEMAPS: Record<SumoBasemapId, SumoBasemapOption> = {
  liberty: {
    id: "liberty",
    label: "OpenFreeMap Liberty 彩绘",
    shortLabel: "彩绘地图",
    styleUrl: "https://tiles.openfreemap.org/styles/liberty",
    isDark: false,
    attribution: "© OpenFreeMap · OpenStreetMap (ODbL)",
  },
  positron: {
    id: "positron",
    label: "Carto Positron 浅灰极简",
    shortLabel: "浅灰极简",
    styleUrl: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
    isDark: false,
    attribution: "© CARTO · OpenStreetMap (ODbL)",
  },
  dark: {
    id: "dark",
    label: "Carto Dark Matter 暗夜大屏",
    shortLabel: "暗夜大屏",
    styleUrl: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    isDark: true,
    attribution: "© CARTO · OpenStreetMap (ODbL)",
  },
};

export const SUMO_BASEMAP_LIST: readonly SumoBasemapOption[] = [
  SUMO_BASEMAPS.liberty,
  SUMO_BASEMAPS.positron,
  SUMO_BASEMAPS.dark,
];
