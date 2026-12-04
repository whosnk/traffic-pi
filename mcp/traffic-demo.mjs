import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";

const simulationEndpoint = new URL("/api/simulation-demo", process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141").href;
const sumoParamsEndpoint = new URL("/api/local-sumo/params", process.env.TRAFFIC_PI_BASE_URL || "http://127.0.0.1:30141").href;
const server = new McpServer({ name: "traffic-demo", version: "2.0.0" });
const roadIds = z.array(z.number().int().nonnegative()).max(100).optional();
const intersectionIds = z.array(z.number().int().nonnegative()).max(100).optional();

async function dispatch(action, params = {}, extra) {
  const actionId = crypto.randomUUID();
  const detection = ["detect_congestion", "analyze_congestion_cause", "evaluate_signal_plan", "finalize_signal_trial", "evaluate_mitigation_plan", "finalize_mitigation_trial"].includes(action);
  const identity = detection ? extra?._meta?.trafficPi : undefined;
  const cancel = () => { if (identity) void fetch(simulationEndpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel_detection", ...identity }) }).catch(() => {}); };
  if (detection) extra?.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetch(simulationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionId, action, params, ...identity }),
      signal: AbortSignal.any([AbortSignal.timeout(action === "start" ? 245000 : ["evaluate_signal_plan", "evaluate_mitigation_plan"].includes(action) ? 1265000 : action === "analyze_congestion_cause" ? 605000 : detection ? 302000 : 65000), ...(extra?.signal ? [extra.signal] : [])]),
    });
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("无法访问 Traffic Pi，请确认本机服务已启动且未启用访问密码。");
    const result = await response.json();
    return { isError: !response.ok || result.status === "failed", content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch (error) {
    const result = { actionId, status: "failed", simulationTime: null, result: null, error: error instanceof Error ? error.message : String(error) };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } finally { extra?.signal?.removeEventListener("abort", cancel); }
}

function tool(name, description, inputSchema, action = name) {
  server.registerTool(name, { description, inputSchema }, async (params) => dispatch(action, params));
}

function validateGeoScene(scene) {
  if (!scene || typeof scene !== "object" || !Number.isInteger(scene.revision) || scene.revision < 0 || !Array.isArray(scene.sources) || !Array.isArray(scene.layers)) return "场景必须包含 revision、sources 和 layers。";
  let featureCount = 0;
  const sourceIds = new Set();
  const featureIds = new Set();
  for (const source of scene.sources) {
    if (!source || typeof source.id !== "string" || sourceIds.has(source.id) || !source.data || source.data.type !== "FeatureCollection" || !Array.isArray(source.data.features)) return "GeoJSON 数据源无效。";
    sourceIds.add(source.id);
    featureCount += source.data.features.length;
    if (featureCount > 1000) return "单个地图场景最多包含 1000 个要素。";
    for (const feature of source.data.features) {
      if (!feature || feature.type !== "Feature" || (typeof feature.id !== "string" && typeof feature.id !== "number") || featureIds.has(feature.id) || (feature.geometry && !validGeometry(feature.geometry))) return "GeoJSON 要素几何类型或 ID 无效。";
      featureIds.add(feature.id);
    }
  }
  const layerIds = new Set();
  if (scene.layers.some((layer) => !layer || typeof layer.id !== "string" || layerIds.has(layer.id) || !sourceIds.has(layer.sourceId) || !["line", "circle", "fill"].includes(layer.type))) return "地图图层引用或类型无效。";
  for (const layer of scene.layers) layerIds.add(layer.id);
  if (Buffer.byteLength(JSON.stringify(scene), "utf8") > 2_000_000) return "地图场景过大，请先聚合数据。";
  return null;
}

function validGeometry(geometry) {
  if (!geometry || typeof geometry !== "object" || !["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"].includes(geometry.type)) return false;
  const position = (value) => Array.isArray(value) && value.length >= 2 && value.every((item) => typeof item === "number" && Number.isFinite(item)) && value[0] >= -180 && value[0] <= 180 && value[1] >= -90 && value[1] <= 90;
  const line = (value) => Array.isArray(value) && value.length >= 2 && value.every(position);
  const polygon = (value) => Array.isArray(value) && value.length > 0 && value.every((ring) => Array.isArray(ring) && ring.length >= 4 && ring.every(position) && JSON.stringify(ring[0]) === JSON.stringify(ring[ring.length - 1]));
  if (geometry.type === "Point") return position(geometry.coordinates);
  if (geometry.type === "MultiPoint") return Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0 && geometry.coordinates.every(position);
  if (geometry.type === "LineString") return line(geometry.coordinates);
  if (geometry.type === "MultiLineString") return Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0 && geometry.coordinates.every(line);
  if (geometry.type === "Polygon") return polygon(geometry.coordinates);
  return Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0 && geometry.coordinates.every(polygon);
}

server.registerTool("publish_geo_scene", {
  description: "在 Traffic Pi GIS 面板发布道路或交通指标 GeoJSON 图层。Feature.id 应使用稳定的道路 ID。",
  inputSchema: { scene: z.record(z.string(), z.unknown()) },
}, async ({ scene }) => {
  const error = validateGeoScene(scene);
  if (error) return { isError: true, content: [{ type: "text", text: error }] };
  const payload = { type: "traffic-pi-geo", scene: { ...scene, type: "traffic-pi-geo" } };
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
});

tool("start_rush_hour_demo", "重置并加载重庆渝中半岛工作日场景。仅在明确要求重置时使用。", {}, "start");
tool("pause_current_simulation", "暂停当前仿真并返回真实状态。", {}, "pause");
tool("resume_current_simulation", "按当前选定倍率继续当前仿真并返回真实状态。", {}, "resume");
tool("speed_up_current_simulation", "将当前仿真提高一档速度并返回真实状态。", {}, "faster");
tool("get_simulation_state", "读取仿真时间、速度、暂停状态、场景和随机种子。", {});
server.registerTool("detect_congestion", { description: "检测当前 A/B Street 疑似拥堵道路：自动打开当前场景，读取状态和指标，筛选轻度排队（≥1辆，不以历史车速排除）及疑似拥堵（≥5辆且历史平均速度≤10km/h），按排队排序展示前5处，替换高亮并定位。保持当前时间控制状态，不重置或推进。返回采集时间、原始指标和排名；后续查看第几个点使用返回 roadId 调用 focus_on_road。", inputSchema: {} }, async (_params, extra) => dispatch("detect_congestion", {}, extra));
server.registerTool("analyze_congestion_cause", { description: "分析并缓解当前拥堵。默认 engine=sumo：冻结 A/B Street 全城静帧，导出局部子网与时变边界，交给 Eclipse SUMO (libsumo) 执行反事实病因剥离、Krauss × IDM 鲁棒性矩阵快筛，等待用户选定方案。无 roadId 时选择当前首位拥堵道路。不自动应用方案。engine=abstreet 仅用于旧版全局仿真；不支持时如实报告，不自动降级。只有用户主动要求预设模型时可传 presetScenario:true；该模式不修改真实仿真配时，选择与验证由页面完成。高速演示不支持城市信号治理。", inputSchema: { roadId: z.number().int().nonnegative().optional(), presetScenario: z.boolean().optional(), engine: z.enum(["sumo", "abstreet"]).optional() } }, async (params, extra) => dispatch("analyze_congestion_cause",params,extra));
for (const name of ["evaluate_signal_plan", "finalize_signal_trial", "evaluate_mitigation_plan", "finalize_mitigation_trial"]) server.registerTool(name, {
  description: ["evaluate_signal_plan", "evaluate_mitigation_plan"].includes(name) ? "仅在用户通过方案面板选定后，按面板提供的 taskId、approvalToken、version 从同起点验证原状态与选定治理方案（信号配时、路径诱导、入口控流或需求延后）。旧 evaluate_signal_plan 仅支持信号类型。不得自行生成授权标识。" : "仅在用户通过结果面板决定保留或恢复后，提交面板提供的 taskId、approvalToken、version。不得自行选择。",
  inputSchema: { taskId:z.string().min(1), approvalToken:z.string().uuid(), version:z.number().int().positive() },
}, async(params,extra)=>dispatch(name,params,extra));
tool("get_road_metrics", "读取道路历史行程平均速度（非瞬时测速）、小时流量、排队车辆数和平均累计延误；不传 roadIds 时仅返回接口覆盖的拥堵道路，不代表全路网。", { roadIds });
tool("get_intersection_metrics", "读取路口小时流量、当前相位、排队车辆数和最近一小时平均延误；不传 intersectionIds 时返回最拥堵信号路口。", { intersectionIds });
tool("focus_on_road", "把仿真镜头移动到指定内部道路 ID。", { roadId: z.number().int().nonnegative() });
tool("highlight_roads", "按预警等级在真实仿真画面高亮道路。", { roads: z.array(z.object({ roadId: z.number().int().nonnegative(), level: z.enum(["warning", "severe", "critical"]) })).min(1).max(100) });
tool("clear_highlights", "清除 Traffic Pi 添加的道路高亮。", {});
tool("run_until", "推进到指定仿真秒并在目标时间暂停。目标不能早于当前时间。", { simulationTimeSeconds: z.number().nonnegative().max(172800) });
tool("run_for", "推进指定仿真秒数并在结束时暂停。", { durationSeconds: z.number().positive().max(86400) });
tool("get_signal_plan", "读取指定信号路口的真实相位方案和当前相位。", { intersectionId: z.number().int().nonnegative() });
tool("apply_signal_plan", "修改指定路口各相位时长；首次修改前自动保存原方案。", { intersectionId: z.number().int().nonnegative(), stageDurationsSeconds: z.array(z.number().int().min(5).max(300)).min(1).max(20), offsetSeconds: z.number().int().min(0).max(3600).optional() });
tool("restore_signal_plan", "恢复该路口首次修改前保存的信号方案。", { intersectionId: z.number().int().nonnegative() });
tool("capture_metrics", "运行并保存一个统计时段。方案采集必须指定 baselineCaptureId，系统会从同一基准检查点重跑。", { captureId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), durationSeconds: z.number().positive().max(86400), baselineCaptureId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional() });
tool("compare_metrics", "比较两个同场景、同需求、同种子、同统计时段的指标快照。条件不一致时拒绝比较。", { baselineCaptureId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), treatmentCaptureId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) });

