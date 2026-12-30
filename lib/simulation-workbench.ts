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
    label: "无锡锡山及主城 · 全域路网场景",
    subtitle: "微观推演内核 · 12,004 条真实道路 / 337 处干道信控 / 600 km² 宏微观画布",
    scenarioId: "wuxi-xishan",
  },
  highway: {
    id: "highway",
    label: "新联高速 · 高速公路场景",
    subtitle: "主线-匝道交织推演 · 车流密度与速度态势分析",
    scenarioId: "xinlian-highway",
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
  "智能信控求解",
  "同起点状态快照对照",
  "群体错峰实证",
] as const;

export const SIMULATION_SKILLS: readonly SimulationSkill[] = [
  {
    id: "sim-congestion-detect",
    name: "路网拥堵瓶颈检测",
    skillPrefix: "/skill:sumo-core",
    category: "拥堵检测",
    scene: "both",
    badge: "实时检测",
    description:
      "调用交通智能体微观推演技能读取全网真实排队车辆、累计等待时间、平均车速与占有率，筛出 Top 瓶颈路段。",
    prompts: [
      "请加载【无锡锡山区】城市路网场景并检测当前排队最严重的路段，列出前【5】处瓶颈并说明依据。",
      "在当前路网场景中推进推演【30秒】后重新检测拥堵状态，对比哪些路段排队正在加剧。",
    ],
  },
  {
    id: "sim-sumo-mitigation",
    name: "智能信号配时优化",
    skillPrefix: "/skill:sumo-core",
    category: "信控优化",
    scene: "urban",
    badge: "信控求解",
    description:
      "读取信控路口真实相位与周期，通过同起点状态快照对照评估绿灯微调方案，避免拥堵转移。",
    prompts: [
      "读取【无锡锡山区】当前排队最严重路段关联的信控路口相位，评估给瓶颈相位增加【8秒】绿灯的同起点对照效果。",
      "查看当前路网场景下的关键干道信控相位方案，提出避免拥堵向下游转移的配时调整建议。",
    ],
  },
  {
    id: "sim-signal-opt",
    name: "同起点状态快照对照",
    skillPrefix: "/skill:sumo-core",
    category: "归因缓解",
    scene: "both",
    badge: "同种子复核",
    description:
      "利用仿真状态快照在完全一致的起跑线上对比基准与候选方案的排队、均速与通过量。",
    prompts: [
      "针对当前场景的【首位拥堵路口】，在相同起跑时刻与随机种子下对比原配时与优化配时的全网平均车速与排队变化。",
      "对比优化前后【120秒】推演窗口内的平均排队车辆数与已到达车辆数，判断是否出现二次排队外溢。",
    ],
  },
  {
    id: "sim-compare-report",
    name: "群体错峰实证验证",
    skillPrefix: "/skill:sumo-core",
    category: "方案报告",
    scene: "urban",
    badge: "错峰实证",
    description:
      "将群体活动链错峰比例与延后时长直接注入微观推演车流发车表，实证复核削峰降排队的真实物理效果。",
    prompts: [
      "在当前城市路网中执行【20%】车辆错峰延后【15分钟】的微观实证对照，比较基准与错峰后的平均排队车辆与路网均速。",
      "汇总本轮拥堵检测、配时对照与错峰实证结果，输出结构化交通治理决策建议。",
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
