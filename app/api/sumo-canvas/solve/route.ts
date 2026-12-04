import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { runCanvasRunner } from "@/lib/sumo-live-manager";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先在 Traffic Pi 中信任当前项目后再运行局部 SUMO 仿真。" },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  if (!body.source || typeof body.source !== "object") {
    return NextResponse.json({ ok: false, error: "缺少仿真源配置 source。" }, { status: 400 });
  }

  try {
    const result = await runCanvasRunner(
      {
        action: "solve",
        source: body.source,
        params: body.params ?? {},
      },
      60000,
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
