"use client";

import type { CongestionResult } from "@/lib/congestion-executor";
import type { TrafficResult } from "@/lib/traffic-results";
import styles from "./SimulationResultCard.module.css";

interface Props {
  result: TrafficResult;
  disabled?: boolean;
  onOpenCanvas?: () => void;
  onFocusRoad?: (roadId: number, result: CongestionResult) => void;
  onFollowUp?: (prompt: string) => void;
}

type CongestionRoadRow = {
  roadId: number;
  name?: string;
  roadName?: string;
  category?: string;
  queueVehicles: number;
  meanDelaySeconds?: number;
  meanVehicleSpeedKph: number;
};

type MitigationCandidate = {
  id?: string;
  title?: string;
  name?: string;
  summary?: string;
  description?: string;
};

export function isSimulationCardResult(result: TrafficResult): boolean {
  return (
    result.type === "detect_congestion" ||
    result.type === "analyze_congestion_cause" ||
    result.type === "evaluate_mitigation_plan" ||
    result.type === "finalize_mitigation_trial" ||
    result.type === "evaluate_signal_plan" ||
    result.type === "finalize_signal_trial"
  );
}

export function SimulationResultCard({
  result,
  disabled,
  onOpenCanvas,
  onFocusRoad,
  onFollowUp,
}: Props) {
  if (result.type === "detect_congestion") {
    const data = result.data as unknown as CongestionResult;
    const roads = (Array.isArray(data.roads) ? data.roads : []) as CongestionRoadRow[];
    const suspectedCount = roads.filter((r) => r.category === "suspected_congestion").length;
    const lightCount = roads.filter((r) => r.category === "light_queue").length;
    const topRoad = roads[0];
    const maxQueue = topRoad ? topRoad.queueVehicles : 0;

    const followUps = topRoad
      ? [
          `/skill:traffic-mitigation 对首位拥堵路段（roadId=${topRoad.roadId}，${topRoad.name || topRoad.roadName || `道路 ${topRoad.roadId}`}）执行 SUMO 2跳局部溯源与双模缓解推演。`,
          `/skill:traffic-signal-analysis 检查 roadId=${topRoad.roadId} 下游信控路口的相位配时，评估是否存在放行瓶颈。`,
          "请汇总本轮拥堵检测的核心发现，并给出下一步优先治理建议。",
        ]
      : [
          "推进仿真时间 5 分钟后再次执行拥堵检测，观察高峰排队演变。",
          "分析当前路网的整体通行状态与关键干道车速。",
        ];

    return (
      <section className={styles.card} aria-label={result.title}>
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <div className={styles.titleRow}>
              <span
                className={`${styles.badge} ${
                  suspectedCount > 0 ? styles.badgeDanger : lightCount > 0 ? styles.badgeWarn : styles.badgeOk
                }`}
              >
                {suspectedCount > 0 ? `${suspectedCount} 处疑似拥堵` : lightCount > 0 ? `${lightCount} 处轻度排队` : "路网畅通"}
              </span>
              <h3 className={styles.title}>{result.title}</h3>
            </div>
            <p className={styles.headline}>{data.message}</p>
          </div>
          {onOpenCanvas && (
            <button type="button" className={styles.openCanvasBtn} onClick={onOpenCanvas}>
              <span>展开仿真画布</span>
            </button>
          )}
        </div>

        <div className={styles.body}>
          <div className={styles.kpiGrid}>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>疑似拥堵路段</span>
              <span className={styles.kpiValue}>{suspectedCount} 处</span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>轻度排队路段</span>
              <span className={styles.kpiValue}>{lightCount} 处</span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>最高瞬时排队</span>
              <span className={styles.kpiValue}>{maxQueue} 辆</span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>抽样检测道路</span>
              <span className={styles.kpiValue}>{data.sampledRoadCount ?? roads.length} 条</span>
            </div>
          </div>

          {roads.length > 0 && (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>路段名称 / ID</th>
                    <th>状态</th>
                    <th>排队车辆</th>
                    <th>累计延误</th>
                    <th>平均车速</th>
                    <th>画布联动</th>
                  </tr>
                </thead>
                <tbody>
                  {roads.map((road) => (
                    <tr key={road.roadId}>
                      <td>
                        <strong>{road.name || road.roadName || `道路 #${road.roadId}`}</strong>
                        <span style={{ marginLeft: 6, fontSize: 11, color: "var(--text-dim)" }}>
                          #{road.roadId}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`${styles.badge} ${
                            road.category === "suspected_congestion" ? styles.badgeDanger : styles.badgeWarn
                          }`}
                        >
                          {road.category === "suspected_congestion" ? "疑似拥堵" : "轻度排队"}
                        </span>
                      </td>
                      <td>{road.queueVehicles} 辆</td>
                      <td>{road.meanDelaySeconds !== undefined ? `${Math.round(road.meanDelaySeconds)} s` : "—"}</td>
                      <td>{Number(road.meanVehicleSpeedKph).toFixed(1)} km/h</td>
                      <td>
                        {onFocusRoad && (
                          <button
                            type="button"
                            className={styles.locateBtn}
                            onClick={() => onFocusRoad(road.roadId, data)}
                          >
                            定位路段
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.samplingNote && <div className={styles.noteBox}>{data.samplingNote}</div>}
        </div>

        {onFollowUp && (
          <div className={styles.followUpSection}>
            <span className={styles.followUpLabel}>你可能还想问</span>
            <div className={styles.followUpList}>
              {followUps.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={styles.followUpChip}
                  disabled={disabled}
                  onClick={() => onFollowUp(q)}
                >
                  <span>{q.replace(/^\/skill:\S+\s+/, "")}</span>
                  <span aria-hidden="true">→</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    );
  }

  // Mitigation / Signal evaluation card
  const data = result.data as Record<string, unknown>;
  const status = String(data.status ?? "completed");
  const message = typeof data.message === "string" ? data.message : result.title;
  const candidates = (Array.isArray(data.candidates) ? data.candidates : []) as MitigationCandidate[];
  const badgeMeta =
    status === "awaiting_selection"
      ? { label: "待选治理方案", cls: styles.badgeWarn }
      : status === "awaiting_decision"
        ? { label: "待确认决策", cls: styles.badgeInfo }
        : { label: "推演已完成", cls: styles.badgeOk };

  const followUps = [
    "展开仿真画布对比原状态基准与治理方案的 2 跳子网运行效果。",
    "对比各候选方案对上游与交叉方向排队的外溢风险。",
    "整理本轮治理诊断、验证数据与最终建议，生成分析摘要。",
  ];

  return (
    <section className={styles.card} aria-label={result.title}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.titleRow}>
            <span className={`${styles.badge} ${badgeMeta.cls}`}>{badgeMeta.label}</span>
            <h3 className={styles.title}>{result.title}</h3>
          </div>
          <p className={styles.headline}>{message}</p>
        </div>
        {onOpenCanvas && (
          <button type="button" className={styles.openCanvasBtn} onClick={onOpenCanvas}>
            <span>展开仿真画布</span>
          </button>
        )}
      </div>

      {candidates.length > 0 && (
        <div className={styles.body}>
          <div className={styles.candidateGrid}>
            {candidates.map((cand, idx) => (
              <div key={cand.id ?? idx} className={styles.candidateCard}>
                <span className={styles.candidateTitle}>
                  {cand.title || cand.name || `候选方案 ${idx + 1}`}
                </span>
                {(cand.summary || cand.description) && (
                  <span className={styles.candidateDesc}>{cand.summary || cand.description}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {onFollowUp && (
        <div className={styles.followUpSection}>
          <span className={styles.followUpLabel}>你可能还想问</span>
          <div className={styles.followUpList}>
            {followUps.map((q) => (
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
