import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";
import {
  BUILTIN_SUMO_PRESETS,
  DEFAULT_SUMO_PARAMS,
  mergeAndValidateSumoParams,
  sanitizeParamsScenarioId,
} from "@/lib/sumo-params";
import { readParamsStore, writeParamsStore } from "@/lib/sumo-params-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const scenarioId = sanitizeParamsScenarioId(searchParams.get("scenario"));
  const store = readParamsStore(scenarioId);
  return NextResponse.json({
    ok: true,
    store,
    builtinPresets: BUILTIN_SUMO_PRESETS,
  });
}

export async function PUT(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先信任当前项目后再修改 SUMO 参数。" },
      { status: 403 },
    );
  }

  let body: {
    scenarioId?: string;
    presetId?: string;
    params?: Record<string, unknown>;
    triggerRerun?: boolean;
    updatedBy?: "ui" | "mcp";
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  const scenarioId = sanitizeParamsScenarioId(body.scenarioId);
  const store = writeParamsStore(scenarioId, (current) => {
    let baseParams = current.params;
    let activePresetId = current.activePresetId;

    if (body.presetId) {
      const found =
        BUILTIN_SUMO_PRESETS.find((p) => p.id === body.presetId) ??
        current.customPresets.find((p) => p.id === body.presetId);
      if (found) {
        baseParams = structuredClone(found.params);
        activePresetId = found.id;
      }
    }

    const merged = body.params
      ? mergeAndValidateSumoParams(baseParams, body.params)
      : baseParams;
    if (body.params && !body.presetId) {
      activePresetId = "custom";
    }

    return {
      ...current,
      updatedBy: body.updatedBy === "mcp" ? "mcp" : "ui",
      activePresetId,
      rerunRequestedAt: body.triggerRerun ? Date.now() : current.rerunRequestedAt,
      params: merged,
    };
  });

  return NextResponse.json({ ok: true, store, builtinPresets: BUILTIN_SUMO_PRESETS });
}

export async function POST(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先信任当前项目后再保存自定义预设。" },
      { status: 403 },
    );
  }

  let body: {
    action?: "save_preset" | "delete_preset";
    scenarioId?: string;
    name?: string;
    description?: string;
    presetId?: string;
    params?: Record<string, unknown>;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  const scenarioId = sanitizeParamsScenarioId(body.scenarioId);

  if (body.action === "delete_preset" && body.presetId) {
    const store = writeParamsStore(scenarioId, (current) => ({
      ...current,
      updatedBy: "ui",
      activePresetId: current.activePresetId === body.presetId ? "default" : current.activePresetId,
      customPresets: current.customPresets.filter((p) => p.id !== body.presetId),
    }));
    return NextResponse.json({ ok: true, store });
  }

  const name = String(body.name || "").trim().slice(0, 40);
  if (!name) {
    return NextResponse.json({ ok: false, error: "请输入自定义预设名称。" }, { status: 400 });
  }

  const store = writeParamsStore(scenarioId, (current) => {
    const id = `custom-${Date.now()}`;
    const validated = mergeAndValidateSumoParams(
      current.params ?? DEFAULT_SUMO_PARAMS,
      body.params,
    );
    return {
      ...current,
      updatedBy: "ui",
      activePresetId: id,
      params: validated,
      customPresets: [
        ...current.customPresets.slice(-14),
        {
          id,
          name,
          description: String(body.description || "用户自定义标定预设").slice(0, 120),
          builtin: false,
          params: validated,
        },
      ],
    };
  });

  return NextResponse.json({ ok: true, store });
}
