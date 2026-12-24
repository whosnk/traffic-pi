import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";
import {
  evaluatePersonalActivityChain,
  simulatePopulationActivityChain,
} from "../lib/activity-chain-core.mjs";

const server = new McpServer({ name: "activity-chain", version: "1.0.0" });

server.registerTool(
  "evaluate_activity_chain",
  {
    description:
      "确定性核算个人活动出行链的时间窗、缓冲余量、硬约束冲突，并自动生成原计划与弹性活动改期重排的对比方案及地图路径。用于个人日程/延误重排问题，不要调用 A/B Street 08:00 拥堵检测替代。",
    inputSchema: {
      departureTime: z.string().describe("出发时刻，24小时制 HH:MM，例如 17:30"),
      originName: z.string().optional().describe("出发地点名称，例如 公司"),
      parkingWalkMinutes: z.number().min(0).max(30).optional().describe("目的地停车与步行衔接耗时（分钟），默认 5"),
      delayMinutes: z.number().min(0).max(180).optional().describe("临时晚出发延误时长（分钟），默认 0"),
      assumedDriveMinutes: z.number().min(1).max(180).optional().describe("已知或假设的净驾车时长（分钟）；未提供时默认按 35 分钟演示假设并给出净车程上限"),
      activities: z
        .array(
          z.object({
            name: z.string().describe("活动名称，例如 取件、接孩子、赴约"),
            location: z.string().optional().describe("活动地点名称"),
            durationMinutes: z.number().min(0).max(240).optional().describe("活动停留耗时（分钟）"),
            deadlineTime: z.string().optional().describe("最晚必须到达时间 HH:MM（硬截止约束）"),
            flexible: z.boolean().optional().describe("是否可改期或跳过"),
            lng: z.number().optional(),
            lat: z.number().optional(),
          }),
        )
        .min(1)
        .max(8)
        .describe("按时间顺序排列的活动列表"),
    },
  },
  async params => {
    const result = evaluatePersonalActivityChain(params);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  "simulate_population_chain",
  {
    description:
      "针对特定区域/园区出口的群体活动链，在配对随机种子下比较「原状基准 / 仅错峰 / 仅信号配时 / 错峰+配时联合调整」四组群体情景，输出出口排队、延误、迟到率、分时离园曲线及代价警示。",
    inputSchema: {
      areaName: z.string().optional().describe("分析区域或园区出口名称"),
      participationRatePct: z.number().min(0).max(60).optional().describe("具备时间余量的驾车者错峰情景参与率（%），常用 0/10/20/30"),
      shiftMinutes: z.number().min(5).max(60).optional().describe("错峰延后出发时长（分钟），默认 15"),
      pairedSeeds: z.number().int().min(1).max(20).optional().describe("配对随机种子组数，默认 5"),
      center: z.array(z.number()).length(2).optional().describe("分析区域中心 [lng, lat]"),
      polygon: z.array(z.array(z.number()).length(2)).optional().describe("分析区域多边形顶点 [[lng, lat], ...]"),
    },
  },
  async params => {
    const result = simulatePopulationActivityChain(params);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
