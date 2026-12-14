import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { SumoMitigationExecutor } = await jiti.import("./sumo-mitigation-executor.ts");
const { mitigationStore } = await jiti.import("./mitigation-store.ts");
const { abstreetRuntime } = await jiti.import("./abstreet-runtime.ts");
const { DEFAULT_SUMO_PARAMS } = await jiti.import("./sumo-params.ts");
const { candidateSignalOverride, computeCriticalMoment, runLocalSumoSolve } = await jiti.import("./local-sumo.ts");
const { createGovernanceReport, trafficReportText } = await jiti.import("./traffic-report.ts");

const start = 28800, roadId = 17, intersectionId = 9;
const plan = { intersectionId, offsetSeconds: 0, currentStage: 0, stages: [] };
const context = { roadId, roadName: "渝中目标道路", intersectionId, signal: plan, simulationTime: start, randomSeed: 42, approaches: [] };
const subnetworkStats = { nodeCount: 8, roadCount: 11, compiledEdgeCount: 16, signalizedJunctions: 3, plannedTrips: 240 };
const attribution = {
  downstreamSpillbackPct: 61.2, signalBottleneckPct: 30.2, weavingDemandPct: 8.6,
  primaryFactor: "downstream_spillback", baselineTargetWaiting: 780, baselineExitHeld: 230,
  summary: "下游出口回溢是仿真主因。", probes: [],
};
const candidate = {
  id: "green-5", title: "绿灯方案", intersectionId, durations: [30, 3, 20], kind: "signal_timing", reason: "缩短目标等待", impact: "检查下游回溢",
  verdict: "recommended", verdictLabel: "★ 首推鲁棒方案", verdictReason: "两模型均通过",
  evaluations: { Krauss: { waitingDeltaPct: -26.4, spillbackTriggered: false }, IDM: { waitingDeltaPct: -12, spillbackTriggered: false } },
  solvePatch: { strategy: "signal_timing", params: { mitigation: { signalGreenDeltaSec: 5 } }, candidateSignalDurations: [30, 3, 20] },
};
const fragile = { ...candidate, id: "fragile", title: "脆弱方案", verdict: "fragile_intercepted", verdictLabel: "已拦截", verdictReason: "IDM 触发回溢", evaluations: { ...candidate.evaluations, IDM: { waitingDeltaPct: 8.2, spillbackTriggered: true } } };
function observation(dt, queueVehicles) {
  return { simulationTime: start + dt, currentStage: 0, approaches: [{ roadId, name: "渝中目标道路", queueVehicles }] };
}
const baselineSamples = Array.from({ length: 61 }, (_, i) => observation(i * 5, i === 27 ? 18 : 10));
const candidateSamples = Array.from({ length: 61 }, (_, i) => observation(i * 5, i === 27 ? 3 : 8));
const solved = {
  ok: true, elapsedMs: 650, targetRoadId: roadId, candidateSignalPlan: plan,
  comparison: { startTime: start, duration: 300, selected: candidate, baseline: [], candidate: [], baselineSamples, candidateSamples, message: "同起点双轮验证完成。" },
};

test("local signal adoption updates green durations without overwriting a mixed yellow transition", () => {
  const movement = (fromRoadId, toRoadId) => ({ fromRoadId, toRoadId, crosswalk: false });
  const stages = [
    { durationSeconds: 25, movements: [movement(17, 18)] },
    { durationSeconds: 3, movements: [movement(17, 18)] },
    { durationSeconds: 25, movements: [movement(21, 19)] },
  ];
  const result = {
    signalPlan: { ...plan, stages },
    candidateSignalPlan: { ...plan, stages: stages.map((stage, i) => ({ ...stage, durationSeconds: [30, 3, 20][i] })) },
    signalConfigs: [{ intersectionId, enabled: true, mode: "fixed", phases: [{ greenSec: 25, yellowSec: 3, allowedMovements: ["17->18"] }, { greenSec: 25, yellowSec: 3, allowedMovements: ["21->19"] }] }],
  };
  assert.deepEqual(candidateSignalOverride(result)?.phases.map(p => [p.greenSec, p.yellowSec]), [[30, 3], [20, 3]]);
  result.candidateSignalPlan.stages[1].durationSeconds = 5;
  assert.equal(candidateSignalOverride(result), null);
});

