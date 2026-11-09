import assert from "node:assert/strict";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { createJiti } from "jiti";
const jiti=createJiti(import.meta.url);
const {MitigationExecutor}=await jiti.import("../lib/mitigation-executor.ts");
const {mitigationStore}=await jiti.import("../lib/mitigation-store.ts");
const browser=await chromium.launch({channel:"msedge"});
let heartbeat;
try {
  await mkdir(".next/demand-validation",{recursive:true});
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  if(process.env.TRAFFIC_PI_CANDIDATE==="1")for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR??".next/abstreet-demand-candidate"}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
  const cityUrl="http://127.0.0.1:30141/abstreet/abstreet.html?../data/system/cn/chongqing/scenarios/yuzhong_core/weekday.bin&--time=08:00:00";
  const delayFixtureUrl=cityUrl.replace("yuzhong_core/weekday.bin","highway-demo/motorway.bin");
  await page.goto(process.env.TRAFFIC_PI_DELAY_ONLY==="1"?delayFixtureUrl:cityUrl);
  await page.waitForFunction(()=>window.trafficPi?.ready,null,{timeout:180000});
  let advances=0;
  const request=async(action,params={})=>{
    const result=await page.evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params});
    if(action==="run_for" && ++advances%12===0)console.log("advance",advances,"clock",result.simulationTime??result);
    if(action==="mitigation_restore")console.log("restore",params.name);
    return result;
  };
  const initial=await request("get_simulation_state");assert.ok(initial.capabilities.includes("traffic-pi-demand-management-v1"));
  const leaseId="demand-audit",call=(a,p={})=>request(a,{...p,leaseId});
  if(process.env.TRAFFIC_PI_DELAY_ONLY!=="1") {
  await call("mitigation_begin");heartbeat=setInterval(()=>void call("mitigation_heartbeat").catch(()=>{}),4000);
  const context=await request("mitigation_context",{roadId:37});
  const prepared=await call("mitigation_prepare_demand",{roadId:37,intersectionId:context.intersectionId});
  assert.equal(prepared.candidates[0].kind,"reroute");
  await call("mitigation_checkpoint",{name:"validation"});
  const plan=prepared.candidates.at(-1);
  await call("mitigation_apply_demand",{candidateId:plan.id,baseline:true});
  const before=await call("mitigation_demand_audit");
  await call("run_for",{durationSeconds:20});const replay=await call("mitigation_demand_audit");
  await call("mitigation_restore",{name:"validation"});
  await call("mitigation_apply_demand",{candidateId:plan.id,baseline:true});
  await call("run_for",{durationSeconds:20});assert.deepEqual(await call("mitigation_demand_audit"),replay,"Original versus original must reproduce vehicles, identities, positions and routes");
  await call("mitigation_restore",{name:"validation"});
  await call("mitigation_apply_demand",{candidateId:plan.id,baseline:false});
  assert.deepEqual(await call("mitigation_demand_audit"),before,"Applying policy alone cannot teleport, respawn or change destination");
  await call("run_for",{durationSeconds:.01});
  const changed=await call("mitigation_demand_audit"),changedStatus=await call("mitigation_demand_status");
  assert.equal(changed.tripCount,before.tripCount);assert.deepEqual(changed.trips,before.trips);
  assert.ok(changedStatus.reroutedVehicles>0,"Real in-transit cars must receive a route");
  const unsafe=before.vehicles.filter(v=>v.head.Turn || /ChangingLanes|WaitingToAdvance/.test(v.state));
  assert.ok(unsafe.length>0,"The cohort must include cars waiting for a safe update point");
  for(const vehicle of unsafe)assert.equal(changedStatus.records.find(r=>r.tripId===vehicle.tripId).rerouted,false,"Unsafe cars remain pending instead of being forcibly rerouted");
  for(const record of changedStatus.records.filter(r=>r.rerouted)) {
    const old=before.vehicles.find(v=>v.tripId===record.tripId),now=changed.vehicles.find(v=>v.tripId===record.tripId);
    if(!old || !now)continue;
    assert.equal(now.carId,old.carId);assert.deepEqual(now.destination,old.destination);
    assert.ok(Math.hypot(now.position[0]-old.position[0],now.position[1]-old.position[1])<1,"Safe update preserves continuous position");
    assert.ok(!now.route.some(step=>step.Lane?.road===37),"Updated route must avoid the target road");
    assert.ok(!/WaitingToAdvance|ChangingLanes/.test(old.state),"Unsafe cars cannot be changed");
  }
  await request("focus_on_road",{roadId:37,smooth:false});
  await page.screenshot({path:".next/demand-validation/real-reroute.png"});
  await call("mitigation_cancel");clearInterval(heartbeat);
  assert.equal((await request("get_simulation_state")).simulationTime,initial.simulationTime);
  console.log("PASS actual in-transit rerouting, identity, destination, continuity, safe state and original replay",changedStatus.reroutedVehicles);
  await call("mitigation_begin");
  const unavailable=await request("mitigation_context",{roadId:100});
  assert.equal((await call("mitigation_prepare_demand",{roadId:100,intersectionId:unavailable.intersectionId})).candidates.length,0,"Unavailable parked cars must not become actionable delay candidates");
  await call("mitigation_cancel");
  const executor=new MitigationExecutor(request,async roads=>request("fit_roads",{roadIds:roads,smooth:false}));
  const signal=new AbortController().signal,sid="actual-demand";
  const diagnosis=await executor.execute("analyze_congestion_cause",{roadId:37},sid,"route-trial",signal);
  assert.ok(diagnosis.candidates.some(c=>c.kind==="reroute"));
  const grant=executor.approve(sid,diagnosis.candidates[0].id);
  await executor.execute("evaluate_mitigation_plan",grant,sid,"route-evaluation",signal);
  const comparison=mitigationStore.get(sid).comparison;
  assert.equal(comparison.baselineSamples.length,61);assert.equal(comparison.candidateSamples.length,61);
  assert.deepEqual(comparison.baselineSamples.map(s=>s.simulationTime),comparison.candidateSamples.map(s=>s.simulationTime));
  assert.ok(comparison.candidateSamples.at(-1).demand.reroutedVehicles>0);
  assert.ok(comparison.candidateSamples.at(-1).demand.records.some(record=>record.originalDeparture>=initial.simulationTime && record.rerouted),"Future departures must use a real alternate route too");
  assert.ok(comparison.candidateSamples.at(-1).demand.unfinishedTrips>=0);
  await writeFile(".next/demand-validation/real-route-trials.json",JSON.stringify(comparison));
  await executor.execute("finalize_mitigation_trial",executor.approve(sid,"restore"),sid,"route-restore",signal);
  assert.equal((await request("get_simulation_state")).simulationTime,initial.simulationTime+360);
  console.log("PASS actual route trials 300s + 300s at 5x, cohort costs, aligned samples and baseline-end restore");
  }
  if(process.env.TRAFFIC_PI_ROUTE_ONLY!=="1") {
  // An isolated border-demand fixture has valid cars and no alternate route. The workspace still forbids highway governance.
  if(process.env.TRAFFIC_PI_DELAY_ONLY!=="1"){await page.goto(delayFixtureUrl);await page.waitForFunction(()=>window.trafficPi?.ready,null,{timeout:180000});}
  const delayInitial=await request("get_simulation_state");
  await call("mitigation_begin");heartbeat=setInterval(()=>void call("mitigation_heartbeat").catch(()=>{}),4000);
  const delayContext=await request("mitigation_context",{roadId:0});
  const delayed=await call("mitigation_prepare_demand",{roadId:0,intersectionId:delayContext.intersectionId});
  assert.equal(delayed.candidates[0].kind,"departure_delay");
  await call("mitigation_checkpoint",{name:"validation"});
  const delayPlan=delayed.candidates.at(-1);
  await call("mitigation_apply_demand",{candidateId:delayPlan.id,baseline:false});
  const scheduled=await call("mitigation_demand_status");
  await call("run_for",{durationSeconds:Math.min(...scheduled.records.map(r=>r.originalDeparture))-delayInitial.simulationTime+1});
  assert.ok((await call("mitigation_demand_status")).pendingVehicles>0);
  await call("mitigation_cancel");
  assert.equal((await request("get_simulation_state")).simulationTime,delayInitial.simulationTime);
  await call("mitigation_begin");
  const repeated=await call("mitigation_prepare_demand",{roadId:0,intersectionId:delayContext.intersectionId});
  assert.deepEqual(repeated,delayed,"Cancelled delay must restore cohort, original demand and random state");
  await call("mitigation_checkpoint",{name:"validation"});
  await call("mitigation_apply_demand",{candidateId:delayPlan.id,baseline:true});
  const baselineDelay=[];
  for(let elapsed=0;elapsed<=300;elapsed+=5){if(elapsed)await call("run_for",{durationSeconds:5,displaySpeed:5});baselineDelay.push(await call("mitigation_demand_status"));}
  await call("mitigation_checkpoint",{name:"baseline_end"});
  await call("mitigation_restore",{name:"validation"});
  await call("mitigation_apply_demand",{candidateId:delayPlan.id,baseline:false});
  const originalTrips=await call("mitigation_demand_audit");
  const candidateDelay=[];
  for(let elapsed=0;elapsed<=300;elapsed+=5){if(elapsed)await call("run_for",{durationSeconds:5,displaySpeed:5});candidateDelay.push(await call("mitigation_demand_status"));}
  assert.deepEqual(candidateDelay.map(s=>s.simulationTime),baselineDelay.map(s=>s.simulationTime));
  const delayStatus=await call("mitigation_demand_status"),delayAudit=await call("mitigation_demand_audit");
  assert.ok(delayStatus.postponedVehicles>0);assert.deepEqual(delayAudit.trips,originalTrips.trips);assert.equal(delayStatus.cancelledTrips,0,"Actionable delay cohort must not be cancelled");assert.equal(delayAudit.tripCount,originalTrips.tripCount);
  for(const record of delayStatus.records.filter(r=>r.delayedAt!==null))if(record.releasedAt!==null)assert.ok(record.releasedAt-record.delayedAt>=delayPlan.delaySeconds);
  await call("mitigation_checkpoint",{name:"candidate_end"});
  await call("mitigation_finish",{name:"candidate_end"});clearInterval(heartbeat);
  const end=await request("get_simulation_state");assert.equal(end.paused,delayInitial.paused);assert.equal(end.speedMultiplier,delayInitial.speedMultiplier);
  await request("run_for",{durationSeconds:120});
  await call("mitigation_begin");
  const released=await call("mitigation_demand_status");assert.equal(released.pendingVehicles,0);assert.equal(released.postponedVehicles,delayStatus.postponedVehicles);
  await call("mitigation_cancel");
  await writeFile(".next/demand-validation/real-delay.json",JSON.stringify({delayPlan,delayStatus,released,originalTrips,delayAudit,baselineDelay,candidateDelay}));
  console.log("PASS actual delay fallback, original trip count/identity/schedule retained, once-only delayed release and keep");
  }
  assert.deepEqual(errors,[]);
}finally{clearInterval(heartbeat);await browser.close();}
