"use client";

import { useEffect, useRef, useState } from "react";
import type { LocalSumoResult, LocalSumoStrategy } from "@/lib/local-sumo";
import { summarizeComparisonKpis } from "@/lib/traffic-visuals";
import styles from "./LocalSumoPlaybackBar.module.css";

export function LocalSumoPlaybackBar({
  result,
  loading,
  round,
  frameIndex,
  playing,
  speed,
  onRoundChange,
  onFrameChange,
  onTogglePlay,
  onSpeedChange,
  onRerunStrategy,
  onFocusSubnetwork,
  onClose,
}: {
  result: LocalSumoResult;
  loading: boolean;
  round: "baseline" | "candidate";
  frameIndex: number;
  playing: boolean;
  speed: number;
  onRoundChange: (round: "baseline" | "candidate") => void;
  onFrameChange: (index: number) => void;
  onTogglePlay: () => void;
  onSpeedChange: (speed: number) => void;
  onRerunStrategy: (strategy: LocalSumoStrategy) => void;
  onFocusSubnetwork: () => void;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const maxIdx = Math.max(0, frames.length - 1);
  const curr = frames[Math.min(frameIndex, maxIdx)];
  const kpi = summarizeComparisonKpis(
    result.comparison.baseline,
    result.comparison.candidate,
    result.targetRoadId ?? undefined,
  );
  const dragging = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const elapsedSec = (result.elapsedMs / 1000).toFixed(2);
  const baseTarget = result.comparison.baseline.find(
    (r) => r.roadId === (result.targetRoadId ?? result.comparison.baseline[0]?.roadId),
  );
  const candTarget = result.comparison.candidate.find((r) => r.roadId === baseTarget?.roadId);

  return (
    <section
      className={styles.bar}
      aria-label="SUMO 局部仿真回放控制"
      data-expanded={expanded}
    >
      <div className={styles.topRow}>
        <div className={styles.identity}>
          <span className={styles.engineBadge}>⚡ SUMO {result.hops}跳局部精仿</span>
          <strong>{result.targetRoadName || `道路 ${result.targetRoadId ?? ""}`}</strong>
          <small>
            计算耗时 {elapsedSec}s · {result.subnetworkStats.nodeCount} 路口 /{" "}
            {result.subnetworkStats.roadCount} 道路 / {result.subnetworkStats.plannedTrips} 行程
          </small>
        </div>

        <div className={styles.roundSwitch} role="group" aria-label="切换基准与治理回放">
          <button
            type="button"
            aria-pressed={round === "baseline"}
            onClick={() => onRoundChange("baseline")}
          >
            原状态基准
          </button>
          <button
            type="button"
            aria-pressed={round === "candidate"}
            onClick={() => onRoundChange("candidate")}
          >
            {result.strategy === "signal_timing" ? "信号优化方案" : "入口控流方案"}
          </button>
        </div>

        <div className={styles.actions}>
          {result.availableStrategies.length > 1 && (
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                onRerunStrategy(
                  result.strategy === "signal_timing" ? "entrance_metering" : "signal_timing",
                )
              }
              title="使用另一种策略在 1 秒内重新求解"
            >
              {loading
                ? "求解中…"
                : result.strategy === "signal_timing"
                  ? "改试入口控流"
                  : "改试信号优化"}
            </button>
          )}
          <button type="button" onClick={onFocusSubnetwork}>
            聚焦子区
          </button>
          <button type="button" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "收起指标" : "对比详情"}
          </button>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="退出 SUMO 局部叠加"
          >
            退出叠加
          </button>
        </div>
      </div>

      <div className={styles.timelineRow}>
        <button type="button" className={styles.playBtn} onClick={onTogglePlay}>
          {playing ? "Ⅱ 暂停" : "▶ 播放"}
        </button>
        <input
          type="range"
          min={0}
          max={maxIdx}
          value={Math.min(frameIndex, maxIdx)}
          aria-label="SUMO 局部回放时间轴"
          onPointerDown={() => {
            dragging.current = true;
          }}
          onPointerUp={() => {
            dragging.current = false;
          }}
          onChange={(e) => onFrameChange(Number(e.target.value))}
          className={styles.slider}
        />
        <span className={styles.clock}>
          t = +{curr?.t ?? 0}s / {result.playback.durationSeconds}s · {curr?.v.length ?? 0} 辆
        </span>
        <select
          aria-label="回放倍速"
          value={speed}
          onChange={(e) => onSpeedChange(Number(e.target.value))}
          className={styles.speedSelect}
        >
          {[1, 2, 5, 10].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
      </div>

      <div className={styles.kpiStrip}>
        <span>
          平均排队：
          <strong>
            {baseTarget?.meanQueue.toFixed(1) ?? "—"} → {candTarget?.meanQueue.toFixed(1) ?? "—"} 辆
          </strong>
          {kpi.meanQueue?.delta && (
            <em className={styles.delta} data-tone={kpi.meanQueue.delta.tone}>
              {kpi.meanQueue.delta.label}
            </em>
          )}
        </span>
        <span>
          等待车·秒：
          <strong>
            {baseTarget?.waitingVehicleSeconds.toFixed(0) ?? "—"} →{" "}
            {candTarget?.waitingVehicleSeconds.toFixed(0) ?? "—"}
          </strong>
          {kpi.waiting?.delta && (
            <em className={styles.delta} data-tone={kpi.waiting.delta.tone}>
              {kpi.waiting.delta.label}
            </em>
          )}
        </span>
        <span>
          通过车辆：
          <strong>
            {baseTarget?.passedVehicles ?? "—"} → {candTarget?.passedVehicles ?? "—"} 辆
          </strong>
          {kpi.passed?.delta && (
            <em className={styles.delta} data-tone={kpi.passed.delta.tone}>
              {kpi.passed.delta.label}
            </em>
          )}
        </span>
        <span className={styles.legend}>
          <i style={{ background: "#34d399" }} />畅通
          <i style={{ background: "#fbbf24" }} />缓行
          <i style={{ background: "#f97316" }} />排队
          <i style={{ background: "#facc15" }} />控流
        </span>
      </div>

      {expanded && (
        <div className={styles.detailsBox}>
          <p>{result.strategyDescription}</p>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>进口道路</th>
                  <th>平均排队</th>
                  <th>最大排队</th>
                  <th>等待车·秒</th>
                  <th>通过车辆</th>
                </tr>
              </thead>
              <tbody>
                {result.comparison.baseline.map((b) => {
                  const a = result.comparison.candidate.find((item) => item.roadId === b.roadId);
                  return (
                    <tr key={b.roadId} data-target={b.roadId === result.targetRoadId}>
                      <td>
                        {b.name && b.name !== "???" ? b.name : `道路 ${b.roadId}`}（{b.roadId}）
                      </td>
                      <td>
                        {b.meanQueue.toFixed(1)} → {a?.meanQueue.toFixed(1) ?? "—"}
                      </td>
                      <td>
                        {b.maxQueue} → {a?.maxQueue ?? "—"}
                      </td>
                      <td>
                        {b.waitingVehicleSeconds.toFixed(0)} →{" "}
                        {a?.waitingVehicleSeconds.toFixed(0) ?? "—"}
                      </td>
                      <td>
                        {b.passedVehicles} → {a?.passedVehicles ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
