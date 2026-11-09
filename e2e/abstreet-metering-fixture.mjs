import assert from "node:assert/strict";
import {chromium} from "playwright";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {resolve} from "node:path";
import {spawnSync} from "node:child_process";

// This isolated border-demand fixture tests the engine; highway governance remains disabled in the workspace.
const surge=process.env.TRAFFIC_PI_METERING_SURGE==="1";
const out=".next/metering-validation";
await mkdir(out,{recursive:true});
let fixture;
if(surge && process.env.TRAFFIC_PI_TEST_CLI){
  const work=resolve(".next/metering-surge-fixture");await mkdir(`${work}/data`,{recursive:true});
  const data=JSON.parse(await readFile("third-party/abstreet/highway/demand.json","utf8"));
  const seed=data.people.find(p=>p.trips[0].origin.Position.latitude>29.702 && p.trips[0].origin.Position.longitude>106.72);
  assert.ok(seed);
  const people=data.people.filter(p=>p.trips[0].departure<28860*10000);
  for(let seconds=28860;seconds<28900;seconds+=.7){const person=structuredClone(seed);person.trips[0].departure=Math.round(seconds*10000);people.push(person);}
  const input=resolve(work,"demand.json");await writeFile(input,JSON.stringify({scenario_name:"motorway",people}));
  const cli=resolve(process.env.TRAFFIC_PI_TEST_CLI);
  const imported=spawnSync(cli,["import-scenario","--input",input,"--map",resolve("third-party/abstreet/web/0.3.49/data/system/cn/chongqing/maps/highway-demo.bin").replaceAll("\\","/")],{cwd:work,encoding:"utf8",maxBuffer:32*1024*1024});
  assert.equal(imported.status,0,imported.stderr+imported.stdout);
  fixture=await readFile(resolve(work,"data/system/cn/chongqing/scenarios/highway-demo/motorway.bin"));
}
if(surge && !fixture)fixture=await readFile(new URL("./fixtures/metering-surge.bin",import.meta.url));
const browser=await chromium.launch({channel:"msedge"});let heartbeat;
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  if(process.env.TRAFFIC_PI_CANDIDATE==="1")for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR??".next/abstreet-metering-candidate"}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
  if(fixture)await page.route("**/scenarios/highway-demo/motorway.bin",route=>route.fulfill({body:fixture,contentType:"application/octet-stream"}));
  await page.goto("http://127.0.0.1:30141/abstreet/abstreet.html?../data/system/cn/chongqing/scenarios/highway-demo/motorway.bin&--time=08:00:00");
  await page.waitForFunction(()=>window.trafficPi?.ready,null,{timeout:180000});
  const call=(action,params={})=>page.evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params:{...params,leaseId:"meter-fixture"}});
  await call("mitigation_begin");heartbeat=setInterval(()=>void call("mitigation_heartbeat").catch(()=>{}),4000);
  const roadId=surge?11:4,context=await call("mitigation_context",{roadId});
  await call("mitigation_metering_observe",{roadId,intersectionId:context.intersectionId});
  await call("run_for",{durationSeconds:60});
  const prepared=await call("mitigation_prepare_metering");
  if(!surge){
    assert.ok(prepared.entries.filter(e=>e.eligible).length>=2);
    const other=prepared.entries.filter(e=>e.eligible).at(-1);
    const changed=await call("mitigation_prepare_metering",{entryId:other.id});assert.equal(changed.candidates[0].entry.id,other.id);
  }
  const original=await call("mitigation_prepare_metering",{entryId:prepared.candidates[0].entry.id});
  const plan=original.candidates.at(-1);
  await call("mitigation_checkpoint",{name:"validation"});
  await call("mitigation_apply_metering",{candidateId:plan.id,baseline:true});
  const sample=async()=>{const values=[];for(let t=0;t<=300;t+=5){if(t)await call("run_for",{durationSeconds:5});values.push(await call("mitigation_metering_status"));}return values;};
  const baseline=await sample();
  await call("mitigation_checkpoint",{name:"baseline_end"});await call("mitigation_restore",{name:"validation"});
  await call("mitigation_apply_metering",{candidateId:plan.id,baseline:false});
  const treatment=await sample(),status=treatment.at(-1);
  assert.deepEqual(baseline.map(s=>s.simulationTime),treatment.map(s=>s.simulationTime));assert.ok(status.admittedVehicles>10);
  assert.ok(treatment.some(s=>s.waitingVehicles>0 && s.remainingSeconds>0));
  const admissions=status.admissions.filter(a=>!a.exempt);
  for(let i=1;i<admissions.length;i++)if(!admissions[i].protection && !admissions[i-1].protection)assert.ok(admissions[i].simulationTime-admissions[i-1].simulationTime>=plan.intervalSeconds-.001);
  if(surge){assert.ok(status.protectionCount>0);assert.ok(status.protectionSeconds>0);assert.ok(treatment.some(s=>s.protection));assert.ok(treatment.some((s,i)=>i>0 && treatment[i-1].protection && !s.protection),"Protection must exit after the source queue drains below60%");}
  await call("mitigation_checkpoint",{name:"candidate_end"});await call("mitigation_finish",{name:"candidate_end"});
  await call("mitigation_begin");assert.equal(await call("mitigation_metering_status"),null);await call("mitigation_cancel");
  await call("run_for",{durationSeconds:20});
  await writeFile(`${out}/${surge?"protection":"isolated"}-trials.json`,JSON.stringify({plan,baseline,treatment}));
  console.log("PASS isolated real metering, queue, spacing, aligned300s trials and keep cleanup",status.admittedVehicles,"protection",status.protectionCount,status.protectionSeconds);
} finally {clearInterval(heartbeat);await browser.close();}
