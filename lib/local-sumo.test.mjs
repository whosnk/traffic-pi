import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInterpolatedSumoOverlayPayload,
  buildLocalSumoMitigationTask,
  getCenterTlsCountdown,
  projectLocalSumoCanvasFrame,
} from "./local-sumo.ts";
import { buildGroundGrid, buildMicroGeoJsons } from "./sumo-map-style.ts";

test("the 2.5D twin restores compass headings and tracks SUMO lane and signal IDs", () => {
  const canvas = projectLocalSumoCanvasFrame({
    t: 2, s: "Gy", q: [[42, 3]], tls: [[7, 1, 5, 30]],
    v: [[4, 6, -90, 5, "metered", 42, "b", 1, 0.25, "car", 0, 1],
      [6, 4, 270, 4, "normal", null, "", 0, 0, "inside"]],
  }, (x, y) => [100 + x, 30 - y], new Map([["r_42_b_1", 120]]), [1, 0]);
  assert.deepEqual(canvas.v, [["car", 104, 24, 0, 5, 0, 3, "r_42_b_1", 30], ["inside", 106, 26, 0, 4, 0, 0, "", 0]]);
  assert.deepEqual(canvas.tlsCountdown, [["n_7", 1, 5]]);
  assert.equal(canvas.s, "yG");
  assert.deepEqual(canvas.e.map(([id]) => id), ["r_42_f", "r_42_b"]);
});

test("the canvas grid is metric and solid markings only outline outside lanes", () => {
  const bounds = [106.52, 29.54, 106.53, 29.55];
  const [a, b] = buildGroundGrid(bounds).features;
  assert.ok(a.geometry.coordinates[0][0] < bounds[0]);
  assert.ok(Math.abs((b.geometry.coordinates[0][0] - a.geometry.coordinates[0][0])
    * Math.cos(29.545 * Math.PI / 180) * 111320 - 50) < 1e-6);
  const { laneEdges, laneDividers } = buildMicroGeoJsons({ bounds, lanes: [2, 0, 1].map(index => ({
    id: `lane_${index}`, edgeId: "edge", index, width: 3.2, coords: [[index, 0], [index, 2]],
  })), junctionPolygons: [], turnArcs: [] });
  assert.deepEqual(laneEdges.features.map(f => [f.properties.side, f.geometry.coordinates[0][0]]), [[1, 0], [-1, 2]]);
  assert.equal(laneDividers.features.length, 2);
});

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
