import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  sanitizeSignalScenarioId,
  validateJunctionSignalOverride,
  type SumoJunctionSignalOverride,
  type SumoSignalStoreFile,
} from "./sumo-signals";

function signalFilePath(scenarioId: string, cwd = process.cwd()): string {
  const safe = sanitizeSignalScenarioId(scenarioId);
  return resolve(cwd, ".traffic-pi", "signals", `${safe}.json`);
}

function defaultStore(scenarioId: string): SumoSignalStoreFile {
  return {
    schemaVersion: 1,
    scenarioId: sanitizeSignalScenarioId(scenarioId),
    updatedAt: new Date().toISOString(),
    autoGuessEnabled: true,
    junctions: {},
  };
}

export function readSignalStore(scenarioId: string, cwd = process.cwd()): SumoSignalStoreFile {
  const file = signalFilePath(scenarioId, cwd);
  const safeId = sanitizeSignalScenarioId(scenarioId);
  if (!existsSync(file)) {
    return defaultStore(safeId);
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const rawJunctions =
      parsed.junctions && typeof parsed.junctions === "object"
        ? (parsed.junctions as Record<string, unknown>)
        : {};
    const junctions: Record<string, SumoJunctionSignalOverride> = {};
    for (const [key, item] of Object.entries(rawJunctions)) {
      const checked = validateJunctionSignalOverride(item);
      if (checked.ok) {
        junctions[String(checked.value.intersectionId)] = checked.value;
      } else if (/^\d+$/.test(key)) {
        // Skip invalid entries safely without crashing the store
      }
    }
    return {
      schemaVersion: 1,
      scenarioId: safeId,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      autoGuessEnabled:
        typeof parsed.autoGuessEnabled === "boolean" ? parsed.autoGuessEnabled : true,
      junctions,
    };
  } catch {
    return defaultStore(safeId);
  }
}

export function writeSignalStore(
  scenarioId: string,
  updater: (current: SumoSignalStoreFile) => SumoSignalStoreFile,
  cwd = process.cwd(),
): SumoSignalStoreFile {
  const file = signalFilePath(scenarioId, cwd);
  const current = readSignalStore(scenarioId, cwd);
  let preservedUnknown: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (raw && typeof raw === "object") {
        preservedUnknown = raw;
      }
    } catch {
      preservedUnknown = {};
    }
  }

  const next = updater(current);
  const payload = {
    ...preservedUnknown,
    schemaVersion: 1,
    scenarioId: sanitizeSignalScenarioId(scenarioId),
    updatedAt: new Date().toISOString(),
    autoGuessEnabled: next.autoGuessEnabled,
    junctions: next.junctions,
  };

  mkdirSync(dirname(file), { recursive: true });
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tmpFile, file);
  return {
    schemaVersion: 1,
    scenarioId: payload.scenarioId,
    updatedAt: payload.updatedAt,
    autoGuessEnabled: payload.autoGuessEnabled,
    junctions: next.junctions,
  };
}
