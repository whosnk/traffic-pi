import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { runCanvasRunner } from "@/lib/sumo-live-manager";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先在 Traffic Pi 中信任当前项目后再加载 SUMO 路网。" },
      { status: 403 },
    );
  }

  const { searchParams } = new URL(request.url);
  const scenarioId = searchParams.get("scenario") || "nanjing_south_ride_hailing";

  try {
    const result = await runCanvasRunner(
      {
        action: "macro_network",
        scenarioId,
      },
      30000,
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
