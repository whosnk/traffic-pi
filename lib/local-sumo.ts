import type { SignalPlan, SumoCriticalMoment, TrialComparison } from "./mitigation";
import type { MitigationTask } from "./mitigation-store";
import type {
  SumoJunctionSignalOverride,
  SumoSignalConfigItem,
} from "./sumo-signals";
import type { SumoParamStrategy, SumoTuningParams } from "./sumo-params";
import type { LocalSumoCouplingSummary, SubnetworkTrace } from "./subnetwork-trace";
import type { SumoCanvasFrame, SumoMacroNetwork, SumoMicroGeometry, SumoSignalMeta } from "./sumo-canvas-types";

export type LocalSumoStrategy = SumoParamStrategy;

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
  gpsBounds?: [number, number, number, number];
};

/**
 * Compact frame tuple:
 * v = [x, y, angleDeg, speedMps, role, roadId?, dir?, laneIdx?, frac?, vehId?, vClass?, braking?]
 * q = [roadId, queue]
 * tls = [intersectionId, phaseIdx, remainingSec, cycleSec]
 */
export type LocalSumoVehicleTuple = [
  number,
  number,
  number,
  number,
  string,
  (number | null)?,
  string?,
  number?,
  number?,
  string?,
  number?,
  number?,
];

export type LocalSumoFrame = {
  t: number;
  v: LocalSumoVehicleTuple[];
  s: string;
  q: [number, number][];
  tls?: [number, number, number, number][];
};

export function projectLocalSumoCanvasFrame(
  frame: LocalSumoFrame,
  project: (x: number, y: number) => [number, number],
  lengths: Map<string, number>,
  stopLineStateIndices?: number[],
): SumoCanvasFrame {
  return {
    t: frame.t,
    s: stopLineStateIndices?.map(index => frame.s[index] ?? "r").join("") ?? frame.s,
    v: frame.v.map(([x, y, angle, speed, role, rid, dir, laneIdx, frac, id, vClass, braking], index) => {
      const laneId = rid != null && dir ? `r_${rid}_${dir}_${laneIdx ?? 0}` : "";
      return [id ?? String(index), ...project(x, y), ((angle + 90) % 360 + 360) % 360, speed, vClass ?? 0,
        (braking ? 1 : 0) | (role === "metered" ? 2 : 0) | (role === "rerouted" ? 8 : 0),
        laneId, (frac ?? 0) * (lengths.get(laneId) ?? 0)];
    }),
    tlsCountdown: frame.tls?.map(([id, phase, remaining]) => [`n_${id}`, phase, remaining]) ?? [],
    e: frame.q.flatMap(([road, queue]): SumoCanvasFrame["e"] => [[`r_${road}_f`, queue, 0], [`r_${road}_b`, queue, 0]]),
  };
}

export type LocalSumoSignalMeta = {
  tlsId: string;
  intersectionId: number;
  cycleSeconds: number;
  phaseCount: number;
};

export type SubnetworkIntersectionOverlay = {
  id: number;
  center: [number, number];
  polygon: [number, number][];
  turningArcs: [number, number][][];
  control: "signal" | "priority";
  isCenter: boolean;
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
  subnetworkIntersections?: SubnetworkIntersectionOverlay[];
  canvasMicroGeometry?: SumoMicroGeometry;
  canvasSignalsMeta?: SumoSignalMeta[];
  canvasBuildings?: SumoMacroNetwork["buildings"];
  canvasCenter?: [number, number];
  canvasProjection?: { x0: number; y0: number; lon: number; lat: number; dx: number; dy: number };
  canvasStopLineStateIndices?: number[];
  strategy: "signal_timing" | "entrance_metering" | "reroute" | "incident_closure";
  strategyTitle: string;
  strategyDescription: string;
  availableStrategies: ("signal_timing" | "entrance_metering" | "reroute" | "incident_closure")[];
  subnetworkStats: {
    nodeCount: number;
    roadCount: number;
    compiledEdgeCount: number;
    signalizedJunctions: number;
    plannedTrips: number;
  };
  signalBars: [number, number, number, number][];
  signalMeta?: LocalSumoSignalMeta[];
  signalConfigs?: SumoSignalConfigItem[];
  autoGuessSignals?: boolean;
  guessedSignalCount?: number;
  appliedParams?: SumoTuningParams;
  entryRoads?: { roadId: number; name: string; baseFlowVph: number }[];
  signalPlan?: SignalPlan | null;
  candidateSignalPlan?: SignalPlan | null;
  coupling?: LocalSumoCouplingSummary;
  comparison: TrialComparison;
  criticalMoment?: SumoCriticalMoment;
  playback: {
    durationSeconds: number;
    frameStepSeconds: number;
    baselineFrames: LocalSumoFrame[];
    candidateFrames: LocalSumoFrame[];
  };
};

