import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_SCOPES,
  filterSessionsByScope,
  resolveSessionScope,
} from "./app-scope.ts";

test("resolveSessionScope respects explicit bindings and defaults legacy sessions to abstreet", () => {
  const map = { s2: "sumo" };
  assert.equal(resolveSessionScope({ id: "s1", name: "渝中拥堵", firstMessage: "检测拥堵" }, map), "abstreet");
  assert.equal(resolveSessionScope({ id: "s2", name: "实验A", firstMessage: "运行" }, map), "sumo");
  assert.equal(
    resolveSessionScope({ id: "s3", firstMessage: "/skill:activity-chain 我计划17:30出发" }, map),
    "activity-chain",
  );
});

test("filterSessionsByScope isolates sessions per app scope while keeping all-mode intact", () => {
  const sessions = [
    { id: "a", name: "旧仿真", firstMessage: "检测当前拥堵" },
    { id: "b", name: "下班取件", firstMessage: "/skill:activity-chain 我计划17:30出发" },
    { id: "c", name: "SUMO对照", firstMessage: "跑一组对照" },
  ];
  const scopeMap = { c: "sumo" };

  assert.deepEqual(filterSessionsByScope(sessions, "all", scopeMap).map(s => s.id), ["a", "b", "c"]);
  assert.deepEqual(filterSessionsByScope(sessions, "abstreet", scopeMap).map(s => s.id), ["a"]);
  assert.deepEqual(filterSessionsByScope(sessions, "activity-chain", scopeMap).map(s => s.id), ["b"]);
  assert.deepEqual(filterSessionsByScope(sessions, "sumo", scopeMap).map(s => s.id), ["c"]);
  assert.deepEqual(filterSessionsByScope(sessions, "gis", scopeMap).map(s => s.id), []);
});

test("only abstreet scope exposes traffic congestion skills panel", () => {
  assert.equal(APP_SCOPES.abstreet.showsTrafficSkills, true);
  assert.equal(APP_SCOPES["activity-chain"].showsTrafficSkills, false);
  assert.equal(APP_SCOPES["smart-canvas"].showsTrafficSkills, false);
  assert.equal(APP_SCOPES.sumo.showsTrafficSkills, false);
  assert.equal(APP_SCOPES.gis.showsTrafficSkills, false);
});
