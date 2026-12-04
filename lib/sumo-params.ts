export type SumoCarFollowModel = "Krauss" | "IDM" | "Wiedemann";

export type SumoParamStrategy =
  | "auto"
  | "signal_timing"
  | "entrance_metering"
  | "reroute"
  | "incident_closure";

export type SumoTuningParams = {
  schemaVersion: 1;
  scope: {
    hops: 1 | 2 | 3;
    durationSeconds: 60 | 120 | 300 | 600;
    stepLength: 0.5 | 1.0;
    seed: number;
  };
  demand: {
    flowScale: number;
    entryOverridesVph: Record<string, number>;
    vehicleMix: {
      car: number;
      bus: number;
      truck: number;
    };
  };
  driver: {
    carFollowModel: SumoCarFollowModel;
    minGap: number;
    tau: number;
    accel: number;
    decel: number;
    sigma: number;
    lcStrategic: number;
    lcCooperative: number;
    lcSpeedGain: number;
  };
  mitigation: {
    strategy: SumoParamStrategy;
    signalGreenDeltaSec: number;
    minGreenSec: number;
    lockCycle: boolean;
    meteringIntervalSec: number;
    meteringHighOcc: number;
    meteringLowOcc: number;
    rerouteRatio: number;
    closure: {
      enabled: boolean;
      roadId: number | null;
      laneIndex: number;
      startSec: number;
      endSec: number;
    };
  };
};

export type SumoParamsPreset = {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  params: SumoTuningParams;
};

export type SumoParamsStoreFile = {
  schemaVersion: 1;
  scenarioId: string;
  revision: number;
  updatedAt: string;
  updatedBy: "ui" | "mcp";
  activePresetId: string;
  rerunRequestedAt: number | null;
  params: SumoTuningParams;
  customPresets: SumoParamsPreset[];
};

export type SumoRunSnapshot = {
  runAt: number;
  targetRoadName: string;
  strategyTitle: string;
  elapsedMs: number;
  params: SumoTuningParams;
  meanQueue: number;
  waitingVehicleSeconds: number;
  passedVehicles: number;
  plannedTrips: number;
};

export const DEFAULT_SUMO_PARAMS: SumoTuningParams = {
  schemaVersion: 1,
  scope: {
    hops: 2,
    durationSeconds: 300,
    stepLength: 1.0,
    seed: 42,
  },
  demand: {
    flowScale: 1.0,
    entryOverridesVph: {},
    vehicleMix: { car: 0.86, bus: 0.07, truck: 0.07 },
  },
  driver: {
    carFollowModel: "Krauss",
    minGap: 2.2,
    tau: 1.0,
    accel: 2.6,
    decel: 4.5,
    sigma: 0.35,
    lcStrategic: 1.0,
    lcCooperative: 1.0,
    lcSpeedGain: 1.0,
  },
  mitigation: {
    strategy: "auto",
    signalGreenDeltaSec: 8,
    minGreenSec: 10,
    lockCycle: true,
    meteringIntervalSec: 2.8,
    meteringHighOcc: 0.8,
    meteringLowOcc: 0.6,
    rerouteRatio: 0.4,
    closure: {
      enabled: false,
      roadId: null,
      laneIndex: 0,
      startSec: 60,
      endSec: 240,
    },
  },
};

export const BUILTIN_SUMO_PRESETS: SumoParamsPreset[] = [
  {
    id: "default",
    name: "默认标定",
    description: "标准城市 Krauss 跟驰、1.0× 流量、2 跳 300 秒双轮。",
    builtin: true,
    params: structuredClone(DEFAULT_SUMO_PARAMS),
  },
  {
    id: "morning_peak",
    name: "早高峰高压 1.5×",
    description: "1.5× 流量冲击 + 公交占比提升 + 信号绿灯微调 ±12s。",
    builtin: true,
    params: {
      ...structuredClone(DEFAULT_SUMO_PARAMS),
      demand: {
        flowScale: 1.5,
        entryOverridesVph: {},
        vehicleMix: { car: 0.80, bus: 0.12, truck: 0.08 },
      },
      mitigation: {
        ...structuredClone(DEFAULT_SUMO_PARAMS.mitigation),
        signalGreenDeltaSec: 12,
        meteringIntervalSec: 3.2,
      },
    },
  },
  {
    id: "idm_conservative",
    name: "IDM 保守驾驶",
    description: "智能驾驶员模型 (IDM)、更大安全间距 (3.0m) 与更柔和加减速。",
    builtin: true,
    params: {
      ...structuredClone(DEFAULT_SUMO_PARAMS),
      driver: {
        carFollowModel: "IDM",
        minGap: 3.0,
        tau: 1.4,
        accel: 1.9,
        decel: 3.8,
        sigma: 0.25,
        lcStrategic: 1.2,
        lcCooperative: 0.9,
        lcSpeedGain: 0.8,
      },
    },
  },
];