export type SumoReplayJump = { tSec?: number; round: "baseline" | "candidate"; taskId?: string; focus?: boolean };
export type SumoTwinInspection = { subnetwork: LocalSumoSubnetwork; result: LocalSumoResult | null; round: SumoReplayJump["round"]; tSec: number; taskId?: string };

export function candidateSignalOverride(result: LocalSumoResult): SumoJunctionSignalOverride | null {
  const plan = result.candidateSignalPlan;
  const baseline = result.signalPlan;
  const config = result.signalConfigs?.find(item => item.intersectionId === plan?.intersectionId);
  if (!plan || !baseline || !config?.phases.length) return null;
  let next = 0;
  const phases = [];
  const greenIndices = new Set<number>();
  for (const phase of config.phases) {
    // A yellow transition can still carry green movements; match the configured green phases in order.
    const i = baseline.stages.findIndex((stage, index) => index >= next && stage.durationSeconds === phase.greenSec &&
      stage.movements.length === phase.allowedMovements.length && stage.movements.every(m => phase.allowedMovements.includes(`${m.fromRoadId}->${m.toRoadId}`)));
    if (i < 0 || !plan.stages[i]) return null;
    next = i + 1;
    greenIndices.add(i);
    phases.push({ ...phase, greenSec: plan.stages[i].durationSeconds });
  }
  if (plan.stages.some((stage, i) => stage.durationSeconds !== baseline.stages[i]?.durationSeconds && !greenIndices.has(i))) return null;
  return { intersectionId: config.intersectionId, enabled: config.enabled, mode: config.mode, offsetSec: plan.offsetSeconds, phases };
}

function lerpAngleDeg(fromDeg: number, toDeg: number, alpha: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return fromDeg + diff * alpha;
}

export function resolveLocalFramePair(
  frames: LocalSumoFrame[],
  clockSec: number,
): { frameA: LocalSumoFrame | null; frameB: LocalSumoFrame | null; alpha: number; indexA: number } {
  if (!frames.length) return { frameA: null, frameB: null, alpha: 0, indexA: 0 };
  if (frames.length === 1 || clockSec <= frames[0].t) {
    return { frameA: frames[0], frameB: frames[0], alpha: 0, indexA: 0 };
  }
  const lastIdx = frames.length - 1;
  if (clockSec >= frames[lastIdx].t) {
    return { frameA: frames[lastIdx], frameB: frames[lastIdx], alpha: 0, indexA: lastIdx };
  }
  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= clockSec) lo = mid;
    else hi = mid;
  }
  const frameA = frames[lo];
  const frameB = frames[lo + 1];
  const dt = frameB.t - frameA.t;
  const alpha = dt > 1e-6 ? Math.max(0, Math.min(1, (clockSec - frameA.t) / dt)) : 0;
  return { frameA, frameB, alpha, indexA: lo };
}

function localStopBars(result: LocalSumoResult, states: string) {
  return result.signalBars.slice(0, states.length).map(([x1, y1, x2, y2], i) => ({
    x1, y1, x2, y2, state: states[i],
  }));
}

