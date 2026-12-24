import assert from "node:assert/strict";
import test from "node:test";
import {
  listBuiltinSumoScenarios,
  resolveScenarioLoadRequest,
} from "./sumo-core-scenarios.ts";

test("listBuiltinSumoScenarios exposes arterial-grid and xinlian-highway packages", () => {
  const list = listBuiltinSumoScenarios();
  assert.ok(list.some(s => s.id === "arterial-grid" && s.available));
  assert.ok(list.some(s => s.id === "xinlian-highway"));
});

test("resolveScenarioLoadRequest resolves built-in package and rejects missing custom files", () => {
  const builtin = resolveScenarioLoadRequest({ scenarioId: "arterial-grid" });
  assert.equal(builtin.scenarioId, "arterial-grid");
  assert.equal(builtin.defaultWarmupSteps, 90);

  assert.throws(
    () => resolveScenarioLoadRequest({ scenarioId: "custom-missing" }),
    /netFile/,
  );
});
