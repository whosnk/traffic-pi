import assert from "node:assert/strict";
import test from "node:test";
import { abstreetScenarios } from "./traffic-scenarios.ts";
import { CAPABILITY_CARDS, HERO_AGENT_CARDS, PORTAL_METRICS, shouldStartOnPortal } from "./traffic-portal.ts";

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

test("portal cards have unique IDs and valid destinations", () => {
  const cards = [...HERO_AGENT_CARDS, ...CAPABILITY_CARDS];
  assert.equal(new Set(cards.map(card => card.id)).size, cards.length);
  assert.equal(new Set(PORTAL_METRICS).size, 4);

  for (const card of HERO_AGENT_CARDS) {
    const { prefillPrompt, ...quickTarget } = card.quickAction.target;
    assert.ok(prefillPrompt?.trim(), card.id);
    assert.deepEqual(quickTarget, card.primaryAction.target, card.id);
    assert.ok(quickTarget.openChat, card.id);
    const scene = abstreetScenarios.find(item => item.id === quickTarget.scenarioId);
    assert.ok(scene, card.id);
    assert.equal(scene.entryTarget, quickTarget.view, card.id);
  }
  assert.equal(HERO_AGENT_CARDS.find(card => card.id === "urban-agent")?.primaryAction.target.scenarioId, "abstreet:chongqing-yuzhong");
  assert.equal(HERO_AGENT_CARDS.find(card => card.id === "highway-agent")?.primaryAction.target.scenarioId, "abstreet:highway-demo");
  for (const [id, view] of [["smart-canvas", "smart-canvas"], ["sumo-lab", "sumo"], ["gis-reports", "gis"]]) {
    const card = CAPABILITY_CARDS.find(card => card.id === id);
    assert.equal(card?.status, "live", id);
    assert.deepEqual(card.target, { view, openChat: true, ...(view === "gis" ? { openResults: true } : {}) }, id);
  }
  const expansion = CAPABILITY_CARDS.find(card => card.id === "more-agents");
  assert.equal(expansion?.status, "planned");
  assert.ok(expansion.roadmap.length >= 3);
  for (const agent of expansion.roadmap) {
    assert.ok(agent.title && agent.description && agent.tags.length > 0);
  }
});
