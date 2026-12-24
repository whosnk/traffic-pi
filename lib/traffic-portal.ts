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

export const PORTAL_SCENES = {
  urban: {
    title: "重庆渝中半岛",
    target: { view: "abstreet", scenarioId: "abstreet:chongqing-yuzhong", openChat: true },
    suggestions: [
      ["拥堵分析", "帮我找出渝中半岛当前排队最严重的路段，并在地图上定位。"],
      ["信控优化", "分析一处拥堵路口的信号配时，给出可供验证的调整方案。"],
      ["方案推演", "选择一个拥堵点，比较原方案和候选方案对周边路网的影响。"],
      ["治理报告", "根据已有的治理记录，整理诊断依据、验证效果和最终决策。"],
    ],
  },
  highway: {
    title: "典型高速演示",
    target: { view: "abstreet", scenarioId: "abstreet:highway-demo", openChat: true },
    suggestions: [
      ["运行状态", "读取典型高速演示场景当前的运行状态与仿真时间。"],
      ["匝道观察", "在高速演示场景中，如何观察匝道车辆汇入主线的过程？"],
    ],
  },
} as const;

export type PortalScene = keyof typeof PORTAL_SCENES;

const urban = PORTAL_SCENES.urban.target;

export const PORTAL_APPS = [
  { id: "urban", group: "路况分析", title: "城市交通洞察", detail: "渝中半岛 · 路网态势", target: urban },
  { id: "cause", group: "路况分析", title: "拥堵溯源", detail: "瓶颈定位 · 排队回溢", target: { ...urban, prefillPrompt: "/skill:traffic-congestion 请检测重庆渝中半岛的拥堵道路，对首位拥堵点进行局部仿真溯源，解释最可能的原因和依据。" } },
  { id: "signal", group: "治理推演", title: "智能信控优化", detail: "相位分析 · 配时优化", target: { ...urban, prefillPrompt: "/skill:traffic-signal-analysis 分析当前拥堵的信控路口，比较各进口排队和放行时间，提出配时调整建议。" } },
  { id: "compare", group: "治理推演", title: "交通治理推演", detail: "候选方案 · 同秒对照", target: { ...urban, prefillPrompt: "/skill:traffic-mitigation 对首位拥堵点进行溯源，给出缓解方案供我选择，确认后再进行同起点对照仿真。" } },
  { id: "highway", group: "路况分析", title: "高速交通观察", detail: "新联互通 · 拥堵研判", target: { ...PORTAL_SCENES.highway.target, openChat: false } },
  { id: "smart-canvas", group: "治理推演", title: "智慧交通画布", detail: "2.5D 路网 · 信号编辑", target: { view: "smart-canvas", openChat: true } },
  { id: "activity-chain", group: "治理推演", title: "活动出行链", detail: "个人重排 · 群体错峰", target: { view: "activity-chain", openChat: false } },
  { id: "sumo-lab", group: "实验与成果", title: "微观仿真实验室", detail: "批量实验 · 历史任务", target: { view: "sumo", openChat: true } },
  { id: "gis-reports", group: "实验与成果", title: "空间分析与报告", detail: "GIS 图层 · 治理记录", target: { view: "gis", openChat: true, openResults: true } },
] as const satisfies readonly { id: string; group: string; title: string; detail: string; target: PortalTarget }[];

export const PORTAL_EXAMPLES = [
  { scene: "urban", title: "绿灯多给 8 秒，排队会变短吗？", prompt: "请找一个排队明显的信控路口，检查周期不变和最小绿灯约束下能否给目标方向增加 8 秒绿灯。可行时提出对照实验，等我确认后再验证。" },
  { scene: "urban", title: "这个路口通了，拥堵会转移到哪里？", prompt: "请对渝中半岛当前首位拥堵点提出治理方案，确认后对照原方案，重点比较上游、交叉方向与子网边界的排队变化。" },
  { scene: "highway", title: "匝道汇入时，主线车流有什么变化？", prompt: "请读取高速演示场景状态，说明怎样用不同播放速度观察匝道汇入前后的主线车距与交织过程。" },
] as const;

export const PORTAL_ROADMAP = [
  { title: "真实 GPS 轨迹标定智能体", description: "将采集的车辆轨迹匹配到路网，标定跟驰与换道参数，并用独立轨迹检验仿真偏差。", tags: ["地图匹配", "参数反演", "轨迹验证"] },
  { title: "大型活动应急疏散智能体", description: "针对活动散场或突发封控，推演分区放行、出口分流和应急通道保畅。", tags: ["疏散需求", "分区放行", "应急保畅"] },
  { title: "公交优先与区域绿波智能体", description: "联合评估公交信号优先和干线协调配时，比较公交准点率与社会车辆延误。", tags: ["公交准点", "信号优先", "区域协调"] },
] as const;