export function sanitizeParamsScenarioId(raw: string | null | undefined): string {
  const cleaned = String(raw || "abstreet-chongqing")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.slice(0, 64) || "abstreet-chongqing";
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function nearestAllowed<T extends number>(val: unknown, allowed: readonly T[], fallback: T): T {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  let best = allowed[0];
  let bestDiff = Math.abs(n - best);
  for (const item of allowed) {
    const d = Math.abs(n - item);
    if (d < bestDiff) {
      best = item;
      bestDiff = d;
    }
  }
  return best;
}

export function normalizeVehicleMix(raw: {
  car?: unknown;
  bus?: unknown;
  truck?: unknown;
}): { car: number; bus: number; truck: number } {
  const c = Math.max(0, clamp(raw.car, 0, 100, 0.86));
  const b = Math.max(0, clamp(raw.bus, 0, 100, 0.07));
  const t = Math.max(0, clamp(raw.truck, 0, 100, 0.07));
  const sum = c + b + t;
  if (sum <= 1e-6) return { car: 0.86, bus: 0.07, truck: 0.07 };
  return {
    car: Number((c / sum).toFixed(3)),
    bus: Number((b / sum).toFixed(3)),
    truck: Number((t / sum).toFixed(3)),
  };
}

export function mergeAndValidateSumoParams(
  base: SumoTuningParams,
  patch: Record<string, unknown> | null | undefined,
): SumoTuningParams {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const s = (p.scope && typeof p.scope === "object" ? p.scope : {}) as Record<string, unknown>;
  const d = (p.demand && typeof p.demand === "object" ? p.demand : {}) as Record<string, unknown>;
  const dr = (p.driver && typeof p.driver === "object" ? p.driver : {}) as Record<string, unknown>;
  const m = (p.mitigation && typeof p.mitigation === "object" ? p.mitigation : {}) as Record<
    string,
    unknown
  >;
  const cl = (m.closure && typeof m.closure === "object" ? m.closure : {}) as Record<
    string,
    unknown
  >;

  const durationSeconds = nearestAllowed(
    s.durationSeconds ?? base.scope.durationSeconds,
    [60, 120, 300, 600] as const,
    base.scope.durationSeconds,
  );
  const hops = nearestAllowed(
    s.hops ?? base.scope.hops,
    [1, 2, 3] as const,
    base.scope.hops,
  );
  const stepLength = nearestAllowed(
    s.stepLength ?? base.scope.stepLength,
    [0.5, 1.0] as const,
    base.scope.stepLength,
  );
  const seed = Math.round(clamp(s.seed ?? base.scope.seed, 0, 999999, base.scope.seed));

  const rawEntry =
    d.entryOverridesVph && typeof d.entryOverridesVph === "object"
      ? (d.entryOverridesVph as Record<string, unknown>)
      : base.demand.entryOverridesVph;
  const entryOverridesVph: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawEntry)) {
    if (!/^\d+$/.test(k)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) {
      entryOverridesVph[k] = Math.round(Math.min(3600, n));
    }
  }

  const mixInput =
    d.vehicleMix && typeof d.vehicleMix === "object"
      ? { ...base.demand.vehicleMix, ...(d.vehicleMix as Record<string, unknown>) }
      : base.demand.vehicleMix;

  const modelRaw = String(dr.carFollowModel ?? base.driver.carFollowModel);
  const carFollowModel: SumoCarFollowModel =
    modelRaw === "IDM" || modelRaw === "Wiedemann" ? modelRaw : "Krauss";

  const stratRaw = String(m.strategy ?? base.mitigation.strategy);
  const strategy: SumoParamStrategy =
    stratRaw === "signal_timing" ||
    stratRaw === "entrance_metering" ||
    stratRaw === "reroute" ||
    stratRaw === "incident_closure"
      ? stratRaw
      : "auto";

  const highOcc = Number(clamp(m.meteringHighOcc ?? base.mitigation.meteringHighOcc, 0.4, 0.98, 0.8).toFixed(2));
  const lowOcc = Number(
    clamp(m.meteringLowOcc ?? base.mitigation.meteringLowOcc, 0.1, Math.max(0.15, highOcc - 0.05), 0.6).toFixed(2),
  );

  const closureStart = Math.round(
    clamp(cl.startSec ?? base.mitigation.closure.startSec, 0, durationSeconds - 10, 60),
  );
  const closureEnd = Math.round(
    clamp(cl.endSec ?? base.mitigation.closure.endSec, closureStart + 10, durationSeconds, Math.min(240, durationSeconds)),
  );
  const rawRoadId = cl.roadId !== undefined ? cl.roadId : base.mitigation.closure.roadId;
  const closureRoadId =
    rawRoadId === null || rawRoadId === ""
      ? null
      : Number.isInteger(Number(rawRoadId)) && Number(rawRoadId) >= 0
        ? Number(rawRoadId)
        : null;

  return {
    schemaVersion: 1,
    scope: { hops, durationSeconds, stepLength, seed },
    demand: {
      flowScale: Number(clamp(d.flowScale ?? base.demand.flowScale, 0.5, 2.0, 1.0).toFixed(2)),
      entryOverridesVph,
      vehicleMix: normalizeVehicleMix(mixInput),
    },
    driver: {
      carFollowModel,
      minGap: Number(clamp(dr.minGap ?? base.driver.minGap, 0.5, 6.0, 2.2).toFixed(2)),
      tau: Number(clamp(dr.tau ?? base.driver.tau, 0.5, 3.0, 1.0).toFixed(2)),
      accel: Number(clamp(dr.accel ?? base.driver.accel, 0.8, 5.0, 2.6).toFixed(2)),
      decel: Number(clamp(dr.decel ?? base.driver.decel, 1.5, 8.0, 4.5).toFixed(2)),
      sigma: Number(clamp(dr.sigma ?? base.driver.sigma, 0.0, 1.0, 0.35).toFixed(2)),
      lcStrategic: Number(clamp(dr.lcStrategic ?? base.driver.lcStrategic, 0.0, 5.0, 1.0).toFixed(2)),
      lcCooperative: Number(clamp(dr.lcCooperative ?? base.driver.lcCooperative, 0.0, 1.0, 1.0).toFixed(2)),
      lcSpeedGain: Number(clamp(dr.lcSpeedGain ?? base.driver.lcSpeedGain, 0.0, 5.0, 1.0).toFixed(2)),
    },
    mitigation: {
      strategy,
      signalGreenDeltaSec: Math.round(
        clamp(m.signalGreenDeltaSec ?? base.mitigation.signalGreenDeltaSec, 2, 30, 8),
      ),
      minGreenSec: Math.round(clamp(m.minGreenSec ?? base.mitigation.minGreenSec, 5, 30, 10)),
      lockCycle:
        typeof m.lockCycle === "boolean" ? m.lockCycle : base.mitigation.lockCycle,
      meteringIntervalSec: Number(
        clamp(m.meteringIntervalSec ?? base.mitigation.meteringIntervalSec, 1.0, 10.0, 2.8).toFixed(1),
      ),
      meteringHighOcc: highOcc,
      meteringLowOcc: lowOcc,
      rerouteRatio: Number(clamp(m.rerouteRatio ?? base.mitigation.rerouteRatio, 0.0, 1.0, 0.4).toFixed(2)),
      closure: {
        enabled:
          typeof cl.enabled === "boolean" ? cl.enabled : base.mitigation.closure.enabled,
        roadId: closureRoadId,
        laneIndex: Math.round(clamp(cl.laneIndex ?? base.mitigation.closure.laneIndex, 0, 5, 0)),
        startSec: closureStart,
        endSec: closureEnd,
      },
    },
  };
}

