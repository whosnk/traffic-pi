import test from "node:test";
import assert from "node:assert/strict";
import {
  CityBoundarySampler,
  buildCityObservationSample,
  computeSubnetworkMapHash,
  identifyDirectedBoundaryEdges,
  selectMitigationContextQueries,
} from "./subnetwork-trace.ts";

function makeSubnetwork(simulationTime = 28800, overrides = {}) {
  return {
    hops: 1,
    centerIntersectionId: 10,
    targetRoadId: 100,
    targetRoadName: "解放碑主干道",
    simulationTime,
    map: "data/system/cn/chongqing/maps/yuzhong_core.bin",
    scene: "weekday",
    randomSeed: 42,
    subnetworkRoadIds: [100, 101, 102],
    nodes: [
      { id: 1, x: 0, y: 100, hop: 1, signalized: false, boundary: true },
      { id: 10, x: 100, y: 100, hop: 0, signalized: true, boundary: false },
      { id: 2, x: 200, y: 100, hop: 1, signalized: false, boundary: true },
      { id: 3, x: 100, y: 0, hop: 1, signalized: false, boundary: true },
    ],
    roads: [
      {
        id: 100,
        name: "西进口",
        srcI: 1,
        dstI: 10,
        lengthMeters: 100,
        speedLimitMps: 13.89,
        fwdLanes: 2,
        backLanes: 0,
        centerPoints: [[0, 100], [100, 100]],
        fwdQueue: 4,
        backQueue: 0,
        fwdActive: 6,
        backActive: 0,
        fwdFlowPerHour: 720,
        backFlowPerHour: 0,
        isTarget: true,
      },
      {
        id: 101,
        name: "东出口",
        srcI: 10,
        dstI: 2,
        lengthMeters: 100,
        speedLimitMps: 13.89,
        fwdLanes: 2,
        backLanes: 0,
        centerPoints: [[100, 100], [200, 100]],
        fwdQueue: 1,
        backQueue: 0,
        fwdActive: 3,
        backActive: 0,
        fwdFlowPerHour: 600,
        backFlowPerHour: 0,
        isTarget: false,
      },
      {
        id: 102,
        name: "北双向道",
        srcI: 3,
        dstI: 10,
        lengthMeters: 100,
        speedLimitMps: 11.11,
        fwdLanes: 1,
        backLanes: 1,
        centerPoints: [[100, 0], [100, 100]],
        fwdQueue: 2,
        backQueue: 0,
        fwdActive: 3,
        backActive: 1,
        fwdFlowPerHour: 360,
        backFlowPerHour: 180,
        isTarget: false,
      },
    ],
    bounds: [0, 0, 200, 100],
    ...overrides,
  };
}

test("identifyDirectedBoundaryEdges separates boundary entries and exits accurately", () => {
  const sub = makeSubnetwork();
  const { entryEdges, exitEdges } = identifyDirectedBoundaryEdges(sub);
  assert.deepEqual(
    entryEdges.map((e) => e.edgeId).sort(),
    ["r_100_f", "r_102_f"],
  );
  assert.deepEqual(
    exitEdges.map((e) => e.edgeId).sort(),
    ["r_101_f", "r_102_b"],
  );
});

test("selectMitigationContextQueries prioritizes center and exit intersections", () => {
  const sub = makeSubnetwork();
  const queries = selectMitigationContextQueries(sub, 4);
  assert.equal(queries[0].intersectionId, 10);
  const ids = queries.map((q) => q.intersectionId);
  assert.ok(ids.includes(2));
  assert.ok(ids.includes(3));
});

test("CityBoundarySampler honestly reports insufficient history without advancing city", () => {
  const sampler = new CityBoundarySampler();
  const sub = makeSubnetwork(28800);
  const sample = buildCityObservationSample({
    runId: "run-1",
    subnetwork: sub,
    approachObservations: [
      { roadId: 101, toIntersectionId: 2, downstreamOccupancy: 0.92, passedVehicles: 12 },
    ],
  });
  const trace = sampler.freezeTrace({
    subnetwork: sub,
    scenarioId: "abstreet-chongqing",
    runId: "run-1",
    latestSample: sample,
  });

  assert.equal(trace.version, 1);
  assert.equal(trace.source, "abstreet");
  assert.equal(trace.quality.mode, "snapshot_fallback");
  assert.equal(trace.quality.historySufficient, false);
  assert.equal(trace.quality.hasDownstreamOccupancy, true);
  assert.equal(trace.bins.length, 1);
  assert.equal(trace.bins[0].entries.length, 0);
  const exit101 = trace.bins[0].exits.find((e) => e.edgeId === "r_101_f");
  assert.equal(exit101?.downstreamOccupancy, 0.92);
  assert.ok(trace.quality.warnings.length > 0);
});

