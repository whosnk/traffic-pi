import { SUMO_BASEMAPS, type SumoBasemapId } from "./sumo-basemaps";

export type ActivityChainBasemap = SumoBasemapId;

export function getActivityChainMapStyleUrl(
  isDark: boolean,
  basemap?: ActivityChainBasemap,
): string {
  if (basemap && SUMO_BASEMAPS[basemap]) {
    return SUMO_BASEMAPS[basemap].styleUrl;
  }
  return isDark ? SUMO_BASEMAPS.dark.styleUrl : SUMO_BASEMAPS.liberty.styleUrl;
}
