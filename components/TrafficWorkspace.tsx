"use client";

import { useCallback, useEffect, useState } from "react";
import { scenarioSwitchReason } from "@/lib/traffic-scenarios";
import { useSimtrendContext } from "@/lib/simtrend-context";
import { mitigationStore } from "@/lib/mitigation-store";
import { congestionStore } from "@/lib/congestion-store";
import { AbstreetPanel } from "./AbstreetPanel";
import { SimtrendPanel } from "./SimtrendPanel";
import { GeoMapPanel } from "./GeoMapPanel";
import { SumoSmartCanvas } from "./SumoSmartCanvas";
import { ActivityChainWorkbench } from "./ActivityChainWorkbench";
import { SimulationWorkbench } from "./SimulationWorkbench";
import { SumoCoreCanvas } from "./SumoCoreCanvas";
import type { SimulationSceneKey } from "@/lib/simulation-workbench";
import type { SumoTwinInspection } from "@/lib/local-sumo";
import type { GeoScene } from "@/lib/geo-types";

export type TrafficView = "gis" | "abstreet" | "sumo" | "smart-canvas" | "activity-chain";

type Props = {
  open: boolean;
  agentBusy: boolean;
  view: TrafficView;
  requestedScenarioId?: string | null;
  scenarioRequestNonce?: number;
  sessionId: string | null;
  contextKey: string;
  scene: GeoScene | null;
  unread: boolean;
  focusRequest: number;
  onViewResult: () => void;
  onBrowseCanvas: () => void;
  onEnterActivityConversation?: (prompt: string, skillId?: string) => void;
  abstreetMode?: "workbench" | "sumo-canvas" | "abstreet-canvas";
  abstreetScene?: SimulationSceneKey;
  onAbstreetSceneChange?: (scene: SimulationSceneKey) => void;
  onEnterSimulationConversation?: (prompt: string, scenarioId: string) => void;
  onOpenSimulationCanvas?: () => void;
  onSwitchToAbstreetCanvas?: () => void;
  onBackToSimulationWorkbench?: () => void;
  onClose: () => void;
  chatOpen: boolean;
  resultsOpen: boolean;
  attentionLabel?: string;
  onToggleChat: () => void;
  onToggleResults: () => void;
  historical: boolean;
  onLatest: () => void;
  resultCount: number;
};

