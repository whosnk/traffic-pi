import assert from "node:assert/strict";
import test from "node:test";
import {
  SIMULATION_SCENES,
  SIMULATION_SKILLS,
  filterSimulationSkills,
} from "./simulation-workbench.ts";

test("simulation workbench exposes all 4 skills for urban scene and filters highway appropriately", () => {
  const urbanAll = filterSimulationSkills("全部技能", "urban");
  assert.equal(urbanAll.length, 4);
  assert.equal(SIMULATION_SKILLS.every(s => s.prompts.length >= 2), true);

  const highwayAll = filterSimulationSkills("全部技能", "highway");
  assert.ok(highwayAll.length >= 2);
  assert.equal(SIMULATION_SCENES.urban.scenarioId, "abstreet:chongqing-yuzhong");
  assert.equal(SIMULATION_SCENES.highway.scenarioId, "abstreet:highway-demo");
});
