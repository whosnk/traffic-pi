import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { resolveSumoPythonBin } from "./sumo-live-manager";
import { listBuiltinSumoScenarios, resolveScenarioLoadRequest } from "./sumo-core-scenarios";

const MANAGER_VERSION = 3;

type PendingReq = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface SumoCoreStatus {
  running: boolean;
  loadedScenarioId: string | null;
  loadedScenarioName: string | null;
  lastSimTime: number | null;
  snapshots: string[];
  pythonBin: string;
}

class SumoCoreManager {
  private child: ChildProcessWithoutNullStreams | null = null;
  private workerMtimeMs = 0;
  private buffer = "";
  private pending = new Map<string, PendingReq>();
  private booting: Promise<void> | null = null;
  private loadedScenarioId: string | null = null;
  private loadedScenarioName: string | null = null;
  private lastSimTime: number | null = null;
  private snapshots: string[] = [];

  getStatus(): SumoCoreStatus {
    return {
      running: Boolean(this.child && !this.child.killed),
      loadedScenarioId: this.loadedScenarioId,
      loadedScenarioName: this.loadedScenarioName,
      lastSimTime: this.lastSimTime,
      snapshots: [...this.snapshots],
      pythonBin: resolveSumoPythonBin(),
    };
  }

  private async ensureWorker(): Promise<void> {
    const workerPath = resolve(process.cwd(), "integrations/sumo_core/worker.py");
    if (!existsSync(workerPath)) {
      throw new Error(`找不到纯 SUMO 内核脚本：${workerPath}`);
    }
    const currentMtime = statSync(workerPath).mtimeMs;
    if (this.child && !this.child.killed) {
      if (this.workerMtimeMs === currentMtime) return;
      // worker.py changed on disk — restart cleanly so new protocol fields take effect
      this.killWorker();
    }
    if (this.booting) return this.booting;

    this.workerMtimeMs = currentMtime;
    const pythonBin = resolveSumoPythonBin();

    this.booting = new Promise<void>((resolveBoot, rejectBoot) => {
      const child = spawn(pythonBin, [workerPath], {
        cwd: process.cwd(),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      });
      this.child = child;
      this.buffer = "";

      let settled = false;
      let stderrLog = "";
      const bootTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.killWorker();
          rejectBoot(new Error("SUMO 内核工作进程启动超时（>15s）。"));
        }
      }, 15000);

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrLog = (stderrLog + chunk).slice(-2000);
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        this.buffer += chunk;
        let idx = this.buffer.indexOf("\n");
        while (idx !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          idx = this.buffer.indexOf("\n");
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (msg.type === "booted" && !settled) {
              settled = true;
              clearTimeout(bootTimer);
              resolveBoot();
              continue;
            }
            const reqId = typeof msg.reqId === "string" ? msg.reqId : null;
            if (reqId && this.pending.has(reqId)) {
              const entry = this.pending.get(reqId)!;
              this.pending.delete(reqId);
              clearTimeout(entry.timer);
              if (msg.ok === false) {
                entry.reject(new Error(String(msg.error || "SUMO 内核执行失败")));
              } else {
                entry.resolve(msg);
              }
            }
          } catch {
            // Ignore non-JSON diagnostic lines.
          }
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          rejectBoot(new Error(`无法启动 SUMO Python (${pythonBin}): ${err.message}`));
        }
        this.resetState(new Error(`SUMO 内核异常中断: ${err.message}`));
      });

      child.once("exit", (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          rejectBoot(new Error(`SUMO 内核启动失败 (exit ${code}): ${stderrLog.trim() || "请检查 libsumo 环境"}`));
        }
        this.resetState(new Error(`SUMO 内核进程已退出 (code ${code})`));
      });
    }).finally(() => {
      this.booting = null;
    });

    return this.booting;
  }

  private resetState(reason: Error) {
    this.child = null;
    this.loadedScenarioId = null;
    this.loadedScenarioName = null;
    this.lastSimTime = null;
    this.snapshots = [];
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }

  killWorker() {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // Ignore kill failures.
      }
    }
    this.resetState(new Error("SUMO 内核已手动停止"));
  }

  async dispatch(action: string, params: Record<string, unknown> = {}, timeoutMs = 45000): Promise<Record<string, unknown>> {
    if (action === "list_scenarios") {
      return {
        ok: true,
        scenarios: listBuiltinSumoScenarios(),
        status: this.getStatus(),
      };
    }

    if (action === "stop") {
      this.killWorker();
      return { ok: true, stopped: true, status: this.getStatus() };
    }

    await this.ensureWorker();
    if (!this.child || this.child.killed) {
      throw new Error("SUMO 内核未就绪。");
    }

    let payload: Record<string, unknown> = { ...params, action };
    if (action === "load_scenario") {
      const resolved = resolveScenarioLoadRequest({
        scenarioId: typeof params.scenarioId === "string" ? params.scenarioId : undefined,
        netFile: typeof params.netFile === "string" ? params.netFile : undefined,
        routeFile: typeof params.routeFile === "string" ? params.routeFile : undefined,
        name: typeof params.name === "string" ? params.name : undefined,
      });
      payload = {
        ...payload,
        ...resolved,
        warmupSteps: params.warmupSteps ?? resolved.defaultWarmupSteps,
      };
    }

    const reqId = randomUUID();
    payload.reqId = reqId;

    const response = await new Promise<Record<string, unknown>>((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        rejectReq(new Error(`SUMO 内核命令 ${action} 超时（>${Math.round(timeoutMs / 1000)}s）。`));
      }, timeoutMs);
      this.pending.set(reqId, { resolve: resolveReq, reject: rejectReq, timer });
      this.child!.stdin.write(`${JSON.stringify(payload)}\n`);
    });

    if (action === "load_scenario") {
      this.loadedScenarioId = String(response.scenarioId ?? "");
      this.loadedScenarioName = String(response.scenarioName ?? "");
      this.snapshots = [];
    }
    if (action === "save_snapshot" && Array.isArray(response.snapshots)) {
      this.snapshots = response.snapshots.map(String);
    }
    const frame = response.frame as { t?: number } | undefined;
    if (frame && typeof frame.t === "number") {
      this.lastSimTime = frame.t;
    }

    return response;
  }
}

const globalRef = globalThis as typeof globalThis & {
  __sumoCoreManager?: SumoCoreManager;
  __sumoCoreManagerVersion?: number;
};

export function getSumoCoreManager(): SumoCoreManager {
  if (!globalRef.__sumoCoreManager || globalRef.__sumoCoreManagerVersion !== MANAGER_VERSION) {
    globalRef.__sumoCoreManager?.killWorker();
    globalRef.__sumoCoreManager = new SumoCoreManager();
    globalRef.__sumoCoreManagerVersion = MANAGER_VERSION;
  }
  return globalRef.__sumoCoreManager;
}
