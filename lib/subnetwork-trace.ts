import type { LocalSumoSubnetwork } from "./local-sumo";

export type SubnetworkTraceSource = "abstreet" | "gps";
export type SubnetworkTraceMode = "measured_trace" | "partial_trace" | "snapshot_fallback";
export type SubnetworkInflowMethod =
  | "cut_delta_passed"
  | "internal_balance"
  | "snapshot_fallback"
  | "gps_crossing";

export type SubnetworkTraceEdgeBin = {
  edgeId: string;
  roadId: number;
  direction: "fwd" | "back";
  entries: number;
  flowVph: number;
  departures?: number;
  activeVehicles?: number;
  queueVehicles?: number;
  inflowMethod?: SubnetworkInflowMethod;
  internalBalanceError?: boolean;
  departTimes?: number[];
};

export type SubnetworkTraceExitBin = {
  edgeId: string;
  roadId: number;
  direction: "fwd" | "back";
  downstreamOccupancy: number | null;
  downstreamDepartures: number | null;
  storageVehicles?: number;
  saturationFlowVps?: number;
};

export type SubnetworkTraceBin = {
  tStart: number;
  tEnd: number;
  simTimeStart: number;
  simTimeEnd: number;
  entries: SubnetworkTraceEdgeBin[];
  exits: SubnetworkTraceExitBin[];
};

export type SubnetworkTraceQuality = {
  mode: SubnetworkTraceMode;
  sampleCount: number;
  binCount: number;
  spanSeconds: number;
  historySufficient: boolean;
  internalBalanceFallbackEdges: number;
  hasDownstreamOccupancy: boolean;
  warnings: string[];
};

export type SubnetworkTrace = {
  version: 1;
  source: SubnetworkTraceSource;
  mapHash: string;
  scenarioId: string;
  t0: number;
  dt: number;
  centerIntersectionId: number;
  targetRoadId: number | null;
  hops: number;
  bins: SubnetworkTraceBin[];
  origins?: unknown;
  quality: SubnetworkTraceQuality;
};

export type LocalSumoRoundCouplingMetrics = {
  plannedTrips: number;
  departedTrips: number;
  arrivedTrips: number;
  insertionBacklogEnd: number;
  insertionBacklogPeak: number;
  unfinishedTrips: number;
  internalWaitingVehicleSeconds: number;
  exitHeldVehicleSeconds: number;
  exitBlockedCount?: number;
  exitActualDepartures: number;
  exitTotalQuota: number;
};

export type LocalSumoFidelityReport = {
  status: "aligned" | "caution" | "widen_recommended";
  recommendedHops: 1 | 2 | 3;
  reasons: string[];
};

export type LocalSumoCouplingSummary = {
  traceMode: SubnetworkTraceMode;
  traceSource: "abstreet" | "gps" | "snapshot";
  historySufficient: boolean;
  binCount: number;
  spanSeconds: number;
  tiled: boolean;
  coveredEntryEdges: string[];
  constrainedExitEdges: string[];
  internalBalanceFallbackEdges: number;
  warnings: string[];
  baselineMetrics: LocalSumoRoundCouplingMetrics;
  candidateMetrics: LocalSumoRoundCouplingMetrics;
  fidelity: LocalSumoFidelityReport;
};

export type BridgeApproachObservation = {
  roadId: number;
  toIntersectionId: number;
  queueVehicles?: number;
  occupancy?: number;
  downstreamOccupancy?: number;
  passedVehicles?: number;
  scope?: string;
};

export type DirectedEdgeDescriptor = {
  edgeId: string;
  roadId: number;
  direction: "fwd" | "back";
  fromI: number;
  toI: number;
  lanes: number;
  lengthMeters: number;
  speedLimitMps: number;
  active: number;
  queue: number;
  flowPerHour: number;
};

export type CityEdgeReading = {
  active: number;
  queue: number;
  flowPerHour: number;
  passedVehicles?: number;
  downstreamOccupancy?: number | null;
  upstreamCutPassed?: number;
};

export type CityObservationSample = {
  runId: string;
  simulationTime: number;
  map: string;
  scene: string;
  edges: Record<string, CityEdgeReading>;
};

export function directedEdgeId(roadId: number, direction: "fwd" | "back"): string {
  return `r_${roadId}_${direction === "fwd" ? "f" : "b"}`;
}

