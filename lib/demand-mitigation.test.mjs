import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti=createJiti(import.meta.url);
const {MitigationExecutor}=await jiti.import("./mitigation-executor.ts");
const {mitigationStore}=await jiti.import("./mitigation-store.ts");
const {mitigationTool}=await jiti.import("./mitigation.ts");

function fixture(kind="reroute") {
  let time=28800,policy=null;const saved=new Map(),calls=[];
  const status=()=>policy && ({kind,simulationTime:time,selectedVehicles:4,reroutedVehicles:!policy.baseline && kind==="reroute"?2:0,postponedVehicles:!policy.baseline && kind==="departure_delay"?4:0,releasedVehicles:!policy.baseline && kind==="departure_delay" && time>=28920?3:0,pendingVehicles:!policy.baseline && kind==="departure_delay"?1:0,skippedVehicles:0,completedTrips:1,unfinishedTrips:3,extraDistanceMeters:!policy.baseline && kind==="reroute"?500:0,departureWaitingVehicleSeconds:!policy.baseline && kind==="departure_delay"?420:0});
  const request=async(action,p={})=>{
    calls.push([action,p]);
    if(action==="get_simulation_state")return {capabilities:["traffic-pi-mitigation-v1","traffic-pi-demand-management-v1"],simulationTime:time,paused:true,speedMultiplier:1};
    if(action==="mitigation_context")return {roadId:37,roadName:"重庆长江大桥",intersectionId:39,endpoints:[],map:"city",scene:"weekday",randomSeed:42,simulationTime:time,targetStages:[],signal:null,approaches:[{roadId:37,name:"目标道路",toIntersectionId:39,queueVehicles:10,currentWaitingSeconds:20,waitingAtIntersection:2,occupancy:1,downstreamOccupancy:1,passedVehicles:time-28800}]};
    if(action==="mitigation_begin")saved.set("origin",{time,policy});
    if(action==="mitigation_prepare_demand")return {reason:kind==="none"?"无合法绕行且无后续相关需求":"引擎已检查合法路线及后续需求",simulationTime:time,candidates:kind==="none"?[]:[{id:`${kind}-20`,kind,percentage:20,delaySeconds:kind==="departure_delay"?60:0,eligibleCount:20,selectedCount:4,affectedRoadIds:[37,7],originalRoadIds:[37],alternativeRoadIds:[7]}]};
    if(action==="mitigation_checkpoint")saved.set(p.name,structuredClone({time,policy}));
    if(action==="mitigation_restore" || action==="mitigation_cancel" || action==="mitigation_finish")({time,policy}=structuredClone(saved.get(action==="mitigation_cancel"?"origin":p.name)));
    if(action==="mitigation_apply_demand"){policy={baseline:p.baseline};return {candidateId:p.candidateId,baseline:p.baseline,status:status()};}
    if(action==="mitigation_demand_status")return status();
    if(action==="run_for")time+=p.durationSeconds;
    return {};
  };
  return {request,calls,state:()=>({time,policy})};
}
for(const kind of ["reroute","departure_delay"])test(`${kind}: same target, explicit authorization, aligned cohort samples and endpoint decision`,async()=>{
  const f=fixture(kind),ex=new MitigationExecutor(f.request,async()=>{}),sid=`demand-${kind}`,signal=new AbortController().signal;
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"task",signal);
  assert.equal(mitigationStore.get(sid).kind,kind);assert.equal(mitigationStore.get(sid).targetRoadId,37);
  assert.equal(f.calls.some(([a])=>a==="apply_signal_plan" || a==="run_for"),false);
  const grant=ex.approve(sid,`${kind}-20`);
  await assert.rejects(ex.execute("evaluate_signal_plan",grant,sid,"legacy",signal),/通用治理/);
  await assert.rejects(ex.execute("evaluate_mitigation_plan",{...grant,approvalToken:"invented"},sid,"wrong",signal),/授权/);
  await ex.execute("evaluate_mitigation_plan",grant,sid,"evaluate",signal);
  const task=mitigationStore.get(sid);assert.equal(task.status,"awaiting_decision");assert.equal(task.comparison.baselineSamples.length,61);assert.equal(task.comparison.candidateSamples.length,61);
  assert.deepEqual(task.comparison.baselineSamples.map(s=>s.simulationTime),task.comparison.candidateSamples.map(s=>s.simulationTime));
  assert.equal(task.comparison.baselineSamples.at(-1).demand.extraDistanceMeters,0);
  assert.equal(task.comparison.candidateSamples.at(-1).demand.unfinishedTrips,3);
  assert.equal(f.calls.filter(([a])=>a==="mitigation_apply_demand").length,2);
  const decision=ex.approve(sid,"restore");await ex.execute("finalize_mitigation_trial",decision,sid,"finish",signal);
  assert.equal(f.state().time,29100);assert.equal(f.state().policy.baseline,true);assert.equal(mitigationStore.get(sid).status,"completed");
});
test("no actionable vehicles yields advice only without trial advancement or automatic target changes",async()=>{
  const f=fixture("none"),ex=new MitigationExecutor(f.request,async()=>{}),sid="demand-none";
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"none",new AbortController().signal);
  const task=mitigationStore.get(sid);assert.equal(task.outcome,"advice_only");assert.equal(task.status,"completed");assert.equal(task.targetRoadId,37);assert.equal(task.candidates.length,0);
  assert.ok(!f.calls.some(([a])=>a==="run_for" || a==="mitigation_apply_demand"));assert.throws(()=>ex.approve(sid,"anything"));
});
test("demand readback mismatch rolls back origin and cannot show decision",async()=>{
  const f=fixture(),request=async(a,p)=>a==="mitigation_demand_status"?null:f.request(a,p),ex=new MitigationExecutor(request,async()=>{}),sid="demand-mismatch",signal=new AbortController().signal;
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"bad",signal);
  await assert.rejects(ex.execute("evaluate_mitigation_plan",ex.approve(sid,"reroute-20"),sid,"eval",signal),/读取核对/);
  assert.equal(f.state().time,28800);assert.equal(mitigationStore.get(sid).status,"failed");
});
test("generic MCP tools keep their complete runtime names",()=>{
  assert.equal(mitigationTool("mcp_demo_finalize_mitigation_trial_abcdef012345"),"finalize_mitigation_trial");
  assert.equal(mitigationTool("mcp_demo_evaluate_mitigation_plan_abcdef012345"),"evaluate_mitigation_plan");
});

