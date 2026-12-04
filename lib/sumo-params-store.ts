import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_SUMO_PARAMS,
  mergeAndValidateSumoParams,
  sanitizeParamsScenarioId,
  type SumoParamsPreset,
  type SumoParamsStoreFile,
} from "./sumo-params";

function paramsFilePath(scenarioId: string, cwd = process.cwd()): string {
  const safe = sanitizeParamsScenarioId(scenarioId);
  return resolve(cwd, ".traffic-pi", "params", `${safe}.json`);
}

function defaultStore(scenarioId: string): SumoParamsStoreFile {
  return {
    schemaVersion: 1,
    scenarioId: sanitizeParamsScenarioId(scenarioId),
    revision: 0,
    updatedAt: new Date().toISOString(),
    updatedBy: "ui",
    activePresetId: "default",
    rerunRequestedAt: null,
    params: structuredClone(DEFAULT_SUMO_PARAMS),
    customPresets: [],
  };
}

export function readParamsStore(scenarioId: string, cwd = process.cwd()): SumoParamsStoreFile {
  const file = paramsFilePath(scenarioId, cwd);
  const safeId = sanitizeParamsScenarioId(scenarioId);
  if (!existsSync(file)) {
    return defaultStore(safeId);
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const params = mergeAndValidateSumoParams(
      DEFAULT_SUMO_PARAMS,
      parsed.params as Record<string, unknown>,
    );
    const customPresets: SumoParamsPreset[] = Array.isArray(parsed.customPresets)
      ? parsed.customPresets
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .slice(0, 20)
          .map((item, idx) => ({
            id:
              typeof item.id === "string" && item.id.trim()
                ? item.id.trim().slice(0, 48)
                : `custom-${idx + 1}`,
            name:
              typeof item.name === "string" && item.name.trim()
                ? item.name.trim().slice(0, 40)
                : `自定义预设 ${idx + 1}`,
            description:
              typeof item.description === "string" ? item.description.slice(0, 120) : "用户保存预设",
            builtin: false,
            params: mergeAndValidateSumoParams(
              DEFAULT_SUMO_PARAMS,
              item.params as Record<string, unknown>,
            ),
          }))
      : [];
    return {
      schemaVersion: 1,
      scenarioId: safeId,
      revision: Number.isInteger(parsed.revision) ? Number(parsed.revision) : 0,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      updatedBy: parsed.updatedBy === "mcp" ? "mcp" : "ui",
      activePresetId:
        typeof parsed.activePresetId === "string" ? parsed.activePresetId : "default",
      rerunRequestedAt:
        typeof parsed.rerunRequestedAt === "number" ? parsed.rerunRequestedAt : null,
      params,
      customPresets,
    };
  } catch {
    return defaultStore(safeId);
  }
}

export function writeParamsStore(
  scenarioId: string,
  updater: (current: SumoParamsStoreFile) => SumoParamsStoreFile,
  cwd = process.cwd(),
): SumoParamsStoreFile {
  const file = paramsFilePath(scenarioId, cwd);
  const current = readParamsStore(scenarioId, cwd);
  let preservedUnknown: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (raw && typeof raw === "object") preservedUnknown = raw;
    } catch {
      preservedUnknown = {};
    }
  }

  const next = updater(current);
  const payload = {
    ...preservedUnknown,
    schemaVersion: 1,
    scenarioId: sanitizeParamsScenarioId(scenarioId),
    revision: current.revision + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: next.updatedBy,
    activePresetId: next.activePresetId,
    rerunRequestedAt: next.rerunRequestedAt,
    params: next.params,
    customPresets: next.customPresets,
  };

  mkdirSync(dirname(file), { recursive: true });
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tmpFile, file);
  return {
    schemaVersion: 1,
    scenarioId: payload.scenarioId,
    revision: payload.revision,
    updatedAt: payload.updatedAt,
    updatedBy: payload.updatedBy,
    activePresetId: payload.activePresetId,
    rerunRequestedAt: payload.rerunRequestedAt,
    params: payload.params,
    customPresets: payload.customPresets,
  };
}
