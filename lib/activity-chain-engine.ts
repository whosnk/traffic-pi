import {
  analyzeDepartureWindow,
  compareActivityChainModes,
  evaluatePersonalActivityChain,
  formatClock,
  optimizeStopSequence,
  parseClockMinutes,
  profilePopulationActivityChains,
  simulatePopulationActivityChain,
} from "./activity-chain-core.mjs";

export type ActivityTimelineSegment = {
  kind: "travel" | "walk" | "activity";
  label: string;
  detail: string;
  startMin: number;
  endMin: number;
  startClock: string;
  endClock: string;
  durationMinutes: number;
  status: "travel" | "walk" | "activity" | "conflict";
  stopIndex?: number;
};

export type ActivityMapStop = {
  index: number;
  name: string;
  activity: string;
  time: string;
  deadline?: string | null;
  lng: number;
  lat: number;
  status: "ok" | "conflict";
};

export type ActivityRouteMapData = {
  mode: "route";
  center: [number, number];
  zoom: number;
  stops: ActivityMapStop[];
  routeCoordinates: [number, number][];
  altRouteCoordinates: [number, number][];
  routeSource?: "osrm" | "fallback";
};

export type ActivityZoneMapData = {
  mode: "zone";
  center: [number, number];
  zoom: number;
  polygon: [number, number][];
  areaName: string;
};

export type ActivityScenarioPlan = {
  id: string;
  title: string;
  tag: string;
  feasible: boolean;
  departureClock: string;
  arrivalClock: string;
  deadlineClock: string | null;
  bufferMinutes: number;
  latenessMinutes: number;
  totalMinutes: number;
  deferredActivities: string[];
  tradeoff: string;
  segments: ActivityTimelineSegment[];
  stops: ActivityMapStop[];
};

export type PersonalActivitySourceParams = {
  departureTime: string;
  originName: string;
  originLng?: number;
  originLat?: number;
  parkingWalkMinutes: number;
  delayMinutes: number;
  assumedDriveMinutes: number;
  routeCoordinates?: [number, number][];
  altRouteCoordinates?: [number, number][];
  routeSource?: "osrm" | "fallback";
  routeDistanceKm?: number;
  activities: {
    name: string;
    location?: string;
    durationMinutes?: number;
    deadlineTime?: string;
    flexible?: boolean;
    parkingWalkMinutes?: number;
    lng?: number;
    lat?: number;
  }[];
};

export type PersonalActivityChainResult = {
  type: "activity-chain-personal";
  title: string;
  status: "feasible" | "tight" | "conflict";
  headline: string;
  attributionTags: string[];
  summaryMetrics: { label: string; value: string; tone: "improved" | "worsened" | "neutral" }[];
  plans: ActivityScenarioPlan[];
  recommendedPlanId: string;
  assumptionsNote: string;
  map: ActivityRouteMapData;
  followUps: string[];
  sourceParams?: PersonalActivitySourceParams;
};

export type PopulationScenarioGroup = {
  id: string;
  name: string;
  meanExitQueue: number;
  meanDelayMin: number;
  latenessRatePct: number;
  completionRatePct: number;
  queueDeltaPct: number;
  note: string;
};

export type PopulationActivitySourceParams = {
  areaName: string;
  participationRatePct: number;
  shiftMinutes: number;
  pairedSeeds: number;
  center: [number, number];
  polygon: [number, number][];
};

export type PopulationActivityChainResult = {
  type: "activity-chain-population";
  title: string;
  status: "scenario";
  headline: string;
  attributionTags: string[];
  areaName: string;
  participationRatePct: number;
  shiftMinutes: number;
  groups: PopulationScenarioGroup[];
  departureSeries: { slot: string; baseline: number; staggered: number }[];
  tradeoffWarning: string;
  map: ActivityZoneMapData;
  followUps: string[];
  sourceParams?: PopulationActivitySourceParams;
};

export type ActivityModeOption = {
  id: string;
  name: string;
  badge: string;
  p50Minutes: number;
  p85Minutes: number;
  onTimeProbabilityPct: number;
  costYuan: number;
  co2Kg: number;
  riskNote: string;
  departureClock: string;
  arrivalP50Clock: string;
};