function fixture(options = {}) {
  const calls = [], screens = [], solves = [], spotlights = [], intersections = [], playbacks = [], decisions = [];
  const snapshot = { schemaVersion: 1 };
  let paused = options.paused ?? false;
  const executor = new SumoMitigationExecutor({
    raw: async (action, params) => {
      calls.push([action, params]);
      if (action === "pause") paused = true;
      else if (action === "get_simulation_state") return { paused, simulationTime: start };
      else if (action === "highlight_roads") assert.deepEqual(params, { roads: [{ roadId, level: "critical" }] });
      else if (action === "get_road_metrics") return { roads: [{ roadId, queueVehicles: 10, meanVehicleSpeedKph: 4 }] };
      else assert.fail(`Unexpected city mutation: ${action}`);
    },
    exportSubnetwork: async ({ roadId: target, hops }) => {
      assert.equal(paused, true, "freeze the city before exporting");
      assert.equal(target, roadId);
      return { subnetwork: { hops, simulationTime: start, subnetworkRoadIds: [roadId, 18] }, trace: snapshot };
    },
    settings: () => ({ params: DEFAULT_SUMO_PARAMS, autoGuessSignals: false }),
    screenSubnetwork: async input => {
      screens.push(input);
      if (options.screen) return options.screen(input);
      const { subnetwork: { hops } } = input;
      return { elapsedMs: 480, runCount: 8, equivalentSimSeconds: 2400, hops, subnetworkStats, attribution,
        subnetworkIntersections: [{ id: hops, center: [10, 10], polygon: [[9, 9], [11, 9], [10, 11]], turningArcs: [], control: "priority", isCenter: true }],
        baselineContext: context, baselineSamples, models: ["Krauss", "IDM"],
        coupling: { traceMode: "trace", constrainedExitEdges: ["r_18_f"], fidelity: { status: options.widen && hops === 2 ? "widen_recommended" : "aligned", recommendedHops: 3 } },
        matrix: [candidate, fragile].map(c => ({ ...c, candidateId: c.id })),
        candidates: options.candidates ?? [options.candidate ?? candidate, fragile],
      };
    },
    solveSubnetwork: async input => { solves.push(input); return options.solve ? options.solve(input) : solved; },
    onSpotlightSubnetwork: subnetwork => { spotlights.push(subnetwork?.hops ?? null); },
    onScreenedIntersections: overlay => { intersections.push(overlay); },
    onPlaybackReady: (result, subnetwork, moment) => { playbacks.push({ result, subnetwork, moment }); },
    onFinalize: async (decision, data) => { decisions.push({ decision, ...data }); if (options.finalize) await options.finalize(); },
  });
  const runtime = abstreetRuntime.load("abstreet-chongqing");
  abstreetRuntime.update(runtime.runId, "ready");
  const sid = crypto.randomUUID(), taskId = "test-sumo-diagnosis";
  const signal = new AbortController().signal;
  return { executor, calls, screens, solves, spotlights, intersections, playbacks, decisions, snapshot, sid, taskId,
    task: () => mitigationStore.get(sid),
    analyze: (params = {}) => executor.execute("analyze_congestion_cause", params, sid, taskId, signal),
    approve: choice => executor.approve(sid, choice),
    execute: (action, grant) => executor.execute(action, grant, sid, action, signal),
  };
}

