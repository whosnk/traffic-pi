import type {
  SumoCanvasSolveRequest,
  SumoCanvasSolveResult,
  SumoLiveInitResponse,
  SumoMacroNetwork,
} from "./sumo-canvas-types";

export async function fetchSumoMacroNetwork(
  scenarioId: string,
  signal?: AbortSignal,
): Promise<SumoMacroNetwork> {
  const res = await fetch(
    `/api/sumo-canvas/network?scenario=${encodeURIComponent(scenarioId)}`,
    { signal },
  );
  const data = (await res.json()) as SumoMacroNetwork | { ok?: false; error?: string };
  if (!res.ok || !("ok" in data) || !data.ok) {
    throw new Error(("error" in data && data.error) || "加载宏观路网失败");
  }
  return data;
}

export async function solveSumoCanvasSubnetwork(
  payload: SumoCanvasSolveRequest,
  signal?: AbortSignal,
): Promise<SumoCanvasSolveResult> {
  const res = await fetch("/api/sumo-canvas/solve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const data = (await res.json()) as SumoCanvasSolveResult | { ok?: false; error?: string };
  if (!res.ok || !("ok" in data) || !data.ok) {
    throw new Error(("error" in data && data.error) || "局部 SUMO 求解失败");
  }
  return data;
}

export async function startSumoLiveSession(
  payload: SumoCanvasSolveRequest & { round?: "baseline" | "candidate" },
  signal?: AbortSignal,
): Promise<SumoLiveInitResponse> {
  const res = await fetch("/api/sumo-canvas/live", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const data = (await res.json()) as SumoLiveInitResponse | { ok?: false; error?: string };
  if (!res.ok || !("ok" in data) || !data.ok) {
    throw new Error(("error" in data && data.error) || "启动 SUMO 实时步进会话失败");
  }
  return data;
}

export async function sendSumoLiveCommand(
  sessionId: string,
  command:
    | { action: "play" }
    | { action: "pause" }
    | { action: "step"; steps?: number }
    | { action: "set_speed"; speed: number }
    | { action: "stop" },
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/sumo-canvas/live/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = (await res.json()) as { ok: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "实时步进指令执行失败");
  }
  return data;
}
