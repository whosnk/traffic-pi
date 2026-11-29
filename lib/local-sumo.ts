import type { TrialComparison } from "./mitigation";

export type LocalSumoStrategy = "auto" | "signal_timing" | "entrance_metering";

export type LocalSumoSubnetwork = {
  hops: number;
  centerIntersectionId: number;
  targetRoadId: number | null;
  targetRoadName: string | null;
  simulationTime: number;
  map: string;
  scene: string;
  randomSeed: number;
  subnetworkRoadIds: number[];
  nodes: {
    id: number;
    x: number;
    y: number;
    hop: number;
    signalized: boolean;
    boundary: boolean;
  }[];
  roads: {
    id: number;
    name: string;
    srcI: number;
    dstI: number;
    lengthMeters: number;
    speedLimitMps: number;
    fwdLanes: number;
    backLanes: number;
    centerPoints: [number, number][];
    fwdQueue: number;
    backQueue: number;
    fwdActive: number;
    backActive: number;
    fwdFlowPerHour: number;
    backFlowPerHour: number;
    isTarget: boolean;
  }[];
  signals?: unknown[];
  origins?: unknown;
  bounds: [number, number, number, number];
};

// Compact frame tuple: v = [x, y, angleDeg, speedMps, role, roadId?, dir?, laneIdx?, frac?], q = [roadId, queue]
export type LocalSumoFrame = {
  t: number;
  v: [number, number, number, number, string, (number | null)?, string?, number?, number?][];
  s: string;
  q: [number, number][];
};

export type LocalSumoResult = {
  ok: true;
  engine: "sumo-libsumo";
  elapsedMs: number;
  hops: number;
  centerIntersectionId: number;
  targetRoadId: number | null;
  targetRoadName: string;
  subnetworkRoadIds: number[];
  strategy: "signal_timing" | "entrance_metering";
  strategyTitle: string;
  strategyDescription: string;
  availableStrategies: ("signal_timing" | "entrance_metering")[];
  subnetworkStats: {
    nodeCount: number;
    roadCount: number;
    compiledEdgeCount: number;
    signalizedJunctions: number;
    plannedTrips: number;
  };
  signalBars: [number, number, number, number][];
  comparison: TrialComparison;
  playback: {
    durationSeconds: number;
    frameStepSeconds: number;
    baselineFrames: LocalSumoFrame[];
    candidateFrames: LocalSumoFrame[];
  };
};

export function buildSumoOverlayPayload(
  result: LocalSumoResult,
  round: "baseline" | "candidate",
  frameIndex: number,
) {
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const clamped = Math.max(0, Math.min(frames.length - 1, frameIndex));
  const frame = frames[clamped];
  if (!frame) return null;

  const signals = result.signalBars.map((bar, idx) => ({
    x1: bar[0],
    y1: bar[1],
    x2: bar[2],
    y2: bar[3],
    state: frame.s[idx] ?? "r",
  }));

  const vehicles = frame.v.map((v) => ({
    x: v[0],
    y: v[1],
    angleDeg: v[2],
    speedMps: v[3],
    role: v[4],
    ...(typeof v[5] === "number" ? { roadId: v[5], dir: v[6] ?? "", laneIdx: v[7] ?? 0, frac: v[8] ?? 0 } : {}),
  }));

  const roadQueues = frame.q.map(([roadId, queue]) => ({ roadId, queue }));

  return {
    subnetworkRoadIds: result.subnetworkRoadIds,
    targetRoadId: result.targetRoadId,
    centerIntersectionId: result.centerIntersectionId,
    vehicles,
    signals,
    roadQueues,
    label: `SUMO ${result.hops}跳精仿 · ${round === "baseline" ? "原状态基准" : result.strategyTitle} · t=+${frame.t}s (${vehicles.length}辆)`,
  };
}

export async function runLocalSumoSolve(input: {
  subnetwork: LocalSumoSubnetwork;
  strategy?: LocalSumoStrategy;
  durationSeconds?: number;
  seed?: number;
  signal?: AbortSignal;
}): Promise<LocalSumoResult> {
  const response = await fetch("/api/local-sumo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subnetwork: input.subnetwork,
      strategy: input.strategy ?? "auto",
      durationSeconds: input.durationSeconds ?? 300,
      seed: input.seed ?? input.subnetwork.randomSeed ?? 42,
    }),
    signal: input.signal,
  });
  const data = (await response.json()) as LocalSumoResult | { ok?: false; error?: string };
  if (!response.ok || !("ok" in data) || !data.ok) {
    throw new Error(("error" in data && data.error) || "SUMO 局部求解失败");
  }
  return data;
}