export function diffSumoParams(prev: SumoTuningParams, next: SumoTuningParams): string[] {
  const changes: string[] = [];
  if (prev.scope.hops !== next.scope.hops) changes.push(`跳数 ${prev.scope.hops} → ${next.scope.hops}`);
  if (prev.scope.durationSeconds !== next.scope.durationSeconds)
    changes.push(`时长 ${prev.scope.durationSeconds}s → ${next.scope.durationSeconds}s`);
  if (prev.scope.stepLength !== next.scope.stepLength)
    changes.push(`步长 ${prev.scope.stepLength}s → ${next.scope.stepLength}s`);
  if (prev.scope.seed !== next.scope.seed) changes.push(`种子 ${prev.scope.seed} → ${next.scope.seed}`);
  if (prev.demand.flowScale !== next.demand.flowScale)
    changes.push(`流量倍率 ${prev.demand.flowScale}× → ${next.demand.flowScale}×`);
  if (
    Math.abs(prev.demand.vehicleMix.car - next.demand.vehicleMix.car) > 0.01 ||
    Math.abs(prev.demand.vehicleMix.bus - next.demand.vehicleMix.bus) > 0.01
  ) {
    changes.push(
      `车型比 ${Math.round(prev.demand.vehicleMix.car * 100)}/${Math.round(prev.demand.vehicleMix.bus * 100)}/${Math.round(prev.demand.vehicleMix.truck * 100)}% → ${Math.round(next.demand.vehicleMix.car * 100)}/${Math.round(next.demand.vehicleMix.bus * 100)}/${Math.round(next.demand.vehicleMix.truck * 100)}%`,
    );
  }
  if (JSON.stringify(prev.demand.entryOverridesVph) !== JSON.stringify(next.demand.entryOverridesVph)) {
    changes.push("边界入口流量已微调");
  }
  if (prev.driver.carFollowModel !== next.driver.carFollowModel)
    changes.push(`跟驰模型 ${prev.driver.carFollowModel} → ${next.driver.carFollowModel}`);
  if (prev.driver.minGap !== next.driver.minGap)
    changes.push(`minGap ${prev.driver.minGap}m → ${next.driver.minGap}m`);
  if (prev.driver.tau !== next.driver.tau) changes.push(`tau ${prev.driver.tau}s → ${next.driver.tau}s`);
  if (prev.driver.accel !== next.driver.accel)
    changes.push(`accel ${prev.driver.accel} → ${next.driver.accel}`);
  if (prev.driver.decel !== next.driver.decel)
    changes.push(`decel ${prev.driver.decel} → ${next.driver.decel}`);
  if (prev.mitigation.strategy !== next.mitigation.strategy)
    changes.push(`策略 ${prev.mitigation.strategy} → ${next.mitigation.strategy}`);
  if (prev.mitigation.signalGreenDeltaSec !== next.mitigation.signalGreenDeltaSec)
    changes.push(`绿灯微调 ${prev.mitigation.signalGreenDeltaSec}s → ${next.mitigation.signalGreenDeltaSec}s`);
  if (prev.mitigation.lockCycle !== next.mitigation.lockCycle)
    changes.push(`周期锁定 ${prev.mitigation.lockCycle ? "开" : "关"} → ${next.mitigation.lockCycle ? "开" : "关"}`);
  if (prev.mitigation.meteringIntervalSec !== next.mitigation.meteringIntervalSec)
    changes.push(`控流间隔 ${prev.mitigation.meteringIntervalSec}s → ${next.mitigation.meteringIntervalSec}s`);
  if (prev.mitigation.rerouteRatio !== next.mitigation.rerouteRatio)
    changes.push(`路径诱导 ${Math.round(prev.mitigation.rerouteRatio * 100)}% → ${Math.round(next.mitigation.rerouteRatio * 100)}%`);
  if (
    prev.mitigation.closure.enabled !== next.mitigation.closure.enabled ||
    prev.mitigation.closure.startSec !== next.mitigation.closure.startSec ||
    prev.mitigation.closure.endSec !== next.mitigation.closure.endSec
  ) {
    changes.push(
      next.mitigation.closure.enabled
        ? `封道 ${next.mitigation.closure.startSec}–${next.mitigation.closure.endSec}s`
        : "封道已关闭",
    );
  }
  return changes;
}
