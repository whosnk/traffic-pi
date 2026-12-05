import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLanePolylineMap,
  interpolateVehicles,
  lerpAngleDeg,
  resolveFramePair,
  samplePolyline,
} from "./sumo-interpolator.ts";
import { VEH_FLAG_BRAKING, VEH_FLAG_METERED, VEH_FLAG_GPS_REAL } from "./sumo-canvas-types.ts";

test("lerpAngleDeg takes shortest wrap-around path across 0/360", () => {
  assert.equal(Math.round(lerpAngleDeg(350, 10, 0.5)), 0);
  assert.equal(Math.round(lerpAngleDeg(10, 350, 0.5)), 0);
  assert.equal(Math.round(lerpAngleDeg(90, 180, 0.5)), 135);
  assert.equal(Math.round(lerpAngleDeg(270, 0, 0.5)), 315);
});

test("interpolateVehicles smoothly interpolates position, heading, braking and classes", () => {
  const frameA = {
    t: 10,
    v: [
      ["v1", 118.7900, 31.9600, 350, 10.0, 0, 0, "e1_0", 10],
      ["b1", 118.7910, 31.9610, 90, 6.0, 1, VEH_FLAG_METERED | VEH_FLAG_GPS_REAL, "e2_0", 20],
    ],
    s: "Gr",
    tlsCountdown: [],
    e: [],
  };
  const frameB = {
    t: 11,
    v: [
      ["v1", 118.7900, 31.9602, 10, 4.0, 0, VEH_FLAG_BRAKING, "e1_0", 17],
      ["b1", 118.7914, 31.9610, 90, 6.0, 1, VEH_FLAG_METERED | VEH_FLAG_GPS_REAL, "e2_0", 26],
      ["t1", 118.7920, 31.9620, 180, 8.0, 2, 0, "e3_0", 5],
    ],
    s: "Gr",
    tlsCountdown: [],
    e: [],
  };

  const mid = interpolateVehicles(frameA, frameB, 0.5);
  assert.equal(mid.length, 3);
  const v1 = mid.find((v) => v.id === "v1");
  assert.ok(v1);
  assert.ok(Math.abs(v1.lat - 31.9601) < 1e-6);
  assert.equal(Math.round(v1.headingDeg), 0);
  assert.equal(v1.braking, true); // decel -6 m/s
  assert.equal(v1.status, "free"); // speed=7.0 m/s

  const b1 = mid.find((v) => v.id === "b1");
  assert.ok(b1);
  assert.equal(b1.vClass, 1);
  assert.equal(b1.metered, true);
  assert.equal(b1.gpsReal, true);
  assert.equal(b1.status, "metered");
});

test("curve-guided interpolation follows curved turn arc geometry", () => {
  const geom = {
    subnetworkEdgeIds: ["e1"],
    bounds: [118.79, 31.96, 118.80, 31.97],
    center: [118.795, 31.965],
    junctionPolygons: [],
    lanes: [],
    turnArcs: [
      {
        viaLaneId: ":j1_0_0",
        fromLane: "e1_0",
        toLane: "e2_0",
        dir: "r",
        coords: [
          [118.790, 31.960],
          [118.790, 31.961],
          [118.791, 31.961],
        ],
      },
    ],
    stopLines: [],
  };
  const polyMap = buildLanePolylineMap(geom);
  const poly = polyMap.get(":j1_0_0");
  assert.ok(poly);
  const corner = samplePolyline(poly, 0.5);
  // At 50% along an L-shaped arc, the point sits near the corner (118.790, 31.961), NOT linear chord (118.7905, 31.9605)
  assert.ok(Math.abs(corner.lon - 118.790) < 1e-4);
  assert.ok(Math.abs(corner.lat - 31.961) < 1e-4);

  const laneLens = new Map([[":j1_0_0", 20]]);
  const frameA = { t: 0, v: [["c1", 118.790, 31.960, 0, 5, 0, 0, ":j1_0_0", 0]], s: "", tlsCountdown: [], e: [] };
  const frameB = { t: 1, v: [["c1", 118.791, 31.961, 90, 5, 0, 0, ":j1_0_0", 20]], s: "", tlsCountdown: [], e: [] };
  const interp = interpolateVehicles(frameA, frameB, 0.5, polyMap, laneLens);
  assert.ok(Math.abs(interp[0].lon - 118.790) < 1e-4);
  assert.ok(Math.abs(interp[0].lat - 31.961) < 1e-4);

  frameA.v[0][2] -= 0.00005;
  frameB.v[0][1] -= 0.00005;
  const centered = interpolateVehicles(frameA, frameB, 0.5, polyMap, laneLens)[0];
  assert.ok(Math.abs(centered.lon - (corner.lon - 0.000025)) < 1e-9);
  assert.ok(Math.abs(centered.lat - (corner.lat - 0.000025)) < 1e-9);
});

test("resolveFramePair locates adjacent frames and fractional alpha", () => {
  const frames = [
    { t: 0, v: [], s: "", tlsCountdown: [], e: [] },
    { t: 1, v: [], s: "", tlsCountdown: [], e: [] },
    { t: 2, v: [], s: "", tlsCountdown: [], e: [] },
    { t: 3, v: [], s: "", tlsCountdown: [], e: [] },
  ];
  const pair = resolveFramePair(frames, 1.25);
  assert.equal(pair.indexA, 1);
  assert.equal(pair.frameA?.t, 1);
  assert.equal(pair.frameB?.t, 2);
  assert.ok(Math.abs(pair.alpha - 0.25) < 1e-6);
});