for (const decision of ["keep", "restore"]) test(`${decision}: frozen city, gated approvals, same-second replay and report provenance`, async () => {
  const f = fixture({ widen: true });
  const diagnosis = await f.analyze();
  assert.equal(diagnosis.engine, "sumo-libsumo");
  assert.equal(diagnosis.frozenCitySimulationTime, start);
  assert.equal(diagnosis.autoWidenedFromHops, 2);
  assert.equal(diagnosis.hops, 3);
  assert.equal(diagnosis.runCount, 16);
  assert.equal(diagnosis.equivalentSimSeconds, 4800);
  assert.deepEqual(f.screens.map(input => input.params.scope.hops), [2, 3]);
  assert.deepEqual(f.spotlights, [2, 3]);
  assert.deepEqual(f.intersections.map(overlay => overlay[0].id), [2, 3]);
  assert.equal(f.task().stage, 2);
  assert.equal(f.executor.isActiveFor(f.sid, f.taskId), true);
  assert.equal(f.executor.isActiveFor(f.sid, "unrelated"), false);
  assert.throws(() => f.approve("fragile"), /不接受/);
  const evaluate = grant => f.execute("evaluate_mitigation_plan", grant);
  await assert.rejects(evaluate({ taskId: f.taskId }), /授权/);
  const stale = f.approve(candidate.id);
  const selected = f.approve(candidate.id);
  await assert.rejects(evaluate(stale), /授权/);
  await assert.rejects(evaluate({ ...selected, approvalToken: crypto.randomUUID() }), /授权/);
  await assert.rejects(evaluate({ ...selected, version: selected.version + 1 }), /授权/);
  const verification = await evaluate(selected);
  await assert.rejects(evaluate(selected), /授权/);
  assert.equal(f.solves.length, 1);
  assert.equal(f.solves[0].durationSeconds, 300);
  assert.equal(f.solves[0].params.scope.hops, 3);
  assert.equal(f.solves[0].params.mitigation.signalGreenDeltaSec, 5);
  assert.deepEqual(f.solves[0].candidateSignalDurations, candidate.durations);
  assert.equal(f.solves[0].trace, f.snapshot);
  assert.deepEqual([verification.candidateReplayLink, verification.baselineReplayLink], ["#sumo-replay:t=135&round=candidate", "#sumo-replay:t=135&round=baseline"]);
  assert.equal(f.playbacks[0].moment.tSec, 135);
  assert.equal(f.task().comparison.baselineSamples.length, 61);
  assert.equal(f.task().status, "awaiting_decision");
  const finalize = grant => f.execute("finalize_mitigation_trial", grant);
  await assert.rejects(finalize(selected), /授权/);
  const approved = f.approve(decision);
  await assert.rejects(finalize({ ...approved, taskId: "unrelated" }), /授权/);
  await assert.rejects(finalize({ ...approved, approvalToken: crypto.randomUUID() }), /授权/);
  await assert.rejects(finalize({ ...approved, version: approved.version - 1 }), /授权/);
  const finalized = await finalize(approved);
  assert.match(finalized.message, decision === "keep" ? /已采纳.*仅保存到本地 SUMO 配置/ : /已放弃.*未保存到本地 SUMO 配置/);
  assert.match(finalized.message, /未修改 A\/B Street 全城仿真/);
  assert.equal(f.task().message, finalized.message);
  await assert.rejects(finalize(approved), /授权/);
  assert.equal(f.decisions.length, 1);
  assert.equal(f.decisions[0].decision, decision);
  assert.equal(f.task().planApplied, decision === "keep");
  assert.equal(f.task().status, "completed");
  assert.equal(f.executor.isActiveFor(f.sid), false);
  assert.equal(f.calls.filter(([action]) => action === "pause").length, 1);
  assert.ok(!f.calls.some(([action]) => action === "run_for" || action.startsWith("mitigation_")));
  const report = createGovernanceReport(f.task(), "重庆渝中");
  assert.equal(report.decision, decision);
  assert.match(trafficReportText(report), /Eclipse SUMO \(libsumo\).*Krauss × IDM.*300 秒.*回溢门控/);
  assert.match(trafficReportText(report), /回溢阻滞 61\.2%/);
  assert.deepEqual(report.sections.find(section => section.title === "治理方案").tables[0].rows[1], ["脆弱方案", "-26.4%", "+8.2%", "触发回溢", "已拦截", "IDM 触发回溢"]);
});

