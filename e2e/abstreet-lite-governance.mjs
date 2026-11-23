import assert from "node:assert/strict";
import { readFile, mkdir, unlink, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {createHash} from "node:crypto";
const savedFiles=new Set();
const server="http://127.0.0.1:30141";
const actualSessions=(await(await fetch(server+"/api/sessions")).json()).sessions;
const realSession=actualSessions.find(s=>s.cwd?.toLowerCase()===process.cwd().toLowerCase());assert.ok(realSession);
const sessionTag = `congestion-${crypto.randomUUID()}`;
const primarySession = `${sessionTag}-a`;
const client = new Client({ name: "congestion-workspace-check", version: "1" });

const browser = await chromium.launch({ channel: "msedge" });
let page;
try {
  const transport=new StdioClientTransport({ command: process.execPath, args: [resolve("mcp/traffic-demo.mjs")], env: { ...process.env, TRAFFIC_PI_BASE_URL: process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141" } });
  client.onerror=error=>console.error("MCP transport error",error);
  await client.connect(transport);
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const cwd = process.cwd();
  let promptActive=true;
  const sessions = ["a", "b", "empty"].map(id => ({
    id: `${sessionTag}-${id}`, name: `工作区测试 ${id}`, cwd, projectRoot: cwd, projectKey: cwd,
    path: `${cwd}/test-${id}.jsonl`, created: "2026-10-11T00:00:00Z", modified: "2026-10-11T00:00:00Z",
    messageCount: 1, firstMessage: `测试会话 ${id}`,
  }));
  const history = new Map(sessions.map(session => [session.id, [{ role: "user", content: `测试会话 ${session.id}` }]]));
  const tile = await readFile(new URL("../public/icons/icon-192.png", import.meta.url));
  await page.route("https://tile.openstreetmap.org/**", route => route.fulfill({ contentType: "image/png", body: tile }));
  await page.addInitScript(() => {
    window.__trafficStreams = [];
    window.EventSource = class {
      readyState = 1;
      onmessage = null;
      onerror = null;
      constructor(url) {
        this.url = url;
        window.__trafficStreams.push(this);
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "connected", isStreaming: true }) }));
      }
      close() { this.readyState = 2; }
      addEventListener() {}
      removeEventListener() {}
    };
    window.__publishTrafficEvent = (sessionId, event) => {
      const stream = window.__trafficStreams.findLast(source => source.readyState === 1 && source.url.includes(`/api/agent/${sessionId}/events`));
      if (!stream) throw new Error(`No active event stream for ${sessionId}`);
      stream.onmessage({ data: JSON.stringify(event) });
    };
  });
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.startsWith("/api/maplibre/")) return route.continue();
    if (path.startsWith("/api/files/")) return route.fulfill({ json: { type: "text", content: "# 工作区测试文件\n文件预览内容", language: "markdown", path: `${cwd}/README.md` } });
    let json = {};
    if(path==="/api/traffic-reports") {
      const convert=r=>({...r,sessionId:primarySession,taskId:r.taskId.slice(sessionTag.length+1)});
      if(route.request().method()==="POST") {
        const report=route.request().postDataJSON();
        const stored={...report,sessionId:realSession.id,taskId:sessionTag+":"+report.taskId};
        savedFiles.add(process.cwd()+"/.traffic-pi/reports/"+createHash("sha256").update(stored.sessionId+":"+stored.taskId).digest("hex")+".json");
        const response=await fetch(server+"/api/traffic-reports",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(stored)});
        const data=await response.json();return route.fulfill({status:response.status,json:data.report?{report:convert(data.report)}:data});
      }
      const data=await(await fetch(server+"/api/traffic-reports?sessionId="+realSession.id)).json();
      return route.fulfill({json:{reports:data.reports.filter(r=>r.taskId.startsWith(sessionTag+":")).map(convert)}});
    }
    if (path === "/api/sessions") json = { sessions, runningSessionIds: [primarySession], sessionListVersion: 1 };
    else if (path === "/api/agent/running") json = { sessionIds: [primarySession], sessionListVersion: 1 };
    else if (sessions.some(session => path === `/api/sessions/${session.id}`)) {
      const id = path.split("/").at(-1);
      const messages = history.get(id);
      json = { info: sessions.find(s => s.id === id), sessionId: id, filePath: "", totalActiveMs: 0, tree: [], leafId: null,
        context: { messages, entryIds: messages.map((_, i) => `entry-${i}`), oldestEntryId: null, hasMore: false, thinkingLevel: "off", model: null } };
    } else if (path.endsWith("/state")) json = { running: path.includes(primarySession) && promptActive, state: { isStreaming: path.includes(primarySession) && promptActive, isPromptRunning: path.includes(primarySession) && promptActive } };
    else if (path === "/api/models") json = { models: {}, modelList: [] };
    else if (path === "/api/project-trust") json = { trusted: true, cwd };
    else if (path === "/api/worktrees") json = { projectRoot: cwd, projectKey: cwd, worktrees: [], isGit: false };
    else if (path === "/api/home") json = { home: cwd };
    else if (path === "/api/simulation-demo") return route.continue();
    else if (path.startsWith(`/api/agent/${sessionTag}-`) && route.request().method() === "POST") {
      const command = route.request().postDataJSON();
      json = { success: true, data: ["get_tools", "get_commands"].includes(command.type) ? [] : {} };
    }
    else if (path.startsWith(`/api/agent/${sessionTag}-`)) json = { running: path.includes(primarySession) && promptActive, state: { isStreaming: path.includes(primarySession) && promptActive, isPromptRunning: path.includes(primarySession) && promptActive }, tools: [], activeTools: [], commands: [] };
    return route.fulfill({ json });
  });
  await mkdir(".next/demand-validation",{recursive:true});
  if(process.env.TRAFFIC_PI_CANDIDATE==="1")for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR??".next/abstreet-demand-final"}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
  await page.goto(`${process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141"}/?session=${primarySession}`);
  await page.getByRole("region",{name:"交通工作区",exact:true}).waitFor();
  await page.locator(".chat-input-textarea").fill("缓解分析保留草稿");
  await page.waitForFunction(sid=>window.__trafficStreams.some(s=>s.url.includes(`/api/agent/${sid}/events`)&&s.readyState===1),primarySession);
  const emit=event=>page.evaluate(({sid,event})=>window.__publishTrafficEvent(sid,event),{sid:primarySession,event});
  const run=async(name,id,args={})=>{
    console.log("START",name,id);
    promptActive=true;
    await emit({type:"agent_start"});
    await emit({type:"tool_execution_start",toolCallId:id,toolName:`mcp_demo_${name}_abcdef012345`});
    const result=await client.callTool({name,arguments:args,_meta:{trafficPi:{sessionId:primarySession,toolCallId:id}}},undefined,{timeout:1265000});
    await emit({type:"tool_execution_end",toolCallId:id,toolName:`mcp_demo_${name}_abcdef012345`,result,isError:!!result.isError});
    await emit({type:"agent_end"});await emit({type:"agent_settled"});await emit({type:"prompt_done"});
    promptActive=false;
    assert.equal(result.isError,false,JSON.stringify(result));
    console.log("END",name,id);
    return result;
  };


  await mkdir(".next/lite-validation",{recursive:true});
  const detection=await run("detect_congestion","lite-detection-before");
  const detected=detection.structuredContent.result;
  assert.equal(detected.ruleVersion,"queue-v3");
  assert.ok(detected.roads.some(r=>r.roadId===37),"The actual queue on road37 must not be excluded by historical speed");
  console.log("Actual detected queues",JSON.stringify(detected.roads.map(r=>({roadId:r.roadId,queue:r.queueVehicles,historicalSpeed:r.meanVehicleSpeedKph,category:r.category}))));
  await page.screenshot({path:".next/lite-validation/detection-easier.png"});
  await run("analyze_congestion_cause","lite-governance",{roadId:37});
  const panel=page.getByRole("region",{name:"拥堵缓解方案",exact:true});
  const group=panel.getByRole("navigation",{name:"治理措施分组"});
  if(await group.count()) {
    await group.getByRole("button",{name:"路径诱导",exact:true}).click();
    const authorization=page.waitForRequest(r=>r.method()==="POST"&&r.url().includes("/api/agent/"+primarySession)&&r.postData()?.includes("evaluate_mitigation_plan"));
    await panel.getByRole("button",{name:/选择「.*」并验证/}).first().click();
    const text=(await authorization).postDataJSON().message;
    const grant=JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1));
    await run("evaluate_mitigation_plan","lite-governance-evaluate",grant);
    await page.screenshot({path:".next/lite-validation/governance-decision.png"});
    const decisionRequest=page.waitForRequest(r=>r.method()==="POST"&&r.url().includes("/api/agent/"+primarySession)&&r.postData()?.includes("finalize_mitigation_trial"));
    await panel.getByRole("button",{name:/恢复原状态|恢复原配时/}).last().click();
    const decisionText=(await decisionRequest).postDataJSON().message;
    const decision=JSON.parse(decisionText.slice(decisionText.indexOf("{"),decisionText.lastIndexOf("}")+1));
    await run("finalize_mitigation_trial","lite-governance-finalize",decision);
  }
  const reports=page.getByRole("button",{name:"查看治理总报告",exact:true});
  await reports.waitFor();await page.getByText("治理总报告已生成 · 已保存",{exact:true}).waitFor();
  assert.equal(await page.getByRole("dialog").count(),0,"A completed report must not open itself");
  const saved=JSON.parse(await readFile([...savedFiles].at(-1),"utf8"));
  await writeFile(".next/lite-validation/completed-report.json",JSON.stringify(saved,null,2));
  const original=JSON.stringify(saved);
  await run("detect_congestion","lite-detection-after");
  assert.equal(await readFile([...savedFiles].at(-1),"utf8"),original,"New detection must not rewrite the governance report");
  await page.reload();
  await page.getByRole("button",{name:"查看治理总报告",exact:true}).click();
  await page.getByRole("button",{name:/已完成报告/}).waitFor();
  await page.screenshot({path:".next/lite-validation/governance-report.png"});
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"下载 Word",exact:true}).click();
  await(await download).saveAs(".next/lite-validation/governance-report.docx");
  assert.deepEqual(pageErrors,[]);
  console.log("PASS lightweight real MCP/SSE governance, user authorization, automatic immutable report, subsequent detection, refresh and Word export",saved.outcome);
} catch(error) {
  if(page && !page.isClosed())await page.screenshot({path:".next/lite-validation/governance-failure.png"});
  throw error;
} finally {await client.close();await browser.close();for(const file of savedFiles)await unlink(file).catch(()=>{});}
