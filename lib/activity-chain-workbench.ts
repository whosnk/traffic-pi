export type ActivityChainSkillCategory = "个人行程" | "群体仿真";
export type ActivityChainFilter = "全部技能" | ActivityChainSkillCategory;

export type ActivityChainSkill = {
  id: string;
  title: string;
  category: ActivityChainSkillCategory;
  badge: string;
  summary: string;
  prompts: readonly string[];
};

export const ACTIVITY_CHAIN_CATEGORIES: readonly ActivityChainFilter[] = [
  "全部技能",
  "个人行程",
  "群体仿真",
];

export const ACTIVITY_CHAIN_TAGS = [
  "个人行程重排",
  "时间窗约束",
  "群体活动链画像",
  "错峰与配时对照",
] as const;

export const ACTIVITY_CHAIN_SKILLS: readonly ActivityChainSkill[] = [
  {
    id: "activity-chain-diagnose",
    title: "个人行程约束诊断 Skill",
    category: "个人行程",
    badge: "规则校验",
    summary: "把口述日程转为活动与时间窗，确定性核算可达性、缓冲余量与紧张环节，不凭空编造未来路况。",
    prompts: [
      "我计划【17:30】从【公司】出发，途中顺路【取件，耗时15分钟】，必须在【18:15】前到达【预约地点】（停车步行留5分钟），帮我判断现在还来得及吗？",
      "帮我校验以下傍晚活动链的时间窗是否可行：【16:50 下班 → 接孩子（17:30截止） → 超市购物25分钟 → 回家】，指出紧张环节与时间余量。",
    ],
  },
  {
    id: "activity-chain-replan",
    title: "个人延误动态重排 Skill",
    category: "个人行程",
    badge: "多方案对比",
    summary: "当出发推迟、预约变更或路况恶化时，仅调整后续弹性活动并并排对比各备选方案的代价。",
    prompts: [
      "我原定【17:30】下班，现在临时晚出发【20分钟】，且【快递可改明天取】、【18:15 预约不可迟到】，请给出直接出发与改期重排的对比方案及代价。",
      "如果目的地预约推迟到【18:35】，帮我重新比较“先顺路办事再出发”和“直接出发”两种安排的预计到达时间与迟到风险。",
    ],
  },
  {
    id: "population-chain-profile",
    title: "群体活动链与出发分布 Skill",
    category: "群体仿真",
    badge: "群体画像",
    summary: "基于合成人群完整行程链与圈选区域，统计活动链结构、分时离园量及具备错峰余量的出行比例。",
    prompts: [
      "分析【重庆渝中半岛】工作日早高峰（【07:30-09:00】）合成人群的活动链结构、出发时间分布与具备15分钟以上时间余量的可错峰比例。",
      "统计【指定园区/片区】晚高峰离园驾车者的活动链类型与分时离园量，识别最容易在出口形成集聚排队的时间段。",
    ],
  },
  {
    id: "chain-stagger-simulation",
    title: "群体错峰与配时联合仿真 Skill",
    category: "群体仿真",
    badge: "四组对照",
    summary: "在配对随机种子下对比原状、仅错峰、仅配时与联合调整四组群体情景，联合评估排队、延误与迟到率。",
    prompts: [
      "针对【园区出口/重点拥堵路口】，在配对随机种子下比较「原状 / 仅错峰15分钟 / 仅信号配时 / 联合调整」四组方案，情景参与率设为【20%】，评估排队、总延误与迟到率。",
      "在【0% / 10% / 20% / 30%】四种错峰参与率下，检验延后出发15分钟是否会引发后续活动迟到或排队仅推迟出现，并整理对比结论。",
    ],
  },
] as const;

export type PromptSegment = {
  text: string;
  isSlot: boolean;
};

const SLOT_PATTERN = /(【[^】\n]+】)/g;

export function parsePromptSegments(text: string): PromptSegment[] {
  if (!text) return [];
  const parts = text.split(SLOT_PATTERN);
  return parts
    .filter(part => part.length > 0)
    .map(part => ({
      text: part,
      isSlot: part.startsWith("【") && part.endsWith("】") && part.length > 2,
    }));
}

export function countPromptSlots(text: string): number {
  return parsePromptSegments(text).filter(segment => segment.isSlot).length;
}

export function filterActivityChainSkills(category: ActivityChainFilter): readonly ActivityChainSkill[] {
  if (category === "全部技能") return ACTIVITY_CHAIN_SKILLS;
  return ACTIVITY_CHAIN_SKILLS.filter(skill => skill.category === category);
}
