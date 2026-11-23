import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const base="third-party/abstreet/web/0.3.49";
const data="../data/system/cn/chongqing/scenarios/yuzhong_core/";
const candidate=process.env.TRAFFIC_PI_CANDIDATE_DIR;
const hash=async path=>createHash("sha256").update(await readFile(path)).digest("hex");
const browser=await chromium.launch({channel:"msedge"});
try {
  const page=await browser.newPage({viewport:{width:1500,height:900}});
  if(candidate)for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${candidate}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
  page.on("pageerror",error=>console.error(error.message));
  const url=`http://127.0.0.1:30141/abstreet/abstreet.html?${data}weekday-lite.bin&--time=08:00:00`;
  await page.goto(url);
  await page.waitForFunction(()=>window.trafficPi?.ready,null,{timeout:180000});
  const request=(action,params={})=>page.evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params});
  const state=await request("get_simulation_state");
  assert.equal(state.simulationTime,28800);assert.equal(state.paused,true);assert.equal(state.scene,"weekday-lite");assert.equal(state.population,80004);
  const metrics=await request("get_road_metrics");
  const snapshot=`${base}/data/system/cn/chongqing/scenarios/yuzhong_core/weekday-lite-0800.bin`;
  const bytes=await page.evaluate(async()=>{
    const bytes=await window.trafficPi.request("export_startup_snapshot");
    let text="";for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));
    return btoa(text);
  });
  await writeFile(snapshot,Buffer.from(bytes,"base64"));
  const manifest={version:1,demandVersion:"weekday-lite-v1-seed42",seed:42,time:28800,retention:.3,people:80004,trips:160008,originalPeople:266683,originalTrips:533366,map:state.map,demand:`${data}weekday-lite.bin`,snapshot:`${data}weekday-lite-0800.bin`,engineHash:await hash(`${candidate??base+"/abstreet/wasm_pkg"}/game_bg.wasm`),mapHash:await hash(`${base}/data/system/cn/chongqing/maps/yuzhong_core.bin`),demandHash:await hash(`${base}/data/system/cn/chongqing/scenarios/yuzhong_core/weekday-lite.bin`),snapshotHash:await hash(snapshot),state};
  await writeFile(snapshot+".json",JSON.stringify(manifest,null,2));
  await page.goto(`${url}&--startup-snapshot=${data}weekday-lite-0800.bin`);
  await page.waitForFunction(()=>window.trafficPi?.ready || window.trafficPi?.error,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>window.trafficPi.error),undefined);
  assert.deepEqual(await request("get_simulation_state"),state);
  assert.deepEqual(await request("get_road_metrics"),metrics);
  console.log(JSON.stringify({snapshotBytes:Buffer.from(bytes,"base64").length,manifest,snapshotMatchesNormalInitialization:true}));
} finally {await browser.close();}