export function getLocalSumoSignalFrame(
  result: LocalSumoResult,
  round: "baseline" | "candidate",
  clockSec: number,
) {
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const { frameA, alpha } = resolveLocalFramePair(frames, clockSec);
  const states = frameA?.s ?? "";
  const lights = new Map<string, "G" | "y" | "r" | undefined>();
  const owners = new Map<number, string>();
  // Geometry is sorted independently of the stop bars in frame.s.
  result.canvasMicroGeometry?.stopLines.forEach(({ tlsId }, i) => {
    const index = result.canvasStopLineStateIndices?.[i];
    if (index == null || index < 0 || index >= result.signalBars.length) {
      lights.set(tlsId, undefined);
      return;
    }
    const owner = owners.get(index);
    if (owner && owner !== tlsId) {
      lights.set(owner, undefined);
      lights.set(tlsId, undefined);
      return;
    }
    owners.set(index, tlsId);
    const state = states[index]?.toLowerCase();
    const light = state === "g" ? "G" : state === "y" || state === "r" ? state : undefined;
    lights.set(tlsId, lights.has(tlsId) && lights.get(tlsId) !== light ? undefined : light);
  });
  const tlsIds = new Map(result.signalMeta?.map(meta => [meta.intersectionId, meta.tlsId]));
  const dt = alpha * (result.playback.frameStepSeconds || 1);
  const countdowns = (frameA?.tls ?? []).map((item) => ({
    intersectionId: item[0],
    phaseIdx: item[1],
    remainingSec: Math.max(0, item[2] - dt),
    cycleSec: item[3],
    liveLight: lights.get(result.signalMeta ? tlsIds.get(item[0]) ?? "" : `n_${item[0]}`),
  }));
  return { signals: localStopBars(result, states), countdowns };
}

export function getAllTlsCountdowns(result: LocalSumoResult, round: "baseline" | "candidate", clockSec: number) {
  return getLocalSumoSignalFrame(result, round, clockSec).countdowns;
}

export function getCenterTlsCountdown(
  result: LocalSumoResult,
  round: "baseline" | "candidate",
  clockSec: number,
): { intersectionId: number; phaseIdx: number; remainingSec: number; cycleSec: number } | null {
  const all = getAllTlsCountdowns(result, round, clockSec);
  return all.find((item) => item.intersectionId === result.centerIntersectionId) ?? null;
}

/**
 * Smooth sub-frame interpolation for A/B Street native `set_sumo_overlay_frame`.
 * Interpolates lane `frac` when on the same (roadId, dir, laneIdx) so A/B Street snaps
 * vehicles smoothly pixel-by-pixel along curved lanes, and interpolates (x, y, angleDeg)
 * across intersections so turning vehicles glide smoothly without jumping at 1 Hz.
 */
