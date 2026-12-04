export type SumoSignalMode = "fixed" | "actuated";

export type SumoSignalSource = "osm" | "auto_guessed" | "user_override" | "none";

export type SumoSignalMovement = {
  key: string;
  fromRoadId: number;
  toRoadId: number;
  fromName?: string;
  toName?: string;
};

export type SumoEditablePhase = {
  id: string;
  name: string;
  greenSec: number;
  yellowSec: number;
  allRedSec: number;
  minDurSec: number;
  maxDurSec: number;
  allowedMovements: string[];
};

export type SumoJunctionSignalOverride = {
  intersectionId: number;
  enabled: boolean;
  mode: SumoSignalMode;
  offsetSec: number;
  phases: SumoEditablePhase[];
};

export type SumoSignalConfigItem = SumoJunctionSignalOverride & {
  tlsId?: string;
  source: SumoSignalSource;
  programId?: string;
  cycleSec: number;
  availableMovements: SumoSignalMovement[];
};

export type SumoSignalStoreFile = {
  schemaVersion: 1;
  scenarioId: string;
  updatedAt: string;
  autoGuessEnabled: boolean;
  junctions: Record<string, SumoJunctionSignalOverride>;
};

export function sanitizeSignalScenarioId(raw: string | null | undefined): string {
  const cleaned = String(raw || "abstreet-chongqing")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.slice(0, 64) || "abstreet-chongqing";
}

export function computeSignalCycleSeconds(phases: SumoEditablePhase[]): number {
  return phases.reduce(
    (sum, p) => sum + Math.max(0, p.greenSec) + Math.max(0, p.yellowSec) + Math.max(0, p.allRedSec),
    0,
  );
}

export function buildAvailableMovementsFromRoads(
  roads: { id: number; name?: string }[],
): SumoSignalMovement[] {
  const unique = new Map<number, string>();
  for (const r of roads) {
    if (Number.isInteger(r.id)) {
      unique.set(r.id, r.name && r.name !== "???" ? r.name : `道路 ${r.id}`);
    }
  }
  const ids = [...unique.keys()];
  const out: SumoSignalMovement[] = [];
  for (const fromRoadId of ids) {
    for (const toRoadId of ids) {
      if (fromRoadId === toRoadId) continue;
      out.push({
        key: `${fromRoadId}->${toRoadId}`,
        fromRoadId,
        toRoadId,
        fromName: unique.get(fromRoadId),
        toName: unique.get(toRoadId),
      });
    }
  }
  return out;
}

export function buildDefaultSignalOverride(
  intersectionId: number,
  roads: { id: number; name?: string }[],
  enabled = true,
): SumoJunctionSignalOverride {
  const uniqueIds = [...new Set(roads.map((r) => r.id).filter(Number.isInteger))];
  const movements = buildAvailableMovementsFromRoads(roads);

  if (uniqueIds.length <= 2) {
    return {
      intersectionId,
      enabled,
      mode: "fixed",
      offsetSec: 0,
      phases: [
        {
          id: "p0",
          name: "主方向放行",
          greenSec: 32,
          yellowSec: 3,
          allRedSec: 0,
          minDurSec: 10,
          maxDurSec: 55,
          allowedMovements: movements.map((m) => m.key),
        },
      ],
    };
  }

  // Split connected roads into two alternating groups (even vs odd arms)
  const groupA = new Set(uniqueIds.filter((_, idx) => idx % 2 === 0));
  const groupB = new Set(uniqueIds.filter((_, idx) => idx % 2 === 1));

  const phaseAMovements = movements
    .filter((m) => groupA.has(m.fromRoadId))
    .map((m) => m.key);
  const phaseBMovements = movements
    .filter((m) => groupB.has(m.fromRoadId))
    .map((m) => m.key);

  return {
    intersectionId,
    enabled,
    mode: "fixed",
    offsetSec: 0,
    phases: [
      {
        id: "p0",
        name: "相位 1 · 主干道放行",
        greenSec: 34,
        yellowSec: 3,
        allRedSec: 1,
        minDurSec: 10,
        maxDurSec: 60,
        allowedMovements: phaseAMovements,
      },
      {
        id: "p1",
        name: "相位 2 · 交叉道放行",
        greenSec: 28,
        yellowSec: 3,
        allRedSec: 1,
        minDurSec: 10,
        maxDurSec: 55,
        allowedMovements: phaseBMovements,
      },
    ],
  };
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function validateJunctionSignalOverride(
  input: unknown,
): { ok: true; value: SumoJunctionSignalOverride } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "信号灯配置必须是对象。" };
  }
  const raw = input as Record<string, unknown>;
  const intersectionId = Number(raw.intersectionId);
  if (!Number.isInteger(intersectionId) || intersectionId < 0) {
    return { ok: false, error: "intersectionId 必须是非负整数。" };
  }
  const enabled = Boolean(raw.enabled);
  const mode: SumoSignalMode = raw.mode === "actuated" ? "actuated" : "fixed";
  const offsetSec = clampInt(raw.offsetSec, 0, 300, 0);

  const rawPhases = Array.isArray(raw.phases) ? raw.phases : [];
  if (enabled && rawPhases.length === 0) {
    return { ok: false, error: "启用信号灯时至少需要 1 个放行相位。" };
  }
  if (rawPhases.length > 8) {
    return { ok: false, error: "单个路口最多支持 8 个相位。" };
  }

  const phases: SumoEditablePhase[] = rawPhases.map((item, idx) => {
    const p = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const greenSec = clampInt(p.greenSec, 5, 180, 30);
    const yellowSec = clampInt(p.yellowSec, 2, 6, 3);
    const allRedSec = clampInt(p.allRedSec, 0, 5, 0);
    const minDurSec = Math.min(greenSec, clampInt(p.minDurSec, 5, 120, Math.min(10, greenSec)));
    const maxDurSec = Math.max(greenSec, clampInt(p.maxDurSec, greenSec, 180, Math.max(greenSec + 20, 55)));
    const allowedMovements = Array.isArray(p.allowedMovements)
      ? [
          ...new Set(
            p.allowedMovements
              .filter((m): m is string => typeof m === "string" && /^\d+->\d+$/.test(m.trim()))
              .map((m) => m.trim()),
          ),
        ]
      : [];
    return {
      id: typeof p.id === "string" && p.id.trim() ? p.id.trim().slice(0, 24) : `p${idx}`,
      name:
        typeof p.name === "string" && p.name.trim()
          ? p.name.trim().slice(0, 40)
          : `相位 ${idx + 1}`,
      greenSec,
      yellowSec,
      allRedSec,
      minDurSec,
      maxDurSec,
      allowedMovements,
    };
  });

  return {
    ok: true,
    value: {
      intersectionId,
      enabled,
      mode,
      offsetSec,
      phases,
    },
  };
}