test("cancel aborts a pending screen and removes the spotlight without a recovery lock", async () => {
  let entered, finishScreen, screenSignal;
  const pending = new Promise(resolve => { entered = resolve; });
  const f = fixture({ paused: true, screen: ({ signal }) => {
    screenSignal = signal;
    entered();
    return new Promise(resolve => { finishScreen = resolve; });
  } });
  const rejection = assert.rejects(f.analyze({ roadId }), /取消/);
  await pending;
  await f.executor.cancel();
  assert.equal(screenSignal.aborted, true);
  finishScreen({ subnetworkIntersections: [] });
  await rejection;
  assert.equal(f.task().status, "cancelled");
  assert.deepEqual(f.spotlights, [2, null]);
  assert.deepEqual(f.intersections, []);
  assert.ok(!f.calls.some(([action]) => action === "pause"));
  assert.equal(mitigationStore.recoveryRequired(), false);
  assert.equal(mitigationStore.switchBlocked(), false);
});

test("failed persistence stays undecided and can be retried with a fresh grant", async () => {
  const f = fixture({ finalize: () => { throw new Error("配置写入失败"); } });
  await f.analyze({ roadId });
  await f.execute("evaluate_mitigation_plan", f.approve(candidate.id));
  const grant = f.approve("keep");
  await assert.rejects(f.execute("finalize_mitigation_trial", grant), /写入失败/);
  assert.equal(f.task().status, "awaiting_decision");
  assert.equal(f.task().decision, undefined);
  assert.equal(f.task().planApplied, false);
  await assert.rejects(f.execute("finalize_mitigation_trial", grant), /授权/);
  assert.ok(f.approve("restore").version > grant.version);
  await f.executor.cancel();
  assert.deepEqual(f.spotlights, [2], "cancellation keeps an already solved replay available");
});

test("no executable candidate completes as diagnosis-only; a demand candidate cannot use the legacy signal tool", async () => {
  const none = fixture({ candidates: [fragile] });
  assert.equal((await none.analyze({ roadId })).outcome, "advice_only");
  assert.equal(none.task().stage, 1);
  assert.equal(createGovernanceReport(none.task(), "重庆渝中").outcome, "advice_only");
  const reroute = { ...candidate, kind: "reroute", solvePatch: { strategy: "reroute" } };
  const f = fixture({ candidate: reroute });
  await f.analyze({ roadId });
  const approval = f.approve(reroute.id);
  await assert.rejects(f.execute("evaluate_signal_plan", approval), /evaluate_mitigation_plan/);
  assert.equal(f.solves.length, 0);
  await f.executor.cancel();
});

test("critical moment matches by simulation time and explicit candidate phases go over the solve API", async t => {
  assert.deepEqual(computeCriticalMoment({ ...solved, comparison: { ...solved.comparison, candidateSamples: [...candidateSamples].reverse() } }), { tSec: 135, simulationTime: start + 135, baselineQueue: 18, candidateQueue: 3, label: "t=+135s · 18→3 辆" });
  const criticalMoment = { tSec: 40, simulationTime: start + 40, baselineQueue: 4, candidateQueue: 2, label: "服务器关键帧" };
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/local-sumo");
    assert.deepEqual(JSON.parse(options.body).candidateSignalDurations, candidate.durations);
    return Response.json({ ...solved, criticalMoment });
  });
  const result = await runLocalSumoSolve({ subnetwork: { randomSeed: 42 }, candidateSignalDurations: candidate.durations });
  assert.deepEqual(result.criticalMoment, criticalMoment);
  assert.equal(fetch.mock.callCount(), 1);
});
