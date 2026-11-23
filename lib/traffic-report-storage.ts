import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile, readFile, readdir, link, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { isExistingPathWithinRoots } from "./path-security";
import type { TrafficReport } from "./traffic-report";

export function validateCompletedReport(value: unknown): asserts value is TrafficReport {
  const r=value as TrafficReport;
  if(!r || r.version!==1 || typeof r.taskId!=="string" || !r.taskId || r.taskId.length>256 || typeof r.sessionId!=="string" || !r.sessionId || r.sessionId.length>256 || typeof r.scenarioId!=="string" || !r.scenarioId || typeof r.runId!=="string" || !r.runId || !["validated","advice_only"].includes(r.outcome ?? "") || !["detection","diagnosis"].includes(r.source ?? "") || !Number.isFinite(Date.parse(r.generatedAt)) || typeof r.title!=="string" || !Array.isArray(r.sections) || !r.sections.length || r.sections.length>30 || JSON.stringify(r).length>2000000)throw new Error("完成报告格式不合法");
  for(const s of r.sections) {
    if(!s || typeof s.title!=="string" || !Array.isArray(s.paragraphs) || s.paragraphs.some(p=>typeof p!=="string") || (s.tables!==undefined && (!Array.isArray(s.tables) || s.tables.some(t=>!t || !Array.isArray(t.headers) || t.headers.some(h=>typeof h!=="string") || !Array.isArray(t.rows) || t.rows.some(row=>!Array.isArray(row) || row.some(c=>typeof c!=="string"))))))throw new Error("报告正文格式不合法");
  }
  if(r.outcome==="validated" && !["keep","restore"].includes(r.decision??""))throw new Error("治理报告缺少已确认决策");
}
function checkedDirectory(root: string) {
  const directory=join(root,".traffic-pi","reports");
  let parent=directory;
  while(!existsSync(parent))parent=dirname(parent);
  if(!isExistingPathWithinRoots(parent,new Set([root])))throw new Error("报告路径超出项目范围");
  return directory;
}
export async function saveCompletedReport(root: string, report: TrafficReport) {
  validateCompletedReport(report);
  const directory=checkedDirectory(root);
  await mkdir(directory,{recursive:true});
  checkedDirectory(root);
  const key=createHash("sha256").update(`${report.sessionId}:${report.taskId}`).digest("hex");
  const target=join(directory,`${key}.json`), temporary=join(directory,`.${key}-${randomUUID()}.tmp`);
  await writeFile(temporary,JSON.stringify(report),{flag:"wx"});
  try {await link(temporary,target);} catch(error) {if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
  finally {await unlink(temporary);}
  if(!isExistingPathWithinRoots(target,new Set([root])))throw new Error("报告路径超出项目范围");
  const saved=JSON.parse(await readFile(target,"utf8"));validateCompletedReport(saved);return saved;
}
export async function readCompletedReports(root: string, sessionId: string) {
  const directory=checkedDirectory(root);
  if(!existsSync(directory))return [];
  const reports:TrafficReport[]=[];
  for(const name of await readdir(directory)) {
    if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
    const file=join(directory,name);
    if(!isExistingPathWithinRoots(file,new Set([root])))throw new Error("报告路径超出项目范围");
    const report=JSON.parse(await readFile(file,"utf8"));validateCompletedReport(report);
    if(report.sessionId===sessionId)reports.push(report);
  }
  return reports.sort((a,b)=>b.generatedAt.localeCompare(a.generatedAt));
}
