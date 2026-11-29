"use client";

import type { MeteringStatus, TrialComparison } from "@/lib/mitigation";
import { formatMetricDelta } from "@/lib/traffic-visuals";
import styles from "./AbstreetPanel.module.css";

export function MeteringDetails({
  status,
  error,
  comparison,
}: {
  status?: MeteringStatus | null;
  error?: string;
  comparison?: TrialComparison;
}) {
  return (
    <section aria-label="入口控流状态与代价" className={styles.meteringSection}>
      <div className={styles.sectionHead}>
        <h3>入口控流 · 真实计量放行</h3>
        {status && (
          <span
            className={styles.statusPill}
            data-tone={status.protection ? "worsened" : "improved"}
          >
            {status.protection ? "占用保护已触发" : status.state}
          </span>
        )}
      </div>
      <p className={styles.subtleNote}>
        占用口径为车道已占用及预留长度／可用长度。80% 解除限流 / 60% 恢复限流（仿真默认滞回阈值）。
      </p>
      {error ? (
        <p role="alert">{error}</p>
      ) : status ? (
        <>
          <div className={styles.kpiGrid} role="status">
            <div className={styles.kpiCard}>
              <span>实际放行</span>
              <strong>{status.admittedVehicles}</strong>
              <small>辆</small>
            </div>
            <div className={styles.kpiCard}>
              <span>豁免放行</span>
              <strong>{status.exemptVehicles}</strong>
              <small>辆</small>
            </div>
            <div className={styles.kpiCard}>
              <span>上游排队</span>
              <strong>{status.upstreamQueue}</strong>
              <small>辆</small>
            </div>
            <div className={styles.kpiCard}>
              <span>下次允许尝试</span>
              <strong>{status.remainingSeconds.toFixed(1)}s</strong>
              <small>仿真 {status.simulationTime.toFixed(0)}s</small>
            </div>
          </div>

          <div className={styles.gaugeGroup} aria-label="受控车道占用与滞回保护阈值">
            <div className={styles.gaugeHeader}>
              <span>受控车道占用率</span>
              <small>
                保护：{status.protection ? "开启" : "关闭"} · 累计 {status.protectionCount} 次 /{" "}
                {status.protectionSeconds.toFixed(1)} 秒
              </small>
            </div>
            {status.occupancy.map((occ, idx) => {
              const pct = Math.max(0, Math.min(100, occ * 100));
              const tone = pct >= 80 ? "critical" : pct >= 60 ? "warning" : "normal";
              return (
                <div key={idx} className={styles.gaugeRow}>
                  <div className={styles.gaugeRowLabel}>
                    <span>受控车道 {idx + 1}</span>
                    <strong data-tone={tone}>{pct.toFixed(0)}%</strong>
                  </div>
                  <div className={styles.gaugeTrack}>
                    <div
                      className={styles.gaugeFill}
                      data-tone={tone}
                      style={{ width: `${pct}%` }}
                    />
                    <span
                      className={styles.gaugeMark}
                      style={{ left: "60%" }}
                      title="60% 恢复控流阈值"
                    />
                    <span
                      className={`${styles.gaugeMark} ${styles.gaugeMarkDanger}`}
                      style={{ left: "80%" }}
                      title="80% 占用保护解除阈值"
                    />
                  </div>
                </div>
              );
            })}
            <div className={styles.gaugeAxis}>
              <span>0%</span>
              <span style={{ left: "60%" }}>60% 恢复</span>
              <span style={{ left: "80%" }}>80% 保护</span>
              <span>100%</span>
            </div>
            {status.protectionReason && <small>{status.protectionReason}</small>}
          </div>
        </>
      ) : (
        <p className={styles.subtleNote}>尚未启用控流，预览不改变通行条件。</p>
      )}
      {comparison && (
        <>
          <h3>放行与保护代价</h3>
          <div className={styles.comparisonTable}>
            <table>
              <thead>
                <tr>
                  <th>指标</th>
                  <th>原规则</th>
                  <th>入口控流</th>
                  <th>变化</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["admittedVehicles", "实际放行（辆）", false],
                    ["exemptVehicles", "豁免放行（辆）", true],
                    ["upstreamQueue", "入口结束排队（辆）", true],
                    ["protectionCount", "保护触发（次）", true],
                    ["protectionSeconds", "保护时长（秒）", true],
                  ] as const
                ).map(([key, label, lowerIsBetter]) => {
                  const before = comparison.baselineSamples.at(-1)?.metering?.[key];
                  const after = comparison.candidateSamples.at(-1)?.metering?.[key];
                  const delta = formatMetricDelta(before, after, { lowerIsBetter });
                  return (
                    <tr key={key}>
                      <td>{label}</td>
                      <td>{before?.toFixed(1) ?? "未提供"}</td>
                      <td>{after?.toFixed(1) ?? "未提供"}</td>
                      <td>
                        {delta ? (
                          <span className={styles.deltaBadge} data-tone={delta.tone}>
                            {delta.label}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h3>本轮观察区域合计</h3>
          <p className={styles.subtleNote}>道路方向与下表一致，各道路只计一次；不代表全路网。</p>
          <div className={styles.comparisonTable}>
            <table>
              <thead>
                <tr>
                  <th>指标</th>
                  <th>原规则</th>
                  <th>入口控流</th>
                  <th>变化</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["waitingVehicleSeconds", "等待（车辆秒）", true],
                    ["passedVehicles", "道路通过计数合计（辆次）", false],
                    ["endQueue", "结束排队（辆）", true],
                  ] as const
                ).map(([key, label, lowerIsBetter]) => {
                  const before = comparison.baseline.reduce((sum, r) => sum + r[key], 0);
                  const after = comparison.candidate.reduce((sum, r) => sum + r[key], 0);
                  const delta = formatMetricDelta(before, after, { lowerIsBetter });
                  return (
                    <tr key={key}>
                      <td>{label}</td>
                      <td>{before.toFixed(1)}</td>
                      <td>{after.toFixed(1)}</td>
                      <td>
                        {delta ? (
                          <span className={styles.deltaBadge} data-tone={delta.tone}>
                            {delta.label}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <small>
            道路通过合计为辆次，同一车辆可能经过多条道路；上游增加的等待和其他方向恶化一并保留。
          </small>
        </>
      )}
    </section>
  );
}
