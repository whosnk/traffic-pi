import type { GeoFeature, GeoSceneSource } from "./geo-types";

export interface CongestionEvent {
  eventId: string;
  eventType: string;
  occurredAt: string;
  affectedRoadSegmentIds: readonly string[];
  startLocation?: string;
  endLocation?: string;
  durationSeconds?: number;
  maxQueueLength?: number;
  maxQueueLengthUnit?: string;
}

export interface HighwayGisFeatureRef {
  sourceId: GeoSceneSource["id"];
  sourceLayer?: string;
  featureId: NonNullable<GeoFeature["id"]>;
}

export interface HighwaySegmentTargets {
  gisFeatures?: readonly HighwayGisFeatureRef[];
  topologyEdgeIds?: readonly string[];
  topologyNodeIds?: readonly string[];
}

export type HighwaySegmentIndex = ReadonlyMap<string, HighwaySegmentTargets>;

export function resolveHighwayHighlights(
  roadSegmentIds: readonly string[],
  segmentIndex?: HighwaySegmentIndex,
) {
  const gisFeatures = new Map<string, HighwayGisFeatureRef>();
  const topologyEdgeIds = new Set<string>();
  const topologyNodeIds = new Set<string>();
  const uniqueRoadSegmentIds = [...new Set(roadSegmentIds)];

  for (const segmentId of uniqueRoadSegmentIds) {
    const targets = segmentIndex?.get(segmentId);
    if (!targets) continue;
    for (const feature of targets.gisFeatures ?? []) {
      gisFeatures.set(JSON.stringify([feature.sourceId, feature.sourceLayer, feature.featureId]), feature);
    }
    for (const edgeId of targets.topologyEdgeIds ?? []) topologyEdgeIds.add(edgeId);
    for (const nodeId of targets.topologyNodeIds ?? []) topologyNodeIds.add(nodeId);
  }

  return {
    roadSegmentIds: uniqueRoadSegmentIds,
    gisFeatures: [...gisFeatures.values()],
    topologyEdgeIds: [...topologyEdgeIds],
    topologyNodeIds: [...topologyNodeIds],
  };
}
