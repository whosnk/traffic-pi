import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type {
  SumoCanvasFrame,
  SumoCanvasSolveRequest,
  SumoLiveInitResponse,
  SumoMicroGeometry,
  SumoSignalMeta,
} from "./sumo-canvas-types";

export function resolveSumoPythonBin(): string {
  if (process.env.LOCAL_SUMO_PYTHON && existsSync(process.env.LOCAL_SUMO_PYTHON)) {
    return process.env.LOCAL_SUMO_PYTHON;
  }
  if (process.env.SIMTREND_PYTHON && existsSync(process.env.SIMTREND_PYTHON)) {
    return process.env.SIMTREND_PYTHON;
  }
  return process.env.SIMTREND_PYTHON || "python";
}

export function runCanvasRunner(
  payload: Record<string, unknown>,
  timeoutMs = 60000,
): Promise<Record<string, unknown>> {
  const runnerPath = resolve(process.cwd(), "integrations/local_sumo/canvas_runner.py");
  if (!existsSync(runnerPath)) {
    return Promise.reject(new Error("找不到统一 SUMO 引擎脚本 canvas_runner.py。"));
  }
  const pythonBin = resolveSumoPythonBin();

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, [runnerPath], {
      cwd: resolve(process.cwd(), "integrations/local_sumo"),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error(`SUMO 引擎执行超时（>${Math.round(timeoutMs / 1000)}s）。`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 64 * 1024 * 1024) {
        child.kill();
        clearTimeout(timer);
        rejectPromise(new Error("SUMO 引擎返回数据超过 64MB 限制。"));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-3000);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`无法启动 SUMO Python（${pythonBin}）：${err.message}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        if (code !== 0 || parsed.ok === false) {
          rejectPromise(new Error(String(parsed.error || stderr || `SUMO 引擎异常退出 (${code})`)));
          return;
        }
        resolvePromise(parsed);
      } catch {
        rejectPromise(
          new Error(
            `SUMO 引擎输出解析失败（退出码 ${code}）：${stderr.trim() || "请检查 Python / libsumo 环境"}`,
          ),
        );
      }
    });

    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

type LiveListener = (event: Record<string, unknown>) => void;

class SumoLiveSession {
  readonly id: string;
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private listeners = new Set<LiveListener>();
  private queue: Promise<void> = Promise.resolve();
  private pendingResolve: ((msg: Record<string, unknown>) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private playing = false;
  private speed = 1;
  private playTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastFrame: SumoCanvasFrame | null = null;

  constructor(id: string) {
    this.id = id;
    const workerPath = resolve(process.cwd(), "integrations/local_sumo/live_worker.py");
    if (!existsSync(workerPath)) {
      throw new Error("找不到实时步进脚本 live_worker.py。");
    }
    const pythonBin = resolveSumoPythonBin();
    this.child = spawn(pythonBin, [workerPath], {
      cwd: resolve(process.cwd(), "integrations/local_sumo"),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });

    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf("\n");
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line) {
          this.handleLine(line);
        }
        idx = this.buffer.indexOf("\n");
      }
    });

    this.child.stderr.setEncoding("utf8").on("data", () => {
      // Keep stderr drained so pipe never blocks
    });

    this.child.once("close", () => {
      this.closed = true;
      this.clearTimers();
      if (this.pendingReject) {
        const rej = this.pendingReject;
        this.pendingReject = null;
        this.pendingResolve = null;
        rej(new Error("SUMO 实时步进子进程已退出。"));
      }
      this.broadcast({ type: "stopped" });
      liveSessions().delete(this.id);
    });

    this.touchIdle();
  }

  private handleLine(line: string) {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type === "frame" && msg.frame) {
        this.lastFrame = msg.frame as SumoCanvasFrame;
        this.broadcast(msg);
      } else if (msg.type === "ready" && msg.frame) {
        this.lastFrame = msg.frame as SumoCanvasFrame;
      } else if (msg.type === "error") {
        this.broadcast(msg);
      }
      if (this.pendingResolve) {
        const res = this.pendingResolve;
        this.pendingResolve = null;
        this.pendingReject = null;
        res(msg);
      }
    } catch {
      // ignore malformed diagnostic lines
    }
  }

  private touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void this.stop();
    }, 5 * 60 * 1000);
  }

  private clearTimers() {
    if (this.playTimer) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private broadcast(event: Record<string, unknown>) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // ignore closed listener
      }
    }
  }

  private sendRaw(cmd: Record<string, unknown>, timeoutMs = 30000): Promise<Record<string, unknown>> {
    this.touchIdle();
    const task = this.queue.then(
      () =>
        new Promise<Record<string, unknown>>((res, rej) => {
          if (this.closed) {
            rej(new Error("实时步进会话已关闭。"));
            return;
          }
          const timer = setTimeout(() => {
            if (this.pendingReject === onRej) {
              this.pendingReject = null;
              this.pendingResolve = null;
            }
            rej(new Error("实时步进命令超时。"));
          }, timeoutMs);

          const onRes = (msg: Record<string, unknown>) => {
            clearTimeout(timer);
            if (msg.type === "error") {
              rej(new Error(String(msg.error || "SUMO 实时步进出错")));
            } else {
              res(msg);
            }
          };
          const onRej = (err: Error) => {
            clearTimeout(timer);
            rej(err);
          };

          this.pendingResolve = onRes;
          this.pendingReject = onRej;
          this.child.stdin.write(`${JSON.stringify(cmd)}\n`);
        }),
    );
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async init(
    payload: SumoCanvasSolveRequest & { round?: "baseline" | "candidate" },
  ): Promise<SumoLiveInitResponse> {
    const msg = await this.sendRaw({
      cmd: "init",
      source: payload.source,
      params: payload.params ?? {},
      round: payload.round ?? "candidate",
    });
    return {
      ok: true,
      sessionId: this.id,
      strategy: (msg.strategy as "signal_timing" | "entrance_metering") ?? "signal_timing",
      strategyTitle: String(msg.strategyTitle ?? "SUMO 实时步进"),
      subnetworkStats: msg.subnetworkStats as SumoLiveInitResponse["subnetworkStats"],
      microGeometry: msg.microGeometry as SumoMicroGeometry,
      signalsMeta: (msg.signalsMeta as SumoSignalMeta[]) ?? [],
      frame: msg.frame as SumoCanvasFrame,
    };
  }

  async step(steps = 1): Promise<Record<string, unknown>> {
    return this.sendRaw({ cmd: "step", steps: Math.max(1, Math.min(10, Math.round(steps))) });
  }

  play() {
    if (this.closed || this.playing) return;
    this.playing = true;
    this.scheduleNextTick();
  }

  pause() {
    this.playing = false;
    if (this.playTimer) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }
  }

  setSpeed(speed: number) {
    this.speed = Math.max(0.5, Math.min(10, speed));
  }

  private scheduleNextTick() {
    if (!this.playing || this.closed) return;
    const intervalMs = Math.max(120, Math.round(1000 / Math.max(1, this.speed)));
    this.playTimer = setTimeout(async () => {
      if (!this.playing || this.closed) return;
      try {
        const res = await this.step(1);
        if (res.done) {
          this.pause();
          return;
        }
      } catch {
        this.pause();
        return;
      }
      this.scheduleNextTick();
    }, intervalMs);
  }

  subscribe(listener: LiveListener): () => void {
    this.listeners.add(listener);
    if (this.lastFrame) {
      listener({ type: "frame", frame: this.lastFrame, done: false });
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  async stop() {
    if (this.closed) return;
    this.pause();
    this.clearTimers();
    try {
      await this.sendRaw({ cmd: "stop" }, 3000);
    } catch {
      // ignore
    }
    if (!this.closed) {
      this.closed = true;
      this.child.kill();
    }
    liveSessions().delete(this.id);
  }
}

declare global {
  var __piSumoLiveSessions: Map<string, SumoLiveSession> | undefined;
}

function liveSessions(): Map<string, SumoLiveSession> {
  if (!globalThis.__piSumoLiveSessions) {
    globalThis.__piSumoLiveSessions = new Map();
  }
  return globalThis.__piSumoLiveSessions;
}

export async function createSumoLiveSession(
  payload: SumoCanvasSolveRequest & { round?: "baseline" | "candidate" },
): Promise<SumoLiveInitResponse> {
  const map = liveSessions();
  // Cap concurrent live libsumo workers to protect memory
  if (map.size >= 4) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) {
      await map.get(oldestKey)?.stop();
    }
  }
  const id = `sumo-live-${randomUUID().slice(0, 8)}`;
  const session = new SumoLiveSession(id);
  map.set(id, session);
  try {
    return await session.init(payload);
  } catch (err) {
    await session.stop();
    throw err;
  }
}

export function getSumoLiveSession(sessionId: string): SumoLiveSession | undefined {
  return liveSessions().get(sessionId);
}