export function TrafficWorkspace({ open, agentBusy, view: parentView, requestedScenarioId, scenarioRequestNonce, sessionId, contextKey, scene, unread, focusRequest, onViewResult, onBrowseCanvas, onEnterActivityConversation, abstreetMode = "sumo-canvas", abstreetScene = "urban", onAbstreetSceneChange, onEnterSimulationConversation, onOpenSimulationCanvas, onSwitchToAbstreetCanvas, onBackToSimulationWorkbench, onClose, chatOpen, resultsOpen, attentionLabel, onToggleChat, onToggleResults, historical, onLatest, resultCount }: Props) {
  const [inspection, setInspection] = useState<(SumoTwinInspection & { sessionId: string | null }) | null>(null);
  const twin = parentView === "abstreet" && inspection?.sessionId === sessionId ? inspection : null;
  const view = twin ? "smart-canvas" : parentView;
  const [smartCanvasMounted, setSmartCanvasMounted] = useState(false);
  useEffect(() => { setInspection(null); }, [parentView, sessionId, scenarioRequestNonce]);
  const updateTwin = useCallback((twin: SumoTwinInspection | null) => {
    setInspection(current => current?.sessionId !== sessionId ? current : twin ? { ...twin, sessionId } : null);
  }, [sessionId]);
  useEffect(() => {
    if (open && view === "smart-canvas") setSmartCanvasMounted(true);
  }, [open, view]);
  const context = useSimtrendContext(contextKey);
  const switchReason = () => scenarioSwitchReason({ mitigationBusy: mitigationStore.switchBlocked(), detectionBusy: congestionStore.busy(), agentBusy });
  const title = {
    abstreet: "仿真工作台",
    "smart-canvas": twin ? (twin.result ? "渝中 · SUMO 局部回放" : "渝中 · SUMO 局部静态预览") : "智慧交通画布",
    "activity-chain": "活动出行链",
    sumo: "仿真实验",
    gis: "分析与报告",
  }[view];
  return <section id="traffic-workspace" className="traffic-workspace" data-open={open} data-view={view} inert={!open} aria-hidden={!open} aria-label="交通工作区">
    <header className="traffic-workspace-header">
      <div><small>TRAFFIC PI</small><strong>{title}</strong><span>{twin
        ? `A/B Street 全城已暂停 · 仅显示 ${twin.subnetwork.hops} 跳子网`
        : view === "gis" ? "空间分析与图层 · GIS" : view === "abstreet" ? (abstreetMode === "sumo-canvas" ? "纯 SUMO (libsumo) · 零瓦片矢量实时画布" : abstreetMode === "workbench" ? "专题工作台 · 拥堵检测 / 信控优化 / SUMO 仿真" : "A/B Street 备用仿真画布") : view === "smart-canvas" ? "MapLibre 2.5D · libsumo 局部精准仿真" : view === "activity-chain" ? "专题工作台 · 个人行程重排与群体错峰仿真" : view === "sumo" ? `${context?.scenarioName ?? "选择实验场景"} · SUMO` : "按场景选择可视化与计算能力"}</span></div>
      <div className="traffic-workspace-actions">
        {twin && <button type="button" onClick={() => setInspection(null)}>← 返回 A/B Street 静帧</button>}
        {!twin && view === "abstreet" && abstreetMode === "abstreet-canvas" && onOpenSimulationCanvas && (
          <button type="button" onClick={onOpenSimulationCanvas}>切回纯 SUMO 画布</button>
        )}
        {!twin && view === "abstreet" && abstreetMode !== "workbench" && onBackToSimulationWorkbench && (
          <button type="button" onClick={onBackToSimulationWorkbench}>← 仿真工作台</button>
        )}
        <button type="button" onClick={onToggleChat} aria-expanded={chatOpen}>对话</button>
        <button type="button" onClick={onToggleResults} aria-expanded={resultsOpen} title={resultCount ? `${resultCount} 条新结果` : undefined}>
          分析结果<span className="traffic-new-count" style={{ visibility: attentionLabel || resultCount ? "visible" : "hidden" }}>
            {attentionLabel ? <span className="traffic-result-badge">{attentionLabel}</span> : `${resultCount} 条新结果`}
          </span>
        </button>
        <button type="button" onClick={onClose} aria-label="收起交通工作区">收起</button>
      </div>
    </header>
    <div className="traffic-workspace-content">
      {(unread || (historical && view === "gis")) && <div className="traffic-workspace-notices">
        {unread && <div className="traffic-history-notice" role="status"><span>空间分析有新图层</span><button type="button" onClick={onViewResult}>查看结果</button></div>}
        {historical && view === "gis" && <div className="traffic-history-notice" role="status"><span>正在查看历史结果 · revision {scene?.revision}</span><button type="button" onClick={onLatest}>返回最新结果</button></div>}
      </div>}
      <div id="traffic-gis-view" className="traffic-workspace-pane" data-visible={view === "gis"} inert={!open || view !== "gis"} aria-hidden={!open || view !== "gis"}>
        <GeoMapPanel key={sessionId ?? "new"} scene={scene} active={open && view === "gis"} focusRequest={focusRequest} />
      </div>
      <div id="traffic-simulation-view" className="traffic-workspace-pane" data-visible={view === "abstreet" && abstreetMode === "abstreet-canvas"} inert={!open || view !== "abstreet" || abstreetMode !== "abstreet-canvas"} aria-hidden={!open || view !== "abstreet" || abstreetMode !== "abstreet-canvas"}>
        <AbstreetPanel agentBusy={agentBusy} open={open && view === "abstreet" && abstreetMode === "abstreet-canvas"} receiving={true} sessionId={sessionId} requestedScenarioId={requestedScenarioId} scenarioRequestNonce={scenarioRequestNonce} showMitigation={open && ((view === "abstreet" && abstreetMode === "abstreet-canvas") || !!twin)} onInspectTwin={twin => setInspection({ ...twin, sessionId })} onTwinUpdate={updateTwin} onViewResults={() => { if (!resultsOpen) onToggleResults(); }} />
      </div>
      <div id="traffic-sumo-core-view" className="traffic-workspace-pane" data-visible={view === "abstreet" && abstreetMode === "sumo-canvas"} inert={!open || view !== "abstreet" || abstreetMode !== "sumo-canvas"} aria-hidden={!open || view !== "abstreet" || abstreetMode !== "sumo-canvas"}>
        <SumoCoreCanvas active={open && view === "abstreet" && abstreetMode === "sumo-canvas"} onSwitchToAbstreet={onSwitchToAbstreetCanvas} />
      </div>
      <div id="traffic-simulation-workbench-view" className="traffic-workspace-pane" data-visible={view === "abstreet" && abstreetMode === "workbench"} inert={!open || view !== "abstreet" || abstreetMode !== "workbench"} aria-hidden={!open || view !== "abstreet" || abstreetMode !== "workbench"}>
        <SimulationWorkbench
          scene={abstreetScene}
          onSceneChange={(nextScene) => onAbstreetSceneChange?.(nextScene)}
          onEnterConversation={(prompt, scenarioId) => onEnterSimulationConversation?.(prompt, scenarioId)}
          onOpenCanvas={() => onOpenSimulationCanvas?.()}
        />
      </div>
      <div id="traffic-smart-canvas-view" className="traffic-workspace-pane" data-visible={view === "smart-canvas"} inert={!open || view !== "smart-canvas"} aria-hidden={!open || view !== "smart-canvas"}>
        {smartCanvasMounted && (
          <SumoSmartCanvas twin={twin} active={open && view === "smart-canvas"} sessionId={sessionId} onBrowseScenarios={onBrowseCanvas} onViewResults={() => { if (!resultsOpen) onToggleResults(); }} />
        )}
      </div>
      <div id="traffic-sumo-view" className="traffic-workspace-pane" data-visible={view === "sumo"} inert={!open || view !== "sumo"} aria-hidden={!open || view !== "sumo"}><SimtrendPanel key={contextKey} contextKey={contextKey} active={open && view === "sumo"} sessionId={sessionId} switchReason={switchReason} /></div>
      <div id="traffic-activity-chain-view" className="traffic-workspace-pane" data-visible={view === "activity-chain"} inert={!open || view !== "activity-chain"} aria-hidden={!open || view !== "activity-chain"}>
        <ActivityChainWorkbench onEnterConversation={(prompt, skillId) => onEnterActivityConversation?.(prompt, skillId)} />
      </div>
    </div>
  </section>;
}
