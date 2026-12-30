"use client";

import { useMemo, useState } from "react";
import {
  evaluatePersonalActivityChain,
  formatClock,
  parseClockMinutes,
  simulatePopulationActivityChain,
  type ActivityChainToolResult,
  type ActivityTimelineSegment,
  type DepartureWindowResult,
  type ModeComparisonResult,
  type PersonalActivityChainResult,
  type PopulationActivityChainResult,
  type PopulationProfileResult,
  type StopSequenceResult,
} from "@/lib/activity-chain-engine";
import styles from "./ActivityChainResultCard.module.css";

interface Props {
  result: ActivityChainToolResult;
  disabled?: boolean;
  onOpenDrawer?: (result: ActivityChainToolResult) => void;
  onFollowUp?: (prompt: string) => void;
}

function segmentClass(seg: ActivityTimelineSegment): string {
  if (seg.status === "conflict") return styles.segConflict;
  if (seg.kind === "activity") return styles.segActivity;
  if (seg.kind === "walk") return styles.segWalk;
  return styles.segTravel;
}

function buildSmoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function PersonalBody({
  baseResult,
  liveResult,
  driveMinutes,
  depShiftMin,
  walkMinutes,
  isModified,
  disabled,
  onDriveChange,
  onDepShiftChange,
  onWalkChange,
  onReset,
  onApplyFollowUp,
}: {
  baseResult: PersonalActivityChainResult;
  liveResult: PersonalActivityChainResult;
  driveMinutes: number;
  depShiftMin: number;
  walkMinutes: number;
  isModified: boolean;
  disabled?: boolean;
  onDriveChange: (val: number) => void;
  onDepShiftChange: (val: number) => void;
  onWalkChange: (val: number) => void;
  onReset: () => void;
  onApplyFollowUp?: () => void;
}) {
  const [selectedPlanId, setSelectedPlanId] = useState<string>(
    liveResult.recommendedPlanId || liveResult.plans[0]?.id || "",
  );
  const activePlan =
    liveResult.plans.find((p) => p.id === selectedPlanId) ?? liveResult.plans[0];

  // Unified time axis across all plans + hard deadline
  const axis = useMemo(() => {
    const allSegs = liveResult.plans.flatMap((p) => p.segments);
    const minStart = allSegs.length > 0 ? Math.min(...allSegs.map((s) => s.startMin)) : 17 * 60 + 30;
    const maxSegEnd = allSegs.length > 0 ? Math.max(...allSegs.map((s) => s.endMin)) : minStart + 60;
    const deadlineClock = liveResult.plans[0]?.deadlineClock ?? null;
    const deadlineMin = deadlineClock ? parseClockMinutes(deadlineClock, maxSegEnd) : null;
    const maxEnd = Math.max(maxSegEnd, deadlineMin ?? maxSegEnd) + 4;
    const span = Math.max(15, maxEnd - minStart);
    const tickCount = 5;
    const ticks = Array.from({ length: tickCount }, (_, i) => {
      const ratio = i / (tickCount - 1);
      const min = Math.round(minStart + span * ratio);
      return { ratio: ratio * 100, label: formatClock(min) };
    });
    const deadlinePct =
      deadlineMin !== null ? Math.max(0, Math.min(100, ((deadlineMin - minStart) / span) * 100)) : null;
    return { minStart, span, ticks, deadlineClock, deadlinePct };
  }, [liveResult]);

  const baseDepMin = parseClockMinutes(baseResult.sourceParams?.departureTime ?? baseResult.plans[0]?.departureClock, 17 * 60 + 30);
  const adjustedDepClock = formatClock(baseDepMin + depShiftMin);

  return (
    <div className={styles.body}>
      {liveResult.summaryMetrics.length > 0 && (
        <div className={styles.kpiGrid}>
          {liveResult.summaryMetrics.map((m) => (
            <div key={m.label} className={styles.kpiBox}>
              <span className={styles.kpiLabel}>{m.label}</span>
              <span
                className={`${styles.kpiValue} ${
                  m.tone === "improved"
                    ? styles.kpiImproved
                    : m.tone === "worsened"
                      ? styles.kpiWorsened
                      : ""
                }`}
              >
                {m.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* What-if Live Simulation Sliders */}
      <div className={styles.whatIfBox}>
        <div className={styles.whatIfHeader}>
          <span className={styles.whatIfTitle}>
            <span>What-if 实时推演</span>
            {isModified && <span className={`${styles.badge} ${styles.badgeLive}`}>本地实时重算</span>}
          </span>
          <div className={styles.whatIfActions}>
            {isModified && (
              <>
                <button type="button" className={styles.whatIfBtn} onClick={onReset}>
                  重置参数
                </button>
                {onApplyFollowUp && (
                  <button
                    type="button"
                    className={`${styles.whatIfBtn} ${styles.whatIfBtnPrimary}`}
                    disabled={disabled}
                    onClick={onApplyFollowUp}
                  >
                    以此参数追问智能体 →
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <div className={styles.sliderGrid}>
          <label className={styles.sliderItem}>
            <span className={styles.sliderLabelRow}>
              <span>出发时刻调整</span>
              <span className={styles.sliderValue}>
                {adjustedDepClock}（{depShiftMin === 0 ? "原计划" : depShiftMin > 0 ? `+${depShiftMin}m` : `${depShiftMin}m`}）
              </span>
            </span>
            <input
              type="range"
              className={styles.sliderInput}
              min={-20}
              max={20}
              step={5}
              value={depShiftMin}
              onChange={(e) => onDepShiftChange(Number(e.target.value))}
            />
          </label>
          <label className={styles.sliderItem}>
            <span className={styles.sliderLabelRow}>
              <span>预估净车程</span>
              <span className={styles.sliderValue}>{driveMinutes} 分钟</span>
            </span>
            <input
              type="range"
              className={styles.sliderInput}
              min={10}
              max={60}
              step={1}
              value={driveMinutes}
              onChange={(e) => onDriveChange(Number(e.target.value))}
            />
          </label>
          <label className={styles.sliderItem}>
            <span className={styles.sliderLabelRow}>
              <span>停车步行衔接</span>
              <span className={styles.sliderValue}>{walkMinutes} 分钟</span>
            </span>
            <input
              type="range"
              className={styles.sliderInput}
              min={0}
              max={15}
              step={1}
              value={walkMinutes}
              onChange={(e) => onWalkChange(Number(e.target.value))}
            />
          </label>
        </div>
      </div>

      {/* Shared-Axis Dual-Track Gantt */}
      <div className={styles.ganttWrap}>
        <div className={styles.sectionHeader}>
          <span className={styles.sectionTitle}>同轴多方案甘特对比</span>
          <div className={styles.timelineLegend}>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.segTravel}`} />
              驾车
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.segActivity}`} />
              中途活动
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.segWalk}`} />
              停车步行
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.segConflict}`} />
              超时冲突
            </span>
          </div>
        </div>

        <div className={styles.ganttAxisRow} aria-hidden="true">
          {axis.ticks.map((tick) => (
            <span
              key={tick.label}
              className={styles.ganttTick}
              style={{ left: `${tick.ratio}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>

        <div className={styles.ganttTracksContainer}>
          {liveResult.plans.map((plan, trackIdx) => {
            const isSelected = plan.id === activePlan?.id;
            return (
              <button
                key={plan.id}
                type="button"
                onClick={() => setSelectedPlanId(plan.id)}
                className={`${styles.ganttTrackRow} ${isSelected ? styles.ganttTrackRowSelected : ""}`}
              >
                <div className={styles.ganttTrackLabel}>
                  <span className={styles.ganttTrackName} title={plan.title}>
                    {plan.tag}
                  </span>
                  <span className={styles.ganttTrackSub}>
                    {plan.departureClock}→{plan.arrivalClock}
                  </span>
                </div>

                <div className={styles.ganttLane}>
                  {plan.segments.map((seg, idx) => {
                    const leftPct = Math.max(0, ((seg.startMin - axis.minStart) / axis.span) * 100);
                    const widthPct = Math.max(3, (seg.durationMinutes / axis.span) * 100);
                    return (
                      <div
                        key={`${seg.label}-${idx}`}
                        className={`${styles.ganttSeg} ${segmentClass(seg)}`}
                        style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                        title={`${seg.label}：${seg.startClock}-${seg.endClock}（${seg.durationMinutes}分钟）· ${seg.detail}`}
                      >
                        {widthPct >= 14 ? seg.label : `${seg.durationMinutes}′`}
                      </div>
                    );
                  })}
                  {axis.deadlinePct !== null && (
                    <div
                      className={styles.deadlineMarker}
                      style={{ left: `${axis.deadlinePct}%` }}
                    >
                      {trackIdx === 0 && axis.deadlineClock && (
                        <span className={styles.deadlinePill}>截止 {axis.deadlineClock}</span>
                      )}
                    </div>
                  )}
                </div>

                <span className={`${styles.ganttResultPill} ${plan.feasible ? styles.pillOk : styles.pillLate}`}>
                  {plan.feasible ? `余 +${plan.bufferMinutes}m` : `迟 +${plan.latenessMinutes}m`}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={styles.planCardsGrid}>
        {liveResult.plans.map((plan) => {
          const isSelected = plan.id === activePlan?.id;
          return (
            <button
              key={plan.id}
              type="button"
              onClick={() => setSelectedPlanId(plan.id)}
              className={`${styles.planCard} ${isSelected ? styles.planCardSelected : ""}`}
            >
              <div className={styles.planCardTop}>
                <span className={styles.planCardTitle}>{plan.title}</span>
                <span
                  className={`${styles.planCardTag} ${
                    plan.feasible ? styles.planCardTagOk : styles.planCardTagWarn
                  }`}
                >
                  {plan.tag}
                </span>
              </div>
              <div className={styles.planCardStats}>
                {plan.departureClock} 出发 · {plan.arrivalClock} 到达 ·{" "}
                {plan.feasible ? `余量 ${plan.bufferMinutes}m` : `迟到 ${plan.latenessMinutes}m`}
              </div>
              <div className={styles.planCardTradeoff}>{plan.tradeoff}</div>
            </button>
          );
        })}
      </div>

      {liveResult.assumptionsNote && (
        <div className={styles.noteBox}>{liveResult.assumptionsNote}</div>
      )}
    </div>
  );
}

interface SumoEmpiricalResult {
  participationRatePct: number;
  shiftMinutes: number;
  totalTrips: number;
  shiftedTrips: number;
  baseline: { meanHaltingVehicles: number; meanSpeedKph: number; arrivedVehicles: number };
  staggered: { meanHaltingVehicles: number; meanSpeedKph: number; arrivedVehicles: number };
  deltas: { meanHaltingDeltaPct: number; arrivedDelta: number };
}

function PopulationBody({
  liveResult,
  participationPct,
  shiftMinutes,
  isModified,
  disabled,
  onParticipationChange,
  onShiftChange,
  onReset,
  onApplyFollowUp,
}: {
  liveResult: PopulationActivityChainResult;
  participationPct: number;
  shiftMinutes: number;
  isModified: boolean;
  disabled?: boolean;
  onParticipationChange: (val: number) => void;
  onShiftChange: (val: number) => void;
  onReset: () => void;
  onApplyFollowUp?: () => void;
}) {
  const [sumoBusy, setSumoBusy] = useState(false);
  const [sumoError, setSumoError] = useState<string | null>(null);
  const [sumoResult, setSumoResult] = useState<SumoEmpiricalResult | null>(null);

  const handleRunSumoEmpirical = async () => {
    setSumoBusy(true);
    setSumoError(null);
    try {
      const res = await fetch("/api/sumo-core", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_stagger_scenario",
          scenarioId: "arterial-grid",
          participationRatePct: participationPct,
          shiftMinutes,
          horizonSec: 240,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setSumoResult(data as SumoEmpiricalResult);
    } catch (err) {
      setSumoError(err instanceof Error ? err.message : String(err));
    } finally {
      setSumoBusy(false);
    }
  };

  const baseGroup = liveResult.groups[0];
  const staggerGroup = liveResult.groups.find((g) => g.id === "stagger_only");
  const maxQueue = Math.max(1, ...liveResult.groups.map((g) => g.meanExitQueue));

  // Smooth SVG chart geometry
  const chart = useMemo(() => {
    const series = liveResult.departureSeries;
    const W = 560;
    const H = 148;
    const padL = 34;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxY = Math.max(100, ...series.flatMap((d) => [d.baseline, d.staggered])) * 1.12;
    const toPoint = (idx: number, val: number) => ({
      x: padL + (series.length > 1 ? (idx / (series.length - 1)) * plotW : plotW / 2),
      y: padT + plotH - (val / maxY) * plotH,
    });
    const basePts = series.map((d, i) => ({ ...toPoint(i, d.baseline), slot: d.slot, val: d.baseline }));
    const stagPts = series.map((d, i) => ({ ...toPoint(i, d.staggered), slot: d.slot, val: d.staggered }));
    const baseLine = buildSmoothPath(basePts);
    const stagLine = buildSmoothPath(stagPts);
    const baseY0 = padT + plotH;
    const baseArea = basePts.length
      ? `${baseLine} L ${basePts[basePts.length - 1].x.toFixed(1)} ${baseY0} L ${basePts[0].x.toFixed(1)} ${baseY0} Z`
      : "";
    const stagArea = stagPts.length
      ? `${stagLine} L ${stagPts[stagPts.length - 1].x.toFixed(1)} ${baseY0} L ${stagPts[0].x.toFixed(1)} ${baseY0} Z`
      : "";

    const peakItem = series.reduce((best, cur) => (cur.baseline > best.baseline ? cur : best), series[0] ?? { slot: "", baseline: 0, staggered: 0 });
    const peakDrop = Math.max(0, peakItem.baseline - peakItem.staggered);
    const peakDropPct = peakItem.baseline > 0 ? Math.round((peakDrop / peakItem.baseline) * 100) : 0;

    return { W, H, padL, padR, padT, baseY0, maxY, basePts, stagPts, baseLine, stagLine, baseArea, stagArea, peakItem, peakDrop, peakDropPct };
  }, [liveResult.departureSeries]);

  return (
    <div className={styles.body}>
      {/* What-if Population Sliders */}
      <div className={styles.whatIfBox}>
        <div className={styles.whatIfHeader}>
          <span className={styles.whatIfTitle}>
            <span>群体错峰实时推演</span>
            {isModified && <span className={`${styles.badge} ${styles.badgeLive}`}>本地实时重算</span>}
          </span>
          <div className={styles.whatIfActions}>
            <button
              type="button"
              className={`${styles.whatIfBtn} ${styles.whatIfBtnPrimary}`}
              disabled={sumoBusy}
              onClick={() => void handleRunSumoEmpirical()}
            >
              {sumoBusy ? "微观推演实证中…" : "送入微观推演实证"}
            </button>
            {isModified && (
              <>
                <button type="button" className={styles.whatIfBtn} onClick={onReset}>
                  重置参数
                </button>
                {onApplyFollowUp && (
                  <button
                    type="button"
                    className={`${styles.whatIfBtn} ${styles.whatIfBtnPrimary}`}
                    disabled={disabled}
                    onClick={onApplyFollowUp}
                  >
                    以此参数追问智能体 →
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <div className={styles.sliderGrid}>
          <label className={styles.sliderItem}>
            <span className={styles.sliderLabelRow}>
              <span>错峰参与率</span>
              <span className={styles.sliderValue}>{participationPct}%</span>
            </span>
            <input
              type="range"
              className={styles.sliderInput}
              min={0}
              max={40}
              step={5}
              value={participationPct}
              onChange={(e) => onParticipationChange(Number(e.target.value))}
            />
          </label>
          <label className={styles.sliderItem}>
            <span className={styles.sliderLabelRow}>
              <span>延后出发时长</span>
              <span className={styles.sliderValue}>{shiftMinutes} 分钟</span>
            </span>
            <input
              type="range"
              className={styles.sliderInput}
              min={5}
              max={30}
              step={5}
              value={shiftMinutes}
              onChange={(e) => onShiftChange(Number(e.target.value))}
            />
          </label>
        </div>
        {sumoError && (
          <div style={{ fontSize: 11, color: "#dc2626", marginTop: 2 }}>
            微观推演实证调用失败：{sumoError}
          </div>
        )}
        {sumoResult && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 8,
              padding: "9px 11px",
              borderRadius: 9,
              border: "1px solid rgba(16, 185, 129, 0.34)",
              background: "rgba(16, 185, 129, 0.06)",
              fontSize: 12,
            }}
          >
            <div>
              <span className={`${styles.badge} ${styles.badgeFeasible}`} style={{ marginBottom: 4 }}>
                微观推演引擎实证
              </span>
              <div style={{ color: "var(--text)", fontWeight: 700, marginTop: 3 }}>
                平均排队：{sumoResult.baseline.meanHaltingVehicles} → {sumoResult.staggered.meanHaltingVehicles} 辆（
                {sumoResult.deltas.meanHaltingDeltaPct > 0 ? "+" : ""}
                {sumoResult.deltas.meanHaltingDeltaPct}%）
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                实际错峰 {sumoResult.shiftedTrips}/{sumoResult.totalTrips} 辆 · 均速 {sumoResult.baseline.meanSpeedKph} → {sumoResult.staggered.meanSpeedKph} km/h
              </div>
            </div>
            <div>
              <span className={`${styles.badge} ${styles.badgeScenario}`} style={{ marginBottom: 4 }}>
                快速解析预估对照
              </span>
              <div style={{ color: "var(--text)", fontWeight: 600, marginTop: 3 }}>
                仅错峰预估排队变化：{staggerGroup ? `${staggerGroup.queueDeltaPct}%` : "—"}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                同参数（{sumoResult.participationRatePct}% · +{sumoResult.shiftMinutes}m）配对随机种子物理复核
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4-Group Trade-off Dashboard */}
      <div className={styles.popCardsGrid}>
        {liveResult.groups.map((g) => {
          const isBest = g.id === "joint";
          const latenessUp = baseGroup && g.latenessRatePct > baseGroup.latenessRatePct;
          return (
            <div key={g.id} className={`${styles.popCard} ${isBest ? styles.popCardBest : ""}`}>
              <div className={styles.popCardTop}>
                <span className={styles.popCardName}>{g.name}</span>
                {isBest && <span className={styles.popBestBadge}>综合推荐</span>}
              </div>
              <div className={styles.popQueueRow}>
                <div>
                  <span className={styles.popQueueNum}>{g.meanExitQueue}</span>
                  <span className={styles.popQueueUnit}>辆排队</span>
                </div>
                <span className={`${styles.popDeltaBadge} ${g.queueDeltaPct < 0 ? styles.deltaGood : styles.deltaNeutral}`}>
                  {g.queueDeltaPct === 0 ? "基准" : `${g.queueDeltaPct}%`}
                </span>
              </div>
              <div className={styles.popMiniBarTrack}>
                <div
                  className={styles.popMiniBarFill}
                  style={{ width: `${Math.max(12, Math.round((g.meanExitQueue / maxQueue) * 100))}%` }}
                />
              </div>
              <div className={styles.popSubMetrics}>
                <span>延误 {g.meanDelayMin}m</span>
                <span className={latenessUp ? styles.metricWarn : ""}>
                  迟到 {g.latenessRatePct}%{latenessUp ? " ↑" : ""}
                </span>
                <span>完成率 {g.completionRatePct}%</span>
              </div>
              <div className={styles.popCardNote}>{g.note}</div>
            </div>
          );
        })}
      </div>

      {/* Smooth SVG Peak-Shaving Area Chart */}
      {liveResult.departureSeries.length > 0 && (
        <div className={styles.svgChartWrap}>
          <div className={styles.sectionHeader}>
            <span className={styles.sectionTitle}>削峰填谷波峰曲线（离园需求分布）</span>
            <div className={styles.timelineLegend}>
              {chart.peakDrop > 0 && (
                <span className={styles.peakCallout}>
                  {chart.peakItem.slot} 峰值 -{chart.peakDrop} 辆（-{chart.peakDropPct}%）
                </span>
              )}
              <span className={styles.legendItem}>
                <span className={styles.legendDot} style={{ background: "#94a3b8" }} />
                原状波峰
              </span>
              <span className={styles.legendItem}>
                <span className={styles.legendDot} style={{ background: "#2563eb" }} />
                错峰 {participationPct}%
              </span>
            </div>
          </div>

          <svg
            className={styles.svgChart}
            viewBox={`0 0 ${chart.W} ${chart.H}`}
            role="img"
            aria-label="原状与错峰离园波峰对比面积图"
          >
            <defs>
              <linearGradient id="acStagFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2563eb" stopOpacity="0.34" />
                <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
              </linearGradient>
              <linearGradient id="acBaseFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {[0.25, 0.5, 0.75, 1].map((ratio) => {
              const y = chart.padT + (chart.baseY0 - chart.padT) * (1 - ratio);
              const val = Math.round(chart.maxY * ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={chart.padL}
                    x2={chart.W - chart.padR}
                    y1={y}
                    y2={y}
                    stroke="var(--border)"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text x={chart.padL - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill="var(--text-dim)">
                    {val}
                  </text>
                </g>
              );
            })}

            <path d={chart.baseArea} fill="url(#acBaseFill)" />
            <path d={chart.baseLine} fill="none" stroke="#94a3b8" strokeWidth="2" strokeDasharray="4 3" />

            <path d={chart.stagArea} fill="url(#acStagFill)" />
            <path d={chart.stagLine} fill="none" stroke="#2563eb" strokeWidth="2.5" />

            {chart.basePts.map((pt, idx) => {
              const stag = chart.stagPts[idx];
              return (
                <g key={pt.slot}>
                  <circle cx={pt.x} cy={pt.y} r="3" fill="#94a3b8" />
                  <circle cx={stag.x} cy={stag.y} r="3.8" fill="#2563eb" stroke="var(--bg)" strokeWidth="1.5" />
                  <text
                    x={stag.x}
                    y={stag.y - 7}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="700"
                    fill="#2563eb"
                  >
                    {stag.val}
                  </text>
                  <text
                    x={pt.x}
                    y={chart.H - 6}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--text-dim)"
                  >
                    {pt.slot}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {liveResult.tradeoffWarning && (
        <div className={styles.noteBox}>{liveResult.tradeoffWarning}</div>
      )}
    </div>
  );
}

function ModesBody({ result }: { result: ModeComparisonResult }) {
  return (
    <div className={styles.body}>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>起讫点距离</span>
          <span className={styles.kpiValue}>{result.distanceKm} km</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>计划出发</span>
          <span className={styles.kpiValue}>{result.departureClock}</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>目标截止</span>
          <span className={styles.kpiValue}>{result.deadlineClock}</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>可用预算</span>
          <span className={styles.kpiValue}>{result.budgetMinutes} 分钟</span>
        </div>
      </div>

      <div className={styles.modesGrid}>
        {result.modes.map((m) => {
          const isRec = m.id === result.recommendedModeId;
          return (
            <div key={m.id} className={`${styles.modeCard} ${isRec ? styles.modeCardRecommended : ""}`}>
              <div className={styles.modeTop}>
                <span className={styles.modeName}>{m.name}</span>
                <span className={`${styles.modeBadge} ${isRec ? styles.modeBadgeRec : ""}`}>
                  {isRec ? "推荐" : m.badge}
                </span>
              </div>
              <div className={styles.modeTimeRow}>
                <div>
                  <span className={styles.modeP50}>{m.p50Minutes}′</span>
                  <span className={styles.modeP85}> P50 · P85 {m.p85Minutes}′</span>
                </div>
                <span className={m.onTimeProbabilityPct >= 85 ? styles.kpiImproved : styles.metricWarn}>
                  准点 {m.onTimeProbabilityPct}%
                </span>
              </div>
              <div className={styles.modeRelBar}>
                <div className={styles.modeRelFill} style={{ width: `${m.onTimeProbabilityPct}%` }} />
              </div>
              <div className={styles.modeMetaRow}>
                <span>{m.departureClock} → {m.arrivalP50Clock}</span>
                <span>¥{m.costYuan} · {m.co2Kg} kg CO₂</span>
              </div>
              <div className={styles.popCardNote}>{m.riskNote}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DepartureWindowBody({ result }: { result: DepartureWindowResult }) {
  const chart = useMemo(() => {
    const slots = result.slots;
    const W = 560;
    const H = 148;
    const padL = 34;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const pts = slots.map((s, i) => ({
      x: padL + (slots.length > 1 ? (i / (slots.length - 1)) * plotW : plotW / 2),
      y: padT + plotH - (s.onTimeProbabilityPct / 100) * plotH,
      slot: s,
    }));
    const line = buildSmoothPath(pts);
    const baseY0 = padT + plotH;
    const area = pts.length
      ? `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY0} L ${pts[0].x.toFixed(1)} ${baseY0} Z`
      : "";
    const y80 = padT + plotH - 0.8 * plotH;
    return { W, H, padL, padR, padT, baseY0, pts, line, area, y80 };
  }, [result.slots]);

  return (
    <div className={styles.body}>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>原计划出发</span>
          <span className={styles.kpiValue}>{result.plannedDepartureClock}</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>硬截止时刻</span>
          <span className={styles.kpiValue}>{result.deadlineClock}</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>临界最晚安全出发</span>
          <span className={`${styles.kpiValue} ${result.criticalLatestDepartureClock ? styles.kpiImproved : styles.kpiWorsened}`}>
            {result.criticalLatestDepartureClock ?? "无安全窗口"}
          </span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>途中 + 步行预留</span>
          <span className={styles.kpiValue}>{result.intermediateMinutes + result.parkingWalkMinutes} 分钟</span>
        </div>
      </div>

      <div className={styles.svgChartWrap}>
        <div className={styles.sectionHeader}>
          <span className={styles.sectionTitle}>出发时刻 — 准点可靠性敏感度曲线</span>
          <span className={styles.peakCallout}>虚线为 80% 安全准点阈值</span>
        </div>
        <svg className={styles.svgChart} viewBox={`0 0 ${chart.W} ${chart.H}`} role="img" aria-label="出发窗口准点率敏感度曲线">
          <defs>
            <linearGradient id="acDepWinFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line x1={chart.padL} x2={chart.W - chart.padR} y1={chart.y80} y2={chart.y80} stroke="#f59e0b" strokeDasharray="4 3" strokeWidth="1.2" />
          <text x={chart.padL - 5} y={chart.y80 + 3} textAnchor="end" fontSize="9.5" fill="#d97706">80%</text>
          <path d={chart.area} fill="url(#acDepWinFill)" />
          <path d={chart.line} fill="none" stroke="#059669" strokeWidth="2.4" />
          {chart.pts.map((pt, idx) => {
            const isCrit = pt.slot.departureClock === result.criticalLatestDepartureClock;
            const color = pt.slot.status === "late" ? "#ef4444" : isCrit ? "#059669" : "#2563eb";
            return (
              <g key={pt.slot.departureClock}>
                <circle cx={pt.x} cy={pt.y} r={isCrit ? 5 : 3.2} fill={color} stroke="var(--bg)" strokeWidth="1.5" />
                {(idx % 2 === 0 || isCrit) && (
                  <text x={pt.x} y={chart.H - 6} textAnchor="middle" fontSize="9.5" fontWeight={isCrit ? "700" : "500"} fill={isCrit ? "#059669" : "var(--text-dim)"}>
                    {pt.slot.departureClock}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className={styles.slotStrip}>
        {result.slots.filter((_, i) => i % 2 === 0 || result.slots[i].departureClock === result.criticalLatestDepartureClock).map((s) => {
          const isCrit = s.departureClock === result.criticalLatestDepartureClock;
          return (
            <div
              key={s.departureClock}
              className={`${styles.slotCell} ${isCrit ? styles.slotCellCritical : s.status === "late" ? styles.slotCellLate : ""}`}
            >
              <span className={styles.slotClock}>{s.departureClock}</span>
              <span className={styles.slotProb}>车程 {s.estimatedDriveMin}′</span>
              <span className={s.bufferMinutes >= 0 ? styles.kpiImproved : styles.kpiWorsened} style={{ fontSize: 10, fontWeight: 700 }}>
                {s.bufferMinutes >= 0 ? `余+${s.bufferMinutes}′` : `迟${Math.abs(s.bufferMinutes)}′`}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ProfileBody({ result }: { result: PopulationProfileResult }) {
  return (
    <div className={styles.body}>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>片区高峰总出行</span>
          <span className={styles.kpiValue}>{result.totalTravelers.toLocaleString()} 人</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>可错峰弹性池</span>
          <span className={`${styles.kpiValue} ${styles.kpiImproved}`}>{result.staggerPoolCount.toLocaleString()} 人</span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>核心 30′ 集中度</span>
          <span className={styles.kpiValue}>{result.peakConcentrationPct}%</span>
        </div>
      </div>

      <div className={styles.ganttWrap}>
        <div className={styles.sectionHeader}>
          <span className={styles.sectionTitle}>三维错峰弹性分级占比</span>
          <span className={styles.kpiLabel}>刚性 27% · 弹性 41% · 高余量 32%</span>
        </div>
        <div className={styles.flexBarTrack} aria-label="错峰弹性占比条">
          {result.flexibilityTiers.map((tier) => (
            <div
              key={tier.id}
              className={
                tier.id === "rigid"
                  ? styles.flexSegRigid
                  : tier.id === "moderate"
                    ? styles.flexSegModerate
                    : styles.flexSegHigh
              }
              style={{ width: `${tier.sharePct}%` }}
              title={`${tier.label}：${tier.sharePct}%（${tier.count} 人）`}
            />
          ))}
        </div>
        <div className={styles.flexLegendGrid}>
          {result.flexibilityTiers.map((tier) => (
            <div key={tier.id} className={styles.flexCard}>
              <div className={styles.modeTop}>
                <span className={styles.modeName}>{tier.label}</span>
                <span className={styles.sliderValue}>{tier.sharePct}%</span>
              </div>
              <div className={styles.popCardNote}>{tier.count.toLocaleString()} 人 · {tier.note}</div>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.patternList}>
        <span className={styles.sectionTitle}>Top-5 典型活动链结构</span>
        {result.chainPatterns.map((p) => (
          <div key={p.id} className={styles.patternRow}>
            <div className={styles.patternTop}>
              <span className={styles.patternName}>{p.pattern}</span>
              <span className={styles.patternStats}>
                {p.sharePct}%（{p.count.toLocaleString()} 人）· 均 {p.avgStops} 站 · {p.avgDurationMin} 分钟
              </span>
            </div>
            <div className={styles.popMiniBarTrack}>
              <div className={styles.popMiniBarFill} style={{ width: `${Math.min(100, p.sharePct * 2)}%` }} />
            </div>
            <div className={styles.popCardNote}>{p.example}</div>
          </div>
        ))}
      </div>

      {result.recommendations.length > 0 && (
        <div className={styles.noteBox}>
          {result.recommendations.map((r, i) => (
            <div key={i}>• {r}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function SequenceBody({ result }: { result: StopSequenceResult }) {
  return (
    <div className={styles.body}>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>节省总里程</span>
          <span className={`${styles.kpiValue} ${result.savings.distanceKm > 0 ? styles.kpiImproved : ""}`}>
            -{result.savings.distanceKm} km
          </span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>节省净车程</span>
          <span className={`${styles.kpiValue} ${result.savings.durationMinutes > 0 ? styles.kpiImproved : ""}`}>
            -{result.savings.durationMinutes} 分钟
          </span>
        </div>
        <div className={styles.kpiBox}>
          <span className={styles.kpiLabel}>绕行降幅</span>
          <span className={`${styles.kpiValue} ${result.savings.improvedPct > 0 ? styles.kpiImproved : ""}`}>
            {result.savings.improvedPct}%
          </span>
        </div>
      </div>

      <div className={styles.seqCompareGrid}>
        <div className={styles.seqBox}>
          <div className={styles.modeTop}>
            <span className={styles.modeName}>原访问顺序</span>
            <span className={styles.patternStats}>
              {result.originalOrder.distanceKm} km · {result.originalOrder.driveMinutes} 分钟
            </span>
          </div>
          <div className={styles.seqChainFlow}>
            {result.originalOrder.stopNames.map((name, i) => (
              <span key={`${name}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <span className={styles.seqStopChip}>{i + 1}. {name}</span>
                {i < result.originalOrder.stopNames.length - 1 && <span className={styles.seqArrow}>→</span>}
              </span>
            ))}
          </div>
        </div>

        <div className={`${styles.seqBox} ${styles.seqBoxOpt}`}>
          <div className={styles.modeTop}>
            <span className={styles.modeName}>最优顺路顺序</span>
            <span className={`${styles.modeBadge} ${styles.modeBadgeRec}`}>
              {result.optimizedOrder.distanceKm} km · {result.optimizedOrder.driveMinutes} 分钟
            </span>
          </div>
          <div className={styles.seqChainFlow}>
            {result.optimizedOrder.stopNames.map((name, i) => (
              <span key={`${name}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <span className={styles.seqStopChip}>{i + 1}. {name}</span>
                {i < result.optimizedOrder.stopNames.length - 1 && <span className={styles.seqArrow}>→</span>}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ActivityChainResultCard({ result, disabled, onOpenDrawer, onFollowUp }: Props) {
  // Local What-if state for personal mode
  const baseDrive = result.type === "activity-chain-personal" ? (result.sourceParams?.assumedDriveMinutes ?? 35) : 35;
  const baseWalk = result.type === "activity-chain-personal" ? (result.sourceParams?.parkingWalkMinutes ?? 5) : 5;
  const [driveMinutes, setDriveMinutes] = useState(baseDrive);
  const [depShiftMin, setDepShiftMin] = useState(0);
  const [walkMinutes, setWalkMinutes] = useState(baseWalk);

  // Local What-if state for population mode
  const basePct = result.type === "activity-chain-population" ? result.participationRatePct : 20;
  const baseShift = result.type === "activity-chain-population" ? result.shiftMinutes : 15;
  const [participationPct, setParticipationPct] = useState(basePct);
  const [shiftMinutes, setShiftMinutes] = useState(baseShift);

  const personalModified =
    result.type === "activity-chain-personal" &&
    (driveMinutes !== baseDrive || depShiftMin !== 0 || walkMinutes !== baseWalk);
  const popModified =
    result.type === "activity-chain-population" &&
    (participationPct !== basePct || shiftMinutes !== baseShift);
  const isModified = personalModified || popModified;

  const liveResult: ActivityChainToolResult = useMemo(() => {
    if (result.type === "activity-chain-personal" && personalModified) {
      const baseDepMin = parseClockMinutes(
        result.sourceParams?.departureTime ?? result.plans[0]?.departureClock,
        17 * 60 + 30,
      );
      return evaluatePersonalActivityChain({
        ...(result.sourceParams ?? {}),
        departureTime: formatClock(baseDepMin + depShiftMin),
        assumedDriveMinutes: driveMinutes,
        parkingWalkMinutes: walkMinutes,
        delayMinutes: 0,
      }) as PersonalActivityChainResult;
    }
    if (result.type === "activity-chain-population" && popModified) {
      return simulatePopulationActivityChain({
        ...(result.sourceParams ?? { areaName: result.areaName }),
        participationRatePct: participationPct,
        shiftMinutes,
      }) as PopulationActivityChainResult;
    }
    return result;
  }, [result, personalModified, popModified, depShiftMin, driveMinutes, walkMinutes, participationPct, shiftMinutes]);

  const badge =
    liveResult.type === "activity-chain-population"
      ? { label: "群体活动链情景", cls: styles.badgeScenario }
      : liveResult.type === "activity-chain-profile"
        ? { label: "群体结构画像", cls: styles.badgeScenario }
        : liveResult.type === "activity-chain-modes"
          ? { label: "多模式比选", cls: styles.badgeFeasible }
          : liveResult.type === "activity-chain-departure-window"
            ? {
                label: "出发窗口扫描",
                cls: liveResult.status === "conflict" ? styles.badgeConflict : liveResult.status === "tight" ? styles.badgeTight : styles.badgeFeasible,
              }
            : liveResult.type === "activity-chain-sequence"
              ? { label: "顺路顺序优化", cls: styles.badgeFeasible }
              : liveResult.status === "feasible"
                ? { label: "时间可行", cls: styles.badgeFeasible }
                : liveResult.status === "tight"
                  ? { label: "窗口偏紧", cls: styles.badgeTight }
                  : { label: "存在冲突", cls: styles.badgeConflict };

  const handleApplyPersonalFollowUp = () => {
    if (!onFollowUp || result.type !== "activity-chain-personal") return;
    const baseDepMin = parseClockMinutes(result.sourceParams?.departureTime ?? result.plans[0]?.departureClock, 17 * 60 + 30);
    const depClock = formatClock(baseDepMin + depShiftMin);
    onFollowUp(
      `请按新参数重新评估：出发时间改为 ${depClock}，预估净车程 ${driveMinutes} 分钟，停车步行 ${walkMinutes} 分钟，帮我对比原计划与重排建议。`,
    );
  };

  const handleApplyPopFollowUp = () => {
    if (!onFollowUp || result.type !== "activity-chain-population") return;
    onFollowUp(
      `请针对 ${result.areaName}，把错峰参与率设为 ${participationPct}%、延后出发时长设为 ${shiftMinutes} 分钟，重新分析四组情景的排队削峰与迟到代价。`,
    );
  };

  return (
    <section className={styles.card} aria-label={liveResult.title}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.titleRow}>
            <span className={`${styles.badge} ${badge.cls}`}>{badge.label}</span>
            <h3 className={styles.title}>{liveResult.title}</h3>
          </div>
          <p className={styles.headline}>{liveResult.headline}</p>
        </div>
        {onOpenDrawer && (
          <button
            type="button"
            className={styles.openDrawerBtn}
            onClick={() => onOpenDrawer(liveResult)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
              <line x1="9" y1="3" x2="9" y2="18" />
              <line x1="15" y1="6" x2="15" y2="21" />
            </svg>
            <span>展开地图与时间轴</span>
          </button>
        )}
      </div>

      {liveResult.attributionTags.length > 0 && (
        <div className={styles.tagsRow}>
          {liveResult.attributionTags.map((tag) => (
            <span key={tag} className={styles.tag}>
              {tag}
            </span>
          ))}
        </div>
      )}

      {liveResult.type === "activity-chain-personal" && result.type === "activity-chain-personal" ? (
        <PersonalBody
          baseResult={result}
          liveResult={liveResult}
          driveMinutes={driveMinutes}
          depShiftMin={depShiftMin}
          walkMinutes={walkMinutes}
          isModified={isModified}
          disabled={disabled}
          onDriveChange={setDriveMinutes}
          onDepShiftChange={setDepShiftMin}
          onWalkChange={setWalkMinutes}
          onReset={() => {
            setDriveMinutes(baseDrive);
            setDepShiftMin(0);
            setWalkMinutes(baseWalk);
          }}
          onApplyFollowUp={onFollowUp ? handleApplyPersonalFollowUp : undefined}
        />
      ) : liveResult.type === "activity-chain-population" ? (
        <PopulationBody
          liveResult={liveResult}
          participationPct={participationPct}
          shiftMinutes={shiftMinutes}
          isModified={isModified}
          disabled={disabled}
          onParticipationChange={setParticipationPct}
          onShiftChange={setShiftMinutes}
          onReset={() => {
            setParticipationPct(basePct);
            setShiftMinutes(baseShift);
          }}
          onApplyFollowUp={onFollowUp ? handleApplyPopFollowUp : undefined}
        />
      ) : liveResult.type === "activity-chain-modes" ? (
        <ModesBody result={liveResult} />
      ) : liveResult.type === "activity-chain-departure-window" ? (
        <DepartureWindowBody result={liveResult} />
      ) : liveResult.type === "activity-chain-profile" ? (
        <ProfileBody result={liveResult} />
      ) : liveResult.type === "activity-chain-sequence" ? (
        <SequenceBody result={liveResult} />
      ) : null}

      {liveResult.followUps.length > 0 && onFollowUp && (
        <div className={styles.followUpSection}>
          <span className={styles.followUpLabel}>你可能还想问</span>
          <div className={styles.followUpList}>
            {liveResult.followUps.map((q) => (
              <button
                key={q}
                type="button"
                className={styles.followUpChip}
                disabled={disabled}
                onClick={() => onFollowUp(q)}
              >
                <span>{q}</span>
                <span aria-hidden="true">→</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
