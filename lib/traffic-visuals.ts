import type { ApproachSummary, Observation } from "./mitigation";
import type { TrafficReport } from "./traffic-report";

export type DeltaTone = "improved" | "worsened" | "neutral";

export type MetricDelta = {
  diff: number;
  pct: number | null;
  tone: DeltaTone;
  label: string;
  compact: string;
};

export function formatMetricDelta(
  before: number | null | undefined,
  after: number | null | undefined,
  options: { lowerIsBetter?: boolean; digits?: number; unit?: string } = {},
): MetricDelta | null {
  if (
    typeof before !== "number" ||
    typeof after !== "number" ||
    !Number.isFinite(before) ||
    !Number.isFinite(after)
  ) {
    return null;
  }
  const { lowerIsBetter = true, digits = 1, unit = "" } = options;
  const diff = after - before;
  const absDiff = Math.abs(diff);
  const eps = 1e-6;
  const pct = Math.abs(before) > eps ? (diff / before) * 100 : null;
  let tone: DeltaTone = "neutral";
  if (absDiff > 0.05) {
    const isBetter = lowerIsBetter ? diff < 0 : diff > 0;
    tone = isBetter ? "improved" : "worsened";
  }
  const arrow = absDiff <= 0.05 ? "—" : diff < 0 ? "▼" : "▲";
  const sign = diff > 0 ? "+" : "";
  const pctText = pct !== null && Number.isFinite(pct) ? `${sign}${pct.toFixed(1)}%` : `${sign}${diff.toFixed(digits)}${unit}`;
  const diffText = `${sign}${diff.toFixed(digits)}${unit}`;
  return {
    diff,
    pct,
    tone,
    label: absDiff <= 0.05 ? "持平" : `${arrow} ${pctText}`,
    compact: absDiff <= 0.05 ? "0" : `${arrow} ${diffText}`,
  };
}

export type QueueDiffArea = {
  improvedPolygons: string[];
  worsenedPolygons: string[];
  points: {
    index: number;
    offsetSeconds: number;
    x: number;
    baselineQueue: number | null;
    candidateQueue: number | null;
    baselineY: number | null;
    candidateY: number | null;
  }[];
};

export function buildQueueDiffSeries(
  baseline: Observation[],
  candidate: Observation[],
  roadId: number,
  maxQueue: number,
  durationSeconds = 300,
  bounds = { left: 28, right: 296, top: 14, bottom: 92 },
): QueueDiffArea {
  const safeMax = Math.max(1, maxQueue);
  const safeDuration = Math.max(1, durationSeconds);
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const startBase = baseline[0]?.simulationTime ?? 0;
  const startCand = candidate[0]?.simulationTime ?? startBase;
  const count = Math.max(baseline.length, candidate.length);

  const toX = (offset: number) =>
    bounds.left + Math.max(0, Math.min(1, offset / safeDuration)) * width;
  const toY = (queue: number) =>
    bounds.bottom - Math.max(0, Math.min(1, queue / safeMax)) * height;

  const points: QueueDiffArea["points"] = [];
  for (let i = 0; i < count; i++) {
    const bSample = baseline[i];
    const cSample = candidate[i];
    const offsetSeconds = bSample
      ? bSample.simulationTime - startBase
      : cSample
        ? cSample.simulationTime - startCand
        : 0;
    const baselineQueue =
      bSample?.approaches.find((a) => a.roadId === roadId)?.queueVehicles ?? null;
    const candidateQueue =
      cSample?.approaches.find((a) => a.roadId === roadId)?.queueVehicles ?? null;
    points.push({
      index: i,
      offsetSeconds,
      x: toX(offsetSeconds),
      baselineQueue,
      candidateQueue,
      baselineY: baselineQueue !== null ? toY(baselineQueue) : null,
      candidateY: candidateQueue !== null ? toY(candidateQueue) : null,
    });
  }

  const improvedPolygons: string[] = [];
  const worsenedPolygons: string[] = [];

  const fmt = (n: number) => n.toFixed(1);
  const poly = (coords: [number, number][]) =>
    coords.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(" ");

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    if (
      p0.baselineQueue === null ||
      p0.candidateQueue === null ||
      p1.baselineQueue === null ||
      p1.candidateQueue === null ||
      p0.baselineY === null ||
      p0.candidateY === null ||
      p1.baselineY === null ||
      p1.candidateY === null
    ) {
      continue;
    }
    // d > 0 means baseline > candidate (improved: candidate has smaller queue)
    const d0 = p0.baselineQueue - p0.candidateQueue;
    const d1 = p1.baselineQueue - p1.candidateQueue;
    if (Math.abs(d0) < 1e-6 && Math.abs(d1) < 1e-6) continue;

    if (d0 >= 0 && d1 >= 0) {
      improvedPolygons.push(
        poly([
          [p0.x, p0.baselineY],
          [p1.x, p1.baselineY],
          [p1.x, p1.candidateY],
          [p0.x, p0.candidateY],
        ]),
      );
    } else if (d0 <= 0 && d1 <= 0) {
      worsenedPolygons.push(
        poly([
          [p0.x, p0.baselineY],
          [p1.x, p1.baselineY],
          [p1.x, p1.candidateY],
          [p0.x, p0.candidateY],
        ]),
      );
    } else {
      // Lines cross between p0 and p1
      const t = d0 / (d0 - d1);
      const cx = p0.x + t * (p1.x - p0.x);
      const cy = p0.baselineY + t * (p1.baselineY - p0.baselineY);
      const tri0 = poly([
        [p0.x, p0.baselineY],
        [cx, cy],
        [p0.x, p0.candidateY],
      ]);
      const tri1 = poly([
        [cx, cy],
        [p1.x, p1.baselineY],
        [p1.x, p1.candidateY],
      ]);
      if (d0 > 0) {
        improvedPolygons.push(tri0);
        worsenedPolygons.push(tri1);
      } else {
        worsenedPolygons.push(tri0);
        improvedPolygons.push(tri1);
      }
    }
  }

  return { improvedPolygons, worsenedPolygons, points };
}

