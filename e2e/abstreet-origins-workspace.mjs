import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141";
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const session = { id: "scene-validation", name: "场景验收", cwd: process.cwd(), projectRoot: process.cwd(), projectKey: process.cwd(), created: "2026-10-25T00:00:00Z", modified: "2026-10-25T00:00:00Z", firstMessage: "场景验收", path: "scene-check.jsonl", messageCount: 1 };
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.log("PAGE", error.stack); });
  page.on("console", message => { if (/panicked|Couldn.t load|Error|Loading .*map|Loading .*scenario/.test(message.text())) console.log(message.text().slice(0,700)); });
  page.on("dialog", dialog => dialog.accept());
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/simulation-demo" || path.startsWith("/api/maplibre/")) return route.continue();
    let json = {};
    if (path === "/api/sessions") json = { sessions: [session], runningSessionIds: [], sessionListVersion: 1 };
    else if (path === "/api/agent/running") json = { sessionIds: [], sessionListVersion: 1 };
    else if (path === `/api/sessions/${session.id}`) json = { info: session, sessionId: session.id, context: { messages: [], entryIds: [], hasMore: false }, tree: [] };
    else if (path === "/api/project-trust") json = { trusted: true, cwd: process.cwd() };
    else if (path === "/api/models") json = { models: {}, modelList: [] };
    else if (path === "/api/worktrees") json = { worktrees: [], isGit: false };
    else if (path === "/api/home") json = { home: process.cwd() };
    else if (path.startsWith("/api/agent/")) json = { state: { isStreaming: false }, success: true, data: [], tools: [], activeTools: [], commands: [] };
    return route.fulfill({ json });
  });
  if (process.env.TRAFFIC_PI_CANDIDATE === "1") for (const file of ["game.js", "game_bg.wasm"]) await page.route(`**/wasm_pkg/${file}`, async route => route.fulfill({ body: await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR || ".next/abstreet-origins-candidate"}/${file}`), contentType: file.endsWith("wasm") ? "application/wasm" : "text/javascript" }));
  await page.goto(`${base}/?session=${session.id}`);
  const work = page.getByRole("region", { name: "交通仿真工作台", exact: true });
  const getFrame = () => page.frames().find(frame => frame.url().includes("abstreet.html"));
  const request = (action, params = {}) => getFrame().evaluate(({action, params}) => window.trafficPi.request(action, params), {action, params});
  const waitReady = async map => {
    console.log("Waiting for actual scene", map);
    await page.waitForFunction(map => { const f = document.querySelector('iframe[title="本地交通仿真"]'); return f?.src.includes(`/scenarios/${map}/`) && f.contentWindow?.trafficPi?.ready; }, map, { timeout: 180000 });
    await work.getByText("控制已就绪", {exact: true}).waitFor({timeout: 180000, state:"attached"});
    console.log("Bridge and UI ready", map);
    const state = await request("get_simulation_state");
    assert.ok(state.map.endsWith(`/maps/${map}.bin`), JSON.stringify(state));
    assert.equal(await page.locator('iframe[title="本地交通仿真"]').count(), 1);
    return state;
  };
  const output = ".next/origins-validation";
  await mkdir(output, { recursive: true });
  const city = await waitReady("yuzhong_core");
  assert.equal(city.paused, true);
  await page.locator(".chat-input-textarea").fill("来源分析验收保留草稿");
  const nativeClick = async (x, y) => {
    const bounds = await work.locator("iframe").boundingBox();
    const width = await getFrame().evaluate(() => innerWidth);
    const scale = bounds.width / width;
    await page.mouse.click(bounds.x + x * scale, bounds.y + y * scale);
  };
  const open = async id => {
    const { width, height } = await getFrame().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await nativeClick(width - 15, height - 45);
    await page.keyboard.press("Control+j");
    await page.keyboard.type(`i${id}`, { delay: 30 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
  };
  const tab = async name => {
    const { width, height } = await getFrame().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const left = width * 0.02;
    await nativeClick(left + ({ info: 65, traffic: 195, problems: 325, origins: width >= 1600 ? 455 : 65 }[name]), height * 0.34 + (name === "origins" && width < 1600 ? 123 : 82));
    await page.waitForTimeout(300);
  };
  await open(447);
  await tab("origins");
  await page.screenshot({ path: `${output}/workspace-empty.png` });
  await page.keyboard.press("Escape");
  await request("run_for", { durationSeconds: 300 });
  const source = await request("get_intersection_origins", { intersectionId: 38 });
  assert.ok(source.totalPassages > 0);
  await open(38);
  await tab("origins");
  for (const [width, height] of [[1719, 889], [1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    await tab("origins");
    await page.screenshot({ path: `${output}/workspace-origins-${width}.png` });
    await tab("problems");
    await page.screenshot({ path: `${output}/workspace-problems-${width}.png` });
  }
  await page.setViewportSize({ width: 1719, height: 889 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Escape");
  await request("set_intersection_origin_visualization", { enabled: true, intersectionId: 38 });
  await work.getByRole("button", { name: "高速公路", exact: true }).click();
  const highway = await waitReady("highway-demo");
  assert.equal(highway.paused, false);
  await assert.rejects(request("get_intersection_origins", { intersectionId: 38 }), /仅支持重庆/);
  await page.waitForTimeout(3000);
  assert.ok((await request("get_simulation_state")).simulationTime > highway.simulationTime);
  await work.getByRole("button", { name: "城市交通", exact: true }).click();
  await waitReady("yuzhong_core");
  const cleared = await request("get_intersection_origins", { intersectionId: 38 });
  assert.equal(cleared.totalPassages, 0);
  assert.equal(cleared.enabled, false);
  assert.equal(await page.locator(".chat-input-textarea").inputValue(), "来源分析验收保留草稿");
  await open(447);
  await tab("info");
  await page.screenshot({ path: `${output}/workspace-info.png` });
  assert.equal(await work.locator("iframe").count(), 1);
  assert.deepEqual(errors, []);
  console.log("PASS actual scaled workspace, three viewports, native tabs, city/highway isolation, draft, scene reset and reduced motion");
} finally { await browser.close(); }