test("tool results keep comparison metrics without duplicating curves or per-trip audits",async()=>{
  const f=fixture(),sid="demand-compact",signal=new AbortController().signal;
  const ex=new MitigationExecutor(async(a,p)=>{
    const value=await f.request(a,p);
    return a==="mitigation_demand_status"?{...value,records:Array.from({length:1000},()=>({tripId:1,originalDeparture:28800}))}:value;
  },async()=>{});
  await ex.execute("analyze_congestion_cause",{roadId:37},sid,"compact",signal);
  const result=await ex.execute("evaluate_mitigation_plan",ex.approve(sid,"reroute-20"),sid,"evaluate",signal);
  const task=mitigationStore.get(sid);
  assert.equal(task.baselineSamples.length,61);assert.equal(task.baselineSamples[0].approaches.length,1);
  assert.equal(task.baselineSamples[0].demand.records,undefined);
  assert.deepEqual(result.comparison.baseline,task.comparison.baseline);
  assert.equal(result.comparison.candidateSamples.length,61);
  assert.equal(result.comparison.candidateSamples[0].approaches.length,0);
  assert.equal(result.comparison.candidateSamples.at(-1).demand.unfinishedTrips,3);
  assert.ok(Buffer.byteLength(JSON.stringify(result))<100000);
  await ex.cancel();
});
