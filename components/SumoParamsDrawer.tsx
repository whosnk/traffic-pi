"use client";

import { useEffect, useMemo, useState } from "react";
import {
  BUILTIN_SUMO_PRESETS,
  DEFAULT_SUMO_PARAMS,
  diffSumoParams,
  normalizeVehicleMix,
  type SumoCarFollowModel,
  type SumoParamsPreset,
  type SumoParamStrategy,
  type SumoRunSnapshot,
  type SumoTuningParams,
} from "@/lib/sumo-params";
import { formatMetricDelta } from "@/lib/traffic-visuals";
import styles from "./SumoParamsDrawer.module.css";

export type SumoEntryRoadInfo = {
  roadId: number;
  name: string;
  baseFlowVph: number;
};

type Props = {
  open: boolean;
  params: SumoTuningParams;
  activePresetId: string;
  customPresets: SumoParamsPreset[];
  entryRoads: SumoEntryRoadInfo[];
  subnetworkRoads: { id: number; name: string }[];
  previousRun: SumoRunSnapshot | null;
  currentRun: SumoRunSnapshot | null;
  busy: boolean;
  canRerun: boolean;
  mcpNotice?: string;
  onClose: () => void;
  onApplyAndRerun: (next: SumoTuningParams, presetId: string) => Promise<void>;
  onSavePreset: (name: string, next: SumoTuningParams) => Promise<void>;
  onDeletePreset: (presetId: string) => Promise<void>;
};

