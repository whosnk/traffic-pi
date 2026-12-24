import {
  evaluatePersonalActivityChain,
  formatClock,
  parseClockMinutes,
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
  parkingWalkMinutes: number;
  delayMinutes: number;
  assumedDriveMinutes: number;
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
  map: {
    mode: "route";
    center: [number, number];
    zoom: number;
    stops: ActivityMapStop[];
    routeCoordinates: [number, number][];
    altRouteCoordinates: [number, number][];
  };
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
  map: {
    mode: "zone";
    center: [number, number];
    zoom: number;
    polygon: [number, number][];
    areaName: string;
  };
  followUps: string[];
  sourceParams?: PopulationActivitySourceParams;
};

export type ActivityChainToolResult = PersonalActivityChainResult | PopulationActivityChainResult;

export { evaluatePersonalActivityChain, formatClock, parseClockMinutes, simulatePopulationActivityChain };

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
    (obj.type === "activity-chain-population" && Array.isArray(obj.groups))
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
