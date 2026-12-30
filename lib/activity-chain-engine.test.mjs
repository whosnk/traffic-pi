import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeDepartureWindow,
  compareActivityChainModes,
  evaluatePersonalActivityChain,
  extractActivityChainResult,
  optimizeStopSequence,
  profilePopulationActivityChains,
  simulatePopulationActivityChain,
} from "./activity-chain-engine.ts";

test("evaluatePersonalActivityChain computes exact time windows and conflict replanning", () => {
  const result = evaluatePersonalActivityChain({
    departureTime: "17:30",
    originName: "重庆解放碑",
    parkingWalkMinutes: 5,
    assumedDriveMinutes: 35,
    activities: [
      { name: "取件", location: "较场口", durationMinutes: 15, flexible: true },
      { name: "准点赴约", location: "观音桥", durationMinutes: 0, deadlineTime: "18:15", flexible: false },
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
    areaName: "重庆渝中核心园区出口",
    participationRatePct: 20,
    shiftMinutes: 15,
  });
  assert.equal(result.type, "activity-chain-population");
  assert.equal(result.groups.length, 4);
  assert.ok(result.groups[3].meanExitQueue < result.groups[0].meanExitQueue);
  assert.ok(result.groups[1].latenessRatePct > result.groups[0].latenessRatePct);
  assert.equal(result.departureSeries.length, 5);
});

test("compareActivityChainModes compares four travel modes with reliability and recommendation", () => {
  const result = compareActivityChainModes({
    originName: "重庆解放碑",
    destinationName: "重庆观音桥",
    departureTime: "17:30",
    deadlineTime: "18:15",
    distanceKm: 7.4,
  });
  assert.equal(result.type, "activity-chain-modes");
  assert.equal(result.modes.length, 4);
  assert.ok(result.modes.some(m => m.id === result.recommendedModeId));
  assert.equal(result.map.mode, "route");
  assert.equal(extractActivityChainResult({ structuredContent: result })?.type, "activity-chain-modes");
});

test("analyzeDepartureWindow scans departure slots and identifies critical latest safe departure", () => {
  const result = analyzeDepartureWindow({
    originName: "重庆解放碑",
    destinationName: "重庆北站",
    plannedDepartureTime: "17:30",
    deadlineTime: "18:20",
    baseDriveMinutes: 26,
  });
  assert.equal(result.type, "activity-chain-departure-window");
  assert.equal(result.slots.length, 11);
  assert.ok(result.criticalLatestDepartureClock);
  assert.equal(extractActivityChainResult(JSON.stringify(result))?.type, "activity-chain-departure-window");
});

test("profilePopulationActivityChains produces top-5 patterns and 3-tier flexibility breakdown", () => {
  const result = profilePopulationActivityChains({
    areaName: "观音桥商圈",
    totalTravelers: 5000,
  });
  assert.equal(result.type, "activity-chain-profile");
  assert.equal(result.chainPatterns.length, 5);
  assert.equal(result.flexibilityTiers.length, 3);
  const sumPct = result.flexibilityTiers.reduce((s, t) => s + t.sharePct, 0);
  assert.equal(sumPct, 100);
  assert.equal(result.map.mode, "zone");
  assert.equal(extractActivityChainResult(result)?.type, "activity-chain-profile");
});

test("optimizeStopSequence finds shorter stop permutation and preserves dual-route map data", () => {
  const result = optimizeStopSequence({
    departureTime: "17:30",
    originName: "重庆解放碑",
    destinationName: "观音桥",
    stops: [
      { name: "超市采购", location: "大坪", lng: 106.5198, lat: 29.5408 },
      { name: "取快递", location: "较场口", lng: 106.5734, lat: 29.5529 },
      { name: "办事", location: "两路口", lng: 106.5482, lat: 29.5528 },
    ],
  });
  assert.equal(result.type, "activity-chain-sequence");
  assert.equal(result.orderChanged, true);
  assert.ok(result.savings.distanceKm > 0);
  assert.ok(result.optimizedOrder.distanceKm < result.originalOrder.distanceKm);
  assert.equal(extractActivityChainResult({ result })?.type, "activity-chain-sequence");
});

test("extractActivityChainResult unwraps nested MCP tool envelopes", () => {
  const inner = evaluatePersonalActivityChain({ departureTime: "17:30", assumedDriveMinutes: 20 });
  const wrapped = { content: [{ type: "text", text: JSON.stringify(inner) }] };
  const extracted = extractActivityChainResult(wrapped);
  assert.equal(extracted?.type, "activity-chain-personal");
});
