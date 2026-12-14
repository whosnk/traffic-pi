import test from "node:test";
import assert from "node:assert/strict";
import { buildRoadSurfaces } from "./sumo-road-surfaces.ts";

const p = (x, y) => [110 + x / 55660, 60 + y / 111320];
const lane = (index, width, coords) => ({ id: `e_${index}`, edgeId: "e", roadId: 42, index, width, coords });
const lines = collection => collection.features.map(f => f.geometry.coordinates);
function near([lon, lat], x, y) {
  assert.ok(Math.abs((lon - 110) * 55660 - x) < 0.001);
  assert.ok(Math.abs((lat - 60) * 111320 - y) < 0.001);
}

test("metric width, longitude scale and duplicate points at a bend", () => {
  const path = [p(0, 0), p(20, 0), p(20, 0), p(20, 20)];
  const { surfaces, edges } = buildRoadSurfaces({ lanes: [lane(0, 4, path)] });
  const [[ring]] = lines(surfaces);
  assert.equal(ring.length, 7);
  assert.deepEqual(ring[0], ring.at(-1));
  assert.deepEqual(surfaces.features[0].properties, { laneId: "e_0", edgeId: "e", roadId: 42, index: 0 });
  const [right, left] = lines(edges);
  near(right[0], 0, -2);
  near(right[1], 22, -2);
  near(left[1], 18, 2);
  near(left[2], 18, 20);
});

test("unequal widths and sampling retain the full shared boundary", () => {
  const lanes = [lane(1, 4, [p(0, 3), p(40, 3)]), lane(0, 2, [p(0, 0), p(7, 0), p(40, 0)])];
  const { edges, dividers } = buildRoadSurfaces({ lanes });
  assert.equal(edges.features.length, 2);
  near(lines(edges)[0][0], 0, -1);
  near(lines(edges)[1][1], 40, 5);
  assert.equal(dividers.features.length, 1);
  const [line] = lines(dividers);
  near(line[0], 0, 1);
  near(line[1], 7, 1);
  near(line.at(-1), 40, 1);
  const median = { edgeIds: ["e", "reverse"], coords: [p(0, 5), p(40, 5)] };
  const result = buildRoadSurfaces({ lanes, centerMedians: [median] });
  assert.deepEqual(result.edges.features, edges.features.slice(0, 1));
});

test("empty, collapsed, nonfinite, reversing and self-crossing lanes emit nothing", () => {
  const a = p(0, 0), b = p(20, 0);
  const lanes = [lane(0, 0, [a, b]), lane(1, 3, [a, a]), lane(2, 3, [a, [NaN, 60]]),
    lane(3, 3, [a, b, a]), lane(4, 3, [a, p(20, 20), p(0, 20), b])];
  for (const input of [null, { lanes }]) {
    for (const collection of Object.values(buildRoadSurfaces(input))) assert.deepEqual(collection.features, []);
  }
});

test("sharp bends cap the miter at one lane width", () => {
  const { edges } = buildRoadSurfaces({ lanes: [lane(0, 4, [p(0, 0), p(40, 0), p(10, 20)])] });
  assert.equal(edges.features.length, 2);
  for (const [, [lon, lat]] of lines(edges)) {
    const length = Math.hypot((lon - 110) * 55660 - 40, (lat - 60) * 111320);
    assert.ok(Math.abs(length - 4) < 0.001);
  }
});
