"use client";

import { useEffect, useState } from "react";
import {
  resolveLocalFramePair,
  type LocalSumoResult,
  type LocalSumoStrategy,
} from "@/lib/local-sumo";
import { summarizeComparisonKpis } from "@/lib/traffic-visuals";
import styles from "./LocalSumoPlaybackBar.module.css";

export function LocalSumoPlaybackBar({
  result,
  loading,
  round,
  clockSec,
  playing,
  loop = false,
  speed,
  onRoundChange,
  onClockChange,
  onTogglePlay,
  onToggleLoop,
  onSpeedChange,
  onRerunStrategy,
  onHopsChange,
  autoGuessSignals = true,
  onToggleAutoGuess,
  onFocusSubnetwork,
  onOpenGovernancePanel,
  onClose,
}: {
  result: LocalSumoResult;
  loading: boolean;
  round: "baseline" | "candidate";
  clockSec: number;
  playing: boolean;
  loop?: boolean;
  speed: number;
  onRoundChange: (round: "baseline" | "candidate") => void;
  onClockChange: (seconds: number) => void;
  onTogglePlay: () => void;
  onToggleLoop?: (loop: boolean) => void;
  onSpeedChange: (speed: number) => void;
  onRerunStrategy: (strategy: LocalSumoStrategy) => void;
  onHopsChange?: (hops: 1 | 2 | 3) => void;
  autoGuessSignals?: boolean;
  onToggleAutoGuess?: (enabled: boolean) => void;
  onSelectIntersection?: (intersectionId: number) => void;
  onFocusSubnetwork: () => void;
  onOpenGovernancePanel?: () => void;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const frames =
    round === "baseline" ? result.playback.baselineFrames : result.playback.candidateFrames;
  const duration = result.playback.durationSeconds || Math.max(1, frames.at(-1)?.t ?? 300);
  const { frameA: curr } = resolveLocalFramePair(frames, clockSec);
  const isFinished = !playing && clockSec >= duration - 0.05;
  const wallRemainingSec = Math.max(0, Math.ceil((duration - clockSec) / Math.max(1, speed)));

  const kpi = summarizeComparisonKpis(
    result.comparison.baseline,
    result.comparison.candidate,
    result.targetRoadId ?? undefined,
  );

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
  const coupling = result.coupling;
  const couplingTone =
    coupling?.fidelity.status === "widen_recommended"
      ? "warn"
      : coupling?.traceMode === "snapshot_fallback"
        ? "neutral"
        : "ok";
  const couplingLabel = !coupling
    ? null
    : coupling.fidelity.status === "widen_recommended"
      ? `建议扩至 ${coupling.fidelity.recommendedHops} 跳`
      : coupling.traceMode === "snapshot_fallback"
        ? coupling.constrainedExitEdges.length > 0
          ? "瞬时快照 · 含下游回溢约束"
          : "瞬时快照"
        : `时变边界 · ${coupling.binCount}窗${coupling.constrainedExitEdges.length > 0 ? " · 含回溢约束" : ""}`;
  const couplingTitle = coupling
    ? [...coupling.fidelity.reasons, ...coupling.warnings].join("\n") ||
      `边界来源：${coupling.traceSource} · 覆盖 ${coupling.coveredEntryEdges.length} 条进口 / ${coupling.constrainedExitEdges.length} 条出口约束`
    : undefined;

  return (
    <section
      className={styles.bar}
      aria-label="SUMO 局部仿真回放控制"
      data-expanded={expanded}
    >
      <div className={styles.topRow}>
        <div className={styles.identity}>
          <span className={styles.engineTag}>SUMO {result.hops}跳精仿</span>
          <strong>{result.targetRoadName || `道路 ${result.targetRoadId ?? ""}`}</strong>
          {isFinished ? (
            <span className={styles.doneBadge}>本轮 {duration}s 回放已结束</span>
          ) : (
            <span className={styles.metaText}>
              计算已完成 ({elapsedSec}s) · {result.subnetworkStats.nodeCount} 路口 /{" "}
              {result.subnetworkStats.signalizedJunctions} 信号灯
            </span>
          )}
          {couplingLabel && (
            <span
              className={styles.couplingBadge}
              data-tone={couplingTone}
              title={couplingTitle}
            >
              {couplingLabel}
            </span>
          )}
        </div>

        <div className={styles.roundSwitch} role="group" aria-label="切换基准与治理回放">
          <button
            type="button"
            aria-pressed={round === "baseline"}
            onClick={() => onRoundChange("baseline")}
          >
            原状态
          </button>
          <button
            type="button"
            aria-pressed={round === "candidate"}
            onClick={() => onRoundChange("candidate")}
          >
            {result.strategy === "signal_timing"
              ? "信号优化"
              : result.strategy === "reroute"
                ? "路径诱导"
                : result.strategy === "incident_closure"
                  ? "封道推演"
                  : "入口控流"}
          </button>
        </div>

        <div className={styles.actions}>
          {onToggleAutoGuess && (
            <button
              type="button"
              className={`${styles.ctrlBtn} ${styles.autoGuessBtn}`}
              aria-pressed={autoGuessSignals}
              disabled={loading}
              onClick={() => onToggleAutoGuess(!autoGuessSignals)}
              title="仅为城市非快速路多进口交叉口补全缺失信号灯"
            >
              自动补灯：{autoGuessSignals ? "开" : "关"}
            </button>
          )}
          {onHopsChange && (
            <select
              aria-label="局部跳数"
              className={styles.speedSelect}
              disabled={loading}
              value={result.hops}
              onChange={(e) => onHopsChange(Number(e.target.value) as 1 | 2 | 3)}
            >
              <option value={1}>1 跳</option>
              <option value={2}>2 跳</option>
              <option value={3}>3 跳</option>
            </select>
          )}
          {result.availableStrategies.length > 1 && (
            <button
              type="button"
              className={styles.ctrlBtn}
              disabled={loading}
              onClick={() =>
                onRerunStrategy(
                  result.strategy === "signal_timing" ? "entrance_metering" : "signal_timing",
                )
              }
            >
              {loading
                ? "求解中…"
                : result.strategy === "signal_timing"
                  ? "换入口控流"
                  : "换信号优化"}
            </button>
          )}
          {onOpenGovernancePanel && (
            <button
              type="button"
              className={`${styles.ctrlBtn} ${styles.primaryAction}`}
              onClick={onOpenGovernancePanel}
            >
              曲线与报告
            </button>
          )}
          <button type="button" className={styles.ctrlBtn} onClick={onFocusSubnetwork}>
            聚焦
          </button>
          <button type="button" className={styles.ctrlBtn} onClick={() => setExpanded((v) => !v)}>
            {expanded ? "收起" : "表格"}
          </button>
          <button
            type="button"
            className={`${styles.ctrlBtn} ${styles.closeBtn}`}
            onClick={onClose}
            aria-label="退出 SUMO 局部叠加"
          >
            退出
          </button>
        </div>
      </div>

      <div className={styles.timelineRow}>
        <button type="button" className={styles.playBtn} onClick={onTogglePlay}>
          {playing ? "暂停" : isFinished ? "重播" : "播放"}
        </button>
        <input
          type="range"
          min={0}
          max={duration}
          step={0.2}
          value={Math.min(duration, Math.max(0, clockSec))}
          aria-label="SUMO 局部回放时间轴"
          onChange={(e) => onClockChange(Number(e.target.value))}
          className={styles.slider}
        />
        <span className={styles.clock}>
          {clockSec.toFixed(1)}s / {duration}s · {curr?.v.length ?? 0} 辆
          {playing && wallRemainingSec > 0 ? `（约剩 ${wallRemainingSec}s）` : ""}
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
        {onToggleLoop && (
          <label className={styles.loopLabel} title="播完 300s 后是否自动重头循环">
            <input
              type="checkbox"
              checked={loop}
              onChange={(e) => onToggleLoop(e.target.checked)}
            />
            循环
          </label>
        )}
      </div>

      <div className={styles.kpiStrip}>
        <span>
          平均排队{" "}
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
          等待车·秒{" "}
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
          通过车辆{" "}
          <strong>
            {baseTarget?.passedVehicles ?? "—"} → {candTarget?.passedVehicles ?? "—"} 辆
          </strong>
          {kpi.passed?.delta && (
            <em className={styles.delta} data-tone={kpi.passed.delta.tone}>
              {kpi.passed.delta.label}
            </em>
          )}
        </span>
        <div className={styles.legend}>
          <span>
            <i style={{ background: "#2ea885" }} />
            畅通
          </span>
          <span>
            <i style={{ background: "#e89b2d" }} />
            缓行
          </span>
          <span>
            <i style={{ background: "#dc4c3e" }} />
            排队
          </span>
          <span>
            <i style={{ background: "#facc15" }} />
            控流
          </span>
        </div>
      </div>

      {expanded && (
        <div className={styles.detailsBox}>
          <p>{result.strategyDescription}</p>
          {coupling && (
            <div className={styles.couplingSummary}>
              <span>
                边界积压峰值：
                <strong>
                  {coupling.baselineMetrics.insertionBacklogPeak} →{" "}
                  {coupling.candidateMetrics.insertionBacklogPeak} 辆
                </strong>
              </span>
              <span>
                未完成车辆：
                <strong>
                  {coupling.baselineMetrics.unfinishedTrips} →{" "}
                  {coupling.candidateMetrics.unfinishedTrips} 辆
                </strong>
              </span>
              <span>
                下游回溢阻滞：
                <strong>
                  {coupling.baselineMetrics.exitHeldVehicleSeconds.toFixed(0)} →{" "}
                  {coupling.candidateMetrics.exitHeldVehicleSeconds.toFixed(0)} 车·秒
                </strong>
              </span>
              {coupling.warnings[0] && (
                <span className={styles.couplingWarning}>{coupling.warnings[0]}</span>
              )}
            </div>
          )}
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
                    <tr key={b.roadId}>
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