export function computeSubnetworkMapHash(subnetwork: LocalSumoSubnetwork): string {
  const roads = [...(subnetwork.subnetworkRoadIds ?? [])].sort((a, b) => a - b);
  const raw = `${subnetwork.map}|${subnetwork.scene}|c:${subnetwork.centerIntersectionId}|h:${subnetwork.hops}|r:${roads.join(",")}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `m_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function listDirectedEdges(subnetwork: LocalSumoSubnetwork): DirectedEdgeDescriptor[] {
  const out: DirectedEdgeDescriptor[] = [];
  for (const road of subnetwork.roads ?? []) {
    if ((road.fwdLanes ?? 0) > 0) {
      out.push({
        edgeId: directedEdgeId(road.id, "fwd"),
        roadId: road.id,
        direction: "fwd",
        fromI: road.srcI,
        toI: road.dstI,
        lanes: road.fwdLanes,
        lengthMeters: road.lengthMeters,
        speedLimitMps: road.speedLimitMps,
        active: road.fwdActive ?? 0,
        queue: road.fwdQueue ?? 0,
        flowPerHour: road.fwdFlowPerHour ?? 0,
      });
    }
    if ((road.backLanes ?? 0) > 0) {
      out.push({
        edgeId: directedEdgeId(road.id, "back"),
        roadId: road.id,
        direction: "back",
        fromI: road.dstI,
        toI: road.srcI,
        lanes: road.backLanes,
        lengthMeters: road.lengthMeters,
        speedLimitMps: road.speedLimitMps,
        active: road.backActive ?? 0,
        queue: road.backQueue ?? 0,
        flowPerHour: road.backFlowPerHour ?? 0,
      });
    }
  }
  return out;
}

export function identifyDirectedBoundaryEdges(subnetwork: LocalSumoSubnetwork): {
  allEdges: DirectedEdgeDescriptor[];
  entryEdges: DirectedEdgeDescriptor[];
  exitEdges: DirectedEdgeDescriptor[];
} {
  const allEdges = listDirectedEdges(subnetwork);
  const boundaryNodes = new Set(
    (subnetwork.nodes ?? []).filter((node) => node.boundary).map((node) => node.id),
  );
  const entryEdges = allEdges.filter((edge) => boundaryNodes.has(edge.fromI));
  const exitEdges = allEdges.filter((edge) => boundaryNodes.has(edge.toI));
  return {
    allEdges,
    entryEdges: entryEdges.length > 0 ? entryEdges : allEdges.filter((e) => e.toI === subnetwork.centerIntersectionId),
    exitEdges: exitEdges.length > 0 ? exitEdges : allEdges.filter((e) => e.fromI === subnetwork.centerIntersectionId),
  };
}

/**
 * Pick a small, read-only set of `(roadId, intersectionId)` queries for A/B Street `mitigation_context`
 * covering the center intersection plus boundary/exit intersections so we capture both `passedVehicles`
 * and `downstreamOccupancy` without spamming the WASM bridge.
 */
export function selectMitigationContextQueries(
  subnetwork: LocalSumoSubnetwork,
  maxIntersections = 6,
): { roadId: number; intersectionId: number }[] {
  const { allEdges, exitEdges, entryEdges } = identifyDirectedBoundaryEdges(subnetwork);
  const roadIntoIntersection = new Map<number, number>();
  for (const edge of allEdges) {
    if (!roadIntoIntersection.has(edge.toI)) {
      roadIntoIntersection.set(edge.toI, edge.roadId);
    }
  }

  const orderedIntersections: number[] = [];
  const pushUnique = (iid: number) => {
    if (roadIntoIntersection.has(iid) && !orderedIntersections.includes(iid)) {
      orderedIntersections.push(iid);
    }
  };

  // 1. Center intersection first (gives all approaches into center + their downstreamOccupancy)
  pushUnique(subnetwork.centerIntersectionId);
  // 2. Exit boundary intersections (gives downstreamOccupancy right beyond the subnetwork cut)
  for (const edge of exitEdges) {
    pushUnique(edge.toI);
  }
  // 3. Entry downstream intersections (gives directed passedVehicles leaving entry edges)
  for (const edge of entryEdges) {
    pushUnique(edge.toI);
  }

  return orderedIntersections.slice(0, maxIntersections).map((intersectionId) => ({
    intersectionId,
    roadId: roadIntoIntersection.get(intersectionId)!,
  }));
}

export function buildCityObservationSample(input: {
  runId: string;
  subnetwork: LocalSumoSubnetwork;
  approachObservations?: BridgeApproachObservation[];
  upstreamCutPassedByEdge?: Record<string, number>;
}): CityObservationSample {
  const { runId, subnetwork, approachObservations = [], upstreamCutPassedByEdge = {} } = input;
  const allEdges = listDirectedEdges(subnetwork);
  const edges: Record<string, CityEdgeReading> = {};
  const byRoadAndTo = new Map<string, DirectedEdgeDescriptor>();

  for (const edge of allEdges) {
    byRoadAndTo.set(`${edge.roadId}:${edge.toI}`, edge);
    edges[edge.edgeId] = {
      active: edge.active,
      queue: edge.queue,
      flowPerHour: edge.flowPerHour,
      ...(typeof upstreamCutPassedByEdge[edge.edgeId] === "number"
        ? { upstreamCutPassed: upstreamCutPassedByEdge[edge.edgeId] }
        : {}),
    };
  }

  for (const obs of approachObservations) {
    if (obs.scope === "road-both-directions") continue;
    const match = byRoadAndTo.get(`${obs.roadId}:${obs.toIntersectionId}`);
    if (!match) continue;
    const reading = edges[match.edgeId];
    if (!reading) continue;
    if (typeof obs.passedVehicles === "number" && Number.isFinite(obs.passedVehicles)) {
      reading.passedVehicles = Math.max(0, obs.passedVehicles);
    }
    if (typeof obs.downstreamOccupancy === "number" && Number.isFinite(obs.downstreamOccupancy)) {
      const clamped = Math.max(0, Math.min(1, obs.downstreamOccupancy));
      reading.downstreamOccupancy =
        reading.downstreamOccupancy == null ? clamped : Math.max(reading.downstreamOccupancy, clamped);
    }
    if (typeof obs.queueVehicles === "number" && Number.isFinite(obs.queueVehicles)) {
      reading.queue = Math.max(0, Math.round(obs.queueVehicles));
    }
  }

  return {
    runId,
    simulationTime: subnetwork.simulationTime,
    map: subnetwork.map,
    scene: subnetwork.scene,
    edges,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function estimateStorageVehicles(edge: DirectedEdgeDescriptor): number {
  return Number(Math.max(2, (edge.lengthMeters / 7.5) * Math.max(1, edge.lanes)).toFixed(2));
}

function estimateSaturationFlowVps(edge: DirectedEdgeDescriptor): number {
  return Number((0.48 * Math.max(1, edge.lanes)).toFixed(3));
}

export class CityBoundarySampler {
  private runId = "";
  private samples: CityObservationSample[] = [];
  private readonly maxSamples: number;
  private readonly minSampleGapSec: number;

  constructor(options?: { maxSamples?: number; minSampleGapSec?: number }) {
    this.maxSamples = options?.maxSamples ?? 60;
    this.minSampleGapSec = options?.minSampleGapSec ?? 5;
  }

  reset(runId = ""): void {
    this.runId = runId;
    this.samples = [];
  }

  getSampleCount(): number {
    return this.samples.length;
  }

  getLastSimulationTime(): number | null {
    return this.samples.length > 0 ? this.samples[this.samples.length - 1].simulationTime : null;
  }

  recordSample(sample: CityObservationSample, force = false): boolean {
    if (!Number.isFinite(sample.simulationTime)) return false;
    if (sample.runId !== this.runId) {
      this.runId = sample.runId;
      this.samples = [sample];
      return true;
    }
    const last = this.samples[this.samples.length - 1];
    if (last) {
      if (sample.simulationTime < last.simulationTime - 1e-3) {
        // City rewound or checkpoint restored — discard stale future history
        this.samples = [sample];
        return true;
      }
      const dt = sample.simulationTime - last.simulationTime;
      if (!force && dt < this.minSampleGapSec) {
        // Merge any newly observed edges at virtually the same timestamp
        if (dt < 0.5) {
          last.edges = { ...last.edges, ...sample.edges };
        }
        return false;
      }
      if (dt < 0.25) {
        last.edges = { ...last.edges, ...sample.edges };
        return true;
      }
    }
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.splice(0, this.samples.length - this.maxSamples);
    }
    return true;
  }

  freezeTrace(input: {
    subnetwork: LocalSumoSubnetwork;
    scenarioId: string;
    runId: string;
    latestSample?: CityObservationSample;
    origins?: unknown;
    minHistorySpanSec?: number;
  }): SubnetworkTrace {
    const {
      subnetwork,
      scenarioId,
      runId,
      latestSample,
      origins,
      minHistorySpanSec = 10,
    } = input;

    if (latestSample) {
      this.recordSample(latestSample, true);
    }

    const { entryEdges, exitEdges } = identifyDirectedBoundaryEdges(subnetwork);
    const mapHash = computeSubnetworkMapHash(subnetwork);

    const matchingSamples =
      this.runId === runId
        ? this.samples.filter(
            (s) =>
              s.map === subnetwork.map &&
              s.scene === subnetwork.scene &&
              entryEdges.some((edge) => edge.edgeId in s.edges),
          )
        : [];

    const warnings: string[] = [];
    const spanSeconds =
      matchingSamples.length >= 2
        ? Math.max(
            0,
            matchingSamples[matchingSamples.length - 1].simulationTime -
              matchingSamples[0].simulationTime,
          )
        : 0;
    const historySufficient = matchingSamples.length >= 2 && spanSeconds >= minHistorySpanSec;

    if (!historySufficient) {
      const latest = matchingSamples[matchingSamples.length - 1] ?? latestSample;
      const exits: SubnetworkTraceExitBin[] = [];
      let hasDownstreamOccupancy = false;
      for (const edge of exitEdges) {
        const occ = latest?.edges[edge.edgeId]?.downstreamOccupancy ?? null;
        if (occ !== null) hasDownstreamOccupancy = true;
        exits.push({
          edgeId: edge.edgeId,
          roadId: edge.roadId,
          direction: edge.direction,
          downstreamOccupancy: occ !== null ? Number(clamp01(occ).toFixed(3)) : null,
          downstreamDepartures: null,
          storageVehicles: estimateStorageVehicles(edge),
          saturationFlowVps: estimateSaturationFlowVps(edge),
        });
      }
      warnings.push(
        "城市边界运行历史不足（少于 2 帧或跨度不足 10 秒），已按瞬时观测回退估算到达流，并保留当前下游占用率约束；可先播放城市 10–30 秒后再精仿以获取时变车队轨迹。",
      );
      return {
        version: 1,
        source: "abstreet",
        mapHash,
        scenarioId,
        t0: subnetwork.simulationTime,
        dt: 10,
        centerIntersectionId: subnetwork.centerIntersectionId,
        targetRoadId: subnetwork.targetRoadId,
        hops: subnetwork.hops,
        bins: hasDownstreamOccupancy
          ? [
              {
                tStart: 0,
                tEnd: 10,
                simTimeStart: subnetwork.simulationTime,
                simTimeEnd: subnetwork.simulationTime + 10,
                entries: [],
                exits,
              },
            ]
          : [],
        ...(origins !== undefined ? { origins } : {}),
        quality: {
          mode: "snapshot_fallback",
          sampleCount: matchingSamples.length,
          binCount: hasDownstreamOccupancy ? 1 : 0,
          spanSeconds: Number(spanSeconds.toFixed(1)),
          historySufficient: false,
          internalBalanceFallbackEdges: 0,
          hasDownstreamOccupancy,
          warnings,
        },
      };
    }

    const t0 = matchingSamples[0].simulationTime;
    const bins: SubnetworkTraceBin[] = [];
    const internalFallbackSet = new Set<string>();
    const snapshotFallbackSet = new Set<string>();
    let hasDownstreamOccupancy = false;

    for (let i = 0; i < matchingSamples.length - 1; i++) {
      const prev = matchingSamples[i];
      const curr = matchingSamples[i + 1];
      const dt = curr.simulationTime - prev.simulationTime;
      if (dt <= 0.25) continue;

      const entries: SubnetworkTraceEdgeBin[] = [];
      for (const edge of entryEdges) {
        const prevRead = prev.edges[edge.edgeId];
        const currRead = curr.edges[edge.edgeId];
        if (!prevRead || !currRead) continue;

        let count = 0;
        let departures: number | undefined;
        let inflowMethod: SubnetworkInflowMethod = "snapshot_fallback";
        let internalBalanceError = false;

        if (
          typeof prevRead.upstreamCutPassed === "number" &&
          typeof currRead.upstreamCutPassed === "number"
        ) {
          const deltaCut = currRead.upstreamCutPassed - prevRead.upstreamCutPassed;
          count = Math.max(0, Math.round(deltaCut));
          inflowMethod = "cut_delta_passed";
        } else if (
          typeof prevRead.passedVehicles === "number" &&
          typeof currRead.passedVehicles === "number"
        ) {
          const deltaPassed = Math.max(0, currRead.passedVehicles - prevRead.passedVehicles);
          const deltaActive = currRead.active - prevRead.active;
          const rawEntries = deltaPassed + deltaActive;
          if (rawEntries < 0) {
            internalBalanceError = true;
          }
          count = Math.max(0, Math.round(rawEntries));
          departures = Math.round(deltaPassed);
          inflowMethod = "internal_balance";
          internalFallbackSet.add(edge.edgeId);
        } else {
          const meanFlow = 0.5 * (prevRead.flowPerHour + currRead.flowPerHour);
          count = Math.max(0, Math.round((meanFlow * dt) / 3600));
          inflowMethod = "snapshot_fallback";
          snapshotFallbackSet.add(edge.edgeId);
        }

        const flowVph = Number(((3600 * count) / dt).toFixed(1));
        entries.push({
          edgeId: edge.edgeId,
          roadId: edge.roadId,
          direction: edge.direction,
          entries: count,
          flowVph,
          ...(departures !== undefined ? { departures } : {}),
          activeVehicles: currRead.active,
          queueVehicles: currRead.queue,
          inflowMethod,
          ...(internalBalanceError ? { internalBalanceError: true } : {}),
        });
      }

      const exits: SubnetworkTraceExitBin[] = [];
      for (const edge of exitEdges) {
        const prevRead = prev.edges[edge.edgeId];
        const currRead = curr.edges[edge.edgeId];
        const occ = currRead?.downstreamOccupancy ?? prevRead?.downstreamOccupancy ?? null;
        if (occ !== null) hasDownstreamOccupancy = true;
        let downstreamDepartures: number | null = null;
        if (
          typeof prevRead?.passedVehicles === "number" &&
          typeof currRead?.passedVehicles === "number"
        ) {
          downstreamDepartures = Math.max(
            0,
            Math.round(currRead.passedVehicles - prevRead.passedVehicles),
          );
        }
        exits.push({
          edgeId: edge.edgeId,
          roadId: edge.roadId,
          direction: edge.direction,
          downstreamOccupancy: occ !== null ? Number(clamp01(occ).toFixed(3)) : null,
          downstreamDepartures,
          storageVehicles: estimateStorageVehicles(edge),
          saturationFlowVps: estimateSaturationFlowVps(edge),
        });
      }

      bins.push({
        tStart: Number((prev.simulationTime - t0).toFixed(2)),
        tEnd: Number((curr.simulationTime - t0).toFixed(2)),
        simTimeStart: Number(prev.simulationTime.toFixed(2)),
        simTimeEnd: Number(curr.simulationTime.toFixed(2)),
        entries,
        exits,
      });
    }

    if (internalFallbackSet.size > 0) {
      warnings.push(
        `有 ${internalFallbackSet.size} 条边界进口边使用内部守恒近似（进入≈Δpassed+Δactive），可能含少量路段内部起讫点误差。`,
      );
    }
    if (snapshotFallbackSet.size > 0) {
      warnings.push(
        `有 ${snapshotFallbackSet.size} 条边界进口边缺少累计离开计数，已用小时流量均值换算该时间窗流入数。`,
      );
    }
    const mode: SubnetworkTraceMode =
      snapshotFallbackSet.size > 0 || internalFallbackSet.size > 0
        ? "partial_trace"
        : "measured_trace";
    const avgDt = bins.length > 0 ? Number((spanSeconds / bins.length).toFixed(2)) : 10;

    return {
      version: 1,
      source: "abstreet",
      mapHash,
      scenarioId,
      t0: Number(t0.toFixed(2)),
      dt: avgDt,
      centerIntersectionId: subnetwork.centerIntersectionId,
      targetRoadId: subnetwork.targetRoadId,
      hops: subnetwork.hops,
      bins,
      ...(origins !== undefined ? { origins } : {}),
      quality: {
        mode,
        sampleCount: matchingSamples.length,
        binCount: bins.length,
        spanSeconds: Number(spanSeconds.toFixed(1)),
        historySufficient: bins.length > 0,
        internalBalanceFallbackEdges: internalFallbackSet.size,
        hasDownstreamOccupancy,
        warnings,
      },
    };
  }
}
