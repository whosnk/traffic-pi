import { NextRequest, NextResponse } from "next/server";
import { getSumoCoreManager } from "@/lib/sumo-core-manager";
import { listBuiltinSumoScenarios, resolveScenarioLoadRequest } from "@/lib/sumo-core-scenarios";

export const runtime = "nodejs";

const ALLOWED_ACTIONS = new Set([
  "list_scenarios",
  "load_scenario",
  "step",
  "frame",
  "save_snapshot",
  "load_snapshot",
  "detect_congestion",
  "get_signal_plan",
  "update_signal_plan",
  "compare_scenarios",
  "apply_stagger_scenario",
  "stop",
]);

export async function GET() {
  const manager = getSumoCoreManager();
  return NextResponse.json({
    ok: true,
    scenarios: listBuiltinSumoScenarios(),
    status: manager.getStatus(),
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    if (!ALLOWED_ACTIONS.has(action)) {
      return NextResponse.json(
        { ok: false, error: `不支持的 SUMO 内核操作: ${action || "(empty)"}` },
        { status: 400 },
      );
    }
    const manager = getSumoCoreManager();
    let payload = body;
    if (action === "load_scenario") {
      const resolved = resolveScenarioLoadRequest({
        scenarioId: typeof body.scenarioId === "string" ? body.scenarioId : undefined,
        netFile: typeof body.netFile === "string" ? body.netFile : undefined,
        routeFile: typeof body.routeFile === "string" ? body.routeFile : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
      });
      payload = {
        ...body,
        ...resolved,
        warmupSteps: body.warmupSteps ?? resolved.defaultWarmupSteps,
      };
    }
    const result = await manager.dispatch(action, payload);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
