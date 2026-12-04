import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { createSumoLiveSession } from "@/lib/sumo-live-manager";
import type { SumoCanvasSolveRequest } from "@/lib/sumo-canvas-types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先信任当前项目后再启动 SUMO 实时步进。" },
      { status: 403 },
    );
  }

  let body: SumoCanvasSolveRequest & { round?: "baseline" | "candidate" };
  try {
    body = (await request.json()) as SumoCanvasSolveRequest & {
      round?: "baseline" | "candidate";
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  if (!body.source) {
    return NextResponse.json({ ok: false, error: "缺少仿真源配置 source。" }, { status: 400 });
  }

  try {
    const init = await createSumoLiveSession(body);
    return NextResponse.json(init);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
