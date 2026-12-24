export type SimulationSceneKey = "urban" | "highway";
export type SimulationSkillCategory = "拥堵检测" | "归因缓解" | "信控优化" | "方案报告";
export type SimulationFilter = "全部技能" | SimulationSkillCategory;

export interface SimulationSkill {
  id: string;
  name: string;
  skillPrefix: string;
  category: SimulationSkillCategory;
  scene: SimulationSceneKey | "both";
  badge: string;
  description: string;
  prompts: string[];
}

export const SIMULATION_SCENES: Record<
  SimulationSceneKey,
  { id: string; label: string; subtitle: string; scenarioId: string }
> = {
  urban: {
    id: "urban",
    label: "重庆渝中半岛 · 城市交通",
    subtitle: "8万+ 出行个体 · 实时检测 / 2跳 SUMO 精仿 / 信控优化",
    scenarioId: "abstreet:chongqing-yuzhong",
  },
  highway: {
    id: "highway",
    label: "新联高速 · 高速公路",
    subtitle: "主线-匝道交织观察 · 车流密度与速度态势分析",
    scenarioId: "abstreet:highway-demo",
  },
};

export const SIMULATION_CATEGORIES: readonly SimulationFilter[] = [
  "全部技能",
  "拥堵检测",
  "归因缓解",
  "信控优化",
  "方案报告",
];

export const SIMULATION_TAGS = [
  "实时拥堵体检",
  "SUMO 2跳局部精仿",
  "信号配时优化",
  "同起点方案对照",
] as const;

export const SIMULATION_SKILLS: readonly SimulationSkill[] = [
  {
    id: "sim-congestion-detect",
    name: "拥堵瓶颈检测 Skill",
    skillPrefix: "/skill:traffic-congestion",
    category: "拥堵检测",
    scene: "both",
    badge: "实时检测",
    description:
      "读取当前仿真路网的瞬时排队车辆、累计延误与平均车速，自动筛出 Top 疑似拥堵瓶颈路段并支持在地图上一键定位。",
    prompts: [
      "请检测【重庆渝中半岛】当前排队最严重的路段，按排队车辆与累计延误列出前【5】处瓶颈并说明依据。",
      "读取当前【仿真时间】的全局路网状态，区分确认拥堵与轻度排队，并标出最值得优先治理的路段。",
    ],
  },
  {
    id: "sim-sumo-mitigation",
    name: "SUMO 2跳归因与双模缓解 Skill",
    skillPrefix: "/skill:traffic-mitigation",
    category: "归因缓解",
    scene: "urban",
    badge: "核心引擎",
    description:
      "冻结当前 A/B Street 快照并提取目标路段周边 2 跳子网，调用本地 SUMO 执行拥堵溯源与双模快筛（入口控流 / 配时优化），生成候选治理方案。",
    prompts: [
      "对【首位拥堵路段】执行 SUMO 2跳局部溯源，分析上游回溢与交叉口瓶颈成因，给出【2】套可验证的候选缓解方案。",
      "针对【重庆长江大桥】周边 2 跳子网开展双模快筛，比较入口控流与信号优化对排队的改善潜力，等我确认后再验证。",
    ],
  },
  {
    id: "sim-signal-opt",
    name: "智能信控与入口控流 Skill",
    skillPrefix: "/skill:traffic-signal-analysis",
    category: "信控优化",
    scene: "urban",
    badge: "配时诊断",
    description:
      "读取信控路口的相位方案、各进口排队与饱和度，在周期不变与最小绿灯约束下评估绿灯时间微调方案，防范拥堵转移。",
    prompts: [
      "分析当前排队最明显的【信控路口】各进口放行效率，在周期不变前提下评估给主瓶颈方向增加【8秒】绿灯的可行性。",
      "检查【中山二路】沿线关键路口的相位协调情况，提出入口控流与相位调整建议，执行修改前先向我确认。",
    ],
  },
  {
    id: "sim-compare-report",
    name: "同起点对照与治理报告 Skill",
    skillPrefix: "/skill:traffic-mitigation",
    category: "方案报告",
    scene: "both",
    badge: "效果评估",
    description:
      "在相同路网、需求与随机种子条件下对比原状态与治理方案的排队、延误、通过量及周边外溢影响，汇总结构化决策报告。",
    prompts: [
      "对比当前【原状态基准】与【候选治理方案】的同起点仿真指标，重点核查主瓶颈改善及上游/交叉方向是否出现二次排队。",
      "根据本轮已完成的拥堵检测与治理验证记录，整理一份包含【问题诊断、方案对比、最终决策】的结构化交通分析报告。",
    ],
  },
];

export function filterSimulationSkills(
  category: SimulationFilter,
  scene: SimulationSceneKey,
): SimulationSkill[] {
  return SIMULATION_SKILLS.filter((skill) => {
    const sceneMatch = skill.scene === "both" || skill.scene === scene;
    const catMatch = category === "全部技能" || skill.category === category;
    return sceneMatch && catMatch;
  });
}
