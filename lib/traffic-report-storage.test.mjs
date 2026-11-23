import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const jiti=createJiti(import.meta.url);
const {createGovernanceReport,trafficReportText}=await jiti.import("./traffic-report.ts");
const {saveCompletedReport,readCompletedReports,validateCompletedReport}=await jiti.import("./traffic-report-storage.ts");
function fixture(){return {id:"task-1",sessionId:"session-1",scenarioId:"city",runId:"run-1",status:"completed",outcome:"advice_only",endedAt:1770000000000,targetRoadId:37,evidence:"无合法措施",message:"建议已形成，未执行验证",candidates:[],diagnosisStart:{collectedAt:"2026-11-01T00:00:00Z",context:{roadId:37,roadName:"长江大桥",simulationTime:28800,randomSeed:42,approaches:[]},state:{population:80004,demandProfile:"30%人员完整行程链 · 种子42"},metrics:{roads:[{roadId:37,name:"长江大桥",queueVehicles:3,meanVehicleSpeedKph:12}]}}};}
test("task report works without detection, pins its source and rejects unfinished outcomes",()=>{
  const task=fixture();const report=createGovernanceReport(task,"重庆");
  assert.equal(report.taskId,task.id);assert.equal(report.source,"diagnosis");assert.match(report.title,/诊断与建议/);assert.match(trafficReportText(report),/未执行独立拥堵检测/);
  const text=trafficReportText(report);task.diagnosisStart.metrics.roads[0].queueVehicles=999;assert.equal(trafficReportText(report),text);
  for(const status of ["running","awaiting_selection","awaiting_decision","cancelled","failed","restoring"])assert.equal(createGovernanceReport({...task,status},"重庆"),null);
  assert.equal(createGovernanceReport({...task,outcome:undefined},"重庆"),null);
  const source={detectionId:"original",metricsCollectedAt:"2026-10-01T00:00:00Z",roads:[],state:{},rule:"原规则",samplingNote:"本次来源"};
  const linked=createGovernanceReport({...task,sourceDetection:source},"重庆");assert.equal(linked.detectionId,"original");assert.equal(linked.source,"detection");
});
test("atomic persistence is idempotent and immutable across concurrent saves and reload",async()=>{
  const root=await mkdtemp(join(tmpdir(),"pi-reports-"));
  try {
    const report=createGovernanceReport(fixture(),"重庆");
    await Promise.all(Array.from({length:5},()=>saveCompletedReport(root,report)));
    const changed={...report,title:"覆盖尝试"};assert.equal((await saveCompletedReport(root,changed)).title,report.title);
    assert.deepEqual(await readCompletedReports(root,"session-1"),[report]);assert.deepEqual(await readCompletedReports(root,"other"),[]);
    assert.equal((await readdir(join(root,".traffic-pi","reports"))).length,1);
    for(const bad of [null,{}, {...report,version:2},{...report,sections:[{title:"a",paragraphs:[123]}]}])assert.throws(()=>validateCompletedReport(bad));
  }finally{await rm(root,{recursive:true,force:true});}
});

test("completed validation report requires finite aligned chronological round samples",()=>{
  const samples=Array.from({length:61},(_,i)=>({simulationTime:28800+i*5,approaches:[],currentStage:null}));
  const task={...fixture(),outcome:undefined,decision:"restore",comparison:{baseline:[],candidate:[],baselineSamples:samples,candidateSamples:structuredClone(samples),startTime:28800,duration:300}};
  assert.ok(createGovernanceReport(task,"重庆"));
  task.comparison.candidateSamples[1].simulationTime=NaN;assert.equal(createGovernanceReport(task,"重庆"),null);
  task.comparison.candidateSamples=structuredClone(samples);task.comparison.startTime=NaN;assert.equal(createGovernanceReport(task,"重庆"),null);
  task.comparison.startTime=28800;task.comparison.baselineSamples=[samples[0],samples[2],samples[1],samples.at(-1)];task.comparison.candidateSamples=structuredClone(task.comparison.baselineSamples);
  assert.equal(createGovernanceReport(task,"重庆"),null);
});
test("report storage rejects symlink escape",async()=>{
  const root=await mkdtemp(join(tmpdir(),"pi-report-link-")),outside=await mkdtemp(join(tmpdir(),"pi-report-out-"));
  try{await mkdir(join(root,".traffic-pi"));await symlink(outside,join(root,".traffic-pi","reports"),"junction");await assert.rejects(saveCompletedReport(root,createGovernanceReport(fixture(),"重庆")),/项目范围/);}
  finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});

test("failed report save stays retryable and only a successful write shows saved",async()=>{
  const {saveGovernanceReport,useGovernanceReports}=await jiti.import("./governance-reports.ts");
  const report=createGovernanceReport({...fixture(),id:"retry-task",sessionId:"retry-session"},"重庆");
  const originalFetch=globalThis.fetch;let attempts=0;
  const status=()=>renderToStaticMarkup(createElement(()=>createElement("span",null,useGovernanceReports(report.sessionId)[0]?.status)));
  globalThis.fetch=async()=>++attempts===1?Response.json({error:"磁盘写入失败"},{status:500}):Response.json({report});
  try {
    await saveGovernanceReport(report);assert.match(status(),/failed/);
    await saveGovernanceReport(report);assert.match(status(),/saved/);
    await saveGovernanceReport(report);assert.equal(attempts,2);
  } finally {globalThis.fetch=originalFetch;}
});
