import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";

const BASE_URL = (process.env.TRAFFIC_PI_URL || "http://127.0.0.1:30141").replace(/\/+$/, "");

async function callSumoCore(action, params = {}) {
  const res = await fetch(`${BASE_URL}/api/sumo-core`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...params }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `SUMO 内核请求失败 (HTTP ${res.status})`);
  }
  return data;
}

function wrap(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

const server = new McpServer({ name: "sumo-core", version: "1.0.0" });

server.registerTool(
  "sumo_list_scenarios",
  {
    description: "列出纯 SUMO 底层仿真平台可用的标准场景包（内置示范路网与当前内核运行状态）。",
    inputSchema: {},
  },
  async () => wrap(await callSumoCore("list_scenarios")),
);

server.registerTool(
  "sumo_load_scenario",
  {
    description:
      "在纯 SUMO (libsumo) 仿真内核中加载指定场景包（默认 arterial-grid 城市信控干道，或 xinlian-highway，或本地自定义 .net.xml + .rou.xml），并预热到指定步数。",
    inputSchema: {
      scenarioId: z.string().optional().describe("场景包 ID，例如 arterial-grid 或 xinlian-highway"),
      netFile: z.string().optional().describe("自定义路网 .net.xml 路径（可选）"),
      routeFile: z.string().optional().describe("自定义需求 .rou.xml 路径（可选）"),
      seed: z.number().int().optional().describe("随机种子，默认 42"),
      warmupSteps: z.number().int().min(0).max(600).optional().describe("加载后预热仿真秒数"),
    },
  },
  async params => wrap(await callSumoCore("load_scenario", params)),
);

server.registerTool(
  "sumo_step",
  {
    description: "推进纯 SUMO 仿真内核运行指定秒数并返回实时车辆、排队与信号灯状态。",
    inputSchema: {
      steps: z.number().int().min(1).max(600).optional().describe("推进秒数，默认 10"),
    },
  },
  async params => wrap(await callSumoCore("step", params)),
);

server.registerTool(
  "sumo_detect_congestion",
  {
    description:
      "直接从纯 SUMO 内核采集全路网路段排队车辆数、累计等待时间、平均车速与占有率，返回 Top-K 拥堵瓶颈路段（完全基于 libsumo，不依赖 A/B Street）。",
    inputSchema: {
      topK: z.number().int().min(1).max(20).optional().describe("返回前 K 条最拥堵路段，默认 5"),
    },
  },
  async params => wrap(await callSumoCore("detect_congestion", params)),
);

server.registerTool(
  "sumo_get_signal_plan",
  {
    description: "读取纯 SUMO 场景中全部或指定信号灯路口（tlsId）的当前相位、周期与各相位时长。",
    inputSchema: {
      tlsId: z.string().optional().describe("信号灯路口 ID；省略则返回所有信号路口"),
    },
  },
  async params => wrap(await callSumoCore("get_signal_plan", params)),
);

server.registerTool(
  "sumo_update_signal_plan",
  {
    description: "热更新纯 SUMO 场景中指定信号灯路口（tlsId）的各相位时长（秒）。",
    inputSchema: {
      tlsId: z.string().describe("目标信号灯路口 ID"),
      phaseDurations: z.array(z.number().min(3).max(180)).min(2).describe("按相位顺序排列的新时长数组（秒）"),
    },
  },
  async params => wrap(await callSumoCore("update_signal_plan", params)),
);

server.registerTool(
  "sumo_compare_scenarios",
  {
    description:
      "基于纯 SUMO 原生状态快照（saveState / loadState），在完全相同的起点状态与随机种子下对比原配时与候选配时方案的平均排队、累计等待、车速与通过量变化。",
    inputSchema: {
      tlsId: z.string().describe("待评估的信号灯路口 ID"),
      phaseDurations: z.array(z.number().min(3).max(180)).min(2).describe("候选相位时长数组（秒）"),
      horizonSec: z.number().int().min(15).max(300).optional().describe("对照仿真时长（秒），默认 90"),
    },
  },
  async params => wrap(await callSumoCore("compare_scenarios", params)),
);

server.registerTool(
  "sumo_apply_stagger_scenario",
  {
    description:
      "在纯 SUMO 内核中执行配对随机种子的群体活动链错峰需求扰动实验：将 p% 出行延后 shiftMinutes 分钟，对比原状与错峰后的真实 SUMO 排队与通过量。",
    inputSchema: {
      scenarioId: z.string().optional().describe("场景包 ID，默认当前场景或 arterial-grid"),
      participationRatePct: z.number().min(0).max(60).optional().describe("错峰参与率（%），默认 20"),
      shiftMinutes: z.number().min(1).max(60).optional().describe("错峰延后时长（分钟），默认 15"),
      horizonSec: z.number().int().min(120).max(900).optional().describe("对照仿真时长（秒），默认 420"),
      seed: z.number().int().optional().describe("随机种子，默认 42"),
    },
  },
  async params => wrap(await callSumoCore("apply_stagger_scenario", params)),
);

const transport = new StdioServerTransport();
await server.connect(transport);
