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
    label: "标准彩绘底图",
    shortLabel: "标准彩绘",
    styleUrl: "https://tiles.openfreemap.org/styles/liberty",
    isDark: false,
    attribution: "BeTrend 矢量路网底图",
  },
  positron: {
    id: "positron",
    label: "浅灰极简底图",
    shortLabel: "浅灰极简",
    styleUrl: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
    isDark: false,
    attribution: "BeTrend 极简矢量底图",
  },
  dark: {
    id: "dark",
    label: "暗夜大屏底图",
    shortLabel: "暗夜大屏",
    styleUrl: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    isDark: true,
    attribution: "BeTrend 暗夜大屏底图",
  },
};

export const SUMO_BASEMAP_LIST: readonly SumoBasemapOption[] = [
  SUMO_BASEMAPS.liberty,
  SUMO_BASEMAPS.positron,
  SUMO_BASEMAPS.dark,
];