test("CityBoundarySampler builds multi-bin internal-balance and cut-aligned inflows with conservation", () => {
  const sampler = new CityBoundarySampler({ minSampleGapSec: 5 });

  // Sample 0 at t=28800
  const sub0 = makeSubnetwork(28800);
  sampler.recordSample(
    buildCityObservationSample({
      runId: "run-1",
      subnetwork: sub0,
      approachObservations: [
        { roadId: 100, toIntersectionId: 10, passedVehicles: 10, downstreamOccupancy: 0.2 },
        { roadId: 101, toIntersectionId: 2, passedVehicles: 8, downstreamOccupancy: 0.85 },
      ],
      upstreamCutPassedByEdge: { r_102_f: 20 },
    }),
  );

  // Sample 1 at t=28810 (dt=10s): r_100_f passed +4, active 6 -> 8 => entries = 4 + 2 = 6 => 2160 vph
  // r_102_f upstream cut passed +3 => entries = 3 => 1080 vph
  const sub1 = makeSubnetwork(28810);
  sub1.roads[0].fwdActive = 8;
  sampler.recordSample(
    buildCityObservationSample({
      runId: "run-1",
      subnetwork: sub1,
      approachObservations: [
        { roadId: 100, toIntersectionId: 10, passedVehicles: 14, downstreamOccupancy: 0.3 },
        { roadId: 101, toIntersectionId: 2, passedVehicles: 11, downstreamOccupancy: 0.95 },
      ],
      upstreamCutPassedByEdge: { r_102_f: 23 },
    }),
  );

  // Sample 2 at t=28820 (dt=10s): r_100_f passed +1, active 8 -> 4 => raw = 1 - 4 = -3 (clamped to 0 with internalBalanceError)
  const sub2 = makeSubnetwork(28820);
  sub2.roads[0].fwdActive = 4;
  const trace = sampler.freezeTrace({
    subnetwork: sub2,
    scenarioId: "abstreet-chongqing",
    runId: "run-1",
    latestSample: buildCityObservationSample({
      runId: "run-1",
      subnetwork: sub2,
      approachObservations: [
        { roadId: 100, toIntersectionId: 10, passedVehicles: 15, downstreamOccupancy: 0.2 },
        { roadId: 101, toIntersectionId: 2, passedVehicles: 11, downstreamOccupancy: 1.0 },
      ],
      upstreamCutPassedByEdge: { r_102_f: 25 },
    }),
  });

  assert.equal(trace.quality.historySufficient, true);
  assert.equal(trace.quality.mode, "partial_trace");
  assert.equal(trace.quality.binCount, 2);
  assert.equal(trace.quality.spanSeconds, 20);
  assert.equal(trace.quality.internalBalanceFallbackEdges, 1);
  assert.equal(trace.mapHash, computeSubnetworkMapHash(sub2));

  const bin0e100 = trace.bins[0].entries.find((e) => e.edgeId === "r_100_f");
  assert.equal(bin0e100?.entries, 6);
  assert.equal(bin0e100?.flowVph, 2160);
  assert.equal(bin0e100?.inflowMethod, "internal_balance");
  assert.equal(bin0e100?.internalBalanceError, undefined);

  const bin0e102 = trace.bins[0].entries.find((e) => e.edgeId === "r_102_f");
  assert.equal(bin0e102?.entries, 3);
  assert.equal(bin0e102?.flowVph, 1080);
  assert.equal(bin0e102?.inflowMethod, "cut_delta_passed");

  const bin1e100 = trace.bins[1].entries.find((e) => e.edgeId === "r_100_f");
  assert.equal(bin1e100?.entries, 0);
  assert.equal(bin1e100?.internalBalanceError, true);

  const bin1exit101 = trace.bins[1].exits.find((e) => e.edgeId === "r_101_f");
  assert.equal(bin1exit101?.downstreamOccupancy, 1);
  assert.equal(bin1exit101?.downstreamDepartures, 0);
});

test("CityBoundarySampler resets cleanly on runId change or time rewind", () => {
  const sampler = new CityBoundarySampler();
  sampler.recordSample(buildCityObservationSample({ runId: "run-1", subnetwork: makeSubnetwork(28800) }));
  sampler.recordSample(buildCityObservationSample({ runId: "run-1", subnetwork: makeSubnetwork(28815) }));
  assert.equal(sampler.getSampleCount(), 2);

  // Rewind (checkpoint restore)
  sampler.recordSample(buildCityObservationSample({ runId: "run-1", subnetwork: makeSubnetwork(28805) }));
  assert.equal(sampler.getSampleCount(), 1);

  // New runId
  sampler.recordSample(buildCityObservationSample({ runId: "run-2", subnetwork: makeSubnetwork(28820) }));
  assert.equal(sampler.getSampleCount(), 1);
});