export type ModeComparisonResult = {
  type: "activity-chain-modes";
  title: string;
  status: "feasible" | "tight" | "conflict";
  headline: string;
  attributionTags: string[];
  originName: string;
  destinationName: string;
  distanceKm: number;
  departureClock: string;
  deadlineClock: string;
  budgetMinutes: number;
  recommendedModeId: string;
  modes: ActivityModeOption[];
  map: ActivityRouteMapData;
  followUps: string[];
};

export type DepartureWindowSlot = {
  offsetMinutes: number;
  departureClock: string;
  estimatedDriveMin: number;
  arrivalClock: string;
  bufferMinutes: number;
  onTimeProbabilityPct: number;
  status: "safe" | "tight" | "late";
};

export type DepartureWindowResult = {
  type: "activity-chain-departure-window";
  title: string;
  status: "feasible" | "tight" | "conflict";
  headline: string;
  attributionTags: string[];
  originName: string;
  destinationName: string;
  plannedDepartureClock: string;
  deadlineClock: string;
  criticalLatestDepartureClock: string | null;
  intermediateMinutes: number;
  parkingWalkMinutes: number;
  slots: DepartureWindowSlot[];
  map: ActivityRouteMapData;
  followUps: string[];
};

export type PopulationChainPattern = {
  id: string;
  pattern: string;
  sharePct: number;
  count: number;
  avgStops: number;
  avgDurationMin: number;
  flexibility: "rigid" | "moderate" | "high";
  example: string;
};

export type PopulationFlexibilityTier = {
  id: "rigid" | "moderate" | "high";
  label: string;
  sharePct: number;
  count: number;
  note: string;
};

export type PopulationProfileResult = {
  type: "activity-chain-profile";
  title: string;
  status: "scenario";
  headline: string;
  attributionTags: string[];
  areaName: string;
  timeWindow: string;
  totalTravelers: number;
  staggerPoolCount: number;
  peakConcentrationPct: number;
  chainPatterns: PopulationChainPattern[];
  flexibilityTiers: PopulationFlexibilityTier[];
  recommendations: string[];
  map: ActivityZoneMapData;
  followUps: string[];
};

export type StopSequenceResult = {
  type: "activity-chain-sequence";
  title: string;
  status: "feasible" | "tight";
  headline: string;
  attributionTags: string[];
  departureClock: string;
  orderChanged: boolean;
  originalOrder: {
    stopNames: string[];
    distanceKm: number;
    driveMinutes: number;
  };
  optimizedOrder: {
    stopNames: string[];
    distanceKm: number;
    driveMinutes: number;
  };
  savings: {
    distanceKm: number;
    durationMinutes: number;
    improvedPct: number;
  };
  map: ActivityRouteMapData;
  followUps: string[];
};

export type ActivityChainToolResult =
  | PersonalActivityChainResult
  | PopulationActivityChainResult
  | ModeComparisonResult
  | DepartureWindowResult
  | PopulationProfileResult
  | StopSequenceResult;

export {
  analyzeDepartureWindow,
  compareActivityChainModes,
  evaluatePersonalActivityChain,
  formatClock,
  optimizeStopSequence,
  parseClockMinutes,
  profilePopulationActivityChains,
  simulatePopulationActivityChain,
};

export function extractActivityChainResult(value: unknown, depth = 0): ActivityChainToolResult | null {
  if (depth > 6 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      return extractActivityChainResult(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractActivityChainResult(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (
    (obj.type === "activity-chain-personal" && Array.isArray(obj.plans)) ||
    (obj.type === "activity-chain-population" && Array.isArray(obj.groups)) ||
    (obj.type === "activity-chain-modes" && Array.isArray(obj.modes)) ||
    (obj.type === "activity-chain-departure-window" && Array.isArray(obj.slots)) ||
    (obj.type === "activity-chain-profile" && Array.isArray(obj.chainPatterns)) ||
    (obj.type === "activity-chain-sequence" && typeof obj.optimizedOrder === "object" && obj.optimizedOrder !== null)
  ) {
    return obj as unknown as ActivityChainToolResult;
  }
  for (const key of ["structuredContent", "result", "details", "content", "text"]) {
    if (key in obj) {
      const found = extractActivityChainResult(obj[key], depth + 1);
      if (found) return found;
    }
  }
  return null;
}
