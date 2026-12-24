import assert from "node:assert/strict";
import test from "node:test";
import { abstreetScenarios } from "./traffic-scenarios.ts";
import { PORTAL_APPS, PORTAL_EXAMPLES, PORTAL_ROADMAP, PORTAL_SCENES, shouldStartOnPortal } from "./traffic-portal.ts";

test("plain, empty, and unrelated query parameters open the portal", () => {
  for (const query of ["", "session=&cwd=&workspace=&scenario=&standalone=", "standalone=0&source=bookmark"]) {
    assert.equal(shouldStartOnPortal(new URLSearchParams(query)), true, query);
  }
});

test("session, cwd, workspace, scenario, and standalone links bypass the portal", () => {
  for (const query of ["session=saved-session", "cwd=C%3A%5CProjects%5Cpi-web", "workspace=abstreet", "scenario=abstreet%3Ahighway-demo", "standalone=1", "workspace=abstreet&standalone=1&scenario=abstreet%3Ahighway-demo"]) {
    assert.equal(shouldStartOnPortal(new URLSearchParams(query)), false, query);
  }
});

test("portal applications keep direct workspace destinations and distinct analysis drafts", () => {
  const apps = new Map(PORTAL_APPS.map(app => [app.id, app.target]));
  assert.equal(apps.size, PORTAL_APPS.length);
  assert.equal(apps.get("urban").scenarioId, "abstreet:chongqing-yuzhong");
  assert.equal(apps.get("highway").scenarioId, "abstreet:highway-demo");
  for (const [id, skill] of [["cause", "traffic-congestion"], ["signal", "traffic-signal-analysis"], ["compare", "traffic-mitigation"]]) {
    const { prefillPrompt, ...target } = apps.get(id);
    assert.ok(prefillPrompt.startsWith(`/skill:${skill} `));
    assert.deepEqual(target, apps.get("urban"));
  }
  for (const [id, view] of [["smart-canvas", "smart-canvas"], ["sumo-lab", "sumo"], ["gis-reports", "gis"]]) {
    assert.deepEqual(apps.get(id), { view, openChat: true, ...(view === "gis" ? { openResults: true } : {}) });
  }
  assert.deepEqual(apps.get("activity-chain"), { view: "activity-chain", openChat: false });
  assert.ok(PORTAL_ROADMAP.length >= 3);
  for (const item of PORTAL_ROADMAP) assert.ok(item.title && item.description && item.tags.length && !item.target);
});

test("questions and examples always open a supported scene with chat", () => {
  for (const { target, suggestions } of Object.values(PORTAL_SCENES)) {
    const scene = abstreetScenarios.find(item => item.id === target.scenarioId);
    assert.equal(scene.entryTarget, target.view);
    assert.ok(target.openChat && suggestions.length);
    for (const [label, prompt] of suggestions) assert.ok(label && prompt.trim());
  }
  for (const example of PORTAL_EXAMPLES) assert.ok(PORTAL_SCENES[example.scene] && example.prompt.trim());
});
