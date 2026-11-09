import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import mammoth from "mammoth";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { createTrafficReport, trafficReportText } = await jiti.import("./traffic-report.ts");
const { trafficReportDocx } = await jiti.import("./traffic-report-docx.ts");

function fixture() {
  const data = { detectionId: "d1", scenarioId: "city", runId: "r1", type: "traffic-pi-congestion", metricsCollectedAt: "2026-11-03T01:00:00Z", simulationTime: 28800, roads: [{ roadId: 37, name: "长江大桥", queueVehicles: 30, meanVehicleSpeedKph: 2 }], sampledRoadCount: 20, rule: "排队≥5且车速≤10", samplingNote: "仅覆盖样本道路" };
  const result = { id: "d1", type: "detect_congestion", scenarioId: "city", runId: "r1", receivedAt: 10, data };
  const mitigation = { sessionId: "s1", id: "m1", scenarioId: "city", runId: "r1", sourceDetection: data, status: "awaiting_selection", candidates: [], evidence: "目标路口无信号，需检查其他措施", message: "等待用户选择", targetRoadId: 37 };
  return { sessionId: "s1", scenarioId: "city", scenarioName: "重庆", runId: "r1", results: [result], detection: null, mitigation, now: "2026-11-03T02:00:00Z" };
}

test("report requires current scoped success and never mixes scenes, batches or sessions", () => {
  const f = fixture();
  for (const change of [{ runId: "r2" }, { scenarioId: "highway" }, { sessionId: null }, { results: [] }]) assert.equal(createTrafficReport({ ...f, ...change }), null);
  const text = trafficReportText(createTrafficReport({ ...f, mitigation: { ...f.mitigation, sessionId: "other", evidence: "串会话" } }));
  assert.ok(!text.includes("串会话"));
  const r = structuredClone(f.results[0]); r.runId = "r0"; r.receivedAt = 99; r.data.roads[0].name = "旧批次";
  assert.ok(!trafficReportText(createTrafficReport({ ...f, results: [r, ...f.results] })).includes("旧批次"));
});

test("latest detection wins and identical metrics never attach an old governance", () => {
  const f = fixture(); const newer = structuredClone(f.results[0]); newer.id = "d2"; newer.receivedAt = 11;
  const report = createTrafficReport({ ...f, results: [newer, ...f.results] });
  assert.equal(report.detectionId, "d2"); assert.ok(!trafficReportText(report).includes("目标路口无信号"));
});

test("local completed detection works before SSE history; incomplete and failed tasks do not", () => {
  const f = fixture(); const detection = { ...f.results[0], id: "d1", sessionId: "s1", status: "completed", result: f.results[0].data, startedAt: 1, endedAt: 2 };
  assert.ok(createTrafficReport({ ...f, results: [], detection }));
  for (const status of ["running", "failed", "cancelled"]) assert.equal(createTrafficReport({ ...f, results: [], detection: { ...detection, status } }), null);
});

test("missing values and zero congestion remain distinct; report is a stable snapshot", () => {
  const f = fixture(); const report = createTrafficReport(f); const text = trafficReportText(report);
  assert.match(text, /未提供/); assert.match(text, /尚未选择/); assert.match(text, /暂不能|其他因素/);
  f.results[0].data.roads[0].queueVehicles = 999;
  assert.equal(trafficReportText(report), text);
  f.results[0].data.roads = [];
  assert.match(trafficReportText(createTrafficReport(f)), /未发现符合筛选条件/);
});

function withComparison() {
  const f = fixture();
  const before = { roadId: 37, name: "长江大桥", meanQueue: 30, maxQueue: 40, waitingVehicleSeconds: 300, passedVehicles: 20, endQueue: 30 };
  const other = { ...before, roadId: 50, name: "上游", waitingVehicleSeconds: 50 };
  const samples = [28800, 28950, 29100].map(simulationTime => ({ simulationTime, approaches: [] }));
  f.mitigation = { ...f.mitigation, status: "awaiting_decision", kind: "entrance_metering", comparison: { startTime: 28800, duration: 300, baseline: [before, other], candidate: [{ ...before, waitingVehicleSeconds: 250 }, { ...other, waitingVehicleSeconds: 100 }], baselineSamples: samples, candidateSamples: structuredClone(samples), selected: { id: "c1", kind: "entrance_metering", title: "3秒间隔", reason: "按观测流量设计", impact: "上游等待可能增加", durations: [] } } };
  return f;
}

test("comparison retains collateral worsening, unavailable costs and unconfirmed decisions", () => {
  const text = trafficReportText(createTrafficReport(withComparison()));
  assert.match(text, /目标方向等待减少/); assert.match(text, /其他受影响道路存在等待增加/); assert.match(text, /最终决策尚未确认/); assert.match(text, /保护时长/); assert.match(text, /未提供/);
});

test("worsening, no change, incomplete comparison, cancellation and recovery failure stay explicit", () => {
  for (const amount of [300, 400]) {
    const f = withComparison(); f.mitigation.comparison.candidate[0].waitingVehicleSeconds = amount;
    assert.match(trafficReportText(createTrafficReport(f)), amount === 300 ? /未观察到该指标改善/ : /目标方向等待增加/);
  }
  const f = withComparison(); f.mitigation.comparison.candidateSamples.pop();
  assert.match(trafficReportText(createTrafficReport(f)), /样本不完整或时刻不一致/);
  for (const [status, message] of [["cancelled", "已取消并恢复"], ["failed", "恢复失败，请核查"]]) {
    f.mitigation.status = status; f.mitigation.message = message;
    assert.ok(trafficReportText(createTrafficReport(f)).includes(message));
  }
});

test("saved linked governance survives replacement; preset output never claims real application", () => {
  const f = withComparison(); f.results.unshift({ id: "m-final", type: "finalize_mitigation_trial", scenarioId: "city", runId: "r1", receivedAt: 25, data: { ...f.mitigation, taskId: "m1", sourceDetectionId: "d1", status: "completed", decision: "restore", preset: true } }); f.mitigation = null;
  const text = trafficReportText(createTrafficReport(f));
  assert.match(text, /预设参数推演/); assert.match(text, /预设推演/); assert.match(text, /最终选择：恢复/);
});

test("DOCX is a readable OOXML archive, XML-escapes evidence, matches preview and uses real tables", async () => {
  const f = withComparison(); f.mitigation.evidence = "<证据>&道路\n第二行\u0001";
  const report = createTrafficReport(f); const bytes = await trafficReportDocx(report);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const xml = await zip.file("word/document.xml").async("string");
  assert.ok(xml.includes("&lt;证据&gt;&amp;道路")); assert.ok(!xml.includes("\u0001")); assert.match(xml, /<w:tbl>/); assert.match(xml, /<w:tblHeader\/>/);
  const extracted = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  for (const section of report.sections) assert.ok(extracted.value.includes(section.title));
  assert.ok(extracted.value.includes("目标方向等待减少")); assert.ok(extracted.value.includes("其他受影响道路存在等待增加"));
});