export function buildInterpolatedSumoOverlayPayload(
  result: LocalSumoResult,
  round: "baseline" | "candidate",
  clockSec: number,
) {
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const { frameA, frameB, alpha } = resolveLocalFramePair(frames, clockSec);
  if (!frameA) return null;

  const signals = localStopBars(result, frameA.s);

  const nextById = new Map<string, LocalSumoVehicleTuple>();
  if (frameB && frameB !== frameA && alpha > 0.001) {
    for (const vb of frameB.v) {
      const vid = vb[9];
      if (vid) nextById.set(vid, vb);
    }
  }

  const vehicles: {
    x: number;
    y: number;
    angleDeg: number;
    speedMps: number;
    role: string;
    roadId?: number;
    dir?: string;
    laneIdx?: number;
    frac?: number;
  }[] = [];

  const seenIds = new Set<string>();

  for (const va of frameA.v) {
    const vid = va[9];
    if (vid) seenIds.add(vid);
    const vb = vid ? nextById.get(vid) : undefined;

    if (!vb || alpha <= 0.001) {
      vehicles.push({
        x: va[0],
        y: va[1],
        angleDeg: va[2],
        speedMps: va[3],
        role: va[4],
        ...(typeof va[5] === "number"
          ? { roadId: va[5], dir: va[6] ?? "", laneIdx: va[7] ?? 0, frac: va[8] ?? 0 }
          : {}),
      });
      continue;
    }

    const sameLane =
      typeof va[5] === "number" &&
      va[5] === vb[5] &&
      va[6] === vb[6] &&
      va[7] === vb[7] &&
      typeof va[8] === "number" &&
      typeof vb[8] === "number" &&
      vb[8] >= va[8] - 0.02;

    const x = va[0] + (vb[0] - va[0]) * alpha;
    const y = va[1] + (vb[1] - va[1]) * alpha;
    const angleDeg = lerpAngleDeg(va[2], vb[2], alpha);
    const speedMps = va[3] + (vb[3] - va[3]) * alpha;
    const role = alpha < 0.5 ? va[4] : vb[4];

    if (sameLane) {
      const frac = Math.max(0, Math.min(1, (va[8] ?? 0) + ((vb[8] ?? 0) - (va[8] ?? 0)) * alpha));
      vehicles.push({
        x,
        y,
        angleDeg,
        speedMps,
        role,
        roadId: va[5]!,
        dir: va[6] ?? "",
        laneIdx: va[7] ?? 0,
        frac,
      });
    } else {
      // Smooth free-space interpolation across intersection / lane change
      vehicles.push({
        x,
        y,
        angleDeg,
        speedMps,
        role,
      });
    }
  }

  // Newly entered vehicles in frameB appear cleanly in second half of step
  if (frameB && frameB !== frameA && alpha >= 0.5) {
    for (const vb of frameB.v) {
      const vid = vb[9];
      if (vid && !seenIds.has(vid)) {
        vehicles.push({
          x: vb[0],
          y: vb[1],
          angleDeg: vb[2],
          speedMps: vb[3],
          role: vb[4],
          ...(typeof vb[5] === "number"
            ? { roadId: vb[5], dir: vb[6] ?? "", laneIdx: vb[7] ?? 0, frac: vb[8] ?? 0 }
            : {}),
        });
      }
    }
  }

  const roadQueues = frameA.q.map(([roadId, queue]) => ({ roadId, queue }));

  return {
    nativeTakeover: true,
    subnetworkRoadIds: result.subnetworkRoadIds,
    targetRoadId: result.targetRoadId,
    centerIntersectionId: result.centerIntersectionId,
    vehicles,
    signals,
    roadQueues,
    label: `SUMO ${result.hops}跳精仿 · ${round === "baseline" ? "原状态基准" : result.strategyTitle} · t=+${clockSec.toFixed(1)}s (${vehicles.length}辆)`,
  };
}

export function buildSumoOverlayPayload(
  result: LocalSumoResult,
  round: "baseline" | "candidate",
  frameIndex: number,
) {
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const clamped = Math.max(0, Math.min(frames.length - 1, Math.round(frameIndex)));
  const frame = frames[clamped];
  if (!frame) return null;
  return buildInterpolatedSumoOverlayPayload(result, round, frame.t);
}

/**
 * Convert a completed local SUMO dual-round solve into a non-blocking MitigationTask
 * so existing right-hand MitigationPanel, SignalControlDetails (61-point area-diff curve + cycle ring),
 * and TrafficReportButton (visual report + Word export) display it natively.
 */
export function buildLocalSumoMitigationTask(input: {
  sessionId: string;
  scenarioId: string;
  runId: string;
  result: LocalSumoResult;
  subnetwork: LocalSumoSubnetwork;
  panelOpen?: boolean;
}): MitigationTask {
  const { sessionId, scenarioId, runId, result, subnetwork, panelOpen = false } = input;
  const now = Date.now();
  const taskId = `local-sumo-${now}`;
  const basePlan = result.signalPlan ?? null;
  const candPlan = result.candidateSignalPlan ?? basePlan;

  return {
    sessionId,
    id: taskId,
    scenarioId,
    runId,
    engineMode: "sumo",
    sumoReplay: { hops: result.hops, criticalMoment: result.criticalMoment ?? computeCriticalMoment(result) },
    definition: {
      kind: "mitigation",
      title: `SUMO ${result.hops}跳局部精仿验证`,
      steps: ["确认目标", "拥堵溯源", "选择方案", "原状态验证", "治理方案验证", "效果对比"],
    },
    status: "completed",
    stage: 5,
    startedAt: now - Math.round(result.elapsedMs),
    endedAt: now,
    stageTimes: { 0: now - Math.round(result.elapsedMs), 5: now },
    calls: [
      {
        id: taskId,
        name: "local_sumo_solve",
        kind: "internal",
        startedAt: now - Math.round(result.elapsedMs),
        endedAt: now,
      },
    ],
    kind:
      result.strategy === "incident_closure"
        ? "signal_timing"
        : result.strategy,
    targetRoadId: result.targetRoadId ?? undefined,
    context: {
      roadId: result.targetRoadId ?? 0,
      roadName: result.targetRoadName || `道路 ${result.targetRoadId ?? ""}`,
      intersectionId: result.centerIntersectionId,
      targetStages: [0],
      endpoints: [],
      approaches: result.comparison.baselineSamples[0]?.approaches ?? [],
      signal: basePlan,
      simulationTime: subnetwork.simulationTime,
      map: subnetwork.map,
      scene: subnetwork.scene,
      randomSeed: subnetwork.randomSeed,
    },
    originalPlan: basePlan,
    liveSignal: candPlan,
    candidates: [result.comparison.selected],
    selectedId: result.comparison.selected.id,
    decision: "keep",
    evidence: result.strategyDescription,
    message: result.comparison.message,
    observations: result.comparison.baselineSamples,
    baselineSamples: result.comparison.baselineSamples,
    candidateSamples: result.comparison.candidateSamples,
    comparison: result.comparison,
    panelOpen,
    approvalVersion: 1,
  };
}

