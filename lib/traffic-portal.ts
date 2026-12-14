import type { TrafficView } from "../components/TrafficWorkspace";

export function shouldStartOnPortal(searchParams: Pick<URLSearchParams, "get">): boolean {
  return searchParams.get("standalone") !== "1"
    && !["session", "cwd", "workspace", "scenario"].some(key => searchParams.get(key));
}

export type PortalTarget = {
  view: TrafficView;
  scenarioId?: string;
  openChat?: boolean;
  openResults?: boolean;
  prefillPrompt?: string;
};

type PortalCard = {
  id: string;
  title: string;
  statusLabel: string;
};

type HeroAgent = PortalCard & {
  status: "live" | "beta";
  icon: "urban" | "highway";
  domain: string;
  tagline: string;
  highlights: readonly string[];
  primaryAction: { label: string; target: PortalTarget };
  quickAction: { label: string; target: PortalTarget };
};

type Capability = PortalCard & { icon: "canvas" | "experiment" | "gis" | "roadmap"; summary: string } & (
  | { status: "live"; target: PortalTarget }
  | { status: "planned"; roadmap: readonly { title: string; description: string; tags: readonly string[] }[] }
);

export const PORTAL_METRICS = [
  "仿真内核 · SUMO libsumo",
  "已接入场景 · 重庆渝中 / 典型高速",
  "领域技能 · 5 项交通分析技能",
  "验证机制 · Krauss × IDM 双模校验",
] as const;

const urbanTarget = { view: "abstreet", scenarioId: "abstreet:chongqing-yuzhong", openChat: true } as const;
const highwayTarget = { view: "abstreet", scenarioId: "abstreet:highway-demo", openChat: true } as const;

export const HERO_AGENT_CARDS: readonly HeroAgent[] = [
  {
    id: "urban-agent", title: "城市交通推演智能体", status: "live", statusLabel: "已就绪", icon: "urban", domain: "城市路网",
    tagline: "截取交叉口周边路网，定位拥堵成因，验证信号配时与控流方案。",
    highlights: ["2–3 跳子网仿真", "反事实溯源", "同秒对照回放"],
    primaryAction: { label: "进入城市工作台", target: urbanTarget },
    quickAction: { label: "直接溯源重庆拥堵", target: { ...urbanTarget, prefillPrompt: "/skill:traffic-congestion 请先检测重庆渝中半岛当前拥堵道路，并对首位拥堵点启动 SUMO 拥堵溯源与缓解方案推演。" } },
  },
  {
    id: "highway-agent", title: "高速公路拥堵研判智能体", status: "beta", statusLabel: "分析功能待上线", icon: "highway", domain: "高速公路智能分析",
    tagline: "面向高速公路运行监测与拥堵研判，融合交通运行数据与智能分析技术，实现拥堵事件识别、源头定位、传播分析及成因诊断。",
    highlights: ["拥堵事件监测", "拥堵溯源分析", "多因素成因分析"],
    primaryAction: { label: "进入分析工作台", target: highwayTarget },
    quickAction: { label: "查看分析能力", target: { ...highwayTarget, prefillPrompt: "请读取当前典型高速演示场景的运行状态与仿真时间，并简要说明当前高速主线与匝道演示支持哪些交互观察操作。" } },
  },
];

export const CAPABILITY_CARDS: readonly Capability[] = [
  {
    id: "smart-canvas", title: "2.5D 智慧交通画布", status: "live", statusLabel: "可用", icon: "canvas",
    summary: "在 2.5D 地图中查看车道级车流、编辑信号灯。",
    target: { view: "smart-canvas", openChat: true },
  },
  {
    id: "sumo-lab", title: "SUMO 批量仿真实验", status: "live", statusLabel: "可用", icon: "experiment",
    summary: "配置仿真参数，批量运行实验并查阅历史任务。",
    target: { view: "sumo", openChat: true },
  },
  {
    id: "gis-reports", title: "空间分析与治理报告", status: "live", statusLabel: "可用", icon: "gis",
    summary: "查看 GIS 图层与治理记录，导出 Word 报告。",
    target: { view: "gis", openChat: true, openResults: true },
  },
  {
    id: "more-agents", title: "更多行业智能体", status: "planned", statusLabel: "规划中", icon: "roadmap",
    summary: "查看轨迹标定、活动疏散与公交优先的开发计划。",
    roadmap: [
      { title: "真实 GPS 轨迹标定智能体", description: "将采集的车辆轨迹匹配到路网，标定跟驰与换道参数，并用独立轨迹检验仿真偏差。", tags: ["地图匹配", "参数反演", "轨迹验证"] },
      { title: "大型活动应急疏散智能体", description: "针对活动散场或突发封控，推演分区放行、出口分流和应急通道保畅。", tags: ["疏散需求", "分区放行", "应急保畅"] },
      { title: "公交优先与区域绿波智能体", description: "联合评估公交信号优先和干线协调配时，比较公交准点率与社会车辆延误。", tags: ["公交准点", "信号优先", "区域协调"] },
    ],
  },
];
