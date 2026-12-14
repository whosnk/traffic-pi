import type { SignalPlan, TrialComparison } from "./mitigation";

export type SumoCanvasTheme = "dark" | "paper";

export type SumoCanvasScenarioId =
  | "nanjing_south_ride_hailing"
  | "four_intersections"
  | "abstreet_chongqing";

export type SumoMacroRoadProperties = {
  edgeId: string;
  roadId: number;
  name: string;
  lanes: number;
  speedLimitMps: number;
  oneWay: boolean;
  roadType: string;
  lengthMeters: number;
  fromJunction: string;
  toJunction: string;
  congestion: number; // 0..1 baseline visual weight
};

export type SumoMacroJunction = {
  id: string;
  lon: number;
  lat: number;
  signalized: boolean;
  degree: number;
  name: string;
};

export type SumoMacroBuildingFeature = {
  type: "Feature";
  properties: {
    id: string;
    height: number;
  };
  geometry: {
    type: "Polygon";
    coordinates: [number, number][][];
  };
};

export type SumoMacroNetwork = {
  ok: true;
  scenarioId: string;
  scenarioName: string;
  description?: string;
  networkFingerprint: string;
  crs: "WGS84";
  synthetic: boolean;
  center: [number, number];
  zoom: number;
  bounds: [number, number, number, number];
  defaultCenterJunctionId: string;
  roads: {
    type: "FeatureCollection";
    features: {
      type: "Feature";
      properties: SumoMacroRoadProperties;
      geometry: {
        type: "LineString";
        coordinates: [number, number][];
      };
    }[];
  };
  junctions: SumoMacroJunction[];
  buildings: {
    type: "FeatureCollection";
    features: SumoMacroBuildingFeature[];
  };
};

export type SumoMicroJunctionPolygon = {
  id: string;
  signalized: boolean;
  lon: number;
  lat: number;
  ring: [number, number][];
};

export type SumoMicroLane = {
  id: string;
  edgeId: string;
  roadId: number;
  index: number;
  width: number;
  length: number;
  speedLimitMps: number;
  arrows: string[];
  coords: [number, number][];
};

export type SumoMicroTurnArc = {
  viaLaneId: string;
  fromLane: string;
  toLane: string;
  dir: string;
  coords: [number, number][];
};

export type SumoMicroStopLine = {
  laneId: string;
  tlsId: string;
  linkIndex: number;
  p1: [number, number];
  p2: [number, number];
};

export type SumoMicroGeometry = {
  subnetworkEdgeIds: string[];
  bounds: [number, number, number, number];
  center: [number, number];
  junctionPolygons: SumoMicroJunctionPolygon[];
  lanes: SumoMicroLane[];
  turnArcs: SumoMicroTurnArc[];
  stopLines: SumoMicroStopLine[];
  centerMedians?: { edgeIds: [string, string]; coords: [number, number][] }[];
  // dirX/dirY are projected coordinate offsets per meter, toward the junction.
  crosswalks?: { p1: [number, number]; p2: [number, number]; dirX: number; dirY: number; depthM: number }[];
  roadLabels?: { name: string; coords: [number, number]; angleDeg: number }[];
};

export type SumoSignalPhaseMeta = {
  index: number;
  durationSec: number;
  minDurSec: number;
  maxDurSec: number;
  state: string;
  movements: string[];
};

export type SumoSignalMeta = {
  tlsId: string;
  enabled: boolean;
  mode: "fixed" | "actuated";
  programId: string;
  offsetSec: number;
  cycleSec: number;
  phases: SumoSignalPhaseMeta[];
};

/**
 * Compact v2 vehicle tuple:
 * [0] id: string
 * [1] lon: number
 * [2] lat: number
 * [3] headingDeg: number (SUMO compass angle: 0=N, 90=E, 180=S, 270=W)
 * [4] speedMps: number
 * [5] vClass: 0=car | 1=bus | 2=truck
 * [6] flags: bit0(1)=braking, bit1(2)=metered, bit2(4)=gps_real, bit3(8)=rerouted
 * [7] laneId: string
 * [8] lanePos: number (meters along lane)
 */
export type SumoVehicleTuple = [
  id: string,
  lon: number,
  lat: number,
  headingDeg: number,
  speedMps: number,
  vClass: number,
  flags: number,
  laneId: string,
  lanePos: number,
];

export const VEH_FLAG_BRAKING = 1;
export const VEH_FLAG_METERED = 2;
export const VEH_FLAG_GPS_REAL = 4;
export const VEH_FLAG_REROUTED = 8;

export type SumoCanvasFrame = {
  t: number;
  v: SumoVehicleTuple[];
  s: string;
  tlsCountdown: [tlsId: string, phaseIdx: number, remainingSec: number][];
  e: [edgeId: string, haltingQueue: number, meanSpeedMps: number][];
};

export type SumoCanvasStrategy = "auto" | "signal_timing" | "entrance_metering";

export type SumoCanvasSolveRequest = {
  source: {
    kind: "sumo_scenario" | "abstreet_subnetwork";
    scenarioId?: string;
    centerJunctionId?: string;
    targetEdgeId?: string;
    bbox?: [number, number, number, number];
    abstreetSubnetwork?: Record<string, unknown>;
  };
  params?: {
    scope?: {
      hops?: 1 | 2 | 3;
      durationSeconds?: number;
      sampleStepSeconds?: number;
      frameStepSeconds?: number;
      stepLength?: number;
      seed?: number;
    };
    demand?: {
      flowScale?: number;
      vehicleMix?: {
        car: number;
        bus: number;
        truck: number;
      };
    };
    mitigation?: {
      strategy?: SumoCanvasStrategy;
    };
  };
};

export type SumoCanvasSolveResult = {
  ok: true;
  schemaVersion: 2;
  engine: "sumo-libsumo";
  elapsedMs: number;
  scenarioId: string;
  networkFingerprint: string;
  hops: number;
  centerJunctionId: string;
  targetEdgeId: string | null;
  targetRoadId: number | null;
  targetRoadName: string;
  strategy: "signal_timing" | "entrance_metering";
  strategyTitle: string;
  strategyDescription: string;
  availableStrategies: ("signal_timing" | "entrance_metering")[];
  subnetworkStats: {
    nodeCount: number;
    edgeCount: number;
    signalizedJunctions: number;
    plannedTrips: number;
    cacheHit?: boolean;
  };
  microGeometry: SumoMicroGeometry;
  signalsMeta: SumoSignalMeta[];
  signalPlan?: SignalPlan | null;
  comparison: TrialComparison;
  playback: {
    durationSeconds: number;
    frameStepSeconds: number;
    baselineFrames: SumoCanvasFrame[];
    candidateFrames: SumoCanvasFrame[];
  };
};

export type SumoLiveInitResponse = {
  ok: true;
  sessionId: string;
  strategy: "signal_timing" | "entrance_metering";
  strategyTitle: string;
  subnetworkStats: SumoCanvasSolveResult["subnetworkStats"];
  microGeometry: SumoMicroGeometry;
  signalsMeta: SumoSignalMeta[];
  frame: SumoCanvasFrame;
};

export type InterpolatedVehicle = {
  id: string;
  lon: number;
  lat: number;
  headingDeg: number;
  speedMps: number;
  vClass: 0 | 1 | 2;
  braking: boolean;
  metered: boolean;
  gpsReal: boolean;
  rerouted: boolean;
  status: "free" | "slow" | "queued" | "metered";
  laneId: string;
};