server.registerTool("get_sumo_params", {
  description: "读取当前局部 SUMO 仿真的 4 组调优参数（范围与时钟、需求与流量、微观驾驶模型、治理策略参数）及可用预设。",
  inputSchema: {
    scenarioId: z.string().optional(),
  },
}, async ({ scenarioId }) => {
  try {
    const url = new URL(sumoParamsEndpoint);
    url.searchParams.set("scenario", scenarioId || "abstreet-chongqing");
    const response = await fetch(url.href, { signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    return {
      isError: !response.ok || !data.ok,
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      structuredContent: data,
    };
  } catch (error) {
    const err = { ok: false, error: error instanceof Error ? error.message : String(error) };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(err) }], structuredContent: err };
  }
});

server.registerTool("update_sumo_params", {
  description: "修改局部 SUMO 参数（支持切换预设 default/morning_peak/idm_conservative 或按 scope/demand/driver/mitigation 分组局部覆盖），持久化至 .traffic-pi/params/ 并可选自动触发工作台 1–3 秒重跑。",
  inputSchema: {
    scenarioId: z.string().optional(),
    presetId: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    triggerRerun: z.boolean().optional(),
  },
}, async ({ scenarioId, presetId, params, triggerRerun = true }) => {
  try {
    const response = await fetch(sumoParamsEndpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: scenarioId || "abstreet-chongqing",
        ...(presetId ? { presetId } : {}),
        ...(params ? { params } : {}),
        triggerRerun,
        updatedBy: "mcp",
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    return {
      isError: !response.ok || !data.ok,
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      structuredContent: data,
    };
  } catch (error) {
    const err = { ok: false, error: error instanceof Error ? error.message : String(error) };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(err) }], structuredContent: err };
  }
});

await server.connect(new StdioServerTransport());
