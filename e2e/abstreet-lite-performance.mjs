import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const phase=process.env.LITE_PHASE ?? "after";
const old=phase==="before";
const browser=await chromium.launch({channel:"msedge"}),runs=[];
await mkdir(".next/lite-performance",{recursive:true});
try {
  for(let i=0;i<3;i++) {
    const context=await browser.newContext();
    const page=await context.newPage({viewport:{width:1440,height:900}});
    if(old)for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${process.env.LITE_BASELINE_DIR ?? ".next/lite-before"}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
    await page.addInitScript(()=>{
      window.longWork=[];
      new PerformanceObserver(list=>{for(const e of list.getEntries())if(e.duration>100)window.longWork.push({start:e.startTime,duration:e.duration});}).observe({type:"longtask",buffered:true});
      for(const name of ["instantiate","instantiateStreaming"]){const original=WebAssembly[name];WebAssembly[name]=async(...args)=>{const result=await original(...args);const instance=result.instance ?? result;window.wasmMemory=instance.exports.memory;return result;};}
    });
    const at=Date.now();
    const path="../data/system/cn/chongqing/scenarios/yuzhong_core/";
    await page.goto(`http://127.0.0.1:30141/abstreet/abstreet.html?${path}${old?"weekday":"weekday-lite"}.bin&--time=08:00:00${old?"":`&--startup-snapshot=${path}weekday-lite-0800.bin`}`);
    await page.waitForFunction(()=>window.trafficPi?.ready,null,{timeout:180000});
    const readyMs=Date.now()-at;
    const req=(action,params={})=>page.evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params});
    const state=await req("get_simulation_state");await req("set_native_ui",{enabled:false});
    const start=await page.evaluate(()=>performance.now());
    await req("run_for",{durationSeconds:60,displaySpeed:5});
    const metrics=await req("get_road_metrics");
    const data=await page.evaluate(start=>({startupLongMs:window.longWork.filter(x=>x.start<start).reduce((s,e)=>s+e.duration,0),runtimeLongMs:window.longWork.filter(x=>x.start>=start).reduce((s,e)=>s+e.duration,0),jsHeapBytes:performance.memory?.usedJSHeapSize,wasmMemoryBytes:window.wasmMemory?.buffer.byteLength}),start);
    runs.push({readyMs,...data,state,sampledActiveVehicles:metrics.roads.reduce((s,r)=>s+r.activeVehicles,0)});
    console.log(phase,i+1,JSON.stringify(runs.at(-1)));
    await writeFile(`.next/lite-performance/${phase}.json`,JSON.stringify(runs,null,2));
    await context.close();
  }
} finally {await browser.close();}
