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

/**
 * Strip heavy GeoJSON road/lane/polygon/vehicle coordinate arrays before sending
 * over MCP stdio so large city-scale networks (e.g. Chongqing Yuzhong 3,854 edges)
 * never overflow the stdio pipe or LLM context window.
 */
function summarizeForMcp(action, data) {
  if (!data || typeof data !== "object") return data;

  if (action === "load_scenario") {
    const net = data.network ?? {};
    const state = data.state ?? {};
    return {
      ok: true,
      scenarioId: data.scenarioId,
      scenarioName: data.scenarioName,
      description: data.description,
      simTime: state.simTime ?? data.simTime ?? 0,
      networkSummary: {
        edgeCount: Array.isArray(net.edges) ? net.edges.length : net.edgeCount ?? 0,
        laneCount: Array.isArray(net.lanes) ? net.lanes.length : 0,
        junctionCount: Array.isArray(net.junctions) ? net.junctions.length : 0,
        signalCount: Array.isArray(net.signals) ? net.signals.length : 0,
        bounds: net.bounds ?? null,
      },
      stateSummary: {
        simTime: state.simTime ?? 0,
        vehicleCount: state.vehicleCount ?? (Array.isArray(state.vehicles) ? state.vehicles.length : 0),
        haltingVehicles: state.haltingVehicles ?? 0,
        meanSpeedKph: state.meanSpeedKph ?? 0,
        arrivedVehicles: state.arrivedVehicles ?? 0,
      },
      note: "完整道路几何与实时车辆坐标已同步至前端纯 SUMO 画布；可直接调用 sumo_detect_congestion 或 sumo_step 继续分析。",
    };
  }

  if (action === "step") {
    return {
      ok: true,
      simTime: data.simTime ?? 0,
      vehicleCount: data.vehicleCount ?? (Array.isArray(data.vehicles) ? data.vehicles.length : 0),
      haltingVehicles: data.haltingVehicles ?? 0,
      meanSpeedKph: data.meanSpeedKph ?? 0,
      arrivedVehicles: data.arrivedVehicles ?? 0,
      congestedEdgeCount: Array.isArray(data.edgeStates)
        ? data.edgeStates.filter(e => (e.halting ?? 0) >= 3).length
        : 0,
    };
  }

  if (action === "get_signal_plan" && Array.isArray(data.signals) && data.signals.length > 25) {
    return {
      ...data,
      totalSignals: data.signals.length,
      signals: data.signals.slice(0, 25),
      truncated: true,
      note: `共 ${data.signals.length} 处信控路口，已展示前 25 处；可传入具体 tlsId 查看单个路口完整相位。`,
    };
  }

  return data;
}

function wrap(action, data) {
  const compact = summarizeForMcp(action, data);
  return {
    content: [{ type: "text", text: JSON.stringify(compact, null, 2) }],
    structuredContent: compact,
  };
}

const server = new McpServer({ name: "sumo-core", version: "1.1.0" });

server.registerTool(
  "sumo_list_scenarios",
  {
    description: "列出纯 SUMO 底层仿真平台可用的标准场景包（包括 chongqing-yuzhong 重庆渝中半岛城市级路网、arterial-grid、xinlian-highway）与当前内核运行状态。",
    inputSchema: {},
  },
  async () => wrap("list_scenarios", await callSumoCore("list_scenarios")),
);

server.registerTool(
  "sumo_load_scenario",
  {
    description:
      "在纯 SUMO (libsumo) 仿真内核中加载指定场景包（默认 chongqing-yuzhong 重庆渝中半岛城市级纯 SUMO，或 arterial-grid、xinlian-highway，或本地自定义 .net.xml + .rou.xml），并预热到指定步数。",
    inputSchema: {
      scenarioId: z.string().optional().describe("场景包 ID，默认 chongqing-yuzhong（也可传 arterial-grid 或 xinlian-highway）"),
      netFile: z.string().optional().describe("自定义路网 .net.xml 路径（可选）"),
      routeFile: z.string().optional().describe("自定义需求 .rou.xml 路径（可选）"),
      seed: z.number().int().optional().describe("随机种子，默认 42"),
      warmupSteps: z.number().int().min(0).max(600).optional().describe("加载后预热仿真秒数，大路网建议 60-180"),
    },
  },
  async params => wrap("load_scenario", await callSumoCore("load_scenario", params)),
);

server.registerTool(
  "sumo_step",
  {
    description: "推进纯 SUMO 仿真内核运行指定秒数并返回实时车辆、排队与均速摘要。",
    inputSchema: {
      steps: z.number().int().min(1).max(600).optional().describe("推进秒数，默认 10"),
    },
  },
  async params => wrap("step", await callSumoCore("step", params)),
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
  async params => wrap("detect_congestion", await callSumoCore("detect_congestion", params)),
);

server.registerTool(
  "sumo_get_signal_plan",
  {
    description: "读取纯 SUMO 场景中全部（前 25 处摘要）或指定信号灯路口（tlsId）的当前相位、周期与各相位时长。",
    inputSchema: {
      tlsId: z.string().optional().describe("信号灯路口 ID；省略则返回前 25 处信号路口"),
    },
  },
  async params => wrap("get_signal_plan", await callSumoCore("get_signal_plan", params)),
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
  async params => wrap("update_signal_plan", await callSumoCore("update_signal_plan", params)),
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
  async params => wrap("compare_scenarios", await callSumoCore("compare_scenarios", params)),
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
  async params => wrap("apply_stagger_scenario", await callSumoCore("apply_stagger_scenario", params)),
);

const transport = new StdioServerTransport();
await server.connect(transport);
