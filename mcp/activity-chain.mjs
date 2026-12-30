import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";
import {
  analyzeDepartureWindow,
  buildBoxPolygon,
  compareActivityChainModes,
  evaluatePersonalActivityChain,
  optimizeStopSequence,
  profilePopulationActivityChains,
  simulatePopulationActivityChain,
} from "../lib/activity-chain-core.mjs";
import {
  DEFAULT_CHONGQING_STOPS,
  fetchRoadRoute,
  geocodePlace,
} from "../lib/activity-chain-geo.mjs";

const server = new McpServer({ name: "activity-chain", version: "2.0.0" });

async function resolvePoint(label, lng, lat, fallbackIndex = 0) {
  if (typeof lng === "number" && Number.isFinite(lng) && typeof lat === "number" && Number.isFinite(lat)) {
    return { name: label || DEFAULT_CHONGQING_STOPS[fallbackIndex].name, lng, lat, source: "explicit" };
  }
  const fb = DEFAULT_CHONGQING_STOPS[Math.min(fallbackIndex, DEFAULT_CHONGQING_STOPS.length - 1)];
  return geocodePlace(label, fb);
}

server.registerTool(
  "evaluate_activity_chain",
  {
    description:
      "确定性核算个人活动出行链的时间窗、缓冲余量、硬约束冲突，并自动做地理编码与 OSRM 真实道路贴路寻路，生成原计划与弹性活动改期重排的对比方案及地图路径。用于个人日程/延误重排问题。",
    inputSchema: {
      departureTime: z.string().describe("出发时刻，24小时制 HH:MM，例如 17:30"),
      originName: z.string().optional().describe("出发地点名称，例如 重庆解放碑、公司"),
      originLng: z.number().optional().describe("出发地经度（可选）"),
      originLat: z.number().optional().describe("出发地纬度（可选）"),
      parkingWalkMinutes: z.number().min(0).max(30).optional().describe("目的地停车与步行衔接耗时（分钟），默认 5"),
      delayMinutes: z.number().min(0).max(180).optional().describe("临时晚出发延误时长（分钟），默认 0"),
      assumedDriveMinutes: z.number().min(1).max(180).optional().describe("用户指定的净驾车时长（分钟）；未指定时优先采用 OSRM 真实路网估算车程"),
      activities: z
        .array(
          z.object({
            name: z.string().describe("活动名称，例如 顺路取件、接孩子、赴约"),
            location: z.string().optional().describe("活动地点名称，例如 较场口、观音桥、重庆北站"),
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
    const originPt = await resolvePoint(params.originName, params.originLng, params.originLat, 0);
    const resolvedActivities = await Promise.all(
      params.activities.map(async (act, idx) => {
        const pt = await resolvePoint(act.location || act.name, act.lng, act.lat, idx + 1);
        return { ...act, location: act.location || pt.name, lng: pt.lng, lat: pt.lat };
      }),
    );

    const fullWaypoints = [[originPt.lng, originPt.lat], ...resolvedActivities.map(a => [a.lng, a.lat])];
    const hasFlexible = resolvedActivities.some(a => a.flexible);
    const directActs = hasFlexible
      ? resolvedActivities.filter(a => !a.flexible)
      : resolvedActivities.filter((_, idx) => !(idx === 0 && !resolvedActivities[0].deadlineTime));
    const altWaypoints = [[originPt.lng, originPt.lat], ...directActs.map(a => [a.lng, a.lat])];

    const [fullRoute, altRoute] = await Promise.all([
      fetchRoadRoute(fullWaypoints),
      altWaypoints.length >= 2 ? fetchRoadRoute(altWaypoints) : Promise.resolve(null),
    ]);

    const result = evaluatePersonalActivityChain({
      ...params,
      originName: params.originName || originPt.name,
      originLng: originPt.lng,
      originLat: originPt.lat,
      activities: resolvedActivities,
      assumedDriveMinutes:
        params.assumedDriveMinutes ?? (fullRoute.source === "osrm" ? fullRoute.durationMinutes : undefined),
      altDriveMinutes:
        params.assumedDriveMinutes ?? (altRoute?.source === "osrm" ? altRoute.durationMinutes : undefined),
      routeCoordinates: fullRoute.coordinates,
      altRouteCoordinates: altRoute?.coordinates,
      routeSource: fullRoute.source,
      routeDistanceKm: fullRoute.distanceKm,
    });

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
      areaName: z.string().optional().describe("分析区域或园区出口名称，例如 重庆渝中半岛、观音桥商圈"),
      participationRatePct: z.number().min(0).max(60).optional().describe("具备时间余量的驾车者错峰情景参与率（%），常用 0/10/20/30"),
      shiftMinutes: z.number().min(5).max(60).optional().describe("错峰延后出发时长（分钟），默认 15"),
      pairedSeeds: z.number().int().min(1).max(20).optional().describe("配对随机种子组数，默认 5"),
      center: z.array(z.number()).length(2).optional().describe("分析区域中心 [lng, lat]"),
      polygon: z.array(z.array(z.number()).length(2)).optional().describe("分析区域多边形顶点 [[lng, lat], ...]"),
    },
  },
  async params => {
    let center = params.center;
    let polygon = params.polygon;
    if (!center && params.areaName) {
      const geo = await geocodePlace(params.areaName, { name: params.areaName, lng: 120.408, lat: 31.590 });
      center = [geo.lng, geo.lat];
      if (!polygon) polygon = buildBoxPolygon(center);
    }
    const result = simulatePopulationActivityChain({ ...params, center, polygon });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  "compare_activity_modes",
  {
    description:
      "对同一行程对比「自驾 / 轨道交通+步行 / 网约车 / 错峰自驾」四种出行方式的 P50/P85 耗时、准点可靠性、费用、碳排放与停车换乘风险，并输出 OSRM 真实道路路径。",
    inputSchema: {
      originName: z.string().describe("出发地名称，例如 重庆解放碑、软件谷"),
      destinationName: z.string().describe("目的地名称，例如 重庆观音桥、重庆北站"),
      departureTime: z.string().optional().describe("计划出发时刻 HH:MM，默认 17:30"),
      deadlineTime: z.string().optional().describe("最晚到达时刻 HH:MM，例如 18:15"),
      originLng: z.number().optional(),
      originLat: z.number().optional(),
      destLng: z.number().optional(),
      destLat: z.number().optional(),
    },
  },
  async params => {
    const [originPt, destPt] = await Promise.all([
      resolvePoint(params.originName, params.originLng, params.originLat, 0),
      resolvePoint(params.destinationName, params.destLng, params.destLat, 4),
    ]);
    const route = await fetchRoadRoute([
      [originPt.lng, originPt.lat],
      [destPt.lng, destPt.lat],
    ]);
    const result = compareActivityChainModes({
      ...params,
      originName: params.originName || originPt.name,
      destinationName: params.destinationName || destPt.name,
      originLng: originPt.lng,
      originLat: originPt.lat,
      destLng: destPt.lng,
      destLat: destPt.lat,
      distanceKm: route.distanceKm,
      baseDriveMinutes: route.durationMinutes,
      routeCoordinates: route.coordinates,
      routeSource: route.source,
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  "analyze_departure_window",
  {
    description:
      "扫描计划出发时刻前后（-30 至 +20 分钟）的动态高峰路阻与到达余量曲线，精准定位「临界最晚安全出发时刻」，用于回答“最晚几点必须出发才不会迟到”类问题。",
    inputSchema: {
      originName: z.string().describe("出发地名称，例如 解放碑"),
      destinationName: z.string().describe("目的地名称，例如 重庆北站、观音桥"),
      plannedDepartureTime: z.string().optional().describe("原计划出发时刻 HH:MM，默认 17:30"),
      deadlineTime: z.string().describe("必须到达的硬截止时刻 HH:MM，例如 18:15"),
      intermediateMinutes: z.number().min(0).max(120).optional().describe("中途办事停留耗时（分钟），默认 0"),
      parkingWalkMinutes: z.number().min(0).max(30).optional().describe("停车步行耗时（分钟），默认 5"),
      originLng: z.number().optional(),
      originLat: z.number().optional(),
      destLng: z.number().optional(),
      destLat: z.number().optional(),
    },
  },
  async params => {
    const [originPt, destPt] = await Promise.all([
      resolvePoint(params.originName, params.originLng, params.originLat, 0),
      resolvePoint(params.destinationName, params.destLng, params.destLat, 4),
    ]);
    const route = await fetchRoadRoute([
      [originPt.lng, originPt.lat],
      [destPt.lng, destPt.lat],
    ]);
    const result = analyzeDepartureWindow({
      ...params,
      originName: params.originName || originPt.name,
      destinationName: params.destinationName || destPt.name,
      originLng: originPt.lng,
      originLat: originPt.lat,
      destLng: destPt.lng,
      destLat: destPt.lat,
      baseDriveMinutes: route.durationMinutes,
      routeCoordinates: route.coordinates,
      routeSource: route.source,
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  "profile_population_chains",
  {
    description:
      "分析指定片区或园区在高峰期的群体活动链结构画像，输出 Top-5 典型活动链模式占比以及「刚性不可错峰 / 弹性可错峰 / 高余量可调」三维弹性分级与错峰动员建议。",
    inputSchema: {
      areaName: z.string().optional().describe("分析区域名称，例如 重庆渝中核心园区、观音桥商圈"),
      timeWindow: z.string().optional().describe("分析时段，默认 晚高峰 17:00–19:30"),
      totalTravelers: z.number().min(200).max(100000).optional().describe("片区高峰总出行人数，默认 4280"),
      center: z.array(z.number()).length(2).optional(),
      polygon: z.array(z.array(z.number()).length(2)).optional(),
    },
  },
  async params => {
    let center = params.center;
    let polygon = params.polygon;
    if (!center && params.areaName) {
      const geo = await geocodePlace(params.areaName, { name: params.areaName, lng: 120.408, lat: 31.590 });
      center = [geo.lng, geo.lat];
      if (!polygon) polygon = buildBoxPolygon(center);
    }
    const result = profilePopulationActivityChains({ ...params, center, polygon });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  "optimize_stop_sequence",
  {
    description:
      "对含 2–4 个途经点的多点顺路活动链执行全排列顺序寻优，对比原顺序与最优顺路顺序的里程与车程节省，并在地图上叠加两条 OSRM 真实道路路径。",
    inputSchema: {
      departureTime: z.string().optional().describe("出发时刻 HH:MM，默认 17:30"),
      originName: z.string().describe("出发地名称，例如 解放碑"),
      originLng: z.number().optional(),
      originLat: z.number().optional(),
      destinationName: z.string().optional().describe("最终目的地名称（可选），例如 观音桥"),
      destLng: z.number().optional(),
      destLat: z.number().optional(),
      stops: z
        .array(
          z.object({
            name: z.string().describe("活动或事项名称，例如 取快递、超市采购"),
            location: z.string().describe("途经地点名称，例如 较场口、大坪、两路口"),
            durationMinutes: z.number().min(0).max(180).optional(),
            deadlineTime: z.string().optional(),
            lng: z.number().optional(),
            lat: z.number().optional(),
          }),
        )
        .min(2)
        .max(4)
        .describe("2–4 个待排序的中间途经点"),
    },
  },
  async params => {
    const originPt = await resolvePoint(params.originName, params.originLng, params.originLat, 0);
    const destPt = params.destinationName
      ? await resolvePoint(params.destinationName, params.destLng, params.destLat, 4)
      : null;
    const resolvedStops = await Promise.all(
      params.stops.map(async (s, idx) => {
        const pt = await resolvePoint(s.location || s.name, s.lng, s.lat, idx + 1);
        return { ...s, location: s.location || pt.name, lng: pt.lng, lat: pt.lat };
      }),
    );

    // First run quick order optimization to get optimal stop ordering
    const preResult = optimizeStopSequence({
      ...params,
      originName: params.originName || originPt.name,
      originLng: originPt.lng,
      originLat: originPt.lat,
      destinationName: params.destinationName ? params.destinationName : undefined,
      destLng: destPt?.lng,
      destLat: destPt?.lat,
      stops: resolvedStops,
    });

    const origWaypoints = [
      [originPt.lng, originPt.lat],
      ...resolvedStops.map(s => [s.lng, s.lat]),
      ...(destPt ? [[destPt.lng, destPt.lat]] : []),
    ];
    const optWaypoints = preResult.map.stops.map(s => [s.lng, s.lat]);

    const [originalRoute, optimizedRoute] = await Promise.all([
      fetchRoadRoute(origWaypoints),
      fetchRoadRoute(optWaypoints),
    ]);

    const result = optimizeStopSequence({
      ...params,
      originName: params.originName || originPt.name,
      originLng: originPt.lng,
      originLat: originPt.lat,
      destinationName: params.destinationName ? params.destinationName : undefined,
      destLng: destPt?.lng,
      destLat: destPt?.lat,
      stops: resolvedStops,
      originalRoute,
      optimizedRoute,
    });

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
