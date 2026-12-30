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
  "时间窗与延误重排",
  "多模式比选",
  "出发窗口扫描",
  "多点顺路优化",
  "群体画像与错峰对照",
] as const;

export const ACTIVITY_CHAIN_SKILLS: readonly ActivityChainSkill[] = [
  {
    id: "activity-chain-personal",
    title: "个人活动链决策与重排 Skill",
    category: "个人行程",
    badge: "个人行程",
    summary:
      "涵盖时间窗约束诊断、延误重排、多模式比选、出发窗口扫描与多点顺路排序，自动沿真实城市路网渲染交互卡片与地图。",
    prompts: [
      "我计划【17:30】从【无锡东亭】出发，途中顺路到【荟聚中心】取件（耗时【15分钟】），必须在【18:15】前到达【无锡东站】赴约（停车步行留5分钟），帮我判断来得及吗？",
      "对比【17:30】从【无锡东亭】到【无锡东站】（必须在【18:15】前到达）的自驾、轨道交通+步行、网约车与错峰自驾四种出行方式。",
      "我【17:30】从【锡山经开区】出发，顺路去【东亭】超市、【荟聚中心】取快递、【映月湖】办事，最后到【无锡东站】，帮我优化最优顺路顺序。",
    ],
  },
  {
    id: "activity-chain-population",
    title: "群体活动链画像与错峰仿真 Skill",
    category: "群体仿真",
    badge: "群体仿真",
    summary:
      "分析片区群体活动链结构与三维错峰弹性池，并在配对随机种子下对比原状、仅错峰、仅配时与联合调整，支持一键送入微观推演实证。",
    prompts: [
      "分析【无锡锡山经开区】在【晚高峰 17:00–19:30】的群体活动链结构画像与三维错峰弹性分级，识别哪些人群适合优先错峰动员。",
      "针对【无锡锡山经开区核心出口】，在配对随机种子下比较「原状 / 仅错峰15分钟 / 仅信号配时 / 联合调整」四组方案，情景参与率设为【20%】，评估排队、延误与迟到率。",
      "在【锡东新城商务区】把错峰参与率提高到【30%】、延后【15分钟】，检验是否会引发后续活动迟到或出口二次排队高峰。",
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