export function SumoParamsDrawer({
  open,
  params,
  activePresetId,
  customPresets,
  entryRoads,
  subnetworkRoads,
  previousRun,
  currentRun,
  busy,
  canRerun,
  mcpNotice,
  onClose,
  onApplyAndRerun,
  onSavePreset,
  onDeletePreset,
}: Props) {
  const [draft, setDraft] = useState<SumoTuningParams>(params);
  const [selectedPresetId, setSelectedPresetId] = useState(activePresetId);
  const [saveOpen, setSaveOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setDraft(structuredClone(params));
    setSelectedPresetId(activePresetId);
  }, [params, activePresetId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const allPresets = useMemo(
    () => [...BUILTIN_SUMO_PRESETS, ...customPresets],
    [customPresets],
  );

  const paramDiffs = useMemo(() => {
    if (!previousRun || !currentRun) return [];
    return diffSumoParams(previousRun.params, currentRun.params);
  }, [previousRun, currentRun]);

  if (!open) return null;

  const setScope = (patch: Partial<SumoTuningParams["scope"]>) => {
    setSelectedPresetId("custom");
    setDraft((prev) => ({ ...prev, scope: { ...prev.scope, ...patch } }));
  };

  const setDemand = (patch: Partial<SumoTuningParams["demand"]>) => {
    setSelectedPresetId("custom");
    setDraft((prev) => ({ ...prev, demand: { ...prev.demand, ...patch } }));
  };

  const setDriver = (patch: Partial<SumoTuningParams["driver"]>) => {
    setSelectedPresetId("custom");
    setDraft((prev) => ({ ...prev, driver: { ...prev.driver, ...patch } }));
  };

  const setMitigation = (patch: Partial<SumoTuningParams["mitigation"]>) => {
    setSelectedPresetId("custom");
    setDraft((prev) => ({ ...prev, mitigation: { ...prev.mitigation, ...patch } }));
  };

  const setClosure = (patch: Partial<SumoTuningParams["mitigation"]["closure"]>) => {
    setSelectedPresetId("custom");
    setDraft((prev) => ({
      ...prev,
      mitigation: {
        ...prev.mitigation,
        closure: { ...prev.mitigation.closure, ...patch },
      },
    }));
  };

  const updateMixPart = (kind: "car" | "bus" | "truck", pct: number) => {
    const raw = {
      car: Math.round(draft.demand.vehicleMix.car * 100),
      bus: Math.round(draft.demand.vehicleMix.bus * 100),
      truck: Math.round(draft.demand.vehicleMix.truck * 100),
      [kind]: Math.max(0, Math.min(100, pct)),
    };
    setDemand({ vehicleMix: normalizeVehicleMix(raw) });
  };

  const handleSelectPreset = (preset: SumoParamsPreset) => {
    setDraft(structuredClone(preset.params));
    setSelectedPresetId(preset.id);
    setError("");
  };

  const handleApply = async () => {
    setError("");
    try {
      await onApplyAndRerun(draft, selectedPresetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveCustomPreset = async () => {
    if (!presetName.trim()) {
      setError("请输入自定义预设名称。");
      return;
    }
    setError("");
    try {
      await onSavePreset(presetName.trim(), draft);
      setPresetName("");
      setSaveOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const qDelta =
    previousRun && currentRun
      ? formatMetricDelta(previousRun.meanQueue, currentRun.meanQueue, {
          lowerIsBetter: true,
          digits: 1,
          unit: " 辆",
        })
      : null;
  const wDelta =
    previousRun && currentRun
      ? formatMetricDelta(previousRun.waitingVehicleSeconds, currentRun.waitingVehicleSeconds, {
          lowerIsBetter: true,
          digits: 0,
        })
      : null;
  const pDelta =
    previousRun && currentRun
      ? formatMetricDelta(previousRun.passedVehicles, currentRun.passedVehicles, {
          lowerIsBetter: false,
          digits: 0,
          unit: " 辆",
        })
      : null;

  return (
    <aside className={styles.drawer} aria-label="SUMO 参数调优控制台">
      <header className={styles.header}>
        <div>
          <h3>⚙ SUMO 参数调优控制台</h3>
          <small>非阻塞侧边调参 · 持久化至 .traffic-pi/params/ · 已同步左侧 AI Agent</small>
        </div>
        <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="关闭参数台">
          ×
        </button>
      </header>

      {/* Preset chips */}
      <div className={styles.presetBar} role="group" aria-label="参数预设芯片">
        {allPresets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={styles.presetChip}
            aria-pressed={selectedPresetId === preset.id}
            title={preset.description}
            onClick={() => handleSelectPreset(preset)}
          >
            <span>{preset.name}</span>
            {!preset.builtin && (
              <span
                className={styles.presetDelete}
                role="button"
                aria-label={`删除预设 ${preset.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void onDeletePreset(preset.id);
                }}
              >
                ×
              </span>
            )}
          </button>
        ))}
        <button
          type="button"
          className={styles.presetChip}
          aria-pressed={saveOpen}
          onClick={() => setSaveOpen((v) => !v)}
        >
          ＋ 自定义保存
        </button>
      </div>

      {saveOpen && (
        <div className={styles.savePresetRow}>
          <input
            type="text"
            placeholder="输入预设名称（如：晚高峰重货测试）"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSaveCustomPreset();
            }}
          />
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void handleSaveCustomPreset()}>
            保存
          </button>
        </div>
      )}

      <div className={styles.body}>
        {mcpNotice && (
          <p className={styles.notice} role="status">
            🤖 {mcpNotice}
          </p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {/* Group 1: Scope & Clock (default open) */}
        <details className={styles.group} open>
          <summary>
            ① 范围与时钟
            <span>
              {draft.scope.hops}跳 · {draft.scope.durationSeconds}s · {draft.scope.stepLength}s
            </span>
          </summary>
          <div className={styles.groupBody}>
            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>局部跳数</span>
              <div className={styles.segRow} role="group" aria-label="局部跳数">
                {([1, 2, 3] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    aria-pressed={draft.scope.hops === h}
                    onClick={() => setScope({ hops: h })}
                  >
                    {h} 跳
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>仿真时长</span>
              <div className={styles.segRow} role="group" aria-label="仿真时长">
                {([60, 120, 300, 600] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    aria-pressed={draft.scope.durationSeconds === sec}
                    onClick={() => setScope({ durationSeconds: sec })}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>步长 (step-length)</span>
              <div className={styles.segRow} role="group" aria-label="仿真步长">
                {([0.5, 1.0] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={draft.scope.stepLength === st}
                    onClick={() => setScope({ stepLength: st })}
                  >
                    {st.toFixed(1)}s
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.fieldRow}>
              <label className={styles.fieldLabel} htmlFor="sumo-seed-input">
                随机种子 (seed)
              </label>
              <input
                id="sumo-seed-input"
                type="number"
                className={styles.numInput}
                min={0}
                max={999999}
                value={draft.scope.seed}
                onChange={(e) => setScope({ seed: Math.max(0, Number(e.target.value) || 0) })}
              />
            </div>
          </div>
        </details>

        {/* Group 2: Demand & Flow (default open) */}
        <details className={styles.group} open>
          <summary>
            ② 需求与流量
            <span>{draft.demand.flowScale.toFixed(2)}×</span>
          </summary>
          <div className={styles.groupBody}>
            <div>
              <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>全局流量倍率</span>
                <span className={styles.monoVal}>{draft.demand.flowScale.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                className={styles.slider}
                min={0.5}
                max={2.0}
                step={0.05}
                aria-label="全局流量倍率"
                value={draft.demand.flowScale}
                onChange={(e) => setDemand({ flowScale: Number(e.target.value) })}
              />
            </div>

            <div className={styles.grid3}>
              <label className={styles.compactField}>
                <span>小汽车 %</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={Math.round(draft.demand.vehicleMix.car * 100)}
                  onChange={(e) => updateMixPart("car", Number(e.target.value) || 0)}
                />
              </label>
              <label className={styles.compactField}>
                <span>公交 %</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={Math.round(draft.demand.vehicleMix.bus * 100)}
                  onChange={(e) => updateMixPart("bus", Number(e.target.value) || 0)}
                />
              </label>
              <label className={styles.compactField}>
                <span>货车 %</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={Math.round(draft.demand.vehicleMix.truck * 100)}
                  onChange={(e) => updateMixPart("truck", Number(e.target.value) || 0)}
                />
              </label>
            </div>

            {entryRoads.length > 0 && (
              <div className={styles.entryList}>
                <span className={styles.fieldLabel}>边界入口流量微调 (veh/h)</span>
                {entryRoads.slice(0, 6).map((er) => {
                  const key = String(er.roadId);
                  const val = draft.demand.entryOverridesVph[key];
                  return (
                    <div key={er.roadId} className={styles.entryItem}>
                      <span title={`${er.name} (${er.roadId})`}>
                        {er.name !== "???" ? er.name : `道路 ${er.roadId}`} ({er.roadId})
                      </span>
                      <input
                        type="number"
                        className={styles.numInput}
                        min={0}
                        max={3600}
                        step={20}
                        placeholder={String(Math.round(er.baseFlowVph))}
                        value={val ?? ""}
                        onChange={(e) => {
                          const next = { ...draft.demand.entryOverridesVph };
                          if (e.target.value === "") {
                            delete next[key];
                          } else {
                            next[key] = Math.max(0, Math.min(3600, Number(e.target.value) || 0));
                          }
                          setDemand({ entryOverridesVph: next });
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </details>

        {/* Group 3: Microscopic Driver Model (advanced, collapsed by default) */}
        <details className={styles.group}>
          <summary>
            ③ 微观驾驶模型（高级）
            <span>
              {draft.driver.carFollowModel} · tau {draft.driver.tau}s
            </span>
          </summary>
          <div className={styles.groupBody}>
            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>跟驰模型</span>
              <div className={styles.segRow} role="group" aria-label="跟驰模型">
                {(["Krauss", "IDM", "Wiedemann"] as SumoCarFollowModel[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={draft.driver.carFollowModel === m}
                    onClick={() => setDriver({ carFollowModel: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.grid2}>
              <label className={styles.compactField}>
                <span>最小间距 minGap (m)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.5}
                  max={6.0}
                  value={draft.driver.minGap}
                  onChange={(e) => setDriver({ minGap: Number(e.target.value) || 2.2 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>反应时距 tau (s)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.5}
                  max={3.0}
                  value={draft.driver.tau}
                  onChange={(e) => setDriver({ tau: Number(e.target.value) || 1.0 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>最大加速度 accel (m/s²)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.8}
                  max={5.0}
                  value={draft.driver.accel}
                  onChange={(e) => setDriver({ accel: Number(e.target.value) || 2.6 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>舒适减速度 decel (m/s²)</span>
                <input
                  type="number"
                  step={0.1}
                  min={1.5}
                  max={8.0}
                  value={draft.driver.decel}
                  onChange={(e) => setDriver({ decel: Number(e.target.value) || 4.5 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>随机扰动 sigma</span>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  value={draft.driver.sigma}
                  onChange={(e) => setDriver({ sigma: Number(e.target.value) || 0 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>换道协作 lcCooperative</span>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={1}
                  value={draft.driver.lcCooperative}
                  onChange={(e) => setDriver({ lcCooperative: Number(e.target.value) || 0 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>战略换道 lcStrategic</span>
                <input
                  type="number"
                  step={0.2}
                  min={0}
                  max={5}
                  value={draft.driver.lcStrategic}
                  onChange={(e) => setDriver({ lcStrategic: Number(e.target.value) || 1 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>提速换道 lcSpeedGain</span>
                <input
                  type="number"
                  step={0.2}
                  min={0}
                  max={5}
                  value={draft.driver.lcSpeedGain}
                  onChange={(e) => setDriver({ lcSpeedGain: Number(e.target.value) || 1 })}
                />
              </label>
            </div>
          </div>
        </details>

        {/* Group 4: Governance Strategy Parameters (advanced, collapsed by default) */}
        <details className={styles.group}>
          <summary>
            ④ 治理策略参数（高级）
            <span>
              {draft.mitigation.strategy === "auto"
                ? "自动"
                : draft.mitigation.strategy === "signal_timing"
                  ? "信号"
                  : draft.mitigation.strategy === "entrance_metering"
                    ? "控流"
                    : draft.mitigation.strategy === "reroute"
                      ? "诱导"
                      : "封道"}
            </span>
          </summary>
          <div className={styles.groupBody}>
            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>主策略</span>
              <select
                className={styles.selectInput}
                aria-label="主治理策略"
                value={draft.mitigation.strategy}
                onChange={(e) => setMitigation({ strategy: e.target.value as SumoParamStrategy })}
              >
                <option value="auto">自动优选</option>
                <option value="signal_timing">信号绿灯优化</option>
                <option value="entrance_metering">上游入口控流</option>
                <option value="reroute">路径诱导分流</option>
                <option value="incident_closure">事故封道推演</option>
              </select>
            </div>

            <div className={styles.grid3}>
              <label className={styles.compactField}>
                <span>绿灯微调 (s)</span>
                <input
                  type="number"
                  min={2}
                  max={30}
                  value={draft.mitigation.signalGreenDeltaSec}
                  onChange={(e) =>
                    setMitigation({ signalGreenDeltaSec: Number(e.target.value) || 8 })
                  }
                />
              </label>
              <label className={styles.compactField}>
                <span>最小绿灯 (s)</span>
                <input
                  type="number"
                  min={5}
                  max={30}
                  value={draft.mitigation.minGreenSec}
                  onChange={(e) => setMitigation({ minGreenSec: Number(e.target.value) || 10 })}
                />
              </label>
              <label className={styles.compactField}>
                <span>周期锁定</span>
                <input
                  type="checkbox"
                  checked={draft.mitigation.lockCycle}
                  onChange={(e) => setMitigation({ lockCycle: e.target.checked })}
                />
              </label>
            </div>

            <div className={styles.grid3}>
              <label className={styles.compactField}>
                <span>控流间隔 (s)</span>
                <input
                  type="number"
                  step={0.2}
                  min={1.0}
                  max={10.0}
                  value={draft.mitigation.meteringIntervalSec}
                  onChange={(e) =>
                    setMitigation({ meteringIntervalSec: Number(e.target.value) || 2.8 })
                  }
                />
              </label>
              <label className={styles.compactField}>
                <span>滞回解除 %</span>
                <input
                  type="number"
                  min={40}
                  max={98}
                  value={Math.round(draft.mitigation.meteringHighOcc * 100)}
                  onChange={(e) =>
                    setMitigation({ meteringHighOcc: (Number(e.target.value) || 80) / 100 })
                  }
                />
              </label>
              <label className={styles.compactField}>
                <span>滞回恢复 %</span>
                <input
                  type="number"
                  min={10}
                  max={90}
                  value={Math.round(draft.mitigation.meteringLowOcc * 100)}
                  onChange={(e) =>
                    setMitigation({ meteringLowOcc: (Number(e.target.value) || 60) / 100 })
                  }
                />
              </label>
            </div>

            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel}>路径诱导比例</span>
              <div className={styles.segRow} role="group" aria-label="路径诱导比例">
                {[0.2, 0.4, 0.6].map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={Math.abs(draft.mitigation.rerouteRatio - r) < 0.01}
                    onClick={() => setMitigation({ rerouteRatio: r })}
                  >
                    {Math.round(r * 100)}%
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.fieldRow}>
              <label className={styles.fieldLabel}>
                <input
                  type="checkbox"
                  checked={draft.mitigation.closure.enabled}
                  onChange={(e) => setClosure({ enabled: e.target.checked })}
                />
                启用事故封道
              </label>
              {draft.mitigation.closure.enabled && subnetworkRoads.length > 0 && (
                <select
                  className={styles.selectInput}
                  aria-label="封道目标道路"
                  value={draft.mitigation.closure.roadId ?? ""}
                  onChange={(e) =>
                    setClosure({ roadId: e.target.value ? Number(e.target.value) : null })
                  }
                >
                  <option value="">默认目标道路</option>
                  {subnetworkRoads.slice(0, 12).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name !== "???" ? r.name : `道路 ${r.id}`} ({r.id})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {draft.mitigation.closure.enabled && (
              <div className={styles.grid3}>
                <label className={styles.compactField}>
                  <span>车道号</span>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={draft.mitigation.closure.laneIndex}
                    onChange={(e) => setClosure({ laneIndex: Number(e.target.value) || 0 })}
                  />
                </label>
                <label className={styles.compactField}>
                  <span>开始 (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={draft.scope.durationSeconds - 10}
                    value={draft.mitigation.closure.startSec}
                    onChange={(e) => setClosure({ startSec: Number(e.target.value) || 0 })}
                  />
                </label>
                <label className={styles.compactField}>
                  <span>结束 (s)</span>
                  <input
                    type="number"
                    min={10}
                    max={draft.scope.durationSeconds}
                    value={draft.mitigation.closure.endSec}
                    onChange={(e) => setClosure({ endSec: Number(e.target.value) || 240 })}
                  />
                </label>
              </div>
            )}
          </div>
        </details>

        {/* Comparison with previous run */}
        {previousRun && currentRun && (
          <section className={styles.compareCard} aria-label="与上次参数结果对比">
            <h4>📊 与上次参数结果对比</h4>
            {paramDiffs.length > 0 ? (
              <div className={styles.diffTags}>
                {paramDiffs.map((tag) => (
                  <span key={tag} className={styles.diffTag}>
                    {tag}
                  </span>
                ))}
              </div>
            ) : (
              <p className={styles.notice}>两次运行参数一致（仅目标或信号灯变化）。</p>
            )}
            <table className={styles.compareTable}>
              <thead>
                <tr>
                  <th>目标道路指标</th>
                  <th>上次</th>
                  <th>本次</th>
                  <th>变化</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>平均排队</td>
                  <td>{previousRun.meanQueue.toFixed(1)}</td>
                  <td>{currentRun.meanQueue.toFixed(1)}</td>
                  <td>
                    {qDelta && (
                      <em className={styles.delta} data-tone={qDelta.tone}>
                        {qDelta.label}
                      </em>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>等待车·秒</td>
                  <td>{previousRun.waitingVehicleSeconds.toFixed(0)}</td>
                  <td>{currentRun.waitingVehicleSeconds.toFixed(0)}</td>
                  <td>
                    {wDelta && (
                      <em className={styles.delta} data-tone={wDelta.tone}>
                        {wDelta.label}
                      </em>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>通过车辆</td>
                  <td>{previousRun.passedVehicles}</td>
                  <td>{currentRun.passedVehicles}</td>
                  <td>
                    {pDelta && (
                      <em className={styles.delta} data-tone={pDelta.tone}>
                        {pDelta.label}
                      </em>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>计划行程</td>
                  <td>{previousRun.plannedTrips}</td>
                  <td>{currentRun.plannedTrips}</td>
                  <td>{(currentRun.elapsedMs / 1000).toFixed(2)}s</td>
                </tr>
              </tbody>
            </table>
          </section>
        )}
      </div>

      <footer className={styles.footer}>
        <button
          type="button"
          className={styles.btn}
          disabled={busy}
          onClick={() => {
            setDraft(structuredClone(DEFAULT_SUMO_PARAMS));
            setSelectedPresetId("default");
          }}
        >
          恢复默认
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={busy}
          onClick={() => void handleApply()}
        >
          {busy
            ? "重跑求解中…"
            : canRerun
              ? "⚡ 应用并重跑 SUMO"
              : "💾 保存参数（点击地图路口即生效）"}
        </button>
      </footer>
    </aside>
  );
}
