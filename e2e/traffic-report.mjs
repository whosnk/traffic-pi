import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const sessionTag = `congestion-${crypto.randomUUID()}`;
const primarySession = `${sessionTag}-a`;
const client = new Client({ name: "congestion-workspace-check", version: "1" });

await mkdir(".next/report-validation",{recursive:true});
const browser = await chromium.launch({ channel: "msedge" });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("mcp/traffic-demo.mjs")], env: { ...process.env, TRAFFIC_PI_BASE_URL: process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141" } }));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const cwd = process.cwd();
  const sessions = ["a", "b", "empty"].map(id => ({
    id: `${sessionTag}-${id}`, name: `工作区测试 ${id}`, cwd, projectRoot: cwd, projectKey: cwd,
    path: `${cwd}/test-${id}.jsonl`, created: "2026-10-11T00:00:00Z", modified: "2026-10-11T00:00:00Z",
    messageCount: 1, firstMessage: `测试会话 ${id}`,
  }));
  const history = new Map(sessions.map(session => [session.id, [{ role: "user", content: `测试会话 ${session.id}` }]]));
  let simulationLoads = 0;
  let lastPrompt = "";
  await page.route("**/abstreet/abstreet.html?**", route => {
    if (route.request().method() === "HEAD") return route.continue();
    simulationLoads++;
    return route.fulfill({ contentType: "text/html", body: `<canvas width="1500" height="900"></canvas><script>
    const base={roadId:7,roadName:'测试道路',intersectionId:3,endpoints:[{intersectionId:3,signalised:true,queueVehicles:12}],map:'../data/system/cn/chongqing/maps/yuzhong_core.bin',randomSeed:42,scene:'weekday',simulationTime:28800,targetStages:[0],signal:{intersectionId:3,offsetSeconds:0,currentStage:0,stages:[{index:0,durationSeconds:30,minimumSeconds:10,fixed:true,movements:[{fromRoadId:7,toRoadId:8,protected:true,crosswalk:false}]},{index:1,durationSeconds:30,minimumSeconds:20,fixed:true,movements:[{fromRoadId:8,toRoadId:7,protected:true,crosswalk:false}]}]},approaches:[{roadId:7,name:'测试道路',toIntersectionId:3,queueVehicles:12,currentWaitingSeconds:50,waitingAtIntersection:3,occupancy:.4,downstreamOccupancy:.2,passedVehicles:10},{roadId:8,name:'交叉方向',toIntersectionId:3,queueVehicles:3,currentWaitingSeconds:5,waitingAtIntersection:1,occupancy:.1,downstreamOccupancy:.1,passedVehicles:3}]};
    window.calls=[]; window.stepDelay=8; window.state=structuredClone(base); window.saved=new Map(); window.failAction='';
    window.trafficPi={ready:true,async request(action,p={}){
      window.calls.push({action,params:p}); if(window.failAction===action)throw new Error('测试恢复失败');
      if(action==='get_view_state')return {width:1500,height:900,moving:false,zoom:8,nativeUi:false,anchor:p.roadId!=null?{x:750,y:450}:null};
      if(action==='get_signal_plan')return {...structuredClone(window.state.signal),stageRemainingSeconds:22,simulationTime:window.state.simulationTime};
      if(action==='get_road_metrics')return {roads:[{roadId:7,name:'测试道路',queueVehicles:12,meanVehicleSpeedKph:4},{roadId:8,name:'交叉方向',queueVehicles:8,meanVehicleSpeedKph:5}],simulationTime:window.state.simulationTime};
      if(action==='mitigation_context')return {...structuredClone(window.state),roadId:p.roadId??7};
      if(action==='mitigation_begin')window.saved.set('origin',structuredClone(window.state));
      if(action==='mitigation_checkpoint')window.saved.set(p.name,structuredClone(window.state));
      if(action==='mitigation_restore'||action==='mitigation_cancel'||action==='mitigation_finish')window.state=structuredClone(window.saved.get(action==='mitigation_cancel'?'origin':p.name));
      if(action==='run_for'){window.state.simulationTime+=p.durationSeconds;await new Promise(r=>setTimeout(r,window.stepDelay));}
      if(action==='apply_signal_plan')window.state.signal.stages.forEach((s,i)=>s.durationSeconds=p.stageDurationsSeconds[i]);
      return {map:'../data/system/cn/chongqing/maps/yuzhong_core.bin',randomSeed:42,scene:'weekday',paused:true,speedMultiplier:5,simulationTime:window.state.simulationTime,capabilities:['traffic-pi-ui-v1','traffic-pi-mitigation-v1','traffic-pi-signal-visual-v1']};
    }};
    </script>` });
  });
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
    } else if (path.endsWith("/state")) json = { running: path.includes(primarySession), state: { isStreaming: path.includes(primarySession), isPromptRunning: false } };
    else if (path === "/api/models") json = { models: {}, modelList: [] };
    else if (path === "/api/project-trust") json = { trusted: true, cwd };
    else if (path === "/api/worktrees") json = { projectRoot: cwd, projectKey: cwd, worktrees: [], isGit: false };
    else if (path === "/api/home") json = { home: cwd };
    else if (path === "/api/simulation-demo") return route.continue();
    else if (path.startsWith(`/api/agent/${sessionTag}-`) && route.request().method() === "POST") {
      const command = route.request().postDataJSON();
      if (command.type === "prompt") lastPrompt = command.message;
      json = { success: true, data: ["get_tools", "get_commands"].includes(command.type) ? [] : {} };
    }
    else if (path.startsWith(`/api/agent/${sessionTag}-`)) json = { state: { isStreaming: path.includes(primarySession), isPromptRunning: false }, tools: [], activeTools: [], commands: [] };
    return route.fulfill({ json });
  });
  await page.goto(`${process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141"}/?session=${primarySession}`);
  await page.getByRole("region",{name:"交通工作区",exact:true}).waitFor();
  await page.locator(".chat-input-textarea").fill("缓解分析保留草稿");
  await page.waitForFunction(sid=>window.__trafficStreams.some(s=>s.url.includes(`/api/agent/${sid}/events`)&&s.readyState===1),primarySession);
  const emit=event=>page.evaluate(({sid,event})=>window.__publishTrafficEvent(sid,event),{sid:primarySession,event});
  const run=async(name,id,args={})=>{
    await emit({type:"agent_start"});
    await emit({type:"tool_execution_start",toolCallId:id,toolName:`mcp_demo_${name}_abcdef012345`});
    const result=await client.callTool({name,arguments:args,_meta:{trafficPi:{sessionId:primarySession,toolCallId:id}}},undefined,{timeout:305000});
    await emit({type:"tool_execution_end",toolCallId:id,toolName:`mcp_demo_${name}_abcdef012345`,result,isError:!!result.isError});
    await emit({type:"agent_end"});await emit({type:"agent_settled"});await emit({type:"prompt_done"});
    assert.equal(result.isError,false,JSON.stringify(result));
    return result;
  };

  const entry=page.getByRole("button",{name:"生成分析报告",exact:true});
  const preview=page.getByRole("dialog",{name:"交通分析报告",exact:true});
  const close=async()=>{await preview.getByRole("button",{name:"关闭报告预览"}).click();await preview.waitFor({state:"hidden"});};
  await entry.waitFor();
  assert.equal(await entry.evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(35, 126, 119)","Report entry must remain visibly teal despite shared workspace styles");
  const frame=await page.frameLocator('iframe[title="本地交通仿真"]').locator("canvas").waitFor().then(()=>page.frames().find(f=>f.url().includes("abstreet.html")));
  const originalCalls=await frame.evaluate(()=>window.calls.length);
  await entry.click();await preview.getByText("先完成一次拥堵检测，即可生成报告").waitFor();
  assert.equal(await preview.getByRole("button",{name:"下载 Word",exact:true}).isDisabled(),true);
  await page.screenshot({path:".next/report-validation/empty.png"});
  await preview.press("Escape");await preview.waitFor({state:"hidden"});assert.ok(await entry.evaluate(el=>el===document.activeElement));
  const mutations=await frame.evaluate(n=>window.calls.slice(n).filter(c=>["run_for","pause","resume","set_speed","apply_signal_plan"].includes(c.action)),originalCalls);assert.deepEqual(mutations,[]);
  await run("detect_congestion","report-detection");
  await entry.click();await preview.getByText("1. 结论概览",{exact:true}).waitFor();
  await preview.getByText("本轮尚无明确关联的溯源记录，不能仅凭排队和历史平均车速确定原因。",{exact:true}).waitFor();
  const textBefore=await preview.locator("article").innerText();
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  await preview.getByRole("button",{name:"复制正文",exact:true}).click();await preview.getByRole("status").filter({hasText:"报告正文已复制"}).waitFor();
  assert.ok((await page.evaluate(()=>navigator.clipboard.readText())).includes("测试道路"));
  const download=page.waitForEvent("download");await preview.getByRole("button",{name:"下载 Word",exact:true}).click();
  const doc=await download;assert.ok(doc.suggestedFilename().endsWith(".docx"));await doc.saveAs(".next/report-validation/detection.docx");
  assert.ok((await readFile(".next/report-validation/detection.docx")).subarray(0,2).equals(Buffer.from("PK")));
  await frame.evaluate(()=>{window.state.approaches[0].queueVehicles=77;});
  assert.equal(await preview.locator("article").innerText(),textBefore,"Preview remains a snapshot while engine changes");
  await close();
  const inputs=await page.locator(".chat-input-textarea").inputValue();assert.equal(inputs,"缓解分析保留草稿");assert.equal(simulationLoads,1);
  await page.getByRole("region",{name:"道路详情",exact:true}).getByRole("button",{name:"分析缓解方案",exact:true}).click();
  await run("analyze_congestion_cause","report-governance",{roadId:7});
  await page.locator('[aria-label="拥堵缓解方案"]').press("Escape");
  await entry.click();await preview.getByText(/等待选择方案/).first().waitFor();
  await preview.getByText(/目标方向可能受信号等待影响|可能原因|本轮观察/).first().waitFor();
  const linkedText=await preview.locator("article").innerText();assert.ok(!linkedText.includes("本轮尚无明确关联的溯源记录"));assert.ok(linkedText.includes("尚未选择并确认执行方案"));
  await close();
  await page.getByRole("region",{name:"技能执行流程",exact:true}).getByRole("button",{name:"查看方案",exact:true}).click();
  const governance=page.locator('[aria-label="拥堵缓解方案"]');
  await governance.getByRole("button",{name:"选择「小幅调整」并验证",exact:true}).click();
  await page.waitForTimeout(150);const grant=JSON.parse(lastPrompt.slice(lastPrompt.indexOf('{'),lastPrompt.lastIndexOf('}')+1));
  await run("evaluate_mitigation_plan","report-evaluation",grant);
  await governance.press("Escape");
  await entry.click();await preview.getByText(/最终决策尚未确认/).waitFor();
  await preview.getByText("5. 验证效果与决策",{exact:true}).waitFor();
  for(const [width,height] of [[1719,889],[1440,900],[1280,720],[640,800]]){
    await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:"reduce"});
    const bounds=await preview.boundingBox();assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width&&bounds.y+bounds.height<=height);
    const footer=await preview.getByRole("button",{name:"下载 Word",exact:true}).boundingBox();assert.ok(footer.y+footer.height<=height);
    await page.screenshot({path:`.next/report-validation/preview-${width}.png`});
  }
  const decisionDownload=page.waitForEvent("download");await preview.getByRole("button",{name:"下载 Word",exact:true}).click();await (await decisionDownload).saveAs(".next/report-validation/comparison.docx");
  await close();await page.setViewportSize({width:1440,height:900});
  await page.getByRole("region",{name:"技能执行流程",exact:true}).getByRole("button",{name:"查看对比",exact:true}).click();
  await governance.getByRole("button",{name:"恢复原配时",exact:true}).click();await page.waitForTimeout(150);
  const decision=JSON.parse(lastPrompt.slice(lastPrompt.indexOf('{'),lastPrompt.lastIndexOf('}')+1));await run("finalize_mitigation_trial","report-final",decision);await governance.press("Escape");
  await entry.click();await preview.getByText(/最终选择：恢复原状态轮结束状态/).waitFor();await close();
  await page.screenshot({path:".next/report-validation/entry-1440.png"});
  assert.equal(simulationLoads,1);assert.equal(await page.locator(".chat-input-textarea").inputValue(),"缓解分析保留草稿");
  // A new scene/run must not export the previous batch as its own report.
  page.once("dialog",d=>d.accept());await page.getByRole("button",{name:"高速公路",exact:true}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('button[aria-pressed="true"]')].some(button=>button.textContent.includes("高速公路")));
  await entry.click();await preview.getByText(/当前高速场景提供车辆运行演示/).waitFor();await close();
  assert.equal(await page.locator('iframe[title="本地交通仿真"]').count()<=1,true);
  assert.deepEqual(pageErrors,[]);console.log("PASS report entry, empty state, detection, linked governance, user decision, snapshot, copy, real DOCX, 4 viewports, Escape, scene isolation, draft and instance preservation");
} finally {await client.close();await browser.close();}
