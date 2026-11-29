"use client";

import { useState } from "react";
import type { MitigationTask } from "@/lib/mitigation-store";
import type { Observation } from "@/lib/mitigation";
import { buildQueueDiffSeries, formatMetricDelta } from "@/lib/traffic-visuals";
import styles from "./SignalControlDetails.module.css";

const PHASE_COLORS = ["#2aa796", "#4b8ce8", "#e59a38", "#9c6ade", "#df6072", "#59b5c4"];

function SignalCycleRing({
  stages,
  currentStage,
  remainingSeconds,
  previewStage,
  active,
  onPreview,
}: {
  stages: { durationSeconds: number }[];
  currentStage?: number;
  remainingSeconds?: number;
  previewStage?: number;
  active: boolean;
  onPreview: (stage?: number) => void;
}) {
  const cycle = stages.reduce((sum, s) => sum + s.durationSeconds, 0) || 1;
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const arcs = stages.reduce<
    { index: number; durationSeconds: number; offset: number; length: number }[]
  >((acc, stage, index) => {
    const prev = acc.at(-1);
    const start = prev ? prev.offset + prev.length : 0;
    const length = (stage.durationSeconds / cycle) * circumference;
    acc.push({ index, durationSeconds: stage.durationSeconds, offset: start, length });
    return acc;
  }, []);

  return (
    <div className={styles.cycleRingWrap}>
      <svg
        viewBox="0 0 92 92"
        className={styles.cycleRing}
        role="img"
        aria-label={`信号周期 ${cycle.toFixed(0)} 秒，共 ${stages.length} 个相位`}
      >
        <circle cx="46" cy="46" r={radius} className={styles.ringTrack} />
        {arcs.map((arc) => {
          const isCurrent = currentStage === arc.index;
          const isPreview = previewStage === arc.index;
          return (
            <circle
              key={arc.index}
              cx="46"
              cy="46"
              r={radius}
              fill="none"
              stroke={PHASE_COLORS[arc.index % PHASE_COLORS.length]}
              strokeWidth={isCurrent || isPreview ? 11 : 7}
              strokeDasharray={`${Math.max(2, arc.length - 2)} ${circumference}`}
              strokeDashoffset={-arc.offset}
              opacity={isCurrent || isPreview || currentStage === undefined ? 1 : 0.45}
              transform="rotate(-90 46 46)"
              style={{ cursor: active ? "pointer" : "default" }}
              onClick={() => active && onPreview(arc.index)}
            >
              <title>{`相位 ${arc.index + 1}：${arc.durationSeconds}s`}</title>
            </circle>
          );
        })}
        <text x="46" y="42" textAnchor="middle" className={styles.ringTitle}>
          {currentStage !== undefined ? `相位 ${currentStage + 1}` : `${cycle.toFixed(0)}s`}
        </text>
        <text x="46" y="56" textAnchor="middle" className={styles.ringSub}>
          {remainingSeconds !== undefined ? `剩 ${remainingSeconds.toFixed(0)}s` : `周期 ${cycle.toFixed(0)}s`}
        </text>
      </svg>
    </div>
  );
}

