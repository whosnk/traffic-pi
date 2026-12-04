"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SumoReplayJump } from "@/lib/local-sumo";
import type { MitigationTask } from "@/lib/mitigation-store";
import { mitigationSteps, type MitigationKind } from "@/lib/mitigation";
import { formatMetricDelta, summarizeComparisonKpis } from "@/lib/traffic-visuals";
import { MeteringDetails } from "./MeteringDetails";
import { SignalControlDetails } from "./SignalControlDetails";
import styles from "./AbstreetPanel.module.css";

export function MitigationPanel({
  task,
  targets,
  onTarget,
  onClose,
  onChoose,
  onCancel,
  onPreview,
  onDemandPreview,
  onEntry,
  onFocus,
  onPause,
  replayRound,
  replayClock,
  onRestoreReplay,
  agentBusy = false,
}: {
  task: MitigationTask;
  targets?: { roadId: number; name?: string }[];
  onTarget: (roadId: number) => Promise<void>;
  onClose: () => void;
  onChoose: (choice: string) => Promise<void>;
  onCancel: () => void;
  onPreview: (stage?: number) => void;
  onDemandPreview: (id?: string) => void;
  onEntry: (id: string) => Promise<void>;
  onFocus: (roadId: number) => void;
  onPause: () => void;
  agentBusy?: boolean;
  replayRound?: SumoReplayJump["round"];
  replayClock?: number;
  onRestoreReplay?: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHost(document.getElementById("traffic-mitigation-host"));
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [group, setGroup] = useState<MitigationKind | "">("");
  const pending = submitted === `${task.id}:${task.status}`;

  useEffect(() => {
    if (!task.panelOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [task.panelOpen, host]);

  if (!task.panelOpen || (!task.preset && !host)) return null;

  const observations = task.diagnosisObservations ?? task.observations;
  const diagnosisOnly =
    !task.preset && task.status === "completed" && !task.candidates.length && task.stage < 3;
  const isSumo = task.engineMode === "sumo";
  const sumo = isSumo ? task.sumoMeta : undefined;
  const criticalMoment = sumo?.criticalMoment ?? task.sumoReplay?.criticalMoment;
  const canReviewReplay = !!(replayRound || onRestoreReplay);
  const actionGuide = !isSumo ? undefined
    : task.status === "running" ? (task.selectedId
      ? "正在精算原状态和所选方案各 300 秒的车流，请稍候…"
      : "正在由 Eclipse SUMO 执行反事实推演与双跟驰模型校验，请稍候…")
    : task.status === "awaiting_selection" ? "👉 第 2 步：点击推荐或备选卡片中的「选择并验证此方案」，生成 300 秒车流对比；验证不会保存配置。"
    : task.status === "awaiting_decision" ? `👉 第 3 步：${replayRound ? "点击「原状态 ↔ 治理方案」同秒切换" : onRestoreReplay ? "先恢复地图回放" : "查看两轮对比"}，看完后在底部选择「采纳」或「放弃」。`
    : task.status === "completed" && !diagnosisOnly ? (task.sumoReplay
      ? `✅ 单策略试跑已完成，未保存配置。${canReviewReplay ? "可在下方同秒切换复盘车流。" : "可在下方查看对比数据。"}`
      : `✅ 本轮治理已完成。${canReviewReplay ? "可在下方同秒切换复盘车流，或" : "可"}在地图顶部导出 Word 报告。`)
    : undefined;
  const causalBreakdown = sumo && [
    { title: "🔴 下游出口回溢阻滞", value: sumo.attribution.downstreamSpillbackPct, tone: "spillback" },
    { title: "🟠 本路口绿信比缺口", value: sumo.attribution.signalBottleneckPct, tone: "signal" },
    { title: "🔵 交织冲突与边界脉冲", value: sumo.attribution.weavingDemandPct, tone: "weaving" },
  ];
  const jump = (round: SumoReplayJump["round"], tSec?: number) => window.dispatchEvent(new CustomEvent<SumoReplayJump>("traffic-sumo-replay-jump", { detail: { round, tSec, taskId: task.id } }));
  const groups: MitigationKind[] = [...new Set(task.candidates.map((c) => c.kind ?? "signal_timing"))];
  const activeGroup: MitigationKind | undefined = group && groups.includes(group) ? group : groups[0];
  const visibleCandidates = task.candidates
    .filter((c) => (c.kind ?? "signal_timing") === activeGroup)
    .slice(0, 2);
  const displayKind: MitigationKind | undefined = task.kind ?? activeGroup;
  const labels: Record<MitigationKind, string> = {
    signal_timing: "信号配时",
    reroute: "路径诱导",
    entrance_metering: "入口控流",
    departure_delay: "需求延后",
  };
  const demand =
    task.kind === "reroute" ||
    task.kind === "departure_delay" ||
    (task.status === "awaiting_selection" &&
      (activeGroup === "reroute" || activeGroup === "departure_delay"));
  const metering =
    task.kind === "entrance_metering" ||
    (activeGroup === "entrance_metering" && task.status === "awaiting_selection");

  const choose = async (choice: string) => {
    setBusy(true);
    setError("");
    try {
      await onChoose(choice);
      if (!task.preset) setSubmitted(`${task.id}:${task.status}`);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const baselineSamples = task.baselineSamples ?? task.comparison?.baselineSamples ?? [];
  const candidateSamples = task.candidateSamples ?? task.comparison?.candidateSamples ?? [];
  const trialDuration = task.comparison?.duration ?? 300;
  const baseElapsed =
    baselineSamples.length > 1
      ? Math.min(
          trialDuration,
          Math.max(0, baselineSamples.at(-1)!.simulationTime - baselineSamples[0].simulationTime),
        )
      : 0;
  const candElapsed =
    candidateSamples.length > 1
      ? Math.min(
          trialDuration,
          Math.max(
            0,
            candidateSamples.at(-1)!.simulationTime - candidateSamples[0].simulationTime,
          ),
        )
      : 0;
  const showDualProgress =
    !task.preset && !isSumo &&
    task.status === "running" &&
    (baselineSamples.length > 0 || candidateSamples.length > 0 || task.stage >= 3);

  const kpiSummary = task.comparison
    ? summarizeComparisonKpis(
        task.comparison.baseline,
        task.comparison.candidate,
        task.targetRoadId,
      )
    : null;

  const steps = !isSumo ? mitigationSteps
    : task.sumoReplay ? ["单策略试跑", "同秒对比"]
    : ["拥堵溯源", "选择与验证", "对比与决策"];
  const currentStep = !isSumo ? Math.max(0, Math.min(steps.length - 1, task.stage))
    : task.stage < 2 ? 0 : task.stage < 5 ? 1 : steps.length - 1;
  const comparisonColumns = [
    ["meanQueue", isSumo ? "平均排队" : "平均排队（辆）", true],
    ["maxQueue", "最大排队（辆）", true],
    ["waitingVehicleSeconds", isSumo ? "等待(车·秒)" : "等待（车辆秒）", true],
    ["passedVehicles", "通过（辆）", false],
    ["endQueue", "结束排队（辆）", true],
  ] as const;
  const visibleColumns = isSumo ? comparisonColumns.filter(([key]) => key !== "maxQueue" && key !== "endQueue") : comparisonColumns;

  const sumoScreen = sumo && causalBreakdown && <>
    <div className={styles.twinProvenance} aria-label="双引擎溯源钢印">
      <span>零全局推进</span><span>下游接收回溢门控 · {sumo.constrainedExitCount} 个受约束出口</span>
      <span>{sumo.models.join(" × ")} 双模校验</span>
      <span>耗时 {(sumo.screenElapsedMs / 1000).toFixed(2)}s / 等效 {sumo.equivalentSimSeconds}s</span>
      {sumo.autoWidenedFromHops && <span>⚡ 边界自检自动扩圈 {sumo.autoWidenedFromHops}→{sumo.hops}跳</span>}
    </div>
    <section className={styles.twinCard}>
      <small>01 / CAUSAL ATTRIBUTION</small><h3>反事实病因剥离拆解</h3>
      <div className={styles.causalBar} aria-hidden="true">
        {causalBreakdown.map(({ value, tone }) => <i key={tone} data-tone={tone} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />)}
      </div>
      <div className={styles.twinProvenance}>
        {causalBreakdown.map(({ title, value, tone }) => <span key={tone} data-tone={tone} title={sumo.attribution.probes.find(probe => ({spillback: "downstream_spillback", signal: "signal_bottleneck", weaving: "weaving_demand"})[tone] === probe.id)?.label}>{title} <strong>{value.toFixed(1)}%</strong></span>)}
      </div>
      <p>{sumo.attribution.summary}</p>
    </section>
    {sumo.matrix.length > 0 && <section className={styles.twinCard}>
      <small>02 / 多策略 × 双跟驰鲁棒筛选</small><h3>{task.status === "awaiting_selection" ? "选择要精算的方案" : "候选方案筛选结果"}</h3>
      <div className={styles.twinMatrix} tabIndex={0} role="region" aria-label="鲁棒性快筛表">
        {sumo.matrix.map(row => (
          <article key={row.candidateId} data-verdict={row.verdict}>
            <div className={styles.twinCandidateHead}>
              <h4>{row.title}</h4>
              <span>{row.verdictLabel}</span>
            </div>
            <div className={styles.twinCandidateMetrics} role="group" aria-label="目标等待变化与队列状态">
              {sumo.models.map(model => {
                const delta = row.evaluations[model]?.waitingDeltaPct;
                return <span key={model} data-delta={delta === undefined || delta === 0 ? "neutral" : delta < 0 ? "better" : "worse"}>{model}: {delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`}</span>;
              })}
              <span>{Object.values(row.evaluations).some(evaluation => evaluation.spillbackTriggered) ? "🔴 触发回溢" : Object.keys(row.evaluations).length ? "🟢 队列受控" : "—"}</span>
            </div>
            <details><summary>{row.verdictReason.slice(row.verdictReason.indexOf("；") + 1)}</summary></details>
            {task.status === "awaiting_selection" && row.verdict !== "fragile_intercepted" && task.candidates.some(candidate => candidate.id === row.candidateId) && (
              <button type="button" disabled={busy || pending || agentBusy} onClick={() => void choose(row.candidateId)}>选择并验证此方案 →</button>
            )}
          </article>
        ))}
      </div>
    </section>}
  </>;

  const comparison = task.comparison;
  const roadComparison = comparison && (
    <>
      {!isSumo && <p>{comparison.message}</p>}
      <details key={task.id} open={!isSumo} className={styles.roadComparison}>
        <summary>展开各进口道路详细对比数据（{comparison.baseline.length} 条道路）</summary>
        <p className={styles.subtleNote}>
          同一起点 {comparison.startTime.toFixed(0)} 秒 · 两轮各 {comparison.duration} 秒 · 下表为原状态 → 治理方案
        </p>
        <div className={styles.comparisonTable} data-compact={isSumo}>
          <table>
            <thead>
              <tr>
                <th>{isSumo ? "道路" : "进口道路"}</th>
                {visibleColumns.map(([key, label]) => <th key={key}>{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {comparison.baseline.map((before) => {
                const after = comparison.candidate.find(
                  (a) => a.roadId === before.roadId,
                );
                return (
                  <tr key={before.roadId} data-target={before.roadId === task.targetRoadId}>
                    <td>
                      {before.name === "???" ? `道路 ${before.roadId}` : before.name}（
                      {before.roadId}）
                      <small>
                        {before.scope === "entry-direction"
                          ? "受控入口方向"
                          : before.scope === "road-both-directions"
                            ? "双向全路段"
                            : "进口方向"}
                      </small>
                    </td>
                    {visibleColumns.map(([key, , lowerIsBetter]) => {
                      const delta = after && formatMetricDelta(before[key], after[key], {
                        lowerIsBetter,
                      });
                      const decimals = isSumo && key === "passedVehicles" ? 0 : 1;
                      return (
                        <td key={key}>
                          <div>
                            {before[key].toFixed(decimals)}{isSumo ? "→" : " → "}{after?.[key].toFixed(decimals) ?? "—"}
                          </div>
                          {delta && delta.tone !== "neutral" && (
                            <span className={styles.deltaBadge} data-tone={delta.tone}>
                              {delta.label}
                            </span>
                          )}
                          {isSumo && key === "meanQueue" && <>
                            <small>峰值 {before.maxQueue}→{after?.maxQueue ?? "—"}</small>
                            <small>结束 {before.endQueue}→{after?.endQueue ?? "—"}</small>
                          </>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
      <p role="status">
        {comparison.candidate.some(
          (after) =>
            after.roadId !== task.targetRoadId &&
            after.waitingVehicleSeconds >
              (comparison.baseline.find((before) => before.roadId === after.roadId)
                ?.waitingVehicleSeconds ?? 0),
        )
          ? "注意：本轮其他方向存在等待增加，请逐行检查后再决定。"
          : "受影响道路未观察到等待增加；样本仅限本轮观察范围。"}
      </p>
      <small>
        等待车辆秒数由每 5 秒排队采样作梯形积分估计。目标进口方向及相关道路各按标明口径统计，不能推断全路网或普遍效果。
      </small>
    </>
  );

  return createPortal(
    <div className={task.preset ? styles.modalBackdrop : styles.dockBackdrop}>
      <section
        className={`${styles.mitigationDialog} ${task.preset ? "" : styles.mitigationDock}`}
        ref={box}
        role={task.preset ? "dialog" : "region"}
        aria-modal={task.preset ? true : undefined}
        aria-label="拥堵缓解方案"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
          if (task.preset && event.key === "Tab") {
            const elements = Array.from(
              box.current?.querySelectorAll<HTMLElement>(
                "button:not(:disabled),a[href],select",
              ) ?? [],
            );
            const first = elements[0],
              last = elements.at(-1);
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === box.current)
            ) {
              event.preventDefault();
              last?.focus();
            } else if (
              !event.shiftKey &&
              (document.activeElement === last || document.activeElement === box.current)
            ) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header>
          <div>
            <small>
              {isSumo ? `底座：A/B Street 静帧 · 物理内核：Eclipse SUMO (libsumo)${task.sumoReplay ? ` ${task.sumoReplay.hops}跳局部精仿` : sumo ? ` ${sumo.hops}跳反事实沙盒` : ""}` : task.preset ? "预设参数推演 · 非真实验证" : "真实 A/B Street 验证 · 本地合成交通"}
            </small>
            <h2>
              {task.status === "awaiting_decision"
                ? task.preset
                  ? "查看预设推演，再决定方案"
                  : isSumo || demand || metering
                    ? "查看治理效果，再决定方案"
                    : "查看真实效果，再决定配时"
                : task.status === "awaiting_selection"
                  ? "为当前拥堵点选择方案"
                  : task.sumoReplay ? "SUMO 单策略试跑结果" : "拥堵溯源与验证结果"}
            </h2>
          </div>
          <button type="button" aria-label="收起方案面板" onClick={onClose}>
            ×
          </button>
        </header>

        <ol className={styles.workflowStepper} data-compact={isSumo} aria-label="治理执行阶段">
          {steps.map((stepLabel, idx) => {
            const state =
              task.status === "completed" && !diagnosisOnly
                ? "done"
                : idx < currentStep
                  ? "done"
                  : idx === currentStep
                    ? task.status === "failed"
                      ? "failed"
                      : task.status === "cancelled"
                        ? "cancelled"
                        : "active"
                    : "pending";
            return (
              <li key={stepLabel} data-state={state}>
                <span className={styles.stepDot} aria-hidden="true">
                  {state === "done" ? "✓" : idx + 1}
                </span>
                <span className={styles.stepLabel}>{stepLabel}</span>
              </li>
            );
          })}
        </ol>

        <div className={styles.mitigationBody}>
          {actionGuide && <p className={styles.actionGuide}>{actionGuide}</p>}
          <div className={styles.targetMetaBar}>
            <strong>
              {task.context?.roadName && task.context.roadName !== "???"
                ? task.context.roadName
                : `道路 ${task.targetRoadId ?? "未指定"}`}
            </strong>
            <span>道路 ID {task.targetRoadId ?? "未提供"}</span>
            <span>路口 {task.context?.intersectionId ?? "未提供"}</span>
            <span>
              {task.preset ? "模型时刻" : "仿真"} {task.context?.simulationTime?.toFixed(0) ?? "—"}s
            </span>
            {displayKind && (
              <span className={styles.measureTag}>{labels[displayKind]}</span>
            )}
          </div>
          {task.sourceDetection && (
            <small>
              承接拥堵检测 · 采集于{" "}
              {new Date(task.sourceDetection.metricsCollectedAt).toLocaleTimeString()} · 初始排队{" "}
              {task.sourceDetection.roads.find((road) => road.roadId === task.targetRoadId)
                ?.queueVehicles ?? "未提供"}{" "}
              辆
            </small>
          )}

          {showDualProgress && (
            <section className={styles.dualProgress} aria-label="同起点双轮验证进度">
              <div className={styles.dualProgressHead}>
                <strong>同起点公平验证 · 每轮 {trialDuration} 秒</strong>
                <span>5× 推进 · 5 秒采样</span>
              </div>
              <div className={styles.progressRow}>
                <div className={styles.progressMeta}>
                  <span>① 原状态基准</span>
                  <small>
                    {baseElapsed.toFixed(0)}/{trialDuration}s · {baselineSamples.length} 点
                  </small>
                </div>
                <div className={styles.progressTrack}>
                  <i
                    className={styles.progressBaseline}
                    style={{ width: `${Math.min(100, (baseElapsed / trialDuration) * 100)}%` }}
                  />
                </div>
              </div>
              <div className={styles.progressRow}>
                <div className={styles.progressMeta}>
                  <span>② 治理方案验证</span>
                  <small>
                    {candElapsed.toFixed(0)}/{trialDuration}s · {candidateSamples.length} 点
                  </small>
                </div>
                <div className={styles.progressTrack}>
                  <i
                    className={styles.progressCandidate}
                    style={{ width: `${Math.min(100, (candElapsed / trialDuration) * 100)}%` }}
                  />
                </div>
              </div>
            </section>
          )}

          {["awaiting_selection", "completed"].includes(task.status) && !!targets?.length && (
            <label>
              改选拥堵道路（将作废当前方案）
              <select
                aria-label="改选拥堵道路"
                disabled={busy || pending || agentBusy}
                value={task.targetRoadId}
                onChange={async (event) => {
                  setBusy(true);
                  setError("");
                  try {
                    await onTarget(Number(event.target.value));
                  } catch (err) {
                    setError(String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {targets.map((road) => (
                  <option key={road.roadId} value={road.roadId}>
                    {road.name && road.name !== "???" ? road.name : `道路 ${road.roadId}`}
                  </option>
                ))}
              </select>
            </label>
          )}

          {!task.comparison && sumoScreen}
          <details key={task.id} open={!sumo && (task.stage < 3 || task.preset)} className={styles.diagnosis}>
            <summary>溯源证据与观察范围</summary>
            <strong>{task.status === "failed" ? "任务未完成" : "可能原因与证据"}</strong>
            <p>{task.evidence || task.message}</p>
            {task.context && (
              <>
                <p>
                  {task.preset ? "模型观察" : "溯源观察"}{" "}
                  {Math.max(
                    0,
                    (observations.at(-1)?.simulationTime ?? 0) -
                      (observations[0]?.simulationTime ?? 0),
                  ).toFixed(0)}{" "}
                  秒 · {isSumo ? "道路等待与信号状态来自 libsumo" : task.preset ? "预设需求与信号放行关系" : "道路等待与信号状态来自控制桥"}
                </p>
                <p>
                  目标方向{task.preset ? "模型" : "采样"}排队{" "}
                  {observations.length
                    ? Math.min(
                        ...observations.map(
                          (s) =>
                            s.approaches.find((a) => a.roadId === task.targetRoadId)
                              ?.queueVehicles ?? 0,
                        ),
                      )
                    : 0}
                  –
                  {observations.length
                    ? Math.max(
                        ...observations.map(
                          (s) =>
                            s.approaches.find((a) => a.roadId === task.targetRoadId)
                              ?.queueVehicles ?? 0,
                        ),
                      )
                    : 0}{" "}
                  辆。尚不能排除需求波动、转向冲突等其他影响。
                </p>
              </>
            )}
          </details>

          {diagnosisOnly && (
            <section aria-label="诊断建议" className={styles.adviceBox}>
              <h3>建议已形成 · 未执行验证</h3>
              <p>{task.message}</p>
              <p>未找到可执行候选。可查看其他道路条件，或补充需求和替代路线后重新诊断。</p>
            </section>
          )}

          {kpiSummary && task.comparison && (
            <section aria-label="核心治理效果摘要" className={styles.kpiSummaryBox}>
              <div className={styles.sectionHead}>
                <h3>效果速览 · {kpiSummary.targetRoadLabel}</h3>
                <span className={styles.statusPill} data-tone={kpiSummary.waiting?.delta?.tone ?? "neutral"}>
                  {kpiSummary.waiting?.delta?.tone === "improved"
                    ? "目标等待下降"
                    : kpiSummary.waiting?.delta?.tone === "worsened"
                      ? "目标等待上升"
                      : "目标基本持平"}
                </span>
              </div>
              <div className={styles.kpiGrid}>
                {kpiSummary.meanQueue && (
                  <div className={styles.kpiCard}>
                    <span>目标平均排队</span>
                    <strong>{kpiSummary.meanQueue.after.toFixed(1)}</strong>
                    <small>原 {kpiSummary.meanQueue.before.toFixed(1)} 辆</small>
                    {kpiSummary.meanQueue.delta && (
                      <span
                        className={styles.deltaBadge}
                        data-tone={kpiSummary.meanQueue.delta.tone}
                      >
                        {kpiSummary.meanQueue.delta.label}
                      </span>
                    )}
                  </div>
                )}
                {kpiSummary.waiting && (
                  <div className={styles.kpiCard}>
                    <span>目标等待车·秒</span>
                    <strong>{kpiSummary.waiting.after.toFixed(0)}</strong>
                    <small>原 {kpiSummary.waiting.before.toFixed(0)}</small>
                    {kpiSummary.waiting.delta && (
                      <span
                        className={styles.deltaBadge}
                        data-tone={kpiSummary.waiting.delta.tone}
                      >
                        {kpiSummary.waiting.delta.label}
                      </span>
                    )}
                  </div>
                )}
                {kpiSummary.passed && (
                  <div className={styles.kpiCard}>
                    <span>目标通过车辆</span>
                    <strong>{kpiSummary.passed.after.toFixed(0)}</strong>
                    <small>原 {kpiSummary.passed.before.toFixed(0)} 辆</small>
                    {kpiSummary.passed.delta && (
                      <span
                        className={styles.deltaBadge}
                        data-tone={kpiSummary.passed.delta.tone}
                      >
                        {kpiSummary.passed.delta.label}
                      </span>
                    )}
                  </div>
                )}
                {kpiSummary.otherMaxWaitingIncrease && (
                  <div className={styles.kpiCard}>
                    <span>关联路最大变化</span>
                    <strong>
                      {kpiSummary.otherMaxWaitingIncrease.diff > 0 ? "+" : ""}
                      {kpiSummary.otherMaxWaitingIncrease.diff.toFixed(0)}
                    </strong>
                    <small>{kpiSummary.otherMaxWaitingIncrease.roadLabel}</small>
                    {kpiSummary.otherMaxWaitingIncrease.delta && (
                      <span
                        className={styles.deltaBadge}
                        data-tone={kpiSummary.otherMaxWaitingIncrease.delta.tone}
                      >
                        {kpiSummary.otherMaxWaitingIncrease.delta.label}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {isSumo && task.comparison && ["awaiting_decision", "completed"].includes(task.status) && (
            <section className={styles.twinCard}>
              <small>03 / 效果对比</small><h3>⚡ 平行宇宙同秒切换</h3>
              {replayRound ? <>
                {replayClock !== undefined && <p>两轮共用时间轴 · 当前 t=+{replayClock.toFixed(1)}s</p>}
                <div className={styles.twinToggle} role="group" aria-label="同秒对比">
                  <button type="button" aria-pressed={replayRound === "baseline"} onClick={() => jump("baseline")}>🔴 原状态 Baseline</button>
                  <button type="button" aria-pressed={replayRound === "candidate"} onClick={() => jump("candidate")}>🟢 治理方案 Candidate</button>
                </div>
                {criticalMoment && <button type="button" className={styles.twinJump} title={criticalMoment.label} onClick={() => jump("candidate", criticalMoment.tSec)}>🎯 定位分水岭 t=+{criticalMoment.tSec}s</button>}
              </> : onRestoreReplay
                ? <button type="button" className={styles.twinJump} onClick={onRestoreReplay}>▶ 在地图恢复 SUMO 车流回放</button>
                : <p>当前地图无回放，可查看下方详细对比数据。</p>}
            </section>
          )}

          {isSumo && roadComparison}
          {task.comparison && sumoScreen}

          {!task.preset && !sumo &&
            (!!task.baselineSamples?.length ||
              (task.context?.signal &&
                (!task.kind || task.kind === "signal_timing") &&
                !task.candidates.some((c) => c.kind && c.kind !== "signal_timing"))) && (
              <SignalControlDetails task={task} onPreview={onPreview} onFocus={onFocus} />
            )}

          {!isSumo && task.status === "awaiting_selection" && (
            <nav aria-label="治理措施分组">
              {groups.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={activeGroup === kind}
                  disabled={busy || pending || agentBusy}
                  onClick={() => {
                    setGroup(kind);
                    onDemandPreview();
                  }}
                >
                  {labels[kind]}
                </button>
              ))}
            </nav>
          )}

          {!!task.meteringEntries?.length && (
            <details open={metering}>
              <summary>上游入口资格与观测</summary>
              <p>60秒正常通行观测 · 未启用控流。推荐按相关通行量排序；控制入口与拥堵目标分别保存。</p>
              {task.status === "awaiting_selection" &&
                task.meteringEntries.some((e) => e.eligible) && (
                  <label>
                    控制入口
                    <select
                      aria-label="改选控制入口"
                      value={task.entryId ?? ""}
                      disabled={busy || pending || agentBusy}
                      onChange={async (event) => {
                        setBusy(true);
                        setError("");
                        try {
                          await onEntry(event.target.value);
                        } catch (err) {
                          setError(String(err));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {task.meteringEntries
                        .filter((e) => e.eligible)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            道路 {e.roadId} → 路口 {e.intersectionId} · {e.observedVehicles}辆/分钟
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              {task.meteringEntries.map((entry) => (
                <p key={entry.id}>
                  道路 {entry.roadId} → 入口路口 {entry.intersectionId}：{entry.reason}；观测{" "}
                  {entry.observedVehicles} 辆，每车道保守空间至少 {entry.storageVehicles} 辆，结束占用{" "}
                  {entry.occupancy.map((v) => `${(v * 100).toFixed(0)}%`).join(" / ") || "未提供"}。
                </p>
              ))}
            </details>
          )}

          {metering && (
            <>
              <MeteringDetails
                status={task.meteringStatus}
                error={task.meteringError}
                comparison={task.comparison}
              />
              {!sumo && task.status === "awaiting_selection" &&
                visibleCandidates.map((c) => (
                  <article key={c.id} className={styles.candidateCard}>
                    <h3>{c.title}</h3>
                    <p>{c.reason}</p>
                    <p>
                      本次方案设置的控流点，金色为排队车道、青色为驶向目标方向；不代表已有交通设施。
                    </p>
                    <p>影响道路：{c.affectedRoadIds?.join("、")}</p>
                    <button
                      type="button"
                      disabled={busy || pending || agentBusy}
                      onClick={() => onDemandPreview(c.id)}
                    >
                      预览「{c.title}」
                    </button>
                  </article>
                ))}
            </>
          )}

          {task.demandPreviewId && !demand && (
            <p>
              预览 · 未应用
              <button type="button" onClick={() => onDemandPreview()}>
                退出预览
              </button>
            </p>
          )}

          {demand && (!isSumo || task.status !== "awaiting_selection") && (
            <section aria-label="需求治理详情">
              <div className={styles.sectionHead}>
                <h3>
                  {displayKind === "reroute" ? "路径诱导" : "需求延后"} ·{" "}
                  {task.planApplied
                    ? isSumo ? "已保存本地 SUMO 配置" : "策略已生效"
                    : task.status === "completed"
                      ? "已结束"
                      : task.stage === 3
                        ? "正在验证原状态"
                        : "等待授权"}
                </h3>
              </div>
              <p className={styles.subtleNote}>
                {isSumo ? "局部重复仿真检验分流效果；未在全城底图中应用。" : displayKind === "reroute"
                  ? "保持车辆身份与目的地；灰色为原路线，青色为替代路线，青色圆环为实际改道车辆。"
                  : "不删除车辆或行程；金色圆点表示相关出发来源，实际出发等待计入对比。"}
              </p>
              {task.demandPreviewId && (
                <p>
                  预览 · 未应用
                  <button type="button" onClick={() => onDemandPreview()}>
                    退出预览
                  </button>
                </p>
              )}
              {!sumo && task.status === "awaiting_selection" &&
                visibleCandidates
                  .filter((c) => c.kind === "reroute" || c.kind === "departure_delay")
                  .map((candidate) => (
                    <article key={candidate.id} className={styles.candidateCard}>
                      <h3>{candidate.title}</h3>
                      <p>
                        符合条件 {candidate.eligibleCount} 辆 · 计划选择 {candidate.selectedCount} 辆
                      </p>
                      <p>
                        {candidate.kind === "reroute"
                          ? `代表路线额外距离 ${candidate.extraDistanceMeters?.toFixed(0) ?? "未提供"} 米；绕行上限为原剩余路程1.5倍且增加不超过3公里。`
                          : `一次性延后 ${candidate.delaySeconds} 秒，仍等待车辆不会从统计中消失。`}
                      </p>
                      <details>
                        <summary>相关道路与代表路线</summary>
                        <p>可能增加负担的道路需在两轮采样中共同观察；以下 ID 可在地图定位。</p>
                        {candidate.kind === "reroute" && (
                          <>
                            <p>原路线：{candidate.originalRoadIds?.join(" → ") || "未提供"}</p>
                            <p>替代路线：{candidate.alternativeRoadIds?.join(" → ") || "未提供"}</p>
                          </>
                        )}
                        {candidate.affectedRoadIds?.map((id) => (
                          <button key={id} type="button" onClick={() => onFocus(id)}>
                            道路 {id}
                          </button>
                        ))}
                      </details>
                      <button
                        type="button"
                        disabled={busy || pending || agentBusy}
                        onClick={() => onDemandPreview(candidate.id)}
                      >
                        预览「{candidate.title}」
                      </button>
                    </article>
                  ))}

              {task.demandStatus && (
                <div className={styles.kpiGrid} role="status">
                  <div className={styles.kpiCard}>
                    <span>实际改道</span>
                    <strong>{task.demandStatus.reroutedVehicles}</strong>
                    <small>跳过 {task.demandStatus.skippedVehicles} 辆</small>
                  </div>
                  <div className={styles.kpiCard}>
                    <span>延后 / 已释放</span>
                    <strong>
                      {task.demandStatus.postponedVehicles}/{task.demandStatus.releasedVehicles}
                    </strong>
                    <small>仍等待 {task.demandStatus.pendingVehicles} 辆</small>
                  </div>
                  <div className={styles.kpiCard}>
                    <span>未完成行程</span>
                    <strong>{task.demandStatus.unfinishedTrips}</strong>
                    <small>已完成 {task.demandStatus.completedTrips} 辆</small>
                  </div>
                  <div className={styles.kpiCard}>
                    <span>额外绕行 / 等待</span>
                    <strong>{(task.demandStatus.extraDistanceMeters / 1000).toFixed(1)}km</strong>
                    <small>
                      出发等待 {task.demandStatus.departureWaitingVehicleSeconds.toFixed(0)} 车·秒
                    </small>
                  </div>
                </div>
              )}

              {task.comparison && (
                <div className={styles.comparisonTable}>
                  <h3>受控车辆的收益与代价</h3>
                  <table>
                    <thead>
                      <tr>
                        <th>指标</th>
                        <th>原状态</th>
                        <th>治理方案</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          ["reroutedVehicles", "实际改道（辆）"],
                          ["postponedVehicles", "实际延后（辆）"],
                          ["releasedVehicles", "已释放（辆）"],
                          ["pendingVehicles", "仍等待释放（辆）"],
                          ["dependentWaitingVehicles", "受后续行程约束仍等待（辆）"],
                          ["completedTrips", "已完成行程（辆）"],
                          ["unfinishedTrips", "未完成行程（辆）"],
                          ["cancelledTrips", "其中引擎取消行程（辆）"],
                          ["skippedVehicles", "未执行改道（辆）"],
                          ["extraDistanceMeters", "额外路线距离（米）"],
                          ["departureWaitingVehicleSeconds", "新增出发等待（车辆秒）"],
                        ] as const
                      ).map(([key, label]) => (
                        <tr key={key}>
                          <td>{label}</td>
                          {[task.comparison!.baselineSamples, task.comparison!.candidateSamples].map(
                            (samples, index) => (
                              <td key={index}>{samples.at(-1)?.demand?.[key]?.toFixed(1) ?? "未提供"}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <small>
                    同一批被选行程对比；额外距离为已应用路线的新增距离，含尚未走完部分；出发等待包含策略延后及其后续行程约束产生的等待。未完成绕行和未释放需求保留在表中，不能据局部排队减少宣称整体改善。
                  </small>
                </div>
              )}
            </section>
          )}

          {!!task.alternativeTargets?.length && (
            <section aria-label="其他拥堵道路条件初筛">
              <h3>其他目标 · 只读初筛</h3>
              {task.alternativeTargets.map((target) => (
                <div key={target.roadId}>
                  <p>
                    道路 {target.roadId} · {target.reason}
                  </p>
                  <button
                    type="button"
                    disabled={busy || !target.eligible}
                    onClick={() => void onTarget(target.roadId).catch((err) => setError(String(err)))}
                  >
                    重新溯源此道路
                  </button>
                </div>
              ))}
            </section>
          )}

          {task.preset && (
            <small>
              基于预设信控、需求及放行参数推演；未修改 A/B Street 的实际配时，地图车辆以其实际运行为准。
            </small>
          )}
          {error && <p role="alert">{error}</p>}

          {!isSumo && task.status === "awaiting_selection" && (
            <>
              <p>
                {task.preset
                  ? "选择方案后，分别推演 5 分钟原配时和新配时，压缩时间展示排队变化。"
                  : "仿真已暂停。选择方案即授权本地仿真写操作；随后从同一检查点，以 5× 速度各验证 300 秒，每 5 秒采样。比较后仍需你决定保留或恢复。"}
              </p>
              <div className={styles.candidateGrid}>
                {visibleCandidates.map((candidate) => (
                  <article key={candidate.id}>
                    <h3>{candidate.title}</h3>
                    <p>{candidate.reason}</p>
                    {task.preset && (
                      <table>
                        <thead>
                          <tr>
                            <th>相位与服务道路</th>
                            <th>原时长</th>
                            <th>新时长</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(task.originalPlan ?? task.context?.signal)?.stages.map(
                            (stage, index) => (
                              <tr key={index}>
                                <td>
                                  相位 {index + 1} ·{" "}
                                  {[
                                    ...new Set(
                                      stage.movements
                                        .filter((m) => !m.crosswalk)
                                        .map((m) => `${m.fromRoadId} → ${m.toRoadId}`),
                                    ),
                                  ].join("、") || "行人通行"}
                                </td>
                                <td>{stage.durationSeconds}s</td>
                                <td>{candidate.durations[index]}s</td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      </table>
                    )}
                    <small>{candidate.impact}</small>
                    {task.preset && (
                      <button
                        type="button"
                        disabled={busy || pending || agentBusy}
                        onClick={() => void choose(candidate.id)}
                      >
                        选择「{candidate.title}」并验证
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </>
          )}

          {!isSumo && roadComparison}
        </div>

        <footer>
          {!task.preset &&
            !isSumo &&
            task.status === "awaiting_selection" &&
            visibleCandidates.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                disabled={busy || pending || agentBusy}
                onClick={() => void choose(candidate.id)}
              >
                选择「{candidate.title}」并验证
              </button>
            ))}
          {!task.preset && task.status === "running" && task.roundDeadline && (
            <button type="button" onClick={onPause}>
              {task.pauseRequested ? "继续验证" : "暂停观察"}
            </button>
          )}
          {task.status === "awaiting_decision" ? (
            <>
              <button
                type="button"
                disabled={busy || pending || agentBusy}
                onClick={() => void choose("keep")}
              >
                {isSumo ? "采纳并保存本地 SUMO 配置" : task.preset
                  ? "保留推演方案"
                  : metering
                    ? "保留本轮结束状态，控流到此结束"
                    : demand
                      ? "保留治理方案"
                      : "保留新配时"}
              </button>
              <button
                type="button"
                disabled={busy || pending || agentBusy}
                onClick={() => void choose("restore")}
              >
                {isSumo ? "放弃并卸下沙盘叠加层" : task.preset
                  ? "恢复推演原方案"
                  : metering || demand
                    ? "恢复原状态"
                    : "恢复原配时"}
              </button>
            </>
          ) : ["running", "awaiting_selection"].includes(task.status) ? (
            <button type="button" disabled={busy} onClick={onCancel}>
              {isSumo ? "取消任务" : "取消任务并恢复"}
            </button>
          ) : null}
          <span role="status">
            {pending
              ? "选择已提交，等待 Agent 调用授权工具…"
              : busy
                ? task.preset
                  ? "正在执行所选方案…"
                  : "正在提交选择，请等待 Agent 执行…"
                : task.message}
          </span>
        </footer>
      </section>
    </div>,
    task.preset ? document.body : host!,
  );
}
