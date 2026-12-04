"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type {
  SumoJunctionSignalOverride,
  SumoSignalConfigItem,
} from "@/lib/sumo-signals";
import { SignalEditorPanel } from "./SignalEditorPanel";

const ORIGIN_COLORS = ["#2aa796", "#4b8ce8", "#e59a38", "#9c6ade", "#df6072", "#59b5c4"];

export type SelectedSimulationObject = {
  kind: "road" | "intersection";
  id: number;
  name?: string;
  lengthMeters?: number;
  lanes?: number;
  intersections?: number[];
  signalized?: boolean;
  roads?: { id: number; name: string }[];
  metrics?: { queueVehicles: number; meanVehicleSpeedKph: number }[];
  simulationTime: number;
};

type Origins = {
  totalPassages: number;
  windowStart: number;
  simulationTime: number;
  complete: boolean;
  truncated: boolean;
  countDefinition: string;
  sources: {
    roadId: number;
    direction: string;
    count: number;
    share: number;
    upstreamIntersectionId: number;
  }[];
};

export function SimulationObjectPanel({
  object,
  request,
  onClose,
  onSelect,
  onLocalSumo,
  localSumoBusy = false,
  signalOverride = null,
  solvedSignalConfig = null,
  autoGuessSignals = true,
  liveSignalCountdown = null,
  onSaveSignal,
  onResetSignal,
}: {
  object: SelectedSimulationObject;
  request: (
    action: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  onClose: () => void;
  onSelect: (kind: "road" | "intersection", id: number) => void;
  onLocalSumo?: (target: {
    roadId?: number;
    intersectionId?: number;
    strategy?: "auto" | "signal_timing" | "entrance_metering";
    hops?: 1 | 2 | 3;
  }) => void;
  localSumoBusy?: boolean;
  signalOverride?: SumoJunctionSignalOverride | null;
  solvedSignalConfig?: SumoSignalConfigItem | null;
  autoGuessSignals?: boolean;
  liveSignalCountdown?: { phaseIdx: number; remainingSec: number } | null;
  onSaveSignal?: (override: SumoJunctionSignalOverride) => Promise<void>;
  onResetSignal?: (intersectionId: number) => Promise<void>;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [windowSeconds, setWindowSeconds] = useState<number | null>(300);
  const [sumoHops, setSumoHops] = useState<1 | 2 | 3>(2);
  const [layer, setLayer] = useState(false);
  const [origins, setOrigins] = useState<Origins | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setHost(document.getElementById("traffic-object-host"));
  }, []);

  useEffect(() => {
    if (object.kind !== "intersection") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function read() {
      if (!document.hidden)
        try {
          const value = (await request(
            layer ? "set_intersection_origin_visualization" : "get_intersection_origins",
            { intersectionId: object.id, windowSeconds, ...(layer ? { enabled: true } : {}) },
            controller.signal,
          )) as Origins;
          if (!stopped) {
            setOrigins(value);
            setError("");
          }
        } catch (err) {
          if (!stopped) setError(String(err));
        }
      if (!stopped) timer = setTimeout(() => void read(), 2000);
    }
    void read();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      void request("set_intersection_origin_visualization", { enabled: false }).catch(() => {});
    };
  }, [object.kind, object.id, windowSeconds, layer, request]);

  if (!host) return null;

  const sortedSources = origins
    ? [...origins.sources].sort((a, b) => b.count - a.count || a.roadId - b.roadId)
    : [];

  return createPortal(
    <section className="traffic-object-panel" aria-label="仿真对象详情">
      <header>
        <div>
          <span className="traffic-object-kind">
            {object.kind === "road"
              ? "道路对象"
              : object.signalized
                ? "信号控制路口"
                : "非信号控制路口"}
          </span>
          <strong>
            {object.kind === "road"
              ? object.name && object.name !== "???"
                ? object.name
                : "道路"
              : "交叉口"}{" "}
            · {object.id}
          </strong>
        </div>
        <button type="button" onClick={onClose}>
          关闭详情
        </button>
      </header>
      <p className="traffic-object-meta">
        采集时刻 {object.simulationTime.toFixed(1)} 秒 · 只读详情
      </p>

      {onLocalSumo && (
        <div className="traffic-sumo-launch">
          <div>
            <strong>⚡ SUMO {sumoHops}跳局部精仿</strong>
            <small>导出当前上下游 {sumoHops} 跳子网，libsumo 秒级完成双轮对比并在 A/B Street 流畅叠加</small>
          </div>
          <div className="traffic-sumo-launch-actions">
            <select
              aria-label="选择局部跳数"
              disabled={localSumoBusy}
              value={sumoHops}
              onChange={(e) => setSumoHops(Number(e.target.value) as 1 | 2 | 3)}
            >
              <option value={1}>1 跳核心</option>
              <option value={2}>2 跳子网</option>
              <option value={3}>3 跳扩展</option>
            </select>
            <button
              type="button"
              className="traffic-sumo-launch-primary"
              disabled={localSumoBusy}
              onClick={() =>
                onLocalSumo(
                  object.kind === "road"
                    ? { roadId: object.id, strategy: "auto", hops: sumoHops }
                    : { intersectionId: object.id, strategy: "auto", hops: sumoHops },
                )
              }
            >
              {localSumoBusy ? "SUMO 求解中…" : `启动 ${sumoHops}跳极速验证`}
            </button>
            <button
              type="button"
              disabled={localSumoBusy}
              onClick={() =>
                onLocalSumo(
                  object.kind === "road"
                    ? { roadId: object.id, strategy: "entrance_metering", hops: sumoHops }
                    : { intersectionId: object.id, strategy: "entrance_metering", hops: sumoHops },
                )
              }
            >
              仅入口控流
            </button>
          </div>
        </div>
      )}

      {object.kind === "road" ? (
        <>
          <div className="traffic-object-kpis">
            <div>
              <span>长度</span>
              <strong>{object.lengthMeters?.toFixed(0) ?? "—"} m</strong>
            </div>
            <div>
              <span>车道数</span>
              <strong>{object.lanes ?? "—"}</strong>
            </div>
            <div>
              <span>采集排队</span>
              <strong>{object.metrics?.[0]?.queueVehicles ?? "—"} 辆</strong>
            </div>
            <div>
              <span>历史均速</span>
              <strong>
                {object.metrics?.[0]?.meanVehicleSpeedKph?.toFixed(1) ?? "—"} km/h
              </strong>
            </div>
          </div>
          <small className="traffic-object-note">历史行程平均车速，非瞬时测速。</small>
          <h3>关联交叉口</h3>
          <div className="traffic-object-chips">
            {object.intersections?.map((id) => (
              <button type="button" key={id} onClick={() => onSelect("intersection", id)}>
                查看交叉口 {id}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          {onSaveSignal && onResetSignal && (
            <SignalEditorPanel
              intersectionId={object.id}
              osmSignalized={Boolean(object.signalized)}
              connectedRoads={object.roads ?? []}
              savedOverride={signalOverride}
              solvedConfig={solvedSignalConfig}
              autoGuessEnabled={autoGuessSignals}
              livePhaseIdx={liveSignalCountdown?.phaseIdx ?? null}
              liveRemainingSec={liveSignalCountdown?.remainingSec ?? null}
              busy={localSumoBusy}
              onSave={onSaveSignal}
              onReset={onResetSignal}
            />
          )}

          <h3>关联道路</h3>
          <div className="traffic-object-chips">
            {object.roads?.map((r) => (
              <button type="button" key={r.id} onClick={() => onSelect("road", r.id)}>
                {r.name !== "???" ? r.name : "道路"}（{r.id}）
              </button>
            ))}
          </div>

          <h3>车辆来源分布</h3>
          <div className="traffic-origin-controls">
            <div role="group" aria-label="来源统计窗口">
              {[300, 900, null].map((value) => (
                <button
                  key={String(value)}
                  type="button"
                  aria-pressed={windowSeconds === value}
                  onClick={() => setWindowSeconds(value)}
                >
                  {value === null ? "累计" : `${value / 60}分钟`}
                </button>
              ))}
            </div>
            <label className="traffic-origin-toggle">
              <input
                type="checkbox"
                checked={layer}
                onChange={(e) => setLayer(e.target.checked)}
              />
              显示来源图层
            </label>
          </div>

          {origins && (
            <div className="traffic-origins-card">
              <div className="traffic-origins-summary">
                <strong>{origins.totalPassages}</strong>
                <span>
                  实际驶入辆次 · {origins.windowStart.toFixed(0)}—
                  {origins.simulationTime.toFixed(0)} 秒
                </span>
              </div>

              {!!sortedSources.length && (
                <>
                  <div
                    className="traffic-origin-stacked"
                    aria-label="各上游入口流量占比总览"
                  >
                    {sortedSources.map((s, idx) => (
                      <span
                        key={`${s.roadId}:${s.direction}`}
                        style={{
                          width: `${Math.max(2, s.share * 100)}%`,
                          background: ORIGIN_COLORS[idx % ORIGIN_COLORS.length],
                        }}
                        title={`道路 ${s.roadId} (${s.direction})：${s.count} 辆次 (${(s.share * 100).toFixed(1)}%)`}
                      />
                    ))}
                  </div>
                  <ul className="traffic-origin-bars">
                    {sortedSources.map((s, idx) => {
                      const color = ORIGIN_COLORS[idx % ORIGIN_COLORS.length];
                      return (
                        <li key={`${s.roadId}:${s.direction}`}>
                          <div className="traffic-origin-bar-head">
                            <button
                              type="button"
                              onClick={() => onSelect("road", s.roadId)}
                            >
                              <i style={{ background: color }} aria-hidden="true" />
                              道路 {s.roadId} · {s.direction}
                            </button>
                            <span className="traffic-origin-stat">
                              <strong>{s.count}</strong> 辆次 ({(s.share * 100).toFixed(1)}%)
                            </span>
                          </div>
                          <div className="traffic-origin-bar-track">
                            <div
                              className="traffic-origin-bar-fill"
                              style={{
                                width: `${Math.max(2, s.share * 100)}%`,
                                background: color,
                              }}
                            />
                          </div>
                          <small>拓扑上游路口 {s.upstreamIntersectionId}</small>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}

              {!sortedSources.length && (
                <p className="traffic-object-empty">
                  此统计窗口尚无实际驶入记录；推进仿真后将自动更新来源分布。
                </p>
              )}

              <small className="traffic-object-note">
                {origins.countDefinition}。
                {!origins.complete ? "记录尚未覆盖完整窗口。" : ""}
                {origins.truncated ? "部分历史已截断。" : ""}
              </small>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>,
    host,
  );
}