function InteractiveQueueChart({
  roadId,
  roadTitle,
  baseline,
  candidate,
  max,
  duration,
  demand,
  waitingDelta,
  latestQueue,
  active,
  onFocus,
}: {
  roadId: number;
  roadTitle: string;
  baseline: Observation[];
  candidate: Observation[];
  max: number;
  duration: number;
  demand: boolean;
  waitingDelta: ReturnType<typeof formatMetricDelta>;
  latestQueue?: number;
  active: boolean;
  onFocus: (roadId: number) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const bounds = { left: 28, right: 296, top: 14, bottom: 92 };
  const series = buildQueueDiffSeries(baseline, candidate, roadId, max, duration, bounds);
  const baselineLine = series.points
    .filter((p) => p.baselineY !== null)
    .map((p) => `${p.x.toFixed(1)},${p.baselineY!.toFixed(1)}`)
    .join(" ");
  const candidateLine = series.points
    .filter((p) => p.candidateY !== null)
    .map((p) => `${p.x.toFixed(1)},${p.candidateY!.toFixed(1)}`)
    .join(" ");

  const hovered = hoverIdx !== null ? series.points[hoverIdx] ?? null : null;
  const hoverDiff =
    hovered && hovered.baselineQueue !== null && hovered.candidateQueue !== null
      ? hovered.candidateQueue - hovered.baselineQueue
      : null;

  const handlePointer = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!series.points.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * 310;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < series.points.length; i++) {
      const dist = Math.abs(series.points[i].x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setHoverIdx(best);
  };

  const midY = (bounds.top + bounds.bottom) / 2;

  return (
    <figure className={styles.queueFigure}>
      <figcaption>
        <div className={styles.figureHead}>
          <button type="button" disabled={!active} onClick={() => onFocus(roadId)}>
            {roadTitle} ↗
          </button>
          {waitingDelta && (
            <span className={styles.figureDelta} data-tone={waitingDelta.tone}>
              等待 {waitingDelta.label}
            </span>
          )}
        </div>
        <div className={styles.figureSub}>
          {hovered ? (
            <span className={styles.hoverReadout}>
              t=+{hovered.offsetSeconds.toFixed(0)}s · {demand ? "原状态" : "原配时"}{" "}
              <strong>{hovered.baselineQueue ?? "—"}</strong> · {demand ? "治理" : "新配时"}{" "}
              <strong>{hovered.candidateQueue ?? "—"}</strong>
              {hoverDiff !== null && (
                <em
                  data-tone={
                    hoverDiff < 0 ? "improved" : hoverDiff > 0 ? "worsened" : "neutral"
                  }
                >
                  {hoverDiff === 0 ? " (持平)" : ` (${hoverDiff > 0 ? "+" : ""}${hoverDiff} 辆)`}
                </em>
              )}
            </span>
          ) : (
            <small>最近采样 {latestQueue ?? "未提供"} 辆 · 悬停曲线查看时刻差值</small>
          )}
        </div>
      </figcaption>
      <svg
        viewBox="0 0 310 115"
        role="img"
        aria-label={`道路 ${roadId} 排队曲线，原状态 ${baseline.length} 个样本，治理方案 ${candidate.length} 个样本`}
        onMouseMove={handlePointer}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <path
          d={`M${bounds.left} ${bounds.top}V${bounds.bottom}H${bounds.right}`}
          className={styles.axis}
        />
        <path d={`M${bounds.left} ${midY}H${bounds.right}`} className={styles.gridLine} />
        <text x="0" y={bounds.top + 4}>
          {max}
        </text>
        <text x="0" y={midY + 3}>
          {Math.round(max / 2)}
        </text>
        <text x="12" y={bounds.bottom + 3}>
          0
        </text>
        <text x={bounds.left} y="109">
          0
        </text>
        <text x={(bounds.left + bounds.right) / 2 - 10} y="109">
          {Math.round(duration / 2)}s
        </text>
        <text x={bounds.right - 22} y="109">
          {duration}s
        </text>

        {series.improvedPolygons.map((pts, i) => (
          <polygon key={`imp-${i}`} points={pts} className={styles.improvedArea} />
        ))}
        {series.worsenedPolygons.map((pts, i) => (
          <polygon key={`wor-${i}`} points={pts} className={styles.worsenedArea} />
        ))}

        <polyline points={baselineLine} className={styles.baselineLine} />
        <polyline points={candidateLine} className={styles.candidateLine} />

        {hovered && (
          <>
            <line
              x1={hovered.x}
              x2={hovered.x}
              y1={bounds.top}
              y2={bounds.bottom}
              className={styles.hoverCursor}
            />
            {hovered.baselineY !== null && (
              <circle
                cx={hovered.x}
                cy={hovered.baselineY}
                r="3.2"
                className={styles.baselineDot}
              />
            )}
            {hovered.candidateY !== null && (
              <circle
                cx={hovered.x}
                cy={hovered.candidateY}
                r="3.5"
                className={styles.candidateDot}
              />
            )}
          </>
        )}
      </svg>
    </figure>
  );
}

export function SignalControlDetails({
  task,
  onPreview,
  onFocus,
}: {
  task: MitigationTask;
  onPreview: (stage?: number) => void;
  onFocus: (roadId: number) => void;
}) {
  const original = task.originalPlan;
  const demand =
    (!!task.kind && task.kind !== "signal_timing") ||
    (task.candidates.length > 0 &&
      task.candidates.every((c) => c.kind && c.kind !== "signal_timing"));
  const live = task.liveSignal;
  const selected = task.candidates.find((candidate) => candidate.id === task.selectedId);
  const baseline = task.baselineSamples ?? task.comparison?.baselineSamples ?? [];
  const candidate = task.candidateSamples ?? task.comparison?.candidateSamples ?? [];
  const approaches = task.context?.approaches ?? [];
  const duration = task.comparison?.duration ?? 300;
  const cycle = original?.stages.reduce((sum, stage) => sum + stage.durationSeconds, 0) ?? 1;
  const active = ["running", "awaiting_selection", "awaiting_decision"].includes(task.status);
  const stages = (original ?? task.context?.signal)?.stages ?? [];

  return (
    <div className={styles.signalDetails}>
      {!demand && (
        <section aria-label="实时信号状态">
          <h3>路口 {task.context?.intersectionId ?? "待确定"} · 实际通行状态</h3>
          <div className={styles.liveSignalRow}>
            {!!stages.length && (
              <SignalCycleRing
                stages={stages}
                currentStage={live?.currentStage}
                remainingSeconds={live?.stageRemainingSeconds}
                previewStage={task.previewStage}
                active={active}
                onPreview={onPreview}
              />
            )}
            <div className={styles.liveSignalInfo}>
              <p role="status">
                {task.signalError ||
                  (!active
                    ? "任务已结束 · 以下保留本轮采集与配时记录"
                    : live
                      ? `相位 ${live.currentStage + 1} · 剩余 ${live.stageRemainingSeconds?.toFixed(1) ?? "未提供"} 秒 · 仿真时刻 ${live.simulationTime?.toFixed(1) ?? "未提供"} 秒`
                      : "等待控制桥读取信号状态")}
              </p>
              <div className={styles.legend}>
                <span>🟢 保护放行</span>
                <span>🟠 虚线 · 让行</span>
                <span>🔴 禁止通行</span>
              </div>
              {task.planApplied && (
                <strong className={styles.applied}>新方案已生效 · 已读取核对</strong>
              )}
              {task.previewStage !== undefined && (
                <p className={styles.preview}>
                  预览 · 未应用 · 相位 {task.previewStage + 1}
                  <button type="button" onClick={() => onPreview()}>
                    退出预览
                  </button>
                </p>
              )}
            </div>
          </div>
          <div className={styles.phaseList}>
            {stages.map((stage, index) => (
              <button
                key={index}
                type="button"
                disabled={!active}
                aria-pressed={task.previewStage === index}
                onClick={() => onPreview(index)}
                data-active={live?.currentStage === index}
              >
                <span
                  className={styles.phaseSwatch}
                  style={{ background: PHASE_COLORS[index % PHASE_COLORS.length] }}
                  aria-hidden="true"
                />
                相位 {index + 1}
                {live?.currentStage === index ? " · 当前" : ""} ({stage.durationSeconds}s)
                <small>
                  {[
                    ...new Set(
                      stage.movements
                        .filter((movement) => !movement.crosswalk)
                        .map((movement) => `${movement.fromRoadId} → ${movement.toRoadId}`),
                    ),
                  ].join("、") || "行人通行"}
                </small>
              </button>
            ))}
          </div>
        </section>
      )}
      {!!baseline.length && (
        <section aria-label="验证排队曲线">
          <h3>排队响应 · {demand ? "原状态 / 治理方案" : "原配时 / 新配时"}</h3>
          <p>
            横轴为各轮已推进的仿真秒数，纵轴为排队车辆。曲线间着色面积直观反映等待车辆秒增减。
            {demand && "目标为原拥堵进口方向；新增受影响道路按整条道路统计。"}
          </p>
          <div className={styles.legend}>
            <span className={styles.baselineKey}>━ {demand ? "原状态" : "原配时"}</span>
            <span className={styles.candidateKey}>━ {demand ? "治理方案" : "新配时"}</span>
            <span className={styles.improvedKey}>■ 等待减少</span>
            <span className={styles.worsenedKey}>■ 等待增加</span>
          </div>
          {approaches.map((approach) => {
            const values = [...baseline, ...candidate].map(
              (sample) =>
                sample.approaches.find((item) => item.roadId === approach.roadId)
                  ?.queueVehicles ?? 0,
            );
            const max = Math.max(5, ...values);
            const latest = (candidate.length ? candidate : baseline)
              .at(-1)
              ?.approaches.find((item) => item.roadId === approach.roadId);
            const beforeSummary = task.comparison?.baseline.find(
              (r) => r.roadId === approach.roadId,
            );
            const afterSummary = task.comparison?.candidate.find(
              (r) => r.roadId === approach.roadId,
            );
            const waitingDelta = formatMetricDelta(
              beforeSummary?.waitingVehicleSeconds,
              afterSummary?.waitingVehicleSeconds,
              { lowerIsBetter: true },
            );
            const roadTitle = `${
              approach.roadId === task.targetRoadId
                ? "目标方向"
                : approach.scope === "entry-direction"
                  ? "受控入口"
                  : approach.scope === "road-both-directions"
                    ? "双向道路"
                    : "其他进口"
            } · ${approach.name === "???" ? `道路 ${approach.roadId}` : approach.name} (${approach.roadId})`;

            return (
              <InteractiveQueueChart
                key={approach.roadId}
                roadId={approach.roadId}
                roadTitle={roadTitle}
                baseline={baseline}
                candidate={candidate}
                max={max}
                duration={duration}
                demand={demand}
                waitingDelta={waitingDelta}
                latestQueue={latest?.queueVehicles}
                active={active}
                onFocus={onFocus}
              />
            );
          })}
        </section>
      )}
      {!demand && original && (
        <section aria-label="配时方案对照">
          <h3>配时调整 · 周期 {cycle.toFixed(0)} 秒</h3>
          <p>灰色为原配时，青绿为候选；所有条形共用 {cycle.toFixed(0)} 秒尺度。预览不改变当前灯态。</p>
          {(task.status === "awaiting_selection"
            ? task.candidates
            : selected
              ? [selected]
              : []
          ).map((plan) => (
            <div key={plan.id} className={styles.timingPlan}>
              <strong>{plan.title}</strong>
              {original.stages.map((stage, index) => {
                const deltaSec = plan.durations[index] - stage.durationSeconds;
                return (
                  <div key={index} className={styles.timingRow}>
                    <button type="button" disabled={!active} onClick={() => onPreview(index)}>
                      相位 {index + 1} · 预览
                    </button>
                    <span>
                      {stage.durationSeconds}s → {plan.durations[index]}s（
                      {deltaSec > 0 ? "+" : ""}
                      {deltaSec}s）
                    </span>
                    <div
                      className={styles.bar}
                      aria-label={`相位 ${index + 1} 原配时 ${stage.durationSeconds} 秒`}
                    >
                      <i style={{ width: `${(stage.durationSeconds / cycle) * 100}%` }} />
                    </div>
                    <div
                      className={`${styles.bar} ${styles.candidateBar}`}
                      aria-label={`候选配时 ${plan.durations[index]} 秒`}
                    >
                      <i style={{ width: `${(plan.durations[index] / cycle) * 100}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
