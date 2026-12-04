import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_SUMO_PRESETS,
  DEFAULT_SUMO_PARAMS,
  diffSumoParams,
  mergeAndValidateSumoParams,
  normalizeVehicleMix,
} from "./sumo-params.ts";

test("normalizeVehicleMix normalizes percentages or fractions cleanly", () => {
  const mix = normalizeVehicleMix({ car: 70, bus: 20, truck: 10 });
  assert.equal(mix.car, 0.7);
  assert.equal(mix.bus, 0.2);
  assert.equal(mix.truck, 0.1);
});

test("mergeAndValidateSumoParams clamps out-of-range SI bounds and preserves hysteresis invariant", () => {
  const merged = mergeAndValidateSumoParams(DEFAULT_SUMO_PARAMS, {
    scope: { hops: 5, durationSeconds: 290, stepLength: 0.4, seed: -10 },
    demand: { flowScale: 3.5, entryOverridesVph: { "10": 9000, bad: 100 } },
    driver: { carFollowModel: "IDM", minGap: 0.1, tau: 9.0, lcCooperative: 2.0 },
    mitigation: {
      strategy: "reroute",
      meteringHighOcc: 0.65,
      meteringLowOcc: 0.9, // must stay strictly below highOcc
      rerouteRatio: 0.6,
      closure: { enabled: true, roadId: 10, startSec: 120, endSec: 50 },
    },
  });

  assert.equal(merged.scope.hops, 3);
  assert.equal(merged.scope.durationSeconds, 300);
  assert.equal(merged.scope.stepLength, 0.5);
  assert.equal(merged.scope.seed, 0);
  assert.equal(merged.demand.flowScale, 2.0);
  assert.equal(merged.demand.entryOverridesVph["10"], 3600);
  assert.equal("bad" in merged.demand.entryOverridesVph, false);
  assert.equal(merged.driver.carFollowModel, "IDM");
  assert.equal(merged.driver.minGap, 0.5);
  assert.equal(merged.driver.tau, 3.0);
  assert.equal(merged.driver.lcCooperative, 1.0);
  assert.ok(merged.mitigation.meteringLowOcc < merged.mitigation.meteringHighOcc);
  assert.ok(merged.mitigation.closure.endSec > merged.mitigation.closure.startSec);
});

test("diffSumoParams reports changed parameters between presets", () => {
  const peak = BUILTIN_SUMO_PRESETS.find((p) => p.id === "morning_peak");
  const idm = BUILTIN_SUMO_PRESETS.find((p) => p.id === "idm_conservative");
  assert.ok(peak && idm);
  const diffs = diffSumoParams(peak.params, idm.params);
  assert.ok(diffs.some((d) => d.includes("流量倍率")));
  assert.ok(diffs.some((d) => d.includes("跟驰模型")));
  assert.ok(diffs.some((d) => d.includes("minGap")));
});
