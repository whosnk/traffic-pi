import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQueueDiffSeries,
  extractReportVisualSummary,
  formatMetricDelta,
  summarizeComparisonKpis,
} from "./traffic-visuals.ts";

test("formatMetricDelta classifies improvement and worsening accurately", () => {
  const queueImproved = formatMetricDelta(20, 15, { lowerIsBetter: true, unit: " 辆" });
  assert.equal(queueImproved?.tone, "improved");
  assert.equal(queueImproved?.label, "▼ -25.0%");

  const queueWorsened = formatMetricDelta(10, 14, { lowerIsBetter: true });
  assert.equal(queueWorsened?.tone, "worsened");
  assert.equal(queueWorsened?.label, "▲ +40.0%");

  const passedImproved = formatMetricDelta(40, 50, { lowerIsBetter: false });
  assert.equal(passedImproved?.tone, "improved");
  assert.equal(passedImproved?.label, "▲ +25.0%");

  const neutral = formatMetricDelta(12, 12.01, { lowerIsBetter: true });
  assert.equal(neutral?.tone, "neutral");
  assert.equal(neutral?.label, "持平");
});

test("buildQueueDiffSeries splits improved and worsened polygons across crossings", () => {
  const mk = (t, q) => ({
    simulationTime: t,
    currentStage: null,
    approaches: [{ roadId: 37, name: "道路37", toIntersectionId: 1, queueVehicles: q, currentWaitingSeconds: 0, waitingAtIntersection: 0, occupancy: 0, downstreamOccupancy: 0, passedVehicles: 0 }],
  });
  const baseline = [mk(100, 10), mk(250, 10), mk(400, 20)];
  const candidate = [mk(100, 16), mk(250, 6), mk(400, 12)];
  const series = buildQueueDiffSeries(baseline, candidate, 37, 20, 300);

  assert.equal(series.points.length, 3);
  // First segment crosses from candidate > baseline (worsened) to candidate < baseline (improved)
  assert.equal(series.worsenedPolygons.length, 1);
  // Crossing triangle + second full improved segment
  assert.equal(series.improvedPolygons.length, 2);
});

test("summarizeComparisonKpis computes target deltas and worst cross-street tradeoff", () => {
  const summary = summarizeComparisonKpis(
    [
      { roadId: 37, name: "中山路", meanQueue: 20, maxQueue: 30, waitingVehicleSeconds: 6000, passedVehicles: 40, endQueue: 18 },
      { roadId: 50, name: "新华路", meanQueue: 5, maxQueue: 8, waitingVehicleSeconds: 1000, passedVehicles: 20, endQueue: 4 },
    ],
    [
      { roadId: 37, name: "中山路", meanQueue: 14, maxQueue: 22, waitingVehicleSeconds: 4200, passedVehicles: 52, endQueue: 10 },
      { roadId: 50, name: "新华路", meanQueue: 7, maxQueue: 11, waitingVehicleSeconds: 1450, passedVehicles: 19, endQueue: 6 },
    ],
    37,
  );
  assert.equal(summary.targetRoadLabel, "中山路（37）");
  assert.equal(summary.meanQueue?.delta?.tone, "improved");
  assert.equal(summary.waiting?.delta?.label, "▼ -30.0%");
  assert.equal(summary.passed?.delta?.tone, "improved");
  assert.equal(summary.otherMaxWaitingIncrease?.roadLabel, "新华路（50）");
  assert.equal(summary.otherMaxWaitingIncrease?.delta?.tone, "worsened");
});

test("extractReportVisualSummary parses persisted TrafficReport tables cleanly", () => {
  const report = {
    version: 1,
    taskId: "task-1",
    sessionId: "sess-1",
    decision: "keep",
    outcome: "validated",
    source: "detection",
    title: "重庆渝中半岛拥堵治理总报告",
    generatedAt: "2026-11-23T02:00:00.000Z",
    scenarioId: "abstreet:chongqing-yuzhong",
    runId: "run-12345678",
    detectionId: "det-1",
    sections: [
      { title: "结论概览", paragraphs: ["本报告固定记录治理任务 task-1。"] },
      {
        title: "拥堵现状",
        paragraphs: ["采集于测试"],
        tables: [{ headers: ["排名", "道路名称及 ID", "排队（辆）", "历史平均车速（km/h）", "平均累计延误（秒）"], rows: [["1", "中山路（37） · 轻度排队", "27", "39.9", "12.0"]] }],
      },
      { title: "可能原因与证据", paragraphs: ["治理目标：中山路（37）；关联路口：38。"] },
      { title: "治理方案", paragraphs: ["本轮措施：路径诱导。"] },
      {
        title: "验证效果与决策",
        paragraphs: ["最终选择：保留方案轮结束状态。"],
        tables: [
          {
            headers: ["道路及范围", "指标", "原状态", "治理方案"],
            rows: [
              ["中山路（37） · 进口方向", "平均排队（辆）", "25.0", "18.0"],
              ["中山路（37） · 进口方向", "等待（车辆秒）", "7500.0", "5400.0"],
              ["中山路（37） · 进口方向", "通过（辆次）", "50.0", "62.0"],
              ["新华路（50） · 双向", "等待（车辆秒）", "1000.0", "1200.0"],
            ],
          },
        ],
      },
    ],
  };

  const visual = extractReportVisualSummary(report);
  assert.equal(visual.measureLabel, "路径诱导");
  assert.equal(visual.outcomeLabel, "已保留方案");
  assert.equal(visual.outcomeTone, "improved");
  assert.equal(visual.detectedRoadCount, 1);
  assert.equal(visual.roads.length, 2);
  assert.equal(visual.targetQueueDelta?.tone, "improved");
  assert.equal(visual.targetWaitingDelta?.label, "▼ -28.0%");
  assert.equal(visual.targetPassedDelta?.tone, "improved");
});
