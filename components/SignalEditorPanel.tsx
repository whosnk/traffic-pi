"use client";

import { useEffect, useMemo, useState } from "react";
import {
  buildAvailableMovementsFromRoads,
  buildDefaultSignalOverride,
  computeSignalCycleSeconds,
  type SumoEditablePhase,
  type SumoJunctionSignalOverride,
  type SumoSignalConfigItem,
  type SumoSignalSource,
} from "@/lib/sumo-signals";
import styles from "./SignalEditorPanel.module.css";

const PHASE_COLORS = ["#22c55e", "#38bdf8", "#f59e0b", "#a855f7", "#ec4899", "#14b8a6"];

type Props = {
  intersectionId: number;
  osmSignalized: boolean;
  connectedRoads: { id: number; name: string }[];
  savedOverride: SumoJunctionSignalOverride | null;
  solvedConfig: SumoSignalConfigItem | null;
  autoGuessEnabled: boolean;
  livePhaseIdx?: number | null;
  liveRemainingSec?: number | null;
  busy?: boolean;
  onSave: (override: SumoJunctionSignalOverride) => Promise<void>;
  onReset: (intersectionId: number) => Promise<void>;
};

export function SignalEditorPanel({
  intersectionId,
  osmSignalized,
  connectedRoads,
  savedOverride,
  solvedConfig,
  autoGuessEnabled,
  livePhaseIdx,
  liveRemainingSec,
  busy = false,
  onSave,
  onReset,
}: Props) {
  const availableMovements = useMemo(() => {
    if (solvedConfig?.availableMovements?.length) {
      return solvedConfig.availableMovements;
    }
    return buildAvailableMovementsFromRoads(connectedRoads);
  }, [solvedConfig, connectedRoads]);

  const wouldAutoGuess =
    !osmSignalized && autoGuessEnabled && connectedRoads.length >= 3;

  const initialDraft = useMemo<SumoJunctionSignalOverride>(() => {
    if (savedOverride) {
      return structuredClone(savedOverride);
    }
    if (solvedConfig) {
      return {
        intersectionId,
        enabled: solvedConfig.enabled,
        mode: solvedConfig.mode,
        offsetSec: solvedConfig.offsetSec,
        phases:
          solvedConfig.phases.length > 0
            ? structuredClone(solvedConfig.phases)
            : buildDefaultSignalOverride(intersectionId, connectedRoads, solvedConfig.enabled).phases,
      };
    }
    return buildDefaultSignalOverride(
      intersectionId,
      connectedRoads,
      osmSignalized || wouldAutoGuess,
    );
  }, [
    intersectionId,
    savedOverride,
    solvedConfig,
    connectedRoads,
    osmSignalized,
    wouldAutoGuess,
  ]);

  const [draft, setDraft] = useState<SumoJunctionSignalOverride>(initialDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  useEffect(() => {
    setDraft(initialDraft);
    setError("");
    setStatusMsg("");
  }, [initialDraft]);

  const source: SumoSignalSource = savedOverride
    ? "user_override"
    : solvedConfig?.source ?? (osmSignalized ? "osm" : wouldAutoGuess ? "auto_guessed" : "none");

  const sourceText: Record<SumoSignalSource, string> = {
    osm: "🚦 OSM 原生信号灯",
    auto_guessed: "✨ 自动补灯 (≥3进口)",
    user_override: "⚙ 已自定义配时",
    none: "○ 无信号控制",
  };

  const cycleSec = computeSignalCycleSeconds(draft.phases);
  const radius = 32;
  const circumference = 2 * Math.PI * radius;
  const arcs = useMemo(() => {
    const safeCycle = Math.max(1, cycleSec);
    return draft.phases.reduce<
      { idx: number; dur: number; offset: number; length: number }[]
    >((acc, ph, idx) => {
      const dur = ph.greenSec + ph.yellowSec + ph.allRedSec;
      const prev = acc.at(-1);
      const offset = prev ? prev.offset + prev.length : 0;
      const length = (dur / safeCycle) * circumference;
      acc.push({ idx, dur, offset, length });
      return acc;
    }, []);
  }, [draft.phases, cycleSec, circumference]);

  const updatePhase = (index: number, patch: Partial<SumoEditablePhase>) => {
    setDraft((prev) => ({
      ...prev,
      phases: prev.phases.map((ph, i) => (i === index ? { ...ph, ...patch } : ph)),
    }));
  };

  const toggleMovement = (phaseIdx: number, key: string) => {
    setDraft((prev) => ({
      ...prev,
      phases: prev.phases.map((ph, i) => {
        if (i !== phaseIdx) return ph;
        const exists = ph.allowedMovements.includes(key);
        return {
          ...ph,
          allowedMovements: exists
            ? ph.allowedMovements.filter((k) => k !== key)
            : [...ph.allowedMovements, key],
        };
      }),
    }));
  };

  const addPhase = () => {
    setDraft((prev) => {
      if (prev.phases.length >= 8) return prev;
      return {
        ...prev,
        phases: [
          ...prev.phases,
          {
            id: `p${prev.phases.length}`,
            name: `相位 ${prev.phases.length + 1}`,
            greenSec: 25,
            yellowSec: 3,
            allRedSec: 0,
            minDurSec: 10,
            maxDurSec: 50,
            allowedMovements: [],
          },
        ],
      };
    });
  };

  const removePhase = (idx: number) => {
    setDraft((prev) => {
      if (prev.phases.length <= 1) return prev;
      return {
        ...prev,
        phases: prev.phases.filter((_, i) => i !== idx),
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setError("");
    setStatusMsg("");
    try {
      await onSave(draft);
      setStatusMsg("已保存至 .traffic-pi/signals/ 并同步 SUMO 求解");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setError("");
    setStatusMsg("");
    try {
      await onReset(intersectionId);
      setStatusMsg("已恢复默认/自动补灯策略");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  // Map SUMO raw phase index (green+yellow+allRed) to user phase index for live highlighting
  const activeUserPhaseIdx = useMemo(() => {
    if (livePhaseIdx == null || !draft.phases.length) return null;
    let cursor = 0;
    for (let i = 0; i < draft.phases.length; i++) {
      const subCount = 1 + (draft.phases[i].yellowSec > 0 ? 1 : 0) + (draft.phases[i].allRedSec > 0 ? 1 : 0);
      if (livePhaseIdx >= cursor && livePhaseIdx < cursor + subCount) return i;
      cursor += subCount;
    }
    return livePhaseIdx % draft.phases.length;
  }, [livePhaseIdx, draft.phases]);

  return (
    <section className={styles.panel} aria-label="交叉口信号灯编辑器">
      <div className={styles.header}>
        <div className={styles.titleWrap}>
          <strong>🚦 信号灯控制</strong>
          <span className={styles.sourceBadge} data-source={source}>
            {sourceText[source]}
          </span>
        </div>
        <label className={styles.switchLabel}>
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => {
              const nextEnabled = e.target.checked;
              setDraft((prev) => ({
                ...prev,
                enabled: nextEnabled,
                phases:
                  nextEnabled && prev.phases.length === 0
                    ? buildDefaultSignalOverride(intersectionId, connectedRoads, true).phases
                    : prev.phases,
              }));
            }}
          />
          {draft.enabled ? "已启用" : "已关闭"}
        </label>
      </div>

      {!draft.enabled ? (
        <p className={styles.hint}>
          当前路口按无信号优先通行仿真。打开上方开关即可一键加装信号灯并编辑相位配时。
        </p>
      ) : (
        <>
          <div className={styles.summaryRow}>
            <svg viewBox="0 0 84 84" className={styles.ring} role="img" aria-label={`总周期 ${cycleSec} 秒`}>
              <circle cx="42" cy="42" r={radius} className={styles.ringTrack} />
              {arcs.map((arc) => {
                const isLive = activeUserPhaseIdx === arc.idx;
                return (
                  <circle
                    key={arc.idx}
                    cx="42"
                    cy="42"
                    r={radius}
                    fill="none"
                    stroke={PHASE_COLORS[arc.idx % PHASE_COLORS.length]}
                    strokeWidth={isLive ? 10 : 7}
                    strokeDasharray={`${Math.max(2, arc.length - 2)} ${circumference}`}
                    strokeDashoffset={-arc.offset}
                    opacity={activeUserPhaseIdx === null || isLive ? 1 : 0.45}
                    transform="rotate(-90 42 42)"
                  />
                );
              })}
              <text x="42" y="39" textAnchor="middle" className={styles.ringTitle}>
                {activeUserPhaseIdx !== null ? `P${activeUserPhaseIdx + 1}` : `${cycleSec}s`}
              </text>
              <text x="42" y="52" textAnchor="middle" className={styles.ringSub}>
                {liveRemainingSec != null
                  ? `剩 ${Math.ceil(liveRemainingSec)}s`
                  : `周期 ${cycleSec}s`}
              </text>
            </svg>

            <div className={styles.controlsCol}>
              <div className={styles.modeRow} role="group" aria-label="信号控制模式">
                <button
                  type="button"
                  aria-pressed={draft.mode === "fixed"}
                  onClick={() => setDraft((p) => ({ ...p, mode: "fixed" }))}
                >
                  固定配时
                </button>
                <button
                  type="button"
                  aria-pressed={draft.mode === "actuated"}
                  onClick={() => setDraft((p) => ({ ...p, mode: "actuated" }))}
                >
                  感应控制
                </button>
              </div>
              <label className={styles.offsetRow}>
                <span>相位差 Offset (秒)</span>
                <input
                  type="number"
                  min={0}
                  max={300}
                  value={draft.offsetSec}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      offsetSec: Math.max(0, Math.min(300, Number(e.target.value) || 0)),
                    }))
                  }
                />
              </label>
              <p className={styles.hint}>
                共 {draft.phases.length} 相位 · 总周期 {cycleSec}s
                {draft.mode === "actuated" ? "（SUMO 感应检测器动态延绿）" : ""}
              </p>
            </div>
          </div>

          <div className={styles.phaseList}>
            {draft.phases.map((phase, idx) => (
              <div
                key={`${phase.id}-${idx}`}
                className={styles.phaseCard}
                data-active={activeUserPhaseIdx === idx}
              >
                <div className={styles.phaseHead}>
                  <i
                    className={styles.phaseDot}
                    style={{ background: PHASE_COLORS[idx % PHASE_COLORS.length] }}
                  />
                  <input
                    type="text"
                    className={styles.phaseNameInput}
                    value={phase.name}
                    aria-label={`相位 ${idx + 1} 名称`}
                    onChange={(e) => updatePhase(idx, { name: e.target.value })}
                  />
                  <button
                    type="button"
                    className={styles.removeBtn}
                    disabled={draft.phases.length <= 1}
                    onClick={() => removePhase(idx)}
                  >
                    删
                  </button>
                </div>

                <div className={styles.numGrid}>
                  <label className={styles.numField}>
                    <span>绿灯 (s)</span>
                    <input
                      type="number"
                      min={5}
                      max={180}
                      value={phase.greenSec}
                      onChange={(e) =>
                        updatePhase(idx, {
                          greenSec: Math.max(5, Math.min(180, Number(e.target.value) || 5)),
                        })
                      }
                    />
                  </label>
                  <label className={styles.numField}>
                    <span>黄灯 (s)</span>
                    <input
                      type="number"
                      min={2}
                      max={6}
                      value={phase.yellowSec}
                      onChange={(e) =>
                        updatePhase(idx, {
                          yellowSec: Math.max(2, Math.min(6, Number(e.target.value) || 3)),
                        })
                      }
                    />
                  </label>
                  <label className={styles.numField}>
                    <span>全红 (s)</span>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={phase.allRedSec}
                      onChange={(e) =>
                        updatePhase(idx, {
                          allRedSec: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                        })
                      }
                    />
                  </label>
                </div>

                {draft.mode === "actuated" && (
                  <div className={styles.numGrid}>
                    <label className={styles.numField}>
                      <span>最小绿 (s)</span>
                      <input
                        type="number"
                        min={5}
                        max={phase.greenSec}
                        value={phase.minDurSec}
                        onChange={(e) =>
                          updatePhase(idx, {
                            minDurSec: Math.max(5, Math.min(phase.greenSec, Number(e.target.value) || 5)),
                          })
                        }
                      />
                    </label>
                    <label className={styles.numField}>
                      <span>最大绿 (s)</span>
                      <input
                        type="number"
                        min={phase.greenSec}
                        max={180}
                        value={phase.maxDurSec}
                        onChange={(e) =>
                          updatePhase(idx, {
                            maxDurSec: Math.max(phase.greenSec, Math.min(180, Number(e.target.value) || phase.greenSec)),
                          })
                        }
                      />
                    </label>
                  </div>
                )}

                {availableMovements.length > 0 && (
                  <div className={styles.movementsBox} role="group" aria-label={`相位 ${idx + 1} 放行流向`}>
                    {availableMovements.slice(0, 12).map((m) => {
                      const active = phase.allowedMovements.includes(m.key);
                      return (
                        <button
                          key={m.key}
                          type="button"
                          className={styles.moveChip}
                          aria-pressed={active}
                          title={`${m.fromName ?? `道路 ${m.fromRoadId}`} → ${m.toName ?? `道路 ${m.toRoadId}`}`}
                          onClick={() => toggleMovement(idx, m.key)}
                        >
                          {m.fromRoadId}→{m.toRoadId}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {error && <p className={styles.error} role="alert">{error}</p>}
      {statusMsg && <p className={styles.hint} role="status">{statusMsg}</p>}

      <div className={styles.footer}>
        <div>
          {draft.enabled && (
            <button
              type="button"
              className={styles.btn}
              disabled={saving || busy || draft.phases.length >= 8}
              onClick={addPhase}
            >
              + 相位
            </button>
          )}{" "}
          {savedOverride && (
            <button
              type="button"
              className={styles.btn}
              disabled={saving || busy}
              onClick={() => void handleReset()}
            >
              恢复默认
            </button>
          )}
        </div>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={saving || busy}
          onClick={() => void handleSave()}
        >
          {saving || busy ? "保存并重跑中…" : "💾 保存并重跑 SUMO"}
        </button>
      </div>
    </section>
  );
}
