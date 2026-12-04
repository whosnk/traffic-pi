import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInterpolatedSumoOverlayPayload,
  buildLocalSumoMitigationTask,
  getCenterTlsCountdown,
} from "./local-sumo.ts";

const sampleResult = {
  ok: true,
  engine: "sumo-libsumo",
  elapsedMs: 650,
  hops: 2,
  centerIntersectionId: 42,
  targetRoadId: 100,
  targetRoadName: "解放碑主干道",
  subnetworkRoadIds: [100, 101],
  strategy: "signal_timing",
  strategyTitle: "SUMO 2跳局部信号优化（+8s目标绿灯）",
  strategyDescription: "目标方向绿灯增加 8 秒",
  availableStrategies: ["signal_timing", "entrance_metering"],
  subnetworkStats: {
    nodeCount: 8,
    roadCount: 12,
    compiledEdgeCount: 20,
    signalizedJunctions: 2,
    plannedTrips: 140,
  },
  signalBars: [[10, 20, 12, 22]],
  signalPlan: {
    intersectionId: 42,
    offsetSeconds: 0,
    currentStage: 0,
    stageRemainingSeconds: 20,
    simulationTime: 28800,
    stages: [
      { index: 0, durationSeconds: 30, minimumSeconds: 10, fixed: true, movements: [] },
      { index: 1, durationSeconds: 30, minimumSeconds: 10, fixed: true, movements: [] },
    ],
  },
  comparison: {
    baseline: [],
    candidate: [],
    baselineSamples: [{ simulationTime: 28800, approaches: [], currentStage: 0 }],
    candidateSamples: [{ simulationTime: 28800, approaches: [], currentStage: 0 }],
    startTime: 28800,
    duration: 300,
    selected: {
      id: "local-sumo-signal_timing",
      title: "SUMO 2跳局部信号优化",
      kind: "signal_timing",
      intersectionId: 42,
      durations: [38, 22],
      reason: "test",
      impact: "test",
    },
    message: "已完成双轮验证",
  },
  playback: {
    durationSeconds: 300,
    frameStepSeconds: 1,
    baselineFrames: [],
    candidateFrames: [
      {
        t: 0,
        v: [
          [100, 200, 350, 8, "normal", 100, "f", 0, 0.2, "veh_1", 0, 0],
          [50, 50, 350, 5, "normal", null, "", 0, 0, "veh_turn", 1, 0],
        ],
        s: "G",
        q: [[100, 3]],
        tls: [[42, 0, 20.0, 60.0]],
      },
      {
        t: 1,
        v: [
          [108, 200, 10, 6, "normal", 100, "f", 0, 0.6, "veh_1", 0, 1],
          [60, 50, 10, 5, "metered", null, "", 0, 0, "veh_turn", 1, 0],
        ],
        s: "G",
        q: [[100, 2]],
        tls: [[42, 0, 19.0, 60.0]],
      },
    ],
  },
};

test("buildInterpolatedSumoOverlayPayload glides lane frac and wraps turning angles", () => {
  const mid = buildInterpolatedSumoOverlayPayload(sampleResult, "candidate", 0.5);
  assert.ok(mid);
  assert.equal(mid.vehicles.length, 2);

  // Same-lane vehicle snaps cleanly with interpolated frac = 0.4
  const laneCar = mid.vehicles[0];
  assert.equal(laneCar.roadId, 100);
  assert.ok(Math.abs((laneCar.frac ?? 0) - 0.4) < 1e-6);

  // Intersection turning vehicle interpolates free-space x/y and wraps 350->10 via 0 deg
  const turnBus = mid.vehicles[1];
  assert.equal(turnBus.roadId, undefined);
  assert.ok(Math.abs(turnBus.x - 55) < 1e-6);
  const normAngle = ((turnBus.angleDeg % 360) + 360) % 360;
  assert.ok(normAngle < 1 || normAngle > 359);
});

test("getCenterTlsCountdown smoothly ticks remaining seconds between frames", () => {
  const cd = getCenterTlsCountdown(sampleResult, "candidate", 0.4);
  assert.ok(cd);
  assert.equal(cd.intersectionId, 42);
  assert.equal(cd.phaseIdx, 0);
  assert.ok(Math.abs(cd.remainingSec - 19.6) < 1e-6);
  assert.equal(cd.cycleSec, 60);
});

test("buildLocalSumoMitigationTask produces completed non-blocking task with signalPlan", () => {
  const task = buildLocalSumoMitigationTask({
    sessionId: "sess-1",
    scenarioId: "abstreet:chongqing-yuzhong",
    runId: "run-abc",
    result: {
      ...sampleResult,
      comparison: {
        ...sampleResult.comparison,
        baselineSamples: [{ simulationTime: 28805, approaches: [{ roadId: 100, queueVehicles: 8 }] }],
        candidateSamples: [{ simulationTime: 28805, approaches: [{ roadId: 100, queueVehicles: 3 }] }],
      },
    },
    subnetwork: {
      hops: 2,
      centerIntersectionId: 42,
      targetRoadId: 100,
      targetRoadName: "解放碑主干道",
      simulationTime: 28800,
      map: "yuzhong",
      scene: "weekday-lite",
      randomSeed: 42,
      subnetworkRoadIds: [100],
      nodes: [],
      roads: [],
      bounds: [0, 0, 100, 100],
    },
  });
  assert.equal(task.status, "completed");
  assert.equal(task.engineMode, "sumo");
  assert.deepEqual(task.sumoReplay, {
    hops: 2,
    criticalMoment: { tSec: 5, simulationTime: 28805, baselineQueue: 8, candidateQueue: 3, label: "t=+5s · 8→3 辆" },
  });
  assert.equal(task.originalPlan?.intersectionId, 42);
  assert.equal(task.comparison?.duration, 300);
});
