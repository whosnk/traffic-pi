import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluatePersonalActivityChain,
  extractActivityChainResult,
  simulatePopulationActivityChain,
} from "./activity-chain-engine.ts";

test("evaluatePersonalActivityChain computes exact time windows and conflict replanning", () => {
  const result = evaluatePersonalActivityChain({
    departureTime: "17:30",
    originName: "公司",
    parkingWalkMinutes: 5,
    assumedDriveMinutes: 35,
    activities: [
      { name: "取件", location: "园区取件点", durationMinutes: 15, flexible: true },
      { name: "准点赴约", location: "预约地点", durationMinutes: 0, deadlineTime: "18:15", flexible: false },
    ],
  });
  assert.equal(result.type, "activity-chain-personal");
  assert.equal(result.status, "conflict");
  assert.equal(result.plans.length, 2);
  assert.equal(result.plans[0].feasible, false);
  assert.equal(result.plans[0].latenessMinutes, 10);
  assert.equal(result.plans[1].feasible, true);
  assert.equal(result.plans[1].bufferMinutes, 5);
  assert.equal(result.followUps.length, 3);
});

test("simulatePopulationActivityChain produces four paired scenario groups with trade-off warning", () => {
  const result = simulatePopulationActivityChain({
    areaName: "软件谷园区出口",
    participationRatePct: 20,
    shiftMinutes: 15,
  });
  assert.equal(result.type, "activity-chain-population");
  assert.equal(result.groups.length, 4);
  assert.ok(result.groups[3].meanExitQueue < result.groups[0].meanExitQueue);
  assert.ok(result.groups[1].latenessRatePct > result.groups[0].latenessRatePct);
  assert.equal(result.departureSeries.length, 5);
});

test("extractActivityChainResult unwraps nested MCP tool envelopes", () => {
  const inner = evaluatePersonalActivityChain({ departureTime: "17:30", assumedDriveMinutes: 20 });
  const wrapped = { content: [{ type: "text", text: JSON.stringify(inner) }] };
  const extracted = extractActivityChainResult(wrapped);
  assert.equal(extracted?.type, "activity-chain-personal");
});