export type ComparisonKpiSummary = {
  targetRoadLabel: string;
  meanQueue: { before: number; after: number; delta: MetricDelta | null } | null;
  waiting: { before: number; after: number; delta: MetricDelta | null } | null;
  passed: { before: number; after: number; delta: MetricDelta | null } | null;
  otherMaxWaitingIncrease: { roadLabel: string; diff: number; delta: MetricDelta | null } | null;
};

export function summarizeComparisonKpis(
  baseline: ApproachSummary[],
  candidate: ApproachSummary[],
  targetRoadId?: number,
): ComparisonKpiSummary {
  const targetBefore =
    baseline.find((r) => r.roadId === targetRoadId) ?? baseline[0];
  const targetAfter = targetBefore
    ? candidate.find((r) => r.roadId === targetBefore.roadId)
    : undefined;
  const targetRoadLabel = targetBefore
    ? targetBefore.name && targetBefore.name !== "???"
      ? `${targetBefore.name}（${targetBefore.roadId}）`
      : `道路 ${targetBefore.roadId}`
    : "目标道路";

  let otherMax: ComparisonKpiSummary["otherMaxWaitingIncrease"] = null;
  for (const after of candidate) {
    if (targetBefore && after.roadId === targetBefore.roadId) continue;
    const before = baseline.find((r) => r.roadId === after.roadId);
    if (!before) continue;
    const diff = after.waitingVehicleSeconds - before.waitingVehicleSeconds;
    if (!otherMax || diff > otherMax.diff) {
      otherMax = {
        roadLabel:
          after.name && after.name !== "???"
            ? `${after.name}（${after.roadId}）`
            : `道路 ${after.roadId}`,
        diff,
        delta: formatMetricDelta(
          before.waitingVehicleSeconds,
          after.waitingVehicleSeconds,
          { lowerIsBetter: true, digits: 0, unit: " 车·秒" },
        ),
      };
    }
  }

  return {
    targetRoadLabel,
    meanQueue:
      targetBefore && targetAfter
        ? {
            before: targetBefore.meanQueue,
            after: targetAfter.meanQueue,
            delta: formatMetricDelta(targetBefore.meanQueue, targetAfter.meanQueue, {
              lowerIsBetter: true,
              digits: 1,
              unit: " 辆",
            }),
          }
        : null,
    waiting:
      targetBefore && targetAfter
        ? {
            before: targetBefore.waitingVehicleSeconds,
            after: targetAfter.waitingVehicleSeconds,
            delta: formatMetricDelta(
              targetBefore.waitingVehicleSeconds,
              targetAfter.waitingVehicleSeconds,
              { lowerIsBetter: true, digits: 0, unit: " 车·秒" },
            ),
          }
        : null,
    passed:
      targetBefore && targetAfter
        ? {
            before: targetBefore.passedVehicles,
            after: targetAfter.passedVehicles,
            delta: formatMetricDelta(
              targetBefore.passedVehicles,
              targetAfter.passedVehicles,
              { lowerIsBetter: false, digits: 0, unit: " 辆" },
            ),
          }
        : null,
    otherMaxWaitingIncrease: otherMax,
  };
}

export type ReportRoadVisual = {
  roadLabel: string;
  isTarget: boolean;
  meanQueueBefore: number | null;
  meanQueueAfter: number | null;
  waitingBefore: number | null;
  waitingAfter: number | null;
  passedBefore: number | null;
  passedAfter: number | null;
  endQueueBefore: number | null;
  endQueueAfter: number | null;
};

export type ReportVisualSummary = {
  measureLabel: string;
  outcomeLabel: string;
  outcomeTone: "improved" | "neutral" | "worsened";
  detectedRoadCount: number;
  topCongestedRoad: { label: string; queue: number; speed: number | null } | null;
  targetRoadLabel: string | null;
  roads: ReportRoadVisual[];
  targetWaitingDelta: MetricDelta | null;
  targetQueueDelta: MetricDelta | null;
  targetPassedDelta: MetricDelta | null;
};

