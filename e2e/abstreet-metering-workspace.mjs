import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const sessionTag = `congestion-${crypto.randomUUID()}`;
const primarySession = `${sessionTag}-a`;
const client = new Client({ name: "congestion-workspace-check", version: "1" });

const browser = await chromium.launch({ channel: "msedge" });
let page;
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("mcp/traffic-demo.mjs")], env: { ...process.env, TRAFFIC_PI_BASE_URL: process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141" } }));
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
  await mkdir(".next/metering-validation",{recursive:true});
  if(process.env.TRAFFIC_PI_CANDIDATE==="1")for(const file of ["game.js","game_bg.wasm"])await page.route(`**/wasm_pkg/${file}`,async route=>route.fulfill({body:await readFile(`${process.env.TRAFFIC_PI_CANDIDATE_DIR??".next/abstreet-metering-candidate"}/${file}`),contentType:file.endsWith("wasm")?"application/wasm":"text/javascript"}));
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
    const result=await client.callTool({name,arguments:args,_meta:{trafficPi:{sessionId:primarySession,toolCallId:id}}},undefined,{timeout:305000});
    await emit({type:"tool_execution_end",toolCallId:id,toolName:`mcp_demo_${name}_abcdef012345`,result,isError:!!result.isError});
    await emit({type:"agent_end"});await emit({type:"agent_settled"});await emit({type:"prompt_done"});
    promptActive=false;
    assert.equal(result.isError,false,JSON.stringify(result));
    console.log("END",name,id);
    return result;
  };

  const advice=run("analyze_congestion_cause","real-demand-advice",{roadId:100});
  await page.waitForFunction(()=>document.querySelector('iframe[title="本地交通仿真"]')?.contentWindow?.trafficPi?.ready,null,{timeout:180000});
  const frame=page.frames().find(f=>f.url().includes("abstreet.html"));
  const request=(action,params={})=>frame.evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params});

  const state=await request("get_simulation_state");assert.ok(state.capabilities.includes("traffic-pi-demand-management-v1"));
  await advice;
  const panel=page.getByRole("region",{name:"拥堵缓解方案",exact:true});
  await page.getByRole("region",{name:"技能执行流程",exact:true}).getByRole("button",{name:"查看诊断",exact:true}).click();
  await panel.getByRole("heading",{name:"建议已形成 · 未执行验证",exact:true}).waitFor();
  assert.equal((await request("get_simulation_state")).simulationTime,state.simulationTime);
  await run("analyze_congestion_cause","real-meter-ui",{roadId:37});
  const readyTime=(await request("get_simulation_state")).simulationTime;
  assert.equal(readyTime,state.simulationTime+60);
  await panel.getByRole("navigation",{name:"治理措施分组"}).getByRole("button",{name:"入口控流",exact:true}).click();
  await panel.getByRole("heading",{name:"入口控流 · 真实计量放行",exact:true}).waitFor();
  assert.equal(await panel.getByRole("region",{name:"实时信号状态",exact:true}).count(),0);
  await panel.getByRole("button",{name:"预览「入口控流 · 2.5秒间隔」",exact:true}).click();
  await panel.getByText("预览 · 未应用",{exact:false}).first().waitFor();
  assert.equal((await request("get_simulation_state")).simulationTime,readyTime);
  for(const [width,height] of [[1719,889],[1440,900],[1280,720],[640,800]]){
    await page.setViewportSize({width,height});await page.waitForTimeout(300);
    if(!await panel.isVisible())await page.getByRole("region",{name:"技能执行流程",exact:true}).getByRole("button",{name:"查看方案",exact:true}).click();
    await page.screenshot({path:`.next/metering-validation/workspace-${width}.png`});
    const choose=await panel.getByRole("button",{name:"选择「入口控流 · 2.5秒间隔」并验证",exact:true}).boundingBox();
    assert.ok(choose && choose.y+choose.height<=height,"User authorization must be visible");
    assert.equal(await panel.locator("footer").getByRole("button",{name:/选择.*并验证/}).count(),2,"Only current measure has two grants");
    assert.equal(await page.locator('iframe[title="本地交通仿真"]').count(),1);
  }
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:"reduce"});
  const promptRequest=page.waitForRequest(r=>r.method()==="POST"&&r.url().includes(`/api/agent/${primarySession}`)&&r.postData()?.includes('evaluate_mitigation_plan'));
  await panel.getByRole("button",{name:"选择「入口控流 · 2.5秒间隔」并验证",exact:true}).click();
  const prompt=(await promptRequest).postDataJSON().message;
  const grant=JSON.parse(prompt.slice(prompt.indexOf('{'),prompt.lastIndexOf('}')+1));
  const evaluation=run("evaluate_mitigation_plan","demand-visible-trial",grant).then(v=>v,e=>e);
  await panel.getByRole("button",{name:"暂停观察",exact:true}).click();
  const workflow=page.getByRole("region",{name:"技能执行流程",exact:true});
  await workflow.getByRole("status").filter({hasText:/已暂停观察/}).waitFor();
  await page.screenshot({path:".next/metering-validation/workspace-paused.png"});
  const trialState=await request("mitigation_metering_status",{leaseId:"real-meter-ui"});
  assert.ok(trialState && trialState.baseline);
  await panel.getByRole("button",{name:"继续验证",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="执行阶段"] [aria-current="step"]')?.textContent.includes("治理方案验证"),null,{timeout:180000});
  await panel.getByRole("button",{name:"暂停观察",exact:true}).click();
  await workflow.getByRole("status").filter({hasText:/已暂停观察/}).waitFor();
  await page.screenshot({path:".next/metering-validation/workspace-candidate.png"});
  assert.ok((await request("mitigation_metering_status",{leaseId:"real-meter-ui"})).baseline===false);
  await panel.getByRole("button",{name:"取消任务并恢复",exact:true}).click();
  await evaluation;
  await workflow.getByRole("status").filter({hasText:/任务已取消/}).waitFor();
  assert.equal((await request("get_simulation_state")).simulationTime,state.simulationTime);
  assert.equal(await page.locator(".chat-input-textarea").inputValue(),"缓解分析保留草稿");
  assert.deepEqual(pageErrors,[]);
  console.log("PASS real metering workspace MCP/SSE, map preview, authorization, pause, cancel and visible footer at1719/1440/1280/640");
} catch(error) {
  if(page && !page.isClosed())await page.screenshot({path:".next/metering-validation/workspace-failure.png"});
  throw error;
} finally {await client.close();await browser.close();}