export function computeCriticalMoment(result: LocalSumoResult): SumoCriticalMoment {
  const { startTime, baselineSamples, candidateSamples } = result.comparison;
  const roadId = result.targetRoadId ?? result.comparison.baseline[0]?.roadId;
  const queue = (sample: (typeof baselineSamples)[number]) => sample.approaches.find(a => a.roadId === roadId)?.queueVehicles;
  const candidateAt = new Map(candidateSamples.map(sample => [sample.simulationTime, queue(sample)]));
  let best = { tSec: 0, simulationTime: startTime, baselineQueue: 0, candidateQueue: 0, label: "无成对目标排队样本" };
  let bestDelta = -Infinity;
  for (const sample of baselineSamples) {
    const baselineQueue = queue(sample), candidateQueue = candidateAt.get(sample.simulationTime);
    if (baselineQueue === undefined || candidateQueue === undefined || !Number.isFinite(baselineQueue - candidateQueue)) continue;
    const delta = Math.abs(baselineQueue - candidateQueue);
    if (delta <= bestDelta) continue;
    const tSec = Math.max(0, sample.simulationTime - startTime);
    bestDelta = delta;
    best = { tSec, simulationTime: sample.simulationTime, baselineQueue, candidateQueue, label: `t=+${tSec}s · ${baselineQueue}→${candidateQueue} 辆` };
  }
  return best;
}

export async function runLocalSumoSolve(input: {
  subnetwork: LocalSumoSubnetwork;
  strategy?: LocalSumoStrategy;
  durationSeconds?: number;
  seed?: number;
  scenarioId?: string;
  autoGuessSignals?: boolean;
  signalOverrides?: Record<string, SumoJunctionSignalOverride>;
  params?: SumoTuningParams;
  trace?: SubnetworkTrace;
  candidateSignalDurations?: number[];
  signal?: AbortSignal;
}): Promise<LocalSumoResult> {
  const response = await fetch("/api/local-sumo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subnetwork: input.subnetwork,
      strategy: input.strategy ?? input.params?.mitigation.strategy ?? "auto",
      durationSeconds: input.durationSeconds ?? input.params?.scope.durationSeconds ?? 300,
      seed: input.seed ?? input.params?.scope.seed ?? input.subnetwork.randomSeed ?? 42,
      scenarioId: input.scenarioId ?? "abstreet-chongqing",
      ...(input.autoGuessSignals !== undefined ? { autoGuessSignals: input.autoGuessSignals } : {}),
      ...(input.signalOverrides ? { signalOverrides: input.signalOverrides } : {}),
      ...(input.params ? { params: input.params } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
      ...(input.candidateSignalDurations ? { candidateSignalDurations: input.candidateSignalDurations } : {}),
    }),
    signal: input.signal,
  });
  const data = (await response.json()) as LocalSumoResult | { ok?: false; error?: string };
  if (!response.ok || !("ok" in data) || !data.ok) {
    throw new Error(("error" in data && data.error) || "SUMO 局部求解失败");
  }
  return data;
}
