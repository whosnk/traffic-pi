import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAvailableMovementsFromRoads,
  buildDefaultSignalOverride,
  computeSignalCycleSeconds,
  sanitizeSignalScenarioId,
  validateJunctionSignalOverride,
} from "./sumo-signals.ts";

test("sanitizeSignalScenarioId strips unsafe characters", () => {
  assert.equal(sanitizeSignalScenarioId("../abstreet:chongqing"), "abstreet_chongqing");
  assert.equal(sanitizeSignalScenarioId("abstreet-chongqing"), "abstreet-chongqing");
  assert.equal(sanitizeSignalScenarioId(""), "abstreet-chongqing");
});

test("buildDefaultSignalOverride splits 4-arm Chongqing junction into 2 clean alternating phases", () => {
  const roads = [
    { id: 10, name: "中山路北" },
    { id: 20, name: "解放路东" },
    { id: 30, name: "中山路南" },
    { id: 40, name: "解放路西" },
  ];
  const movements = buildAvailableMovementsFromRoads(roads);
  assert.equal(movements.length, 12);

  const plan = buildDefaultSignalOverride(99, roads, true);
  assert.equal(plan.intersectionId, 99);
  assert.equal(plan.enabled, true);
  assert.equal(plan.phases.length, 2);
  assert.equal(computeSignalCycleSeconds(plan.phases), 70);
  assert.ok(plan.phases[0].allowedMovements.length > 0);
  assert.ok(plan.phases[1].allowedMovements.length > 0);
});

test("validateJunctionSignalOverride enforces green/yellow/actuated bounds", () => {
  const bad = validateJunctionSignalOverride({
    intersectionId: 12,
    enabled: true,
    mode: "fixed",
    offsetSec: 0,
    phases: [],
  });
  assert.equal(bad.ok, false);

  const ok = validateJunctionSignalOverride({
    intersectionId: 12,
    enabled: true,
    mode: "actuated",
    offsetSec: 15,
    phases: [
      {
        id: "p0",
        name: "南北直行",
        greenSec: 25,
        yellowSec: 1, // clamped to 2
        allRedSec: 1,
        minDurSec: 40, // clamped to <= greenSec (25)
        maxDurSec: 10, // clamped to >= greenSec (25)
        allowedMovements: ["10->30", "invalid", "30->10"],
      },
    ],
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.mode, "actuated");
    assert.equal(ok.value.phases[0].yellowSec, 2);
    assert.equal(ok.value.phases[0].minDurSec, 25);
    assert.equal(ok.value.phases[0].maxDurSec, 25);
    assert.deepEqual(ok.value.phases[0].allowedMovements, ["10->30", "30->10"]);
  }
});
