import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface SumoScenarioPackage {
  id: string;
  name: string;
  description: string;
  tags: string[];
  builtIn: boolean;
  netFile?: string;
  routeFile?: string;
  waterFile?: string;
  parksFile?: string;
  buildingsFile?: string;
  defaultWarmupSteps: number;
  available: boolean;
}

export function listBuiltinSumoScenarios(repoRoot = process.cwd()): SumoScenarioPackage[] {
  const cqDir = resolve(repoRoot, "data/sumo-cities/chongqing-yuzhong");
  const cqNet = resolve(cqDir, "yuzhong.net.xml");
  const cqRou = resolve(cqDir, "yuzhong.rou.xml");
  const cqWater = resolve(cqDir, "water.geojson");
  const cqParks = resolve(cqDir, "parks.geojson");
  const cqBuildings = resolve(cqDir, "buildings.geojson");
  const xinlianNet = resolve(repoRoot, "data/highway/xinlian/sumo/xinlian.net.xml");
  return [
    {
      id: "chongqing-yuzhong",
      name: "重庆渝中半岛（城市级纯 SUMO）",
      description: "完整渝中半岛 + 长江/嘉陵江跨江桥梁真实 OSM 路网、开源水系绿地与高峰车流，支持宏观全城拥堵态势到微观车道级车身无缝缩放。",
      tags: ["城市级", "纯 SUMO", "重庆渝中", "开源 OSM"],
      builtIn: true,
      netFile: cqNet,
      routeFile: cqRou,
      waterFile: existsSync(cqWater) ? cqWater : undefined,
      parksFile: existsSync(cqParks) ? cqParks : undefined,
      buildingsFile: existsSync(cqBuildings) ? cqBuildings : undefined,
      defaultWarmupSteps: 180,
      available: existsSync(cqNet) && existsSync(cqRou),
    },
    {
      id: "arterial-grid",
      name: "城市信控干道示范场景（纯 SUMO）",
      description: "3×2 多路口信控干道网络，内置 6 个实时信号路口与高峰走廊需求，支持信号热修改、快照回滚与错峰实证。",
      tags: ["纯 SUMO", "多路口信控", "高峰排队", "错峰实证"],
      builtIn: true,
      defaultWarmupSteps: 90,
      available: true,
    },
    {
      id: "xinlian-highway",
      name: "新联高速示范场景（纯 SUMO）",
      description: "基于真实新联高速 .net.xml 路网的主线-匝道交织微观仿真场景，支持拥堵检测与车流指标采集。",
      tags: ["纯 SUMO", "高速公路", "真实路网"],
      builtIn: true,
      netFile: xinlianNet,
      defaultWarmupSteps: 60,
      available: existsSync(xinlianNet),
    },
  ];
}

export function resolveScenarioLoadRequest(
  input: { scenarioId?: string; netFile?: string; routeFile?: string; name?: string },
  repoRoot = process.cwd(),
): {
  scenarioId: string;
  name?: string;
  netFile?: string;
  routeFile?: string;
  waterFile?: string;
  parksFile?: string;
  buildingsFile?: string;
  defaultWarmupSteps: number;
} {
  const builtins = listBuiltinSumoScenarios(repoRoot);
  const defaultId = builtins.find((s) => s.id === "chongqing-yuzhong" && s.available)?.id ?? "arterial-grid";
  const requestedId = input.scenarioId?.trim() || defaultId;
  const matched = builtins.find((s) => s.id === requestedId);
  if (matched) {
    if (!matched.available) {
      throw new Error(`内置场景 ${matched.id} 尚未构建或缺少路网文件：${matched.netFile ?? ""}`);
    }
    return {
      scenarioId: matched.id,
      name: matched.name,
      netFile: matched.netFile,
      routeFile: matched.routeFile,
      waterFile: matched.waterFile,
      parksFile: matched.parksFile,
      buildingsFile: matched.buildingsFile,
      defaultWarmupSteps: matched.defaultWarmupSteps,
    };
  }
  if (!input.netFile || !input.routeFile) {
    throw new Error(`未知场景 '${requestedId}'：自定义场景必须提供有效的 netFile (.net.xml) 与 routeFile (.rou.xml)。`);
  }
  const absNet = resolve(repoRoot, input.netFile);
  const absRou = resolve(repoRoot, input.routeFile);
  if (!existsSync(absNet)) throw new Error(`找不到自定义路网文件：${absNet}`);
  if (!existsSync(absRou)) throw new Error(`找不到自定义需求文件：${absRou}`);
  return {
    scenarioId: requestedId,
    name: input.name?.trim() || requestedId,
    netFile: absNet,
    routeFile: absRou,
    defaultWarmupSteps: 60,
  };
}
