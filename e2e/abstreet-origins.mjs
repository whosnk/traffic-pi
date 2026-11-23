import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141";
const output = ".next/origins-validation";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  if (process.env.TRAFFIC_PI_CANDIDATE === "1") {
    for (const file of ["game.js", "game_bg.wasm"]) {
      await page.route(`**/wasm_pkg/${file}`, async route => route.fulfill({
        body: await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR || ".next/abstreet-origins-candidate"}/${file}`),
        contentType: file.endsWith("wasm") ? "application/wasm" : "text/javascript",
      }));
    }
  }
  const city = `${base}/abstreet/abstreet.html?../data/system/cn/chongqing/scenarios/yuzhong_core/weekday.bin&--time=08:00:00`;
  await page.goto(city);
  await page.waitForFunction(() => window.trafficPi?.ready, null, { timeout: 180000 });
  const request = (action, params = {}) => page.evaluate(({ action, params }) => window.trafficPi.request(action, params), { action, params });
  const initial = await request("get_simulation_state");
  assert.ok(initial.capabilities.includes("traffic-pi-intersection-origins-v1"));
  const empty = await request("get_intersection_origins", { intersectionId: 447 });
  assert.equal(empty.totalPassages, 0);
  assert.equal(empty.recordingSince, 28800);
  assert.equal(empty.historyAvailable, false);
  await assert.rejects(request("get_intersection_origins", { intersectionId: 999999 }), /Intersection/);
  await assert.rejects(request("get_intersection_origins", { intersectionId: 447, windowSeconds: 42 }), /windowSeconds/);
  // Native panels are retained only for isolated compatibility checks.
  await request("set_native_ui", { enabled: false });
  const open = async id => {
    await page.mouse.click(page.viewportSize().width - 15, page.viewportSize().height - 45);
    await page.keyboard.press("Control+j");
    await page.keyboard.type(`i${id}`, { delay: 40 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1000);
  };
  if(process.env.TRAFFIC_PI_NATIVE_DEBUG==="1") {
  await request("set_native_ui", { enabled: true });
  await open(447);
  await page.mouse.click(95, 429);
  await page.screenshot({ path: `${output}/empty-origins.png` });
  await page.mouse.click(360, 388);
  for (const y of [486, 521, 556, 591, 626]) await page.mouse.click(76, y + 54);
  await page.mouse.move(1400, 850);
  await page.screenshot({ path: `${output}/empty-problems.png` });
  await page.keyboard.press("Escape");
  await request("set_native_ui", { enabled: false });
  }
  await request("run_for", { durationSeconds: 300 });
  const intersections = (await request("get_intersection_metrics")).intersections;
  let summary;
  for (const id of [38, 447, ...intersections.map(i => i.intersectionId)]) {
    const value = await request("get_intersection_origins", { intersectionId: id });
    if (value.totalPassages > 0) { summary = value; break; }
  }
  assert.ok(summary?.sources.length, "Real turn-entry events must produce at least one upstream source");
  const intersectionId = summary.intersectionId;
  assert.equal(summary.complete, true);
  assert.equal(summary.sources.reduce((sum, source) => sum + source.count, 0), summary.totalPassages);
  assert.ok(Math.abs(summary.sources.reduce((sum, source) => sum + source.share, 0) - 1) < 1e-9);
  assert.ok(summary.sources.every(source => Number.isInteger(source.upstreamIntersectionId) && source.count > 0));
  const before = await request("get_simulation_state");
  await request("set_intersection_origin_visualization", { intersectionId, enabled: true });
  await request("focus_on_intersection", { intersectionId, zoom: 4, padding: { left: 500 } });
  await page.screenshot({ path: `${output}/origins-on.png` });
  await request("zoom_view", { factor: 1.3 });
  await page.mouse.move(1000, 520);
  await page.mouse.down();
  await page.mouse.move(1040, 560, { steps: 8 });
  await page.mouse.up();
  await page.screenshot({ path: `${output}/origins-panned.png` });
  await request("set_intersection_origin_visualization", { enabled: false });
  assert.equal((await request("get_intersection_origins", { intersectionId })).enabled, false);
  await page.screenshot({ path: `${output}/origins-off.png` });
  assert.deepEqual(await request("get_simulation_state"), before, "Query and drawing must not change time, speed or controls");
  for (const windowSeconds of [300, 900, null]) {
    const value = await request("get_intersection_origins", { intersectionId, windowSeconds });
    assert.equal(value.totalPassages, summary.totalPassages);
  }
  const leaseId = "isolated-origins-checkpoint";
  await request("mitigation_begin", { leaseId });
  await request("run_for", { leaseId, durationSeconds: 30 });
  await request("mitigation_cancel", { leaseId });
  assert.deepEqual(await request("get_intersection_origins", { intersectionId }), summary, "Checkpoint restore must also restore origin records");
  if(process.env.TRAFFIC_PI_NATIVE_DEBUG==="1") {
  await request("set_native_ui", { enabled: true });
  await open(intersectionId);
  await page.mouse.click(95, 429);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${output}/native-info.png` });
  const mapClip = { x: 560, y: 120, width: 100, height: 200 };
  await page.mouse.move(1400, 850);
  const nativeOn = await page.screenshot({ clip: mapClip });
  await page.mouse.click(73, 592);
  await page.mouse.move(1400, 850);
  const nativeOff = await page.screenshot({ clip: mapClip });
  assert.notDeepEqual(nativeOff, nativeOn, "Native checkbox must remove actual map geometry");
  await page.screenshot({ path: `${output}/native-origins-off.png` });
  await page.mouse.click(73, 592);
  await page.mouse.move(1400, 850);
  assert.deepEqual(await page.screenshot({ clip: mapClip }), nativeOn, "Re-enabling must restore the same road-aligned geometry");
  await page.mouse.click(150, 538);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.mouse.click(150, 538);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.screenshot({ path: `${output}/native-cumulative.png` });
  await page.mouse.click(486, 338);
  await page.mouse.move(1400, 850);
  assert.deepEqual(await page.screenshot({ clip: mapClip }), nativeOff, "Closing the native panel must clear its origins layer");
  await open(intersectionId);
  // Canvas controls retain their native event keys; use their actual screen positions.
  await page.mouse.click(360, 388);
  for (const [width, height] of [[1719, 889], [1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${output}/problems-${width}.png` });
    await page.mouse.move(230, height * 0.7);
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(25);
    }
    await page.mouse.move(width - 20, height - 40);
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${output}/problems-scrolled-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  await page.mouse.click(486, 338);
  assert.equal((await request("get_simulation_state")).simulationTime, before.simulationTime);
  await open(447);
  await page.mouse.click(95, 388);
  await page.mouse.click(155, 602);
  await page.screenshot({ path: `${output}/native-stop-edit.png` });
  await page.keyboard.press("Escape");
  }
  await writeFile(`${output}/actual-origins.json`, JSON.stringify({ empty, summary }, null, 2));
  assert.deepEqual(errors, []);
  console.log("PASS real passage windows, sources, read-only geometry, camera and checkpoint restoration", { intersectionId, passages: summary.totalPassages, sources: summary.sources.length });
} finally {
  await browser.close();
}
