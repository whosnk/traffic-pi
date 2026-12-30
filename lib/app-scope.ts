import type { SessionInfo } from "./types";

export type AppScope = "abstreet" | "smart-canvas" | "activity-chain" | "sumo" | "gis";
export type SessionScopeFilter = AppScope | "all";

export interface AppScopeMeta {
  id: AppScope;
  label: string;
  shortLabel: string;
  icon: string;
  chatHeading: string;
  chatSubtitle: string;
  workspaceButtonLabel: string;
  showsTrafficSkills: boolean;
}

export const APP_SCOPES: Record<AppScope, AppScopeMeta> = {
  abstreet: {
    id: "abstreet",
    label: "路网推演台",
    shortLabel: "路网推演",
    icon: "▷",
    chatHeading: "交通智能体",
    chatSubtitle: "路网推演技能 · 拥堵诊断与信控优化",
    workspaceButtonLabel: "路网推演工作台",
    showsTrafficSkills: true,
  },
  "smart-canvas": {
    id: "smart-canvas",
    label: "路网画布",
    shortLabel: "画布",
    icon: "✦",
    chatHeading: "交通智能体",
    chatSubtitle: "微观路网协同推演技能",
    workspaceButtonLabel: "路网画布",
    showsTrafficSkills: false,
  },
  "activity-chain": {
    id: "activity-chain",
    label: "智能行程推演",
    shortLabel: "行程推演",
    icon: "⇄",
    chatHeading: "交通智能体",
    chatSubtitle: "行程推演技能 · 个人重排与群体错峰",
    workspaceButtonLabel: "行程推演工作台",
    showsTrafficSkills: false,
  },
  sumo: {
    id: "sumo",
    label: "批量实验台",
    shortLabel: "实验台",
    icon: "◇",
    chatHeading: "交通智能体",
    chatSubtitle: "批量实验技能 · 方案对照与参数评估",
    workspaceButtonLabel: "批量实验台",
    showsTrafficSkills: false,
  },
  gis: {
    id: "gis",
    label: "空间分析与报告",
    shortLabel: "分析报告",
    icon: "▧",
    chatHeading: "交通智能体",
    chatSubtitle: "空间分析技能 · 图层诊断与指标汇总",
    workspaceButtonLabel: "空间分析与报告",
    showsTrafficSkills: false,
  },
};

const SESSION_SCOPE_STORAGE_KEY = "traffic-pi-session-scopes-v1";

function isAppScope(value: unknown): value is AppScope {
  return (
    value === "abstreet" ||
    value === "smart-canvas" ||
    value === "activity-chain" ||
    value === "sumo" ||
    value === "gis"
  );
}

export function loadSessionScopeMap(): Record<string, AppScope> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(SESSION_SCOPE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, AppScope> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (isAppScope(val)) result[key] = val;
    }
    return result;
  } catch {
    return {};
  }
}

export function saveSessionScope(sessionId: string, scope: AppScope): Record<string, AppScope> {
  const map = loadSessionScopeMap();
  map[sessionId] = scope;
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(SESSION_SCOPE_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }
  return map;
}

export function resolveSessionScope(
  session: Pick<SessionInfo, "id" | "name" | "firstMessage">,
  scopeMap: Record<string, AppScope>,
): AppScope {
  const explicit = scopeMap[session.id];
  if (explicit) return explicit;
  const text = `${session.name ?? ""} ${session.firstMessage ?? ""}`;
  if (
    text.includes("/skill:activity-chain") ||
    text.includes('name="activity-chain"') ||
    text.includes("活动链") ||
    text.includes("错峰")
  ) {
    return "activity-chain";
  }
  return "abstreet";
}

export function filterSessionsByScope<T extends Pick<SessionInfo, "id" | "name" | "firstMessage">>(
  sessions: T[],
  filter: SessionScopeFilter,
  scopeMap: Record<string, AppScope>,
): T[] {
  if (filter === "all") return sessions;
  return sessions.filter((session) => resolveSessionScope(session, scopeMap) === filter);
}
