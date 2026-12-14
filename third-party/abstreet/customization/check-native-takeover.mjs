import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { buildInterpolatedSumoOverlayPayload } from "../../../lib/local-sumo.ts";

const candidate = process.env.TRAFFIC_PI_CANDIDATE_DIR ?? ".traffic-pi/cache/abstreet-native/wasm_pkg";
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  for (const file of ["game.js", "game_bg.wasm"]) {
    await page.route(`**/wasm_pkg/${file}`, route => route.fulfill({
      path: `${candidate}/${file}`,
      contentType: file.endsWith("wasm") ? "application/wasm" : "text/javascript",
    }));
  }
  // The deployed startup snapshot is pinned to a different engine hash.
  await page.goto("http://localhost:30141/abstreet/abstreet.html?../data/system/cn/chongqing/scenarios/yuzhong_core/weekday-lite.bin&--time=08:00:00");
  await page.waitForFunction(() => window.trafficPi?.ready || window.trafficPi?.error, null, { timeout: 180000 });
  assert.equal(await page.evaluate(() => window.trafficPi.error), undefined);
  const request = (action, params = {}) => page.evaluate(([a, p]) => window.trafficPi.request(a, p), [action, params]);
  const set = params => request("set_sumo_overlay_frame", params);
  const capture = async name => {
    let previous = await page.screenshot();
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(200);
      const current = await page.screenshot({ path: `.traffic-pi/cache/native-check/${name}.png` });
      if (previous.equals(current)) return current;
      previous = current;
    }
    assert.fail(`Scene did not settle: ${name}`);
  };
  const { roads } = await request("get_road_metrics");
  const { roadId } = roads.sort((a, b) => b.activeVehicles - a.activeVehicles)[0];
  const subnetwork = await request("export_local_subnetwork", { roadId, hops: 2 });
  const result = JSON.parse(execFileSync(process.env.SUMO_PYTHON ?? "python", ["-B", "-m", "integrations.local_sumo.solver"], {
    input: JSON.stringify({ subnetwork }), encoding: "utf8", maxBuffer: 100_000_000,
    env: { ...process.env, PYTHONUTF8: "1" },
  }));
  const busiest = result.playback.candidateFrames.reduce((a, b) => a.v.length > b.v.length ? a : b);
  const frame = buildInterpolatedSumoOverlayPayload(result, "candidate", busiest.t);
  assert(frame.vehicles.length > 0);
  for (const zoom of [8, 2]) {
    await request("focus_on_road", { roadId, zoom });
    const before = await capture(`before-${zoom}`);
    const preview = await set({ ...frame, nativeTakeover: false, vehicles: [] });
    assert.equal(preview.hiddenNativeVehicles, 0);
    const spotlight = await capture(`preview-${zoom}`);
    const empty = await set({ ...frame, vehicles: [] });
    assert(empty.hiddenNativeVehicles > 0);
    assert.equal(empty.renderedVehicles, 0);
    const clearedRoads = await capture(`empty-${zoom}`);
    assert(!spotlight.equals(clearedRoads));
    const active = await set(frame);
    assert.equal(active.hiddenNativeVehicles, empty.hiddenNativeVehicles);
    assert.equal(active.renderedVehicles, frame.vehicles.length);
    assert.deepEqual(await set(frame), active);
    assert(!clearedRoads.equals(await capture(`active-${zoom}`)));
    await request("clear_sumo_overlay");
    assert(before.equals(await capture(`restored-${zoom}`)), "Original scene not restored");
    console.log({ roadId, zoom, time: busiest.t, ...active });
  }
  await request("resume");
  await set(frame);
  assert((await request("get_simulation_state")).paused);
  assert(!(await request("resume")).paused);
} finally {
  await browser.close();
}
