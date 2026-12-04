import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";
import {
  sanitizeSignalScenarioId,
  validateJunctionSignalOverride,
} from "@/lib/sumo-signals";
import { readSignalStore, writeSignalStore } from "@/lib/sumo-signals-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const scenarioId = sanitizeSignalScenarioId(searchParams.get("scenario"));
  const store = readSignalStore(scenarioId);
  return NextResponse.json({ ok: true, store });
}

export async function PUT(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先信任当前项目后再保存信号灯配置。" },
      { status: 403 },
    );
  }

  let body: {
    scenarioId?: string;
    autoGuessEnabled?: boolean;
    junction?: unknown;
  };
  try {
    body = (await request.json()) as {
      scenarioId?: string;
      autoGuessEnabled?: boolean;
      junction?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  const scenarioId = sanitizeSignalScenarioId(body.scenarioId);
  let validatedJunction = null;
  if (body.junction !== undefined) {
    const check = validateJunctionSignalOverride(body.junction);
    if (!check.ok) {
      return NextResponse.json({ ok: false, error: check.error }, { status: 400 });
    }
    validatedJunction = check.value;
  }

  const store = writeSignalStore(scenarioId, (current) => ({
    ...current,
    autoGuessEnabled:
      typeof body.autoGuessEnabled === "boolean"
        ? body.autoGuessEnabled
        : current.autoGuessEnabled,
    junctions: validatedJunction
      ? {
          ...current.junctions,
          [String(validatedJunction.intersectionId)]: validatedJunction,
        }
      : current.junctions,
  }));

  return NextResponse.json({ ok: true, store });
}

export async function DELETE(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先信任当前项目后再重置信号灯配置。" },
      { status: 403 },
    );
  }

  const { searchParams } = new URL(request.url);
  const scenarioId = sanitizeSignalScenarioId(searchParams.get("scenario"));
  const idRaw = searchParams.get("intersectionId");
  if (!idRaw || !/^\d+$/.test(idRaw)) {
    return NextResponse.json({ ok: false, error: "缺少有效的 intersectionId 参数。" }, { status: 400 });
  }

  const store = writeSignalStore(scenarioId, (current) => {
    const nextJunctions = { ...current.junctions };
    delete nextJunctions[idRaw];
    return { ...current, junctions: nextJunctions };
  });

  return NextResponse.json({ ok: true, store });
}
