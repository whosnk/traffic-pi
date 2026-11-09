import assert from "node:assert/strict";
import test from "node:test";
import {createJiti} from "jiti";
const jiti=createJiti(import.meta.url);
const {MitigationExecutor}=await jiti.import("./mitigation-executor.ts");
const {mitigationStore}=await jiti.import("./mitigation-store.ts");
const {meteringCandidates}=await jiti.import("./mitigation.ts");

function fixture({eligible=true,reroute=true,capability=true,badReadback=false}={}) {
  let time=28800,policy=null;const calls=[],saved=new Map();
  const entries=[50,51].map(roadId=>({id:`entry-${roadId}`,roadId,intersectionId:38,name:`入口${roadId}`,laneIds:[1600],observedVehicles:30,storageVehicles:10,occupancy:[.3],eligible,reason:eligible?"观测满足入口控流条件":"观测相关通行少于5辆"}));
  const prepared=entryId=>({entries,simulationTime:time,observationStart:28800,candidates:eligible?[80,60].map(p=>({id:`meter-${entryId??entries[0].id}-${p}`,kind:"entrance_metering",percentage:p,entry:entries.find(e=>e.id===entryId)??entries[0],intervalSeconds:p===80?2.5:3.4,plannedVehiclesPerMinute:p===80?24:60/3.4,affectedRoadIds:[37,50,51]})):[]});
  const meter=()=>policy && {entryId:badReadback?"stale":policy.entryId,simulationTime:time,baseline:policy.baseline,intervalSeconds:policy.intervalSeconds,remainingSeconds:0,admittedVehicles:12,exemptVehicles:1,upstreamQueue:7,occupancy:[.7],protection:false,protectionCount:1,protectionSeconds:4,state:"允许尝试"};
  const request=async(a,p={})=>{
    calls.push([a,p]);
    if(a==="get_simulation_state")return {simulationTime:time,capabilities:["traffic-pi-mitigation-v1","traffic-pi-demand-management-v1",...(capability?["traffic-pi-entrance-metering-v1"]:[])]};
    if(a==="mitigation_begin")saved.set("origin",{time,policy});
    if(a==="mitigation_context")return {roadId:37,roadName:"目标",intersectionId:39,signal:null,targetStages:[],endpoints:[],map:"city",scene:"weekday",randomSeed:42,simulationTime:time,approaches:[37,...(p.entryId?[50,51]:[])].map(roadId=>({roadId,name:`道路${roadId}`,queueVehicles:8,waitingAtIntersection:3,downstreamOccupancy:.7,passedVehicles:time-28800}))};
    if(a==="mitigation_prepare_metering")return prepared(p.entryId);
    if(a==="mitigation_prepare_demand")return {reason:"真实路线检查",simulationTime:time,candidates:[{id:reroute?"route":"delay",kind:reroute?"reroute":"departure_delay",percentage:20,selectedCount:2,eligibleCount:10,affectedRoadIds:[37,50]}]};
    if(a==="mitigation_checkpoint")saved.set(p.name,structuredClone({time,policy}));
    if(["mitigation_restore","mitigation_finish","mitigation_cancel"].includes(a))({time,policy}=structuredClone(saved.get(a==="mitigation_cancel"?"origin":p.name)));
    if(a==="mitigation_finish")policy=null;
    if(a==="mitigation_apply_metering"){const c=prepared().candidates.find(c=>c.id===p.candidateId)??{entry:{id:"entry-51"},intervalSeconds:2.5};policy={entryId:c.entry.id,intervalSeconds:c.intervalSeconds,baseline:p.baseline};return {candidateId:p.candidateId,baseline:p.baseline};}
    if(a==="mitigation_metering_status")return meter();
    if(a==="run_for")time+=p.durationSeconds;
    return {};
  };
  return {request,calls,state:()=>({time,policy})};
}
test("mixed candidates observe 60 seconds without metering, revoke entry authorization and select execution type only on grant",async()=>{
  const f=fixture(),ex=new MitigationExecutor(f.request,async()=>{}),sid="mixed-meter",signal=new AbortController().signal;
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"task-meter",signal);
  let t=mitigationStore.get(sid);assert.equal(t.kind,undefined);assert.equal(t.targetRoadId,37);assert.equal(t.entryId,"entry-50");assert.deepEqual(new Set(t.candidates.map(c=>c.kind)),new Set(["reroute","entrance_metering"]));
  assert.equal(f.state().time,28860);assert.ok(!f.calls.some(([a])=>a==="mitigation_apply_metering"));
  const stale=ex.approve(sid,t.candidates.find(c=>c.kind==="entrance_metering").id);
  await ex.selectEntry(sid,"entry-51");
  await assert.rejects(ex.execute("evaluate_mitigation_plan",stale,sid,"stale",signal),/授权/);
  t=mitigationStore.get(sid);assert.equal(t.selectedId,undefined);assert.equal(t.targetRoadId,37);assert.equal(t.entryId,"entry-51");
  const grant=ex.approve(sid,t.candidates.find(c=>c.kind==="entrance_metering").id);
  await assert.rejects(ex.execute("evaluate_signal_plan",grant,sid,"wrong-tool",signal),/通用治理/);
  await ex.execute("evaluate_mitigation_plan",grant,sid,"eval-meter",signal);
  t=mitigationStore.get(sid);assert.equal(t.kind,"entrance_metering");assert.equal(t.status,"awaiting_decision");
  assert.equal(t.comparison.baselineSamples.length,61);assert.deepEqual(t.baselineSamples.map(s=>s.simulationTime),t.candidateSamples.map(s=>s.simulationTime));
  assert.ok(t.baselineSamples.every(s=>s.metering.baseline));assert.ok(t.candidateSamples.every(s=>!s.metering.baseline));
  assert.ok(!f.calls.some(([a])=>a==="mitigation_apply_demand" || a==="apply_signal_plan"));
  await ex.execute("finalize_mitigation_trial",ex.approve(sid,"keep"),sid,"finish-meter",signal);
  assert.equal(f.state().policy,null);assert.equal(f.state().time,29160);assert.match(mitigationStore.get(sid).message,/控流到此结束/);assert.equal(mitigationStore.get(sid).planApplied,false);
});
test("metering suppresses departure delay; no eligible entry preserves delay fallback",async()=>{
  for(const eligible of [true,false]){
    const f=fixture({eligible,reroute:false}),ex=new MitigationExecutor(f.request,async()=>{}),sid=`meter-fallback-${eligible}`;
    await ex.execute("analyze_congestion_cause",{roadId:37},sid,"fallback",new AbortController().signal);
    assert.ok(mitigationStore.get(sid).candidates.every(c=>eligible?c.kind==="entrance_metering":c.kind==="departure_delay"));
    await ex.cancel();assert.equal(f.state().time,28800);
  }
});
test("missing capability exposes the gap and never fabricates metering candidates",async()=>{
  const f=fixture({capability:false}),ex=new MitigationExecutor(f.request,async()=>{}),sid="meter-old";
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"old",new AbortController().signal);
  assert.match(mitigationStore.get(sid).evidence,/缺少 traffic-pi-entrance-metering-v1/);assert.equal(f.state().time,28800);
  await ex.cancel();
});
test("metering readback mismatch restores origin and cannot reach success",async()=>{
  const f=fixture({badReadback:true}),ex=new MitigationExecutor(f.request,async()=>{}),sid="meter-readback",signal=new AbortController().signal;
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"readback",signal);
  await assert.rejects(ex.execute("evaluate_mitigation_plan",ex.approve(sid,"meter-entry-50-80"),sid,"bad",signal),/读取核对/);
  assert.equal(f.state().time,28800);assert.equal(f.state().policy,null);assert.equal(mitigationStore.get(sid).status,"failed");
});
test("candidate wording reports design rate and upstream cost without invented benefit",()=>{
  const f={candidates:[{id:"x",kind:"entrance_metering",entry:{roadId:50,intersectionId:38,observedVehicles:31,storageVehicles:22},intervalSeconds:2.5,plannedVehiclesPerMinute:24,percentage:80}],entries:[]};
  const c=meteringCandidates(f)[0];assert.match(c.reason,/31 辆/);assert.match(c.impact,/共享车道和上游等待可能增加/);assert.ok(!c.reason.includes("改善"));
});