function parseNum(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractReportVisualSummary(report: TrafficReport): ReportVisualSummary {
  const allParagraphs = report.sections.flatMap((s) => s.paragraphs);

  let measureLabel = "拥堵检测";
  for (const text of allParagraphs) {
    const match = text.match(/本轮措施：(信号配时|路径诱导|入口控流|需求延后)/);
    if (match) {
      measureLabel = match[1];
      break;
    }
  }

  let outcomeLabel = "分析快照";
  let outcomeTone: ReportVisualSummary["outcomeTone"] = "neutral";
  if (report.outcome === "advice_only") {
    outcomeLabel = "仅形成建议";
  } else if (report.decision === "keep") {
    outcomeLabel = "已保留方案";
    outcomeTone = "improved";
  } else if (report.decision === "restore") {
    outcomeLabel = "已恢复原状态";
  } else {
    for (const text of allParagraphs) {
      if (text.includes("保留方案轮结束状态")) {
        outcomeLabel = "已保留方案";
        outcomeTone = "improved";
        break;
      }
      if (text.includes("恢复原状态轮结束状态")) {
        outcomeLabel = "已恢复原状态";
        break;
      }
      if (text.includes("建议已形成，未执行验证")) {
        outcomeLabel = "仅形成建议";
        break;
      }
      if (text.includes("等待保留或恢复决策")) {
        outcomeLabel = "待决策";
        break;
      }
    }
  }

  let targetRoadIdText: string | null = null;
  for (const text of allParagraphs) {
    const match = text.match(/治理目标：([^；\n]+)/);
    if (match && match[1] !== "未提供") {
      targetRoadIdText = match[1].trim();
      break;
    }
  }

  // Extract detection table
  const congestionSection = report.sections.find((s) => s.title.includes("拥堵现状"));
  const detectionTable = congestionSection?.tables?.[0];
  const detectedRoadCount = detectionTable?.rows.length ?? 0;
  let topCongestedRoad: ReportVisualSummary["topCongestedRoad"] = null;
  if (detectionTable?.rows[0]) {
    const first = detectionTable.rows[0];
    const queue = parseNum(first[2]);
    if (queue !== null) {
      topCongestedRoad = {
        label: first[1] ?? "道路",
        queue,
        speed: parseNum(first[3]),
      };
    }
  }

  // Extract comparison road table from 验证效果与决策
  const effectSection = report.sections.find((s) => s.title.includes("验证效果"));
  const roadTable = effectSection?.tables?.find((t) =>
    t.headers.some((h) => h.includes("道路及范围")),
  );
  const roadMap = new Map<string, ReportRoadVisual>();
  if (roadTable) {
    for (const row of roadTable.rows) {
      const [roadLabel, metric, beforeStr, afterStr] = row;
      if (!roadLabel || !metric) continue;
      let entry = roadMap.get(roadLabel);
      if (!entry) {
        const isTarget = targetRoadIdText
          ? roadLabel.startsWith(targetRoadIdText)
          : roadMap.size === 0;
        entry = {
          roadLabel,
          isTarget,
          meanQueueBefore: null,
          meanQueueAfter: null,
          waitingBefore: null,
          waitingAfter: null,
          passedBefore: null,
          passedAfter: null,
          endQueueBefore: null,
          endQueueAfter: null,
        };
        roadMap.set(roadLabel, entry);
      }
      const before = parseNum(beforeStr);
      const after = parseNum(afterStr);
      if (metric.includes("平均排队")) {
        entry.meanQueueBefore = before;
        entry.meanQueueAfter = after;
      } else if (metric.includes("等待")) {
        entry.waitingBefore = before;
        entry.waitingAfter = after;
      } else if (metric.includes("通过")) {
        entry.passedBefore = before;
        entry.passedAfter = after;
      } else if (metric.includes("结束排队")) {
        entry.endQueueBefore = before;
        entry.endQueueAfter = after;
      }
    }
  }

  const roads = [...roadMap.values()];
  const target = roads.find((r) => r.isTarget) ?? roads[0] ?? null;

  return {
    measureLabel,
    outcomeLabel,
    outcomeTone,
    detectedRoadCount,
    topCongestedRoad,
    targetRoadLabel: target?.roadLabel ?? targetRoadIdText,
    roads,
    targetQueueDelta: target
      ? formatMetricDelta(target.meanQueueBefore, target.meanQueueAfter, {
          lowerIsBetter: true,
          digits: 1,
          unit: " 辆",
        })
      : null,
    targetWaitingDelta: target
      ? formatMetricDelta(target.waitingBefore, target.waitingAfter, {
          lowerIsBetter: true,
          digits: 0,
          unit: " 车·秒",
        })
      : null,
    targetPassedDelta: target
      ? formatMetricDelta(target.passedBefore, target.passedAfter, {
          lowerIsBetter: false,
          digits: 0,
          unit: " 辆",
        })
      : null,
  };
}
