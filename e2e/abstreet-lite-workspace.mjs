import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const browser=await chromium.launch({channel:"msedge"});
const output=".next/lite-validation";
await mkdir(output,{recursive:true});
const session={id:`lite-ui-${crypto.randomUUID()}`,name:"轻量工作台验收",cwd:process.cwd(),projectRoot:process.cwd(),projectKey:process.cwd(),created:new Date().toISOString(),modified:new Date().toISOString(),firstMessage:"界面验收",path:"lite-ui-check.jsonl",messageCount:1};
let page;
try {
  page=await browser.newPage({viewport:{width:1719,height:889}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("dialog",dialog=>dialog.accept());
  await page.route("**/api/**",route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/api/simulation-demo" || path.startsWith("/api/maplibre/"))return route.continue();
    let json={};
    if(path==="/api/sessions")json={sessions:[session],runningSessionIds:[],sessionListVersion:1};
    else if(path==="/api/agent/running")json={sessionIds:[],sessionListVersion:1};
    else if(path===`/api/sessions/${session.id}`)json={info:session,sessionId:session.id,context:{messages:[],entryIds:[],hasMore:false},tree:[]};
    else if(path==="/api/project-trust")json={trusted:true,cwd:process.cwd()};
    else if(path==="/api/models")json={models:{},modelList:[]};
    else if(path==="/api/worktrees")json={worktrees:[],isGit:false};
    else if(path==="/api/home")json={home:process.cwd()};
    else if(path==="/api/traffic-reports")json={reports:[]};
    else if(path.startsWith("/api/agent/"))json={state:{isStreaming:false},success:true,data:[],tools:[],activeTools:[],commands:[]};
    return route.fulfill({json});
  });
  await page.goto(`http://127.0.0.1:30141/?session=${session.id}`);
  const work=page.getByRole("region",{name:"交通仿真工作台",exact:true});
  await work.getByRole("region",{name:"技能执行流程",exact:true}).waitFor();
  await page.screenshot({path:`${output}/initializing.png`});
  await work.getByText("控制已就绪",{exact:true}).waitFor({timeout:180000});
  const frame=()=>page.frames().find(f=>f.url().includes("abstreet.html"));
  const request=(action,params={})=>frame().evaluate(({action,params})=>window.trafficPi.request(action,params),{action,params});
  let state=await request("get_simulation_state");assert.equal(state.scene,"weekday-lite");assert.equal(state.population,80004);assert.equal(state.paused,true);
  assert.equal(await work.getByRole("button",{name:"更多 · 原生界面",exact:true}).count(),0);
  await page.locator(".chat-input-textarea").fill("轻量工作台保留草稿");
  for(const [width,height] of [[1719,889],[1440,900],[1280,720],[640,800]]){
    await page.setViewportSize({width,height});await page.waitForTimeout(500);
    for(const label of ["场景与时间控制","技能执行流程","当前任务概览"])await work.getByRole("region",{name:label,exact:true}).waitFor();
    const bar=await work.getByRole("group",{name:"交通场景切换"}).boundingBox(),canvas=await work.locator("iframe").boundingBox();assert.ok(bar.y+bar.height<=canvas.y+1);
    await page.screenshot({path:`${output}/idle-${width}.png`});
  }
  await page.setViewportSize({width:1440,height:900});await page.waitForTimeout(400);
  await request("focus_on_intersection",{intersectionId:38,zoom:5,padding:{left:100,top:240,right:300,bottom:100}});
  // Click the real engine geometry, not a synthetic selection event.
  const view=await request("get_view_state");
  const bounds=await work.locator("iframe").boundingBox();
  await page.mouse.click(bounds.x+(view.width+100-300)/2*bounds.width/view.width,bounds.y+(view.height+240-100)/2*bounds.height/view.height);
  await page.getByRole("region",{name:"仿真对象详情",exact:true}).waitFor({timeout:10000});
  await page.getByRole("group",{name:"来源统计窗口"}).getByRole("button",{name:"15分钟",exact:true}).click();
  await page.getByLabel("显示来源图层").check();
  await page.screenshot({path:`${output}/intersection.png`});
  await page.getByRole("button",{name:"关闭详情",exact:true}).click();
  await request("set_speed",{speedMultiplier:5});await request("resume");
  await page.getByRole("button",{name:"分析与报告",exact:false}).first().click();
  await page.waitForTimeout(1000);state=await request("get_simulation_state");assert.equal(state.paused,true);const at=state.simulationTime;
  await page.waitForTimeout(500);assert.equal((await request("get_simulation_state")).simulationTime,at);
  await page.getByRole("button",{name:"仿真工作台",exact:false}).first().click();await page.waitForTimeout(1000);state=await request("get_simulation_state");assert.equal(state.paused,false);assert.equal(state.speedMultiplier,5);
  await request("pause");
  await work.getByRole("button",{name:"高速公路",exact:true}).click();
  await page.waitForFunction(()=>{const frame=document.querySelector('iframe[title="本地交通仿真"]');return frame?.src.includes("motorway.bin")&&frame.contentWindow.trafficPi?.ready;},null,{timeout:180000});
  await work.getByText("控制已就绪",{exact:true}).waitFor({timeout:180000});
  state=await request("get_simulation_state");assert.equal(state.scene,"motorway");assert.equal(state.paused,false);assert.equal(state.speedMultiplier,1);
  await page.screenshot({path:`${output}/highway.png`});
  await work.getByRole("button",{name:"城市交通",exact:true}).click();
  await page.waitForFunction(()=>{const frame=document.querySelector('iframe[title="本地交通仿真"]');return frame?.src.includes("weekday-lite.bin")&&frame.contentWindow.trafficPi?.ready;},null,{timeout:180000});
  await work.getByText("控制已就绪",{exact:true}).waitFor({timeout:180000});
  assert.equal((await request("get_simulation_state")).simulationTime,28800);assert.equal(await work.locator("iframe").count(),1);
  assert.equal(await page.locator(".chat-input-textarea").inputValue(),"轻量工作台保留草稿");
  await page.route("**/weekday-lite-0800.bin.json",route=>route.fulfill({json:{version:99}}));
  await work.getByRole("button",{name:"重新加载",exact:true}).click();
  await work.getByRole("alert").filter({hasText:"场景加载失败"}).getByText(/快照配置不匹配/).waitFor();
  await page.screenshot({path:`${output}/snapshot-error.png`});
  await page.unroute("**/weekday-lite-0800.bin.json");
  await work.getByRole("button",{name:"使用较慢的完整初始化",exact:false}).click();
  await work.getByText("控制已就绪",{exact:true}).waitFor({timeout:180000});
  assert.equal((await request("get_simulation_state")).simulationTime,28800);
  assert.ok(!frame().url().includes("startup-snapshot"));
  assert.deepEqual(errors,[]);
  console.log("PASS real lightweight snapshot, three HUDs, 4 viewports, engine object selection, origins controls, hidden pause/resume, city/highway/city and retained draft");
} catch(error){if(page)await page.screenshot({path:`${output}/failure.png`});throw error;}
finally{await browser.close();}
