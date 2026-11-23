import { useSyncExternalStore } from "react";
import type { MitigationTask } from "./mitigation-store";
import { createGovernanceReport, type TrafficReport } from "./traffic-report";
import { abstreetScenarios } from "./traffic-scenarios";

type SavedReport = { report: TrafficReport; status: "saving" | "saved" | "failed"; error?: string };
const reports = new Map<string,SavedReport>();
const listeners = new Set<()=>void>();
const emit = () => { for(const listener of listeners)listener(); };
export async function saveGovernanceReport(report: TrafficReport) {
  const key=`${report.sessionId}:${report.taskId}`;
  if(reports.get(key)?.status==="saving" || reports.get(key)?.status==="saved")return;
  reports.set(key,{report:structuredClone(report),status:"saving"});emit();
  try {
    const response=await fetch("/api/traffic-reports",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(report)});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error || "报告保存失败");
    reports.set(key,{report:data.report,status:"saved"});
  } catch(error) {reports.set(key,{report,status:"failed",error:String(error)});}
  emit();
}
export function completeGovernanceReport(task: MitigationTask) {
  const report=createGovernanceReport(task,abstreetScenarios.find(s=>s.id===task.scenarioId)?.name ?? task.scenarioId ?? "交通仿真");
  if(report)void saveGovernanceReport(report);
}
export async function loadGovernanceReports(sessionId: string) {
  const response=await fetch(`/api/traffic-reports?sessionId=${encodeURIComponent(sessionId)}`);
  const data=await response.json();
  if(!response.ok)throw new Error(data.error || "读取历史报告失败");
  for(const report of (data.reports ?? []) as TrafficReport[])reports.set(`${report.sessionId}:${report.taskId}`,{report,status:"saved"});
  emit();
}
let revision=0;
const subscribe=(listener:()=>void)=>{const update=()=>{revision++;listener();};listeners.add(update);return()=>{listeners.delete(update);};};
export function useGovernanceReports(sessionId: string | null) {
  useSyncExternalStore(subscribe,()=>revision,()=>0);
  return [...reports.values()].filter(r=>r.report.sessionId===sessionId).sort((a,b)=>b.report.generatedAt.localeCompare(a.report.generatedAt));
}
