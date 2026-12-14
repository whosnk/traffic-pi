"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import styles from "./AbstreetPanel.module.css";
import { controlCurrentSimulation } from "@/lib/simulation-control";
import { congestionCategory } from "@/lib/congestion";
import { congestionStore, useCongestionTask } from "@/lib/congestion-store";
import { executeCongestion, type CongestionResult } from "@/lib/congestion-executor";
import { TrafficWorkflow } from "./TrafficWorkflow";
import { startCongestionAnalysis } from "@/lib/traffic-workflow";
import { ObjectDetails } from "./TrafficObjectDetails";
import { MitigationExecutor } from "@/lib/mitigation-executor";
import { SumoMitigationExecutor } from "@/lib/sumo-mitigation-executor";
import { mitigationStore, startMitigation, useMitigationTask } from "@/lib/mitigation-store";
import { mitigationTools, type MeteringStatus, type SignalPlan } from "@/lib/mitigation";
import { MitigationPanel } from "./MitigationPanel";
import { MitigationScenario } from "@/lib/mitigation-scenario";
import { abstreetScenarios, abstreetUrl, sceneIdentityMatches, scenarioActionReason, scenarioSwitchReason, type AbstreetScenario } from "@/lib/traffic-scenarios";
import { abstreetRuntime, useAbstreetRuntime } from "@/lib/abstreet-runtime";
import { TrafficReportButton } from "./TrafficReportButton";
import { HighwayAnalysisWorkspace } from "./HighwayAnalysisWorkspace";
import { SimulationObjectPanel, type SelectedSimulationObject } from "./SimulationObjectPanel";
import { LocalSumoPlaybackBar } from "./LocalSumoPlaybackBar";
import {
  AbstreetSignalMarkers,
  type AbstreetCamera,
  type AbstreetSignalMarkerItem,
  type AbstreetStopBarItem,
  type AbstreetSurfaceNode,
} from "./AbstreetSignalMarkers";
import { SumoParamsDrawer } from "./SumoParamsDrawer";
import {
  DEFAULT_SUMO_PARAMS,
  type SumoParamsStoreFile,
  type SumoRunSnapshot,
  type SumoTuningParams,
} from "@/lib/sumo-params";
import {
  buildInterpolatedSumoOverlayPayload,
  buildLocalSumoMitigationTask,
  candidateSignalOverride,
  getAllTlsCountdowns,
  resolveLocalFramePair,
  runLocalSumoSolve,
  type LocalSumoResult,
  type LocalSumoStrategy,
  type LocalSumoSubnetwork,
  type SubnetworkIntersectionOverlay,
  type SumoTwinInspection,
  type SumoReplayJump,
} from "@/lib/local-sumo";
import {
  CityBoundarySampler,
  buildCityObservationSample,
  selectMitigationContextQueries,
  type BridgeApproachObservation,
} from "@/lib/subnetwork-trace";
import type {
  SumoJunctionSignalOverride,
  SumoSignalStoreFile,
} from "@/lib/sumo-signals";
import { trafficResultStore } from "@/lib/traffic-results";

type SimulationState = { busy?: boolean; taskLocked?:boolean; map?: string; randomSeed?: number; paused: boolean; speedMultiplier: number; simulationTime: number; scene?: string; simulationClock?: string; capabilities?: string[] };
type ViewState = { width: number; height: number; moving: boolean; anchor?: { x: number; y: number } | null };



export function AbstreetPanel({ open, receiving, sessionId, requestedScenarioId, scenarioRequestNonce, onViewResults, onInspectTwin, onTwinUpdate, showMitigation = open, agentBusy = false }: { onInspectTwin?: (twin: SumoTwinInspection) => void; onTwinUpdate?: (twin: SumoTwinInspection | null) => void; showMitigation?: boolean; open: boolean; receiving: boolean; sessionId: string | null; requestedScenarioId?: string | null; scenarioRequestNonce?: number; onViewResults: () => void; agentBusy?: boolean }) {
  const [started, setStarted] = useState(false);
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    setStandalone(new URLSearchParams(window.location.search).get("standalone") === "1");
  }, []);
  const [error, setError] = useState("");
  const temporaryNotice = error.startsWith("治理任务进行中") || error.startsWith("当前存在未完成的治理任务");
  useEffect(() => {
    if (!temporaryNotice) return;
    const timeout = window.setTimeout(() => setError(""), 3500);
    return () => window.clearTimeout(timeout);
  }, [error, temporaryNotice]);
  const runtime = useAbstreetRuntime();
  const sceneConfig = abstreetScenarios.find(item => item.id === (!runtime.runId && requestedScenarioId ? requestedScenarioId : runtime.scenarioId)) ?? abstreetScenarios[0];
  const [fullInitialization,setFullInitialization]=useState(false);
  const simulationUrl = abstreetUrl(sceneConfig,false,fullInitialization);
  const [resourceRun, setResourceRun] = useState("");
  const pendingStart = useRef("");
  const switching = useRef(false);
  const city = sceneConfig.category === "urban";
  const showHighwayAnalysis = sceneConfig.category === "highway" && !standalone;
  const viewer = useRef("");
  const pending = useRef("");
  const storedTask = useCongestionTask(sessionId);
  const storedMitigation = useMitigationTask(sessionId);
  const task = storedTask && abstreetRuntime.matches(storedTask) ? storedTask : null;
  const mitigation = storedMitigation && abstreetRuntime.matches(storedMitigation) ? storedMitigation : null;
  const mitigationBusy = !!mitigation && ["running","awaiting_selection","awaiting_decision","restoring"].includes(mitigation.status);
  const latestTask = mitigation && (mitigationBusy || !task || mitigation.startedAt >= task.startedAt) ? mitigation : task;
  const taskAutoFollow = useRef(true);
  const executor = useRef<MitigationExecutor | null>(null);
  const sumoExecutor = useRef<SumoMitigationExecutor | null>(null);
  const scenario = useRef<MitigationScenario | null>(null);
  const active = useRef<AbortController | null>(null);
  const [simulation, setSimulation] = useState<SimulationState | null>(null);
  const [nativeUi, setNativeUi] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [selectedRoad, setSelectedRoad] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [following, setFollowing] = useState(true);
  const [viewResult, setViewResult] = useState<CongestionResult | null>(null);
  const [selectedObject,setSelectedObject]=useState<SelectedSimulationObject|null>(null);
  const [sumoSubnetwork, setSumoSubnetwork] = useState<LocalSumoSubnetwork | null>(null);
  const [localSumo, setLocalSumo] = useState<LocalSumoResult | null>(null);
  const [screenedIntersections, setScreenedIntersections] = useState<SubnetworkIntersectionOverlay[]>();
  const subnetworkIntersections = localSumo ? localSumo.subnetworkIntersections : screenedIntersections;
  const localSumoRef = useRef<LocalSumoResult | null>(null);
  const replayTaskId = useRef<string | undefined>(undefined);
  const lastClosedSumoRef = useRef<{ taskId: string; result: LocalSumoResult; subnetwork: LocalSumoSubnetwork; round: SumoReplayJump["round"]; tSec: number } | null>(null);
  localSumoRef.current = localSumo;
  const [localSumoBusy, setLocalSumoBusy] = useState(false);
  const [sumoRound, setSumoRound] = useState<"baseline" | "candidate">("candidate");
  const [sumoClockSec, setSumoClockSec] = useState(0);
  const [sumoPlaying, setSumoPlaying] = useState(false);
  const [sumoLoop, setSumoLoop] = useState(false);
  const [sumoSpeed, setSumoSpeed] = useState(2);
  const sumoClockRef = useRef(0);
  const sumoLoopRef = useRef(false);
  sumoLoopRef.current = sumoLoop;
  const sumoSendInFlight = useRef(false);
  const lastSumoTarget = useRef<{ roadId?: number; intersectionId?: number; hops?: 1 | 2 | 3 } | null>(null);
  const sumoAbort = useRef<AbortController | null>(null);
  const [signalStore, setSignalStore] = useState<SumoSignalStoreFile>({
    schemaVersion: 1,
    scenarioId: "abstreet-chongqing",
    updatedAt: "",
    autoGuessEnabled: true,
    junctions: {},
  });
  const signalStoreRef = useRef(signalStore);
  signalStoreRef.current = signalStore;
  const [mapCamera, setMapCamera] = useState<AbstreetCamera | null>(null);
  const [showSignalMarkers, setShowSignalMarkers] = useState(true);
  const showSignalMarkersRef = useRef(true);
  showSignalMarkersRef.current = showSignalMarkers;
  const [surfaceNodes, setSurfaceNodes] = useState<Record<number, AbstreetSurfaceNode>>({});
  const ingestSubnetworkNodes = useCallback((sub: LocalSumoSubnetwork | null | undefined) => {
    if (!sub?.nodes?.length) return;
    const roadCountByNode = new Map<number, Set<number>>();
    const incomingLanesByNode = new Map<number, number>();
    for (const road of sub.roads ?? []) {
      const addTouch = (nid: number) => {
        let s = roadCountByNode.get(nid);
        if (!s) {
          s = new Set();
          roadCountByNode.set(nid, s);
        }
        s.add(road.id);
      };
      addTouch(road.srcI);
      addTouch(road.dstI);
      if ((road.fwdLanes ?? 0) > 0) {
        incomingLanesByNode.set(road.dstI, (incomingLanesByNode.get(road.dstI) ?? 0) + road.fwdLanes);
      }
      if ((road.backLanes ?? 0) > 0) {
        incomingLanesByNode.set(road.srcI, (incomingLanesByNode.get(road.srcI) ?? 0) + road.backLanes);
      }
    }
    setSurfaceNodes((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const node of sub.nodes) {
        if (node.boundary) continue;
        const rc = roadCountByNode.get(node.id)?.size ?? 0;
        const il = incomingLanesByNode.get(node.id) ?? 0;
        const existing = next[node.id];
        const mergedRc = Math.max(existing?.roadCount ?? 0, rc);
        const mergedIl = Math.max(existing?.incomingLanes ?? 0, il);
        if (
          !existing ||
          existing.x !== node.x ||
          existing.y !== node.y ||
          existing.osmSignalized !== Boolean(node.signalized) ||
          existing.roadCount !== mergedRc ||
          existing.incomingLanes !== mergedIl
        ) {
          next[node.id] = {
            id: node.id,
            x: node.x,
            y: node.y,
            osmSignalized: Boolean(node.signalized),
            roadCount: mergedRc,
            incomingLanes: mergedIl,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);
  const [paramsDrawerOpen, setParamsDrawerOpen] = useState(false);
  const [paramsStore, setParamsStore] = useState<SumoParamsStoreFile>({
    schemaVersion: 1,
    scenarioId: "abstreet-chongqing",
    revision: 0,
    updatedAt: "",
    updatedBy: "ui",
    activePresetId: "default",
    rerunRequestedAt: null,
    params: structuredClone(DEFAULT_SUMO_PARAMS),
    customPresets: [],
  });
  const paramsStoreRef = useRef(paramsStore);
  paramsStoreRef.current = paramsStore;
  const lastMcpRerunRef = useRef<number | null>(null);
  const [mcpParamNotice, setMcpParamNotice] = useState("");
  const [lastSubnetworkRoads, setLastSubnetworkRoads] = useState<{ id: number; name: string }[]>([]);
  const [previousRunSnap, setPreviousRunSnap] = useState<SumoRunSnapshot | null>(null);
  const [currentRunSnap, setCurrentRunSnap] = useState<SumoRunSnapshot | null>(null);
  const currentRunSnapRef = useRef<SumoRunSnapshot | null>(null);
  currentRunSnapRef.current = currentRunSnap;
  const boundarySamplerRef = useRef<CityBoundarySampler | null>(null);
  if (!boundarySamplerRef.current) {
    boundarySamplerRef.current = new CityBoundarySampler({ maxSamples: 60, minSampleGapSec: 5 });
  }
  const passiveSamplingInFlight = useRef(false);
  useEffect(() => {
    void fetch("/api/local-sumo/signals?scenario=abstreet-chongqing")
      .then((res) => res.json())
      .then((data: { ok?: boolean; store?: SumoSignalStoreFile }) => {
        if (data.ok && data.store) setSignalStore(data.store);
      })
      .catch(() => {});
    void fetch("/api/local-sumo/params?scenario=abstreet-chongqing")
      .then((res) => res.json())
      .then((data: { ok?: boolean; store?: SumoParamsStoreFile }) => {
        if (data.ok && data.store) {
          lastMcpRerunRef.current = data.store.rerunRequestedAt;
          setParamsStore(data.store);
        }
      })
      .catch(() => {});
  }, []);
  const [pageVisible,setPageVisible]=useState(true);
  const visible=useRef(open);
  visible.current=open&&pageVisible;
  const anchorDirty=useRef(true);
  const objectVersion=useRef(0);
  const backgroundPause=useRef<{runId:string;resume:boolean}|null>(null);
  const visibilityControl=useRef(Promise.resolve());
  const cameraVersion = useRef(0);
  const highwayOverview = useRef(true);
  const viewport = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const [safeTop, setSafeTop] = useState(180);
  const ui = useRef({ nativeUi: false, roadId: null as number | null, supported: false });
  const camera = useRef<(roadIds: number[], signal: AbortSignal) => Promise<boolean>>(async () => false);
  const [size, setSize] = useState({ width: 1500, height: 900 });
  const scale = Math.min(1, size.width / 1500);
  const result = viewResult ?? task?.result;
  const roadIndex = result?.roads.findIndex(road => road.roadId === selectedRoad) ?? -1;
  const road = roadIndex >= 0 ? result?.roads[roadIndex] : undefined;
  const mitigationApproach = mitigation?.context?.approaches.find(a=>a.roadId===selectedRoad);
  const twinMeta = mitigation?.engineMode === "sumo" && (mitigationBusy || localSumo) ? mitigation.sumoMeta : undefined;
  const twinVisible = !!sumoSubnetwork && (!!localSumo || mitigationBusy && mitigation?.engineMode === "sumo");
  const hideMapTaskHud = twinVisible || (showMitigation && mitigation?.panelOpen);
  const scenePaused = twinVisible || simulation?.paused;
  const clockSeconds = twinVisible ? sumoSubnetwork.simulationTime : mitigationBusy && !mitigation?.preset ? mitigation?.liveSignal?.simulationTime ?? simulation?.simulationTime : simulation?.simulationTime;
  const twinStep = localSumo
    ? "步骤 3/3 · SUMO 车流回放 → 下方可同秒切换「原状态 ↔ 治理方案」"
    : mitigation?.status === "awaiting_decision"
      ? "步骤 3/3 · 精算完成 → 请在右侧面板回看车流并决定是否采纳"
      : mitigation?.status === "awaiting_selection"
        ? "步骤 2/3 · 溯源完成 → 请在右侧选择一个方案，精算 300 秒对比"
        : mitigation?.selectedId
          ? "步骤 2/3 · SUMO 正在精算所选方案的 300 秒对比…"
          : "步骤 1/3 · 全城已冻结 → SUMO 正在执行反事实病因剥离与双模快筛…";
  const cameraParams = useRef((action: string, params: Record<string, unknown> = {}) => params);
  cameraParams.current = (action, params = {}) => {
    if (nativeUi || !["focus_on_road", "focus_on_intersection", "fit_roads", "global_view"].includes(action)) return params;
    const rect = viewport.current?.getBoundingClientRect();
    const iframe = viewport.current?.querySelector("iframe");
    if (!rect?.width || !iframe) return params;
    const ratio = iframe.clientWidth / rect.width;
    const top = Math.min((hud.current?.getBoundingClientRect().bottom ?? rect.top) - rect.top + 20, rect.height * .62);
    return { ...params, padding: { top: Math.max(0, top) * ratio, bottom: 56 * ratio, left: 20 * ratio, right: (["focus_on_road","focus_on_intersection"].includes(action) && rect.width > 620 ? 290 : 20) * ratio } };
  };
  const request = async (action: string, params: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const doc = viewport.current?.querySelector("iframe")?.contentDocument;
    if (!doc) throw new Error("仿真尚未就绪，请等待加载。");
    return controlCurrentSimulation(doc, action, cameraParams.current(action, params), signal);
  };
  const rawRequest = useRef(request);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  rawRequest.current = request;
  const objectRequest=useCallback((action:string,params?:Record<string,unknown>,signal?:AbortSignal)=>{
    if(abstreetRuntime.get().runId!==runtime.runId)return Promise.reject(new Error("对象详情属于旧运行批次，已停止操作。"));
    return rawRequest.current(action,params,signal);
  },[runtime.runId]);
  const showObject=useCallback((kind:"road"|"intersection",id:number)=>{
    if(mitigationStore.switchBlocked()){setError("治理任务进行中，请先完成方案授权或保留／恢复；对象详情不会覆盖当前操作。");return;}
    const version=++objectVersion.current;
    const selectedRun=runtime.runId;
    setSelectedObject(null);
    void rawRequest.current("set_intersection_origin_visualization",{enabled:false}).catch(()=>{});
    void rawRequest.current("get_object_details",{kind,id}).then(value=>{
      if(version!==objectVersion.current || abstreetRuntime.get().runId!==selectedRun)return;
      setSelectedObject(value as SelectedSimulationObject);
      onViewResults();
      window.dispatchEvent(new Event("traffic-open-object"));
      if (city) {
        void rawRequest.current("export_local_subnetwork", {
          ...(kind === "road" ? { roadId: id } : { intersectionId: id }),
          hops: 3,
        }).then((sub) => ingestSubnetworkNodes(sub as LocalSumoSubnetwork)).catch(() => {});
      }
    }).catch(error=>setError(String(error)));
  },[onViewResults,runtime.runId,city,ingestSubnetworkNodes]);
  const showObjectRef=useRef(showObject);showObjectRef.current=showObject;
  const closeLocalSumo = useCallback(() => {
    sumoAbort.current?.abort();
    lastClosedSumoRef.current = null;
    replayTaskId.current = undefined;
    setLocalSumoBusy(false);
    setSumoPlaying(false);
    setLocalSumo(null);
    localSumoRef.current = null;
    setSumoSubnetwork(null);
    setScreenedIntersections(undefined);
    sumoClockRef.current = 0;
    setSumoClockSec(0);
    void rawRequest.current("clear_sumo_overlay").catch(() => {});
  }, []);
  useEffect(() => { closeLocalSumo(); }, [closeLocalSumo, sessionId, runtime.runId]);
  const dismissSumoPlayback = () => {
    const taskId = replayTaskId.current;
    const replay = taskId && localSumo && sumoSubnetwork
      ? { taskId, result: localSumo, subnetwork: sumoSubnetwork, round: sumoRound, tSec: sumoClockRef.current }
      : null;
    closeLocalSumo();
    lastClosedSumoRef.current = replay;
  };
  const canRestoreReplay = !localSumo && !localSumoBusy && !!mitigation && lastClosedSumoRef.current?.taskId === mitigation.id;
  const restoreSumoPlayback = () => {
    const replay = lastClosedSumoRef.current;
    if (!replay || replay.taskId !== mitigationStore.get(sessionId)?.id) return;
    lastClosedSumoRef.current = null;
    replayTaskId.current = replay.taskId;
    localSumoRef.current = replay.result;
    setSumoSubnetwork(replay.subnetwork);
    setLocalSumo(replay.result);
    setSumoRound(replay.round);
    sumoClockRef.current = replay.tSec;
    setSumoClockSec(replay.tSec);
    setSumoPlaying(true);
  };
  const pushSumoOverlayAt = useCallback((res: LocalSumoResult, round: "baseline" | "candidate", clockSec: number, force = false) => {
    if (!force && sumoSendInFlight.current) return;
    const payload = buildInterpolatedSumoOverlayPayload(res, round, clockSec);
    if (!payload) return;
    if (showSignalMarkersRef.current) {
      payload.signals = [];
    }
    sumoSendInFlight.current = true;
    void rawRequest.current("set_sumo_overlay_frame", payload)
      .catch(() => {})
      .finally(() => {
        sumoSendInFlight.current = false;
      });
  }, []);
  useEffect(() => {
    const jump = (event: Event) => {
      const detail = (event as CustomEvent<SumoReplayJump>).detail;
      const solved = localSumoRef.current;
      if (!solved || !detail || (detail.taskId && (replayTaskId.current !== detail.taskId || mitigationStore.get(currentSession.current)?.id !== detail.taskId)) ||
        (detail.round !== "baseline" && detail.round !== "candidate")) return;
      const tSec = detail.tSec === undefined ? sumoClockRef.current : detail.tSec;
      if (!Number.isFinite(tSec)) return;
      const clock = Math.max(0, Math.min(solved.playback.durationSeconds, tSec));
      setSumoPlaying(false);
      setSumoRound(detail.round);
      sumoClockRef.current = clock;
      setSumoClockSec(clock);
      if (event.type === "traffic-sumo-replay-position") return;
      if (visible.current) pushSumoOverlayAt(solved, detail.round, clock, true);
      if (detail.tSec !== undefined && detail.focus !== false) void rawRequest.current("focus_on_intersection", {
        intersectionId: solved.centerIntersectionId, smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      }).catch(() => {});
    };
    window.addEventListener("traffic-sumo-replay-jump", jump);
    window.addEventListener("traffic-sumo-replay-position", jump);
    return () => {
      window.removeEventListener("traffic-sumo-replay-jump", jump);
      window.removeEventListener("traffic-sumo-replay-position", jump);
    };
  }, [pushSumoOverlayAt]);
  const sumoRoundRef = useRef(sumoRound);
  sumoRoundRef.current = sumoRound;
  useEffect(() => {
    onTwinUpdate?.(sumoSubnetwork ? { subnetwork: sumoSubnetwork, result: localSumo, round: sumoRoundRef.current, tSec: sumoClockRef.current, taskId: localSumo ? replayTaskId.current : mitigation?.id } : null);
  }, [onTwinUpdate, sumoSubnetwork, localSumo, mitigation?.id]);
  const collectBoundarySnapshot = useCallback(
    async (subnetwork: LocalSumoSubnetwork, runId: string, signal?: AbortSignal) => {
      const queries = selectMitigationContextQueries(subnetwork, 6);
      const approachObservations: BridgeApproachObservation[] = [];
      for (const query of queries) {
        if (signal?.aborted) break;
        try {
          const ctx = (await rawRequest.current(
            "mitigation_context",
            { roadId: query.roadId, intersectionId: query.intersectionId },
            signal,
          )) as { approaches?: BridgeApproachObservation[] } | null;
          if (ctx?.approaches?.length) {
            approachObservations.push(...ctx.approaches);
          }
        } catch {
          // Non-fatal: some boundary junctions may not support mitigation_context
        }
      }
      return buildCityObservationSample({
        runId,
        subnetwork,
        approachObservations,
      });
    },
    [],
  );

  const exportSumoSubnetwork = useCallback(async (target: { roadId?: number; intersectionId?: number; hops: 1 | 2 | 3 }, signal: AbortSignal) => {
    const subnetwork = await rawRequest.current("export_local_subnetwork", target, signal) as LocalSumoSubnetwork;
    ingestSubnetworkNodes(subnetwork);
    setLastSubnetworkRoads(subnetwork.roads.map(r => ({ id: r.id, name: r.name })));
    const runId = abstreetRuntime.get().runId;
    const latestSample = await collectBoundarySnapshot(subnetwork, runId, signal);
    const origins = await rawRequest.current("get_intersection_origins", { intersectionId: subnetwork.centerIntersectionId, windowSeconds: 300 }, signal).catch(() => undefined);
    signal.throwIfAborted();
    const trace = boundarySamplerRef.current!.freezeTrace({ subnetwork, scenarioId: "abstreet-chongqing", runId, latestSample, origins });
    return { subnetwork, trace };
  }, [ingestSubnetworkNodes, collectBoundarySnapshot]);

  const runLocalSumo = useCallback(async (target: { roadId?: number; intersectionId?: number; strategy?: LocalSumoStrategy; hops?: 1 | 2 | 3; overrideParams?: SumoTuningParams }) => {
    if (!bridgeReady || !city) { setError("请等待重庆城市场景控制就绪后再运行 SUMO 局部仿真。"); return; }
    if (mitigationStore.switchBlocked()) { setError("当前存在未完成的治理任务，请先完成或取消。"); return; }
    sumoAbort.current?.abort();
    const controller = new AbortController();
    sumoAbort.current = controller;
    setLocalSumoBusy(true);
    setError("");
    setSumoPlaying(false);
    const activeParams = target.overrideParams ?? paramsStoreRef.current.params;
    const hops = target.hops ?? activeParams.scope.hops ?? lastSumoTarget.current?.hops ?? 2;
    lastSumoTarget.current = { roadId: target.roadId, intersectionId: target.intersectionId, hops };
    try {
      setSimulation(await rawRequest.current("pause", {}, controller.signal) as SimulationState);
      const { subnetwork, trace } = await exportSumoSubnetwork({ roadId: target.roadId, intersectionId: target.intersectionId, hops }, controller.signal);
      if (subnetwork.subnetworkRoadIds?.length) {
        void rawRequest.current("fit_roads", {
          roadIds: subnetwork.subnetworkRoadIds,
          smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        }).catch(() => {});
      }
      const effectiveParams: SumoTuningParams = {
        ...activeParams,
        scope: { ...activeParams.scope, hops },
        mitigation: {
          ...activeParams.mitigation,
          strategy: target.strategy ?? activeParams.mitigation.strategy,
        },
      };
      const solved = await runLocalSumoSolve({
        subnetwork,
        strategy: effectiveParams.mitigation.strategy,
        durationSeconds: effectiveParams.scope.durationSeconds,
        seed: effectiveParams.scope.seed,
        scenarioId: "abstreet-chongqing",
        autoGuessSignals: signalStoreRef.current.autoGuessEnabled,
        signalOverrides: signalStoreRef.current.junctions,
        params: effectiveParams,
        trace,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const candTarget =
        solved.comparison.candidate.find((r) => r.roadId === solved.targetRoadId) ??
        solved.comparison.candidate[0];
      if (candTarget) {
        if (currentRunSnapRef.current) {
          setPreviousRunSnap(currentRunSnapRef.current);
        }
        setCurrentRunSnap({
          runAt: Date.now(),
          targetRoadName: solved.targetRoadName || `道路 ${solved.targetRoadId ?? ""}`,
          strategyTitle: solved.strategyTitle,
          elapsedMs: solved.elapsedMs,
          params: structuredClone(solved.appliedParams ?? effectiveParams),
          meanQueue: candTarget.meanQueue,
          waitingVehicleSeconds: candTarget.waitingVehicleSeconds,
          passedVehicles: candTarget.passedVehicles,
          plannedTrips: solved.subnetworkStats.plannedTrips,
        });
      }
      setSumoSubnetwork(subnetwork);
      setLocalSumo(solved);
      lastClosedSumoRef.current = null;
      replayTaskId.current = undefined;
      setSumoRound("candidate");
      sumoClockRef.current = 0;
      setSumoClockSec(0);
      setSumoPlaying(true);
      pushSumoOverlayAt(solved, "candidate", 0, true);
      if (currentSession.current) {
        const rt = abstreetRuntime.get();
        const task = buildLocalSumoMitigationTask({
          sessionId: currentSession.current,
          scenarioId: rt.scenarioId,
          runId: rt.runId,
          result: solved,
          subnetwork,
          panelOpen: false,
        });
        replayTaskId.current = mitigationStore.publishExternal(currentSession.current, task) ? task.id : undefined;
        trafficResultStore.add(currentSession.current, {
          id: task.id,
          scenarioId: rt.scenarioId,
          runId: rt.runId,
          type: "evaluate_mitigation_plan",
          title: `SUMO ${solved.hops}跳精仿 · ${solved.targetRoadName || `道路 ${solved.targetRoadId ?? ""}`}`,
          receivedAt: Date.now(),
          toolName: `local_sumo_${solved.hops}hop`,
          simulationTime: subnetwork.simulationTime,
          unread: true,
          data: {
            type: "traffic-pi-mitigation",
            taskId: task.id,
            status: "completed",
            kind: solved.strategy,
            roadId: solved.targetRoadId,
            simulationTime: subnetwork.simulationTime,
            message: `${solved.comparison.message}（${solved.subnetworkStats.nodeCount} 路口 / ${solved.subnetworkStats.roadCount} 道路）`,
            evidence: solved.strategyDescription,
            comparison: solved.comparison,
          },
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (sumoAbort.current === controller) setLocalSumoBusy(false);
    }
  }, [bridgeReady, city, pushSumoOverlayAt, exportSumoSubnetwork]);
  useEffect(() => {
    if (!localSumo || !open) return;
    pushSumoOverlayAt(localSumo, sumoRound, sumoClockRef.current, true);
  }, [localSumo, open, sumoRound, pushSumoOverlayAt]);
  useEffect(() => {
    if (!localSumo || !sumoPlaying || !open) return;
    const duration = localSumo.playback.durationSeconds || 300;
    let rafId = 0;
    let lastTs = performance.now();
    let lastSend = 0;
    let lastClockUpdate = 0;
    const tick = (now: number) => {
      const dtSec = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      sumoClockRef.current += dtSec * sumoSpeed;
      if (sumoClockRef.current >= duration) {
        if (sumoLoopRef.current) {
          sumoClockRef.current = 0;
        } else {
          sumoClockRef.current = duration;
          setSumoClockSec(duration);
          setSumoPlaying(false);
          pushSumoOverlayAt(localSumo, sumoRound, duration, true);
          return;
        }
      }
      if (now - lastSend >= 15) {
        lastSend = now;
        pushSumoOverlayAt(localSumo, sumoRound, sumoClockRef.current);
      }
      if (now - lastClockUpdate >= 42) {
        lastClockUpdate = now;
        setSumoClockSec(sumoClockRef.current);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [localSumo, sumoPlaying, sumoRound, sumoSpeed, open, pushSumoOverlayAt]);
  const handleToggleAutoGuess = useCallback(async (enabled: boolean) => {
    const res = await fetch("/api/local-sumo/signals", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "abstreet-chongqing", autoGuessEnabled: enabled }),
    });
    const data = (await res.json()) as { ok?: boolean; store?: SumoSignalStoreFile; error?: string };
    if (!res.ok || !data.ok || !data.store) {
      throw new Error(data.error || "保存自动补灯设置失败");
    }
    signalStoreRef.current = data.store;
    setSignalStore(data.store);
    if (localSumo) {
      const target = lastSumoTarget.current ?? {
        roadId: localSumo.targetRoadId ?? undefined,
        intersectionId: localSumo.centerIntersectionId,
        hops: localSumo.hops as 1 | 2 | 3,
      };
      void runLocalSumo({ ...target, strategy: "auto" });
    }
  }, [localSumo, runLocalSumo]);

  const handleSaveSignal = useCallback(async (override: SumoJunctionSignalOverride) => {
    const res = await fetch("/api/local-sumo/signals", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "abstreet-chongqing", junction: override }),
    });
    const data = (await res.json()) as { ok?: boolean; store?: SumoSignalStoreFile; error?: string };
    if (!res.ok || !data.ok || !data.store) {
      throw new Error(data.error || "保存路口信号灯配置失败");
    }
    signalStoreRef.current = data.store;
    setSignalStore(data.store);
    await runLocalSumo({
      intersectionId: override.intersectionId,
      hops: lastSumoTarget.current?.hops ?? 2,
      strategy: "auto",
    });
  }, [runLocalSumo]);

  const handleResetSignal = useCallback(async (intersectionId: number) => {
    const res = await fetch(
      `/api/local-sumo/signals?scenario=abstreet-chongqing&intersectionId=${intersectionId}`,
      { method: "DELETE" },
    );
    const data = (await res.json()) as { ok?: boolean; store?: SumoSignalStoreFile; error?: string };
    if (!res.ok || !data.ok || !data.store) {
      throw new Error(data.error || "重置信号灯配置失败");
    }
    signalStoreRef.current = data.store;
    setSignalStore(data.store);
    await runLocalSumo({
      intersectionId,
      hops: lastSumoTarget.current?.hops ?? 2,
      strategy: "auto",
    });
  }, [runLocalSumo]);

  const handleApplyParamsAndRerun = useCallback(async (next: SumoTuningParams, presetId: string) => {
    const res = await fetch("/api/local-sumo/params", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "abstreet-chongqing",
        presetId: presetId === "custom" ? undefined : presetId,
        params: next,
        triggerRerun: false,
        updatedBy: "ui",
      }),
    });
    const data = (await res.json()) as { ok?: boolean; store?: SumoParamsStoreFile; error?: string };
    if (!res.ok || !data.ok || !data.store) {
      throw new Error(data.error || "保存 SUMO 参数失败");
    }
    paramsStoreRef.current = data.store;
    setParamsStore(data.store);
    setMcpParamNotice("");

    const activeTarget =
      lastSumoTarget.current ??
      (selectedObject
        ? selectedObject.kind === "road"
          ? { roadId: selectedObject.id }
          : { intersectionId: selectedObject.id }
        : null);
    if (activeTarget && bridgeReady && city) {
      await runLocalSumo({
        ...activeTarget,
        hops: data.store.params.scope.hops,
        strategy: data.store.params.mitigation.strategy,
        overrideParams: data.store.params,
      });
    }
  }, [bridgeReady, city, runLocalSumo, selectedObject]);

  const handleSaveCustomPreset = useCallback(async (name: string, next: SumoTuningParams) => {
    const res = await fetch("/api/local-sumo/params", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_preset",
        scenarioId: "abstreet-chongqing",
        name,
        params: next,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; store?: SumoParamsStoreFile; error?: string };
    if (!res.ok || !data.ok || !data.store) {
      throw new Error(data.error || "保存自定义预设失败");
    }
    paramsStoreRef.current = data.store;
    setParamsStore(data.store);
  }, []);

  const handleDeleteCustomPreset = useCallback(async (presetId: string) => {
    const res = await fetch("/api/local-sumo/params", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "delete_preset",
        scenarioId: "abstreet-chongqing",
        presetId,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; store?: SumoParamsStoreFile; error?: string };
    if (res.ok && data.ok && data.store) {
      paramsStoreRef.current = data.store;
      setParamsStore(data.store);
    }
  }, []);

  // Poll for external MCP parameter updates from the left AI Agent while tab is visible
  useEffect(() => {
    if (!open || !city || !bridgeReady) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void fetch("/api/local-sumo/params?scenario=abstreet-chongqing")
        .then((res) => res.json())
        .then((data: { ok?: boolean; store?: SumoParamsStoreFile }) => {
          if (!data.ok || !data.store) return;
          const incoming = data.store;
          if (incoming.revision > paramsStoreRef.current.revision) {
            paramsStoreRef.current = incoming;
            setParamsStore(incoming);
            if (incoming.updatedBy === "mcp") {
              setMcpParamNotice("AI Agent 已通过 MCP 更新 SUMO 参数");
              if (
                incoming.rerunRequestedAt &&
                incoming.rerunRequestedAt !== lastMcpRerunRef.current
              ) {
                lastMcpRerunRef.current = incoming.rerunRequestedAt;
                const activeTarget = lastSumoTarget.current;
                if (activeTarget) {
                  void runLocalSumo({
                    ...activeTarget,
                    hops: incoming.params.scope.hops,
                    strategy: incoming.params.mitigation.strategy,
                    overrideParams: incoming.params,
                  });
                }
              }
            }
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [open, city, bridgeReady, runLocalSumo]);

  useEffect(() => {
    closeLocalSumo();
    setSurfaceNodes({});
    setMapCamera(null);
    boundarySamplerRef.current?.reset(runtime.runId);
  }, [runtime.runId, closeLocalSumo]);

  // Passive read-only boundary trace sampler while A/B Street advances naturally (never advances city)
  useEffect(() => {
    if (!open || !bridgeReady || !city || !simulation || simulation.paused || mitigationBusy || localSumoBusy) {
      return;
    }
    const target =
      lastSumoTarget.current ??
      (selectedObject
        ? selectedObject.kind === "road"
          ? { roadId: selectedObject.id }
          : { intersectionId: selectedObject.id }
        : selectedRoad !== null
          ? { roadId: selectedRoad }
          : null);
    if (!target) return;
    const sampler = boundarySamplerRef.current;
    if (!sampler || passiveSamplingInFlight.current) return;
    const lastSimTime = sampler.getLastSimulationTime();
    const shouldSample =
      lastSimTime === null ||
      simulation.simulationTime < lastSimTime - 0.5 ||
      simulation.simulationTime - lastSimTime >= 10;
    if (!shouldSample) return;

    const controller = new AbortController();
    passiveSamplingInFlight.current = true;
    const runId = runtime.runId;
    void (async () => {
      try {
        const sub = (await rawRequest.current(
          "export_local_subnetwork",
          {
            ...(target.roadId !== undefined ? { roadId: target.roadId } : {}),
            ...(target.intersectionId !== undefined ? { intersectionId: target.intersectionId } : {}),
            hops: 3,
          },
          controller.signal,
        )) as LocalSumoSubnetwork;
        if (controller.signal.aborted) return;
        const sample = await collectBoundarySnapshot(sub, runId, controller.signal);
        if (!controller.signal.aborted) {
          sampler.recordSample(sample);
        }
      } catch {
        // Ignore transient bridge errors during passive sampling
      } finally {
        passiveSamplingInFlight.current = false;
      }
    })();
    return () => {
      controller.abort();
      passiveSamplingInFlight.current = false;
    };
  }, [
    open,
    bridgeReady,
    city,
    simulation,
    mitigationBusy,
    localSumoBusy,
    selectedObject,
    selectedRoad,
    runtime.runId,
    collectBoundarySnapshot,
  ]);

  const surfaceSignalMarkers = useMemo<AbstreetSignalMarkerItem[]>(() => {
    if (!city || !showSignalMarkers) return [];
    const countdownById = new Map<number, { phaseIdx: number; remainingSec: number; cycleSec: number }>();
    if (localSumo) {
      for (const item of getAllTlsCountdowns(localSumo, sumoRound, sumoClockSec)) {
        countdownById.set(item.intersectionId, item);
      }
    }
    const solvedSourceById = new Map<number, { enabled: boolean; source: "osm" | "auto_guessed" | "user_override" | "none" }>();
    for (const cfg of localSumo?.signalConfigs ?? []) {
      solvedSourceById.set(cfg.intersectionId, { enabled: cfg.enabled, source: cfg.source });
    }

    const out: AbstreetSignalMarkerItem[] = [];
    for (const node of Object.values(surfaceNodes)) {
      const override = signalStore.junctions[String(node.id)];
      const solved = solvedSourceById.get(node.id);
      let enabled = false;
      let source: "osm" | "auto_guessed" | "user_override" | "none" = "none";

      if (override) {
        enabled = override.enabled;
        source = "user_override";
      } else if (solved) {
        enabled = solved.enabled;
        source = solved.source;
      } else if (node.osmSignalized) {
        enabled = true;
        source = "osm";
      } else if (signalStore.autoGuessEnabled && (node.roadCount >= 3 || node.incomingLanes >= 3)) {
        enabled = true;
        source = "auto_guessed";
      }

      if (!enabled) continue;
      const live = countdownById.get(node.id);
      const liveLight: "G" | "y" | "r" | undefined = live
        ? live.remainingSec <= 3.5
          ? "y"
          : live.phaseIdx % 2 === 0
            ? "G"
            : "r"
        : undefined;
      out.push({
        id: node.id,
        x: node.x,
        y: node.y,
        source,
        ...(live
          ? {
              livePhaseIdx: live.phaseIdx,
              liveRemainingSec: live.remainingSec,
              liveCycleSec: live.cycleSec,
              liveLight,
            }
          : {}),
      });
    }
    return out;
  }, [city, showSignalMarkers, surfaceNodes, signalStore, localSumo, sumoRound, sumoClockSec]);

  const liveStopBars = useMemo<AbstreetStopBarItem[]>(() => {
    if (!city || !showSignalMarkers || !localSumo?.signalBars?.length) return [];
    const frames =
      sumoRound === "baseline"
        ? localSumo.playback.baselineFrames
        : localSumo.playback.candidateFrames;
    const { frameA } = resolveLocalFramePair(frames, sumoClockSec);
    const sigStr = frameA?.s ?? "";
    return localSumo.signalBars.map((bar, idx) => ({
      x1: bar[0],
      y1: bar[1],
      x2: bar[2],
      y2: bar[3],
      state: sigStr[idx] ?? "r",
    }));
  }, [city, showSignalMarkers, localSumo, sumoRound, sumoClockSec]);
  useEffect(()=>{const close=()=>{objectVersion.current++;setSelectedObject(null);window.dispatchEvent(new Event("traffic-close-object"));};window.addEventListener("traffic-dismiss-object",close);return()=>window.removeEventListener("traffic-dismiss-object",close);},[]);
  useEffect(()=>{anchorDirty.current=true;},[selectedRoad,size.width,size.height]);
  useEffect(()=>{const change=()=>setPageVisible(!document.hidden);change();document.addEventListener("visibilitychange",change);return()=>document.removeEventListener("visibilitychange",change);},[]);
  useEffect(()=>{
    objectVersion.current++;setSelectedObject(null);window.dispatchEvent(new Event("traffic-close-object"));
  },[runtime.runId,sessionId,mitigationBusy]);
  useEffect(()=>{
    if(!bridgeReady || runtime.status!=="ready" || mitigationBusy || task?.status==="running" || controlBusy || mitigationStore.switchBlocked())return;
    let stopped=false;
    const runId=runtime.runId;
    visibilityControl.current=visibilityControl.current.catch(()=>{}).then(async()=>{
      if(stopped || abstreetRuntime.get().runId!==runId)return;
      if(!open || !pageVisible){
        if(backgroundPause.current?.runId===runId)return;
        const state=await rawRequest.current("get_simulation_state") as SimulationState;
        if(stopped || !abstreetRuntime.matches({runId,scenarioId:sceneConfig.id}) || mitigationStore.switchBlocked() || state.taskLocked || state.busy)return;
        backgroundPause.current={runId,resume:!state.paused};
        if(!state.paused){await rawRequest.current("pause");if(!stopped)setSimulation({...state,paused:true});}
      }else if(backgroundPause.current?.runId===runId){
        const previous=backgroundPause.current;backgroundPause.current=null;
        if(previous.resume && !localSumoRef.current && mitigationStore.get(sessionId)?.engineMode !== "sumo"){const state=await rawRequest.current("resume") as SimulationState;if(!stopped)setSimulation(state);}
      }
    }).catch(error=>{if(!stopped)setError(`后台暂停／恢复失败：${String(error)}`);});
    return()=>{stopped=true;};
  },[open,pageVisible,bridgeReady,runtime.status,runtime.runId,sceneConfig.id,mitigationBusy,task?.status,controlBusy,sessionId]);
  if (!executor.current) executor.current = new MitigationExecutor((action,params,signal)=>rawRequest.current(action,params,signal),async(roadIds,signal)=>{
    if(!taskAutoFollow.current)return;
    const task=mitigationStore.get(currentSession.current);
    const target=task?.targetRoadId??roadIds[0];
    const intersection=task?.context?.signal && (!task.kind || task.kind==="signal_timing")?task.context.intersectionId:undefined;
    await rawRequest.current(intersection!==undefined?"focus_on_intersection":roadIds.length>1?"fit_roads":"focus_on_road",{...(intersection!==undefined?{intersectionId:intersection}:roadIds.length>1?{roadIds}:{roadId:target}),smooth:!window.matchMedia("(prefers-reduced-motion: reduce)").matches},signal);
    setSelectedRoad(target);setFollowing(true);
  });
  if (!sumoExecutor.current) sumoExecutor.current = new SumoMitigationExecutor({
    raw: async (action, params, signal) => {
      if (action === "get_simulation_state" && ui.current.nativeUi) {
        await rawRequest.current("set_native_ui", { enabled: false }, signal);
        ui.current.nativeUi = false;
        setNativeUi(false);
      }
      const value = await rawRequest.current(action, params, signal);
      if (action === "get_simulation_state") setSimulation(value as SimulationState);
      return value;
    },
    exportSubnetwork: exportSumoSubnetwork,
    settings: () => ({ params: paramsStoreRef.current.params, autoGuessSignals: signalStoreRef.current.autoGuessEnabled, signalOverrides: signalStoreRef.current.junctions }),
    onSpotlightSubnetwork: async (subnetwork, signal) => {
      if (!subnetwork) {
        closeLocalSumo();
        await rawRequest.current("clear_highlights").catch(() => {});
        return;
      }
      sumoAbort.current?.abort();
      lastClosedSumoRef.current = null;
      replayTaskId.current = undefined;
      setLocalSumoBusy(false);
      setSumoPlaying(false);
      setLocalSumo(null);
      localSumoRef.current = null;
      setSumoSubnetwork(subnetwork);
      setScreenedIntersections(undefined);
      const { subnetworkRoadIds, targetRoadId, centerIntersectionId } = subnetwork;
      await rawRequest.current("set_sumo_overlay_frame", { subnetworkRoadIds, targetRoadId, centerIntersectionId, vehicles: [], signals: [], label: `Twin Spotlight · ${subnetwork.hops}跳静态沙盘` }, signal);
      if (taskAutoFollow.current) {
        await rawRequest.current("fit_roads", { roadIds: subnetworkRoadIds, smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches }, signal);
        setSelectedRoad(targetRoadId);
        setFollowing(true);
      }
    },
    onScreenedIntersections: setScreenedIntersections,
    onPlaybackReady: (solved, subnetwork) => {
      lastSumoTarget.current = { roadId: subnetwork.targetRoadId ?? undefined, intersectionId: subnetwork.centerIntersectionId, hops: subnetwork.hops as 1 | 2 | 3 };
      replayTaskId.current = mitigationStore.get(currentSession.current)?.id;
      localSumoRef.current = solved;
      setSumoSubnetwork(subnetwork);
      setLocalSumo(solved);
      setSumoRound("candidate");
      sumoClockRef.current = 0;
      setSumoClockSec(0);
      setSumoPlaying(visible.current);
      pushSumoOverlayAt(solved, "candidate", 0, true);
    },
    onFinalize: async (choice, { task, solved, params }) => {
      if (choice === "restore") {
        await rawRequest.current("clear_sumo_overlay");
        lastClosedSumoRef.current = null;
        replayTaskId.current = undefined;
        setSumoPlaying(false);
        setLocalSumo(null);
        localSumoRef.current = null;
        setSumoSubnetwork(null);
        setScreenedIntersections(undefined);
        void rawRequest.current("clear_highlights").catch(() => {});
        return;
      }
      if (task.kind === "signal_timing") {
        const junction = candidateSignalOverride(solved);
        if (!junction) throw new Error("候选配时与信号配置不匹配，无法保存。可恢复原状态。");
        const response = await fetch("/api/local-sumo/signals", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenarioId: "abstreet-chongqing", junction }) });
        const data = await response.json() as { ok?: boolean; store?: SumoSignalStoreFile; error?: string };
        if (!response.ok || !data.ok || !data.store) throw new Error(data.error || "保存 SUMO 候选信号配置失败。");
        signalStoreRef.current = data.store;
        setSignalStore(data.store);
      } else {
        const response = await fetch("/api/local-sumo/params", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenarioId: "abstreet-chongqing", params, triggerRerun: false, updatedBy: "ui" }) });
        const data = await response.json() as { ok?: boolean; store?: SumoParamsStoreFile; error?: string };
        if (!response.ok || !data.ok || !data.store) throw new Error(data.error || "保存 SUMO 治理参数失败。");
        paramsStoreRef.current = data.store;
        setParamsStore(data.store);
      }
      if (currentSession.current !== task.sessionId || !abstreetRuntime.matches(task)) return;
      window.dispatchEvent(new CustomEvent<SumoReplayJump>("traffic-sumo-replay-jump", { detail: { round: "candidate", taskId: task.id } }));
    },
  });
  if (!scenario.current) scenario.current = new MitigationScenario((action,params,signal)=>rawRequest.current(action,params,signal),async(roadIds,signal)=>{
    if (!taskAutoFollow.current) return;
    await rawRequest.current("focus_on_road", { roadId: roadIds[0], smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches }, signal);
    setSelectedRoad(roadIds[0]); setFollowing(true);
  });
  const releaseMitigation = async () => {
    const previous = mitigationStore.get(sessionId);
    if (!previous || !["running","awaiting_selection","awaiting_decision","restoring"].includes(previous.status)) return;
    if (previous.preset) {
      await scenario.current?.cancel();
      mitigationStore.end(previous.sessionId,previous.id,"cancelled","已重新检测，上一项缓解任务已取消。");
    } else {
      if (previous.engineMode === "sumo") await sumoExecutor.current?.cancel();
      else await executor.current?.cancel("已重新检测，上一项治理任务已取消并恢复。");
      const current=mitigationStore.get(sessionId);
      if (current?.status === "failed" && current.message.includes("恢复失败")) throw new Error(current.message);
      if (current && !current.context && current.calls.every(call=>call.kind==="mcp")) mitigationStore.cancel(current.sessionId);
      if (mitigationStore.busy()) throw new Error("上一项治理任务尚未恢复，请先查看并取消该任务。");
    }
  };
  const cancelMitigation = () => {
    if (mitigation?.preset) void scenario.current?.cancel();
    else if (mitigationStore.recoveryRequired()) void executor.current?.cancel();
    else if (sessionId) mitigationStore.cancel(sessionId);
  };
  const releaseMitigationRef = useRef(releaseMitigation);
  releaseMitigationRef.current = releaseMitigation;
  useEffect(()=>{taskAutoFollow.current=true;},[mitigation?.id]);
  useEffect(()=>{
    const cancel=()=>{void scenario.current?.cancel();};
    window.addEventListener("pagehide",cancel);
    if (!receiving) cancel();
    return()=>{window.removeEventListener("pagehide",cancel);cancel();};
  },[sessionId,receiving]);
  useEffect(()=>{
    const cancel=(event:Event)=>{
      if((event as CustomEvent<{sessionId:string}>).detail.sessionId!==sessionId)return;
      if(mitigationStore.get(sessionId)?.preset)void scenario.current?.cancel();
      else if (sessionId && sumoExecutor.current?.isActiveFor(sessionId, (event as CustomEvent<{taskId?: string}>).detail.taskId)) void sumoExecutor.current.cancel();
      else void executor.current?.cancel();
    };
    window.addEventListener("traffic-cancel-mitigation",cancel);
    return()=>{window.removeEventListener("traffic-cancel-mitigation",cancel);void executor.current?.cancel("已离开当前会话，治理任务已取消并恢复。"); void sumoExecutor.current?.cancel();};
  },[sessionId]);
  const chooseMitigation=async(choice:string)=>{
    if (mitigation?.preset) {
      try { await scenario.current!.choose(choice); }
      catch (error) { if (mitigationStore.get(sessionId)?.status !== "cancelled") throw error; }
      return;
    }
    if(!sessionId || !executor.current)throw new Error("当前会话不可用。");
    const authorization=(sumoExecutor.current?.isActiveFor(sessionId, mitigation?.id) ? sumoExecutor.current : executor.current).approve(sessionId,choice);
    const name=mitigation?.status==="awaiting_selection"?"evaluate_mitigation_plan":"finalize_mitigation_trial";
    if(!startMitigation(sessionId,undefined,`/skill:traffic-mitigation 用户已在面板${name==="evaluate_mitigation_plan"?"选择治理方案":"决定保留或恢复"}，请仅调用 ${name}，参数为 ${JSON.stringify(authorization)}。`))throw new Error("Agent 正忙，请等待当前回答结束后重新选择。");
    mitigationStore.panel(sessionId,true);
  };
  const interruptCamera = () => {
    highwayOverview.current = false;
    taskAutoFollow.current=false;
    cameraVersion.current++;
    setFollowing(false);
    if (ui.current.supported) void request("cancel_camera").catch(() => {});
  };
  const focus = async (roadId: number, smooth = true) => {
    const token = ++cameraVersion.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    await request("focus_on_road", { roadId, smooth: smooth && !reduced });
    if (token === cameraVersion.current) setSelectedRoad(roadId);
  };
  const focusSignal = async () => {
    if(mitigation?.preset || !mitigation?.context?.signal) return;
    taskAutoFollow.current=true;setFollowing(true);
    await request("focus_on_intersection",{intersectionId:mitigation.context.intersectionId,smooth:!window.matchMedia("(prefers-reduced-motion: reduce)").matches});
  };
  const signalTaskId = mitigation?.id;
  const signalIntersection = mitigation?.context?.signal ? mitigation.context.intersectionId : undefined;
  const signalActive = !!mitigation && mitigation.engineMode !== "sumo" && !mitigation.preset && (!mitigation.kind || mitigation.kind==="signal_timing") && !mitigation.candidates.some(c=>c.kind && c.kind!=="signal_timing") && mitigationBusy;
  useEffect(()=>{
    if(!open || !bridgeReady || !signalActive || signalIntersection===undefined || !sessionId || !signalTaskId)return;
    let stopped=false;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const task=mitigationStore.get(sessionId);
        if(task?.id!==signalTaskId || !abstreetRuntime.matches(task))return;
        const signal=await rawRequest.current("get_signal_plan",{intersectionId:signalIntersection},controller.signal) as SignalPlan;
        if(stopped)return;
        await rawRequest.current("set_signal_visualization",{enabled:true,intersectionId:signalIntersection,previewStage:task.previewStage,leaseId:signalTaskId},controller.signal);
        if(!stopped)mitigationStore.update(sessionId,signalTaskId,{liveSignal:signal,signalError:undefined,signalReadAt:Date.now()});
      } catch(error) {
        if(!stopped) {
          mitigationStore.update(sessionId,signalTaskId,{liveSignal:null,signalError:`状态暂不可用：${String(error)}`});
          await rawRequest.current("set_signal_visualization",{enabled:false,leaseId:signalTaskId}).catch(()=>{});
        }
      } finally {if(!stopped)timer=setTimeout(poll,250);}
    };
    void poll();
    return()=>{stopped=true;clearTimeout(timer);controller.abort();void rawRequest.current("set_signal_visualization",{enabled:false,leaseId:signalTaskId}).catch(()=>{});};
  },[open,bridgeReady,signalActive,signalTaskId,signalIntersection,sessionId,runtime.runId]);
  const meteringActive=mitigation?.engineMode!=="sumo" && mitigation?.kind==="entrance_metering" && mitigationBusy && mitigation.stage>=3;
  useEffect(()=>{
    if(!open || !bridgeReady || !meteringActive || !sessionId || !signalTaskId)return;
    let stopped=false;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const task=mitigationStore.get(sessionId);
        if(task?.id!==signalTaskId || !abstreetRuntime.matches(task))return;
        const status=await rawRequest.current("mitigation_metering_status",{leaseId:signalTaskId},controller.signal) as MeteringStatus|null;
        if(!stopped)mitigationStore.update(sessionId,signalTaskId,{meteringStatus:status,meteringError:status?undefined:"状态暂不可用"});
      }catch(error){if(!stopped)mitigationStore.update(sessionId,signalTaskId,{meteringStatus:null,meteringError:`状态暂不可用：${String(error)}`});}
      finally{if(!stopped)timer=setTimeout(poll,250);}
    };
    void poll();return()=>{stopped=true;clearTimeout(timer);controller.abort();};
  },[open,bridgeReady,meteringActive,signalTaskId,sessionId,runtime.runId]);
  camera.current = async (roadIds, signal) => {
    const token = ++cameraVersion.current;
    setSelectedRoad(null);
    setFollowing(true);
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    await request("fit_roads", { roadIds, smooth }, signal);
    let view: ViewState;
    do {
      signal.throwIfAborted();
      if (token !== cameraVersion.current) return false;
      await new Promise(resolve => setTimeout(resolve, 80));
      view = await request("get_view_state", {}, signal) as ViewState;
    } while (view.moving);
    if (token !== cameraVersion.current) return false;
    await request("focus_on_road", { roadId: roadIds[0], smooth }, signal);
    do {
      signal.throwIfAborted();
      if (token !== cameraVersion.current) return false;
      await new Promise(resolve => setTimeout(resolve, 80));
      view = await request("get_view_state", {}, signal) as ViewState;
    } while (view.moving);
    setSelectedRoad(roadIds[0]);
    return true;
  };
  useEffect(() => { ui.current.nativeUi = nativeUi; ui.current.roadId = selectedRoad; }, [nativeUi, selectedRoad]);
  useEffect(() => { setSelectedRoad(null); setAnchor(null); setViewResult(null); cameraVersion.current++; }, [sessionId]);
  useEffect(() => { setSelectedRoad(null); setViewResult(null); }, [task?.id]);
  const switchReason = (fromTool = false, reinitialize = false) => controlBusy || switching.current ? "仿真操作尚未完成，请稍后切换。" : runtime.status === "loading" ? "场景正在加载，请等待完成后再切换。" : scenarioSwitchReason({ mitigationBusy: reinitialize ? mitigationStore.busy() : mitigationStore.switchBlocked(), detectionBusy: congestionStore.busy(), agentBusy: !fromTool && agentBusy });
  const switchReasonRef = useRef(switchReason);
  switchReasonRef.current = switchReason;
  const loadScene = async (next: AbstreetScenario, fromTool = false, reinitialize = false) => {
    const reason = switchReasonRef.current(fromTool, reinitialize);
    if (reason) { setError(reason); return; }
    switching.current = true;
    try {
      active.current?.abort(); cameraVersion.current++;
      if (!fromTool && viewer.current) {
        const response = await fetch("/api/simulation-demo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unregister", viewer: viewer.current, sessionId: sessionId ?? "", runId: runtime.runId }) });
        if (!response.ok) throw new Error("旧场景注销失败，请重试；当前状态尚未重新初始化。");
      }
      setResourceRun(""); setBridgeReady(false); setSimulation(null); setSelectedRoad(null); setAnchor(null); setViewResult(null); setNativeUi(false); setFollowing(true); setError("");
      ui.current = { nativeUi: false, roadId: null, supported: false };
      highwayOverview.current = true;
      pending.current = "";
      executor.current = null; scenario.current = null;
      if (reinitialize) mitigationStore.confirmReinitialize();
      abstreetRuntime.load(next.id);
    } finally { switching.current = false; }
  };
  const loadSceneRef = useRef(loadScene);
  loadSceneRef.current = loadScene;
  const selectScene = (next: AbstreetScenario) => {
    const reason = switchReason();
    if (reason) { setError(reason); return; }
    if (window.confirm("切换或重新加载场景后，当前场景进度将重置；对话与历史结果保留。是否继续？")) void loadScene(next).catch(error => setError(String(error)));
  };
  const selectRequestedScene = useEffectEvent(selectScene);
  const handledScenarioRequest = useRef<{ id: string; nonce?: number } | null>(null);
  useEffect(() => {
    if (!open || !started) return;
    const requested = abstreetScenarios.find(item => item.id === requestedScenarioId);
    const handled = handledScenarioRequest.current;
    const latestRequest = requested && (!handled || handled.id !== requested.id || handled.nonce !== scenarioRequestNonce);
    if (latestRequest) handledScenarioRequest.current = { id: requested.id, nonce: scenarioRequestNonce };
    const current = abstreetRuntime.get();
    if (!current.runId) {
      const id = new URLSearchParams(window.location.search).get("scenario");
      abstreetRuntime.load(requested?.id ?? abstreetScenarios.find(item => item.id === id)?.id ?? abstreetScenarios[0].id);
    } else if (latestRequest && requested.id !== current.scenarioId) {
      selectRequestedScene(requested);
    }
  }, [open, started, requestedScenarioId, scenarioRequestNonce]);
  useEffect(() => {
    if (!started || !runtime.runId) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => { abstreetRuntime.update(runtime.runId, "failed", "场景加载超过 180 秒，请重试并检查地图、需求及控制桥。"); controller.abort(); }, 180000);
    void Promise.all([sceneConfig.mapPath, sceneConfig.demandPath].map(async path => {
      const response = await fetch(`/abstreet/data/${path.replace("../data/", "")}`, { method: "HEAD", signal: controller.signal });
      if (!response.ok) throw new Error(`场景资源读取失败（${response.status}）：${path}`);
    })).then(() => { if (!controller.signal.aborted) setResourceRun(runtime.runId); }).catch(error => {
      if (!controller.signal.aborted) abstreetRuntime.update(runtime.runId, "failed", String(error));
    }).finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [started, runtime.runId, sceneConfig]);
  useEffect(() => {
    if (runtime.status !== "loading") return;
    const timeout = setTimeout(() => {
      if (abstreetRuntime.get().status === "loading") abstreetRuntime.update(runtime.runId, "failed", "场景加载超过 180 秒，控制桥未就绪，请重试。");
    }, 180000);
    return () => clearTimeout(timeout);
  }, [runtime.runId, runtime.status]);
  useEffect(() => {
    if (runtime.status !== "failed" || !pendingStart.current) return;
    const id = pendingStart.current;
    pending.current = id;
    void (async () => {
      await fetch(`/api/simulation-demo?viewer=${viewer.current}&sessionId=${encodeURIComponent(currentSession.current ?? "")}&scenarioId=${encodeURIComponent(runtime.scenarioId)}&runId=${runtime.runId}`);
      await fetch("/api/simulation-demo", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"ack",id,viewer:viewer.current,scenarioId:runtime.scenarioId,runId:runtime.runId,ok:false,error:runtime.error})});
    })().catch(()=>{}).finally(()=>{ if (pendingStart.current === id) pendingStart.current = ""; });
  }, [runtime.status, runtime.error, runtime.scenarioId, runtime.runId]);
  useEffect(() => {
    const show = (event: Event) => setError(String((event as CustomEvent).detail));
    window.addEventListener("traffic-action-error", show);
    return () => window.removeEventListener("traffic-action-error", show);
  }, []);
  useEffect(() => {
    if (!started || !runtime.runId || resourceRun !== runtime.runId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let cleanupInput = () => {};
    let attached: Document | null = null;
    let lastStateAt = 0;
    const controller = new AbortController();
    async function sync() {
      try {
        const doc = viewport.current?.querySelector("iframe")?.contentDocument;
        const win = doc?.defaultView as (Window & { trafficPi?: { ready: boolean; error?: string; lastView?: AbstreetCamera } }) | null;
        if(win?.trafficPi?.error)throw new Error(win.trafficPi.error);
        if (doc && win?.trafficPi?.ready) {
          if (attached !== doc) {
            cleanupInput();
            ui.current.supported = false;
            setBridgeReady(false);
            const state = await controlCurrentSimulation(doc, "get_simulation_state", {}, controller.signal) as SimulationState;
            if (!sceneIdentityMatches(sceneConfig, state)) throw new Error(`场景身份不匹配：期望 ${sceneConfig.mapPath} / ${sceneConfig.scene}，收到 ${state.map ?? "未知地图"} / ${state.scene ?? "未知需求"}。`);
            const supported = state.capabilities?.includes("traffic-pi-ui-v1") ?? false;
            if (!supported) throw new Error("控制桥版本不兼容，请重新加载。");
            if(!state.capabilities?.includes("traffic-pi-unified-objects-v1"))throw new Error("当前仿真包缺少统一对象详情接口，请更新成对的 JS/WASM 后重新加载。");
            ui.current.supported = supported;
            setSimulation(state);
            if (supported) await controlCurrentSimulation(doc, "set_native_ui", { enabled: ui.current.nativeUi }, controller.signal);
            if (sceneConfig.autoPlay) {
              const metrics = await controlCurrentSimulation(doc, "get_road_metrics", {}, controller.signal) as { roads: { roadId: number }[] };
              await controlCurrentSimulation(doc, "fit_roads", cameraParams.current("fit_roads", { roadIds: metrics.roads.map(road => road.roadId) }), controller.signal);
              await controlCurrentSimulation(doc, "set_speed", { speedMultiplier: 1 }, controller.signal);
              await controlCurrentSimulation(doc, "resume", {}, controller.signal);
            }
            controller.signal.throwIfAborted();
            attached = doc; setBridgeReady(supported);
            abstreetRuntime.update(runtime.runId, "ready");
            if (pendingStart.current) {
              const id = pendingStart.current; pending.current = id;
              await fetch("/api/simulation-demo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ack", id, viewer: viewer.current, scenarioId: runtime.scenarioId, runId: runtime.runId, result: { ...state, scenarioId: runtime.scenarioId, runId: runtime.runId } }) });
              if (pendingStart.current === id) pendingStart.current = "";
            }
            let down: { x: number; y: number } | null = null;
            const stop = () => { highwayOverview.current=false; taskAutoFollow.current=false; cameraVersion.current++; setFollowing(false); if (supported) void controlCurrentSimulation(doc, "cancel_camera").catch(() => {}); };
            const pointerDown = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; };
            const pointerMove = (event: PointerEvent) => { if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) { down = null; stop(); } };
            const pointerUp = () => { down = null; };
            const key = (event: KeyboardEvent) => { if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "-"].includes(event.key)) stop(); };
            doc.addEventListener("pointerdown", pointerDown, true); doc.addEventListener("pointermove", pointerMove, true); doc.addEventListener("pointerup", pointerUp, true); doc.addEventListener("wheel", stop, { passive: true, capture: true }); doc.addEventListener("keydown", key, true);
            const changed = (event: Event) => {
              anchorDirty.current = true;
              const detail = (event as CustomEvent<AbstreetCamera>).detail;
              if (detail && Number.isFinite(detail.zoom)) {
                setMapCamera(detail);
              }
            };
            if (win.trafficPi?.lastView && Number.isFinite(win.trafficPi.lastView.zoom)) {
              setMapCamera(win.trafficPi.lastView);
            }
            const selected=(event:Event)=>{const item=(event as CustomEvent<{kind:"road"|"intersection";id:number}>).detail;if((item.kind==="road"||item.kind==="intersection")&&Number.isInteger(item.id))showObjectRef.current(item.kind,item.id);};
            win.addEventListener("traffic-pi-view-change",changed);win.addEventListener("traffic-pi-object-select",selected);
            cleanupInput = () => {win.removeEventListener("traffic-pi-view-change",changed);win.removeEventListener("traffic-pi-object-select",selected); doc.removeEventListener("pointerdown", pointerDown, true); doc.removeEventListener("pointermove", pointerMove, true); doc.removeEventListener("pointerup", pointerUp, true); doc.removeEventListener("wheel", stop, true); doc.removeEventListener("keydown", key, true); };
          }
          if ((visible.current || mitigationStore.busy() || congestionStore.busy()) && Date.now() - lastStateAt > 3000) {
            const state = await controlCurrentSimulation(doc, "get_simulation_state", {}, controller.signal) as SimulationState;
            if (!stopped) {
              setSimulation(state);
              if (!sceneIdentityMatches(sceneConfig, state)) {
                setBridgeReady(false);
                abstreetRuntime.update(runtime.runId, "failed", "仿真地图或需求已在原生界面中改变，请重新加载当前场景。");
                throw new Error("仿真地图或需求已改变，已停止接收当前场景命令。");
              }
              if (sceneConfig.endTime && state.simulationTime >= sceneConfig.endTime && (!state.paused || abstreetRuntime.get().status !== "ended")) {
                await controlCurrentSimulation(doc, "pause", {}, controller.signal);
                abstreetRuntime.update(runtime.runId, "ended");
              }
            }
            lastStateAt = Date.now();
          }
          if (visible.current && anchorDirty.current && ui.current.supported && ui.current.roadId !== null) {
            anchorDirty.current=false;
            const view = await controlCurrentSimulation(doc, "get_view_state", { roadId: ui.current.roadId }, controller.signal) as ViewState;
            if (!stopped && view.anchor) {
              const { x, y } = view.anchor;
              setAnchor(x >= 0 && y >= 0 && x <= view.width && y <= view.height ? { x: x / view.width, y: y / view.height } : null);
            }
          }
        }
      } catch (error) { if (!stopped) { setError(String(error)); if (!attached) abstreetRuntime.update(runtime.runId, "failed", String(error)); } }
      finally { if (!stopped) timer = setTimeout(() => { void sync(); }, attached ? visible.current ? 250 : 1500 : 200); }
    }
    void sync();
    return () => { stopped = true; controller.abort(); clearTimeout(timer); cleanupInput(); };
  }, [started, runtime.runId, runtime.scenarioId, resourceRun, sceneConfig]);
  useEffect(() => {
    if (!bridgeReady || city || !highwayOverview.current) return;
    const controller = new AbortController();
    void (async () => {
      const iframe = viewport.current?.querySelector("iframe");
      const deadline = Date.now() + 10000;
      while (iframe) {
        controller.signal.throwIfAborted();
        const view = await rawRequest.current("get_view_state", {}, controller.signal) as ViewState;
        if (Math.abs(view.width - iframe.clientWidth) < 2 && Math.abs(view.height - iframe.clientHeight) < 2) break;
        if (Date.now() > deadline) throw new Error("地图尺寸尚未更新，请点击全局重新适配。");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const value = await rawRequest.current("get_road_metrics", {}, controller.signal);
      const roads = (value as { roads: { roadId: number }[] }).roads;
      await rawRequest.current("fit_roads", { roadIds: roads.map(road => road.roadId) }, controller.signal);
    })().catch(error => { if (!controller.signal.aborted) setError(String(error)); });
    return () => controller.abort();
  }, [bridgeReady, city, size.width, size.height, safeTop, runtime.runId]);
  const control = async (action: string, params: Record<string, unknown> = {}) => {
    if (!bridgeReady || runtime.status === "loading" || runtime.status === "failed") { setError("场景尚未就绪，请等待加载或重试。"); return false; }
    if (runtime.status === "ended" && ["resume", "set_speed"].includes(action)) { setError("本轮演示已结束，请重新播放当前场景。"); return false; }
    if (action === "resume" && (localSumoRef.current || lastClosedSumoRef.current)) {
      // Exiting SUMO overlay before resuming A/B Street prevents native city cars from crossing SUMO-only signals
      closeLocalSumo();
    }
    setControlBusy(true);
    try {
      const data = await request(action, params);
      if (["pause", "resume", "set_speed"].includes(action)) setSimulation(data as SimulationState);
      setError("");
      return true;
    } catch (error) { setError(String(error)); }
    finally { setControlBusy(false); }
  };
  const startAnalysis = async () => {
    try {
      await releaseMitigation();
      if (!startCongestionAnalysis(sessionId)) setError("Agent 仍在执行或尚未准备好，请等待或停止当前任务后再开始。");
    } catch(error) {setError(String(error));}
  };
  useEffect(() => {
    if (task?.status === "failed" || task?.status === "cancelled") {
      active.current?.abort(); cameraVersion.current++;
      const doc = viewport.current?.querySelector("iframe")?.contentDocument;
      if (doc && ui.current.supported) void controlCurrentSimulation(doc, "cancel_camera").catch(() => {});
    }
  }, [task]);
  useEffect(() => {
    if (!receiving || !started) return;
    viewer.current ||= crypto.randomUUID();
    const receiver = viewer.current;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const unregister = (event?: Event) => {
      active.current?.abort();
      void executor.current?.cancel("接收窗口已关闭或切换会话，治理任务已取消并恢复。");
      void sumoExecutor.current?.cancel();
      if (sessionId) congestionStore.cancel(sessionId, "接收窗口已关闭或切换会话，检测已中止。");
      void fetch("/api/simulation-demo", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unregister", viewer: receiver, sessionId: sessionId ?? "", scenarioId: runtime.scenarioId, runId: runtime.runId, handoff: event ? undefined : pendingStart.current }) }).catch(() => {});
    };
    let executingId = "";
    window.addEventListener("pagehide", unregister);
    async function execute(command: { id: string; action: string; params: Record<string, unknown>; sessionId?: string; toolCallId?: string; scenarioId?: string; runId?: string; createdAt: number }) {
      executingId = command.id;
      const controller = new AbortController();
      active.current = controller;
      const signal = controller.signal;
      const detection = command.action === "detect_congestion";
      const mitigationCommand = (mitigationTools as readonly string[]).includes(command.action);
      const diagnose = command.action === "analyze_congestion_cause";
      const taskExecutor = sessionId && (diagnose ? command.params.engine !== "abstreet" : sumoExecutor.current?.isActiveFor(sessionId))
        ? sumoExecutor.current! : executor.current!;
      const cameraStart = cameraVersion.current;
      let ok = false;
      let result: unknown;
      let message = "";
      const deadline = setTimeout(() => controller.abort(new Error("浏览器执行超时。")), mitigationCommand ? ["evaluate_signal_plan","evaluate_mitigation_plan"].includes(command.action) ? 1250000 : 600000 : detection ? Math.max(1, command.createdAt + 300000 - Date.now()) : 65000);
      try {
        signal.throwIfAborted();
        if (!abstreetRuntime.matches(command)) throw new Error("请求属于已离开的场景或旧运行批次，请重新操作。");
        const capabilityError = scenarioActionReason(runtime.scenarioId, command.action);
        if (capabilityError) throw new Error(capabilityError);
        if (abstreetRuntime.get().status === "ended" && ["resume", "faster", "run_for", "run_until"].includes(command.action)) throw new Error("本轮高速演示已结束，请重新播放当前场景。");
        if (mitigationStore.recoveryRequired()) throw new Error("恢复未确认，请核查或明确重新初始化场景后再执行。");
        const advancesCity = ["resume", "faster", "run_for", "run_until", "set_speed"].includes(command.action);
        if (sessionId && sumoExecutor.current?.isActiveFor(sessionId) && (advancesCity || command.action === "set_native_ui")) throw new Error("SUMO 治理验证期间全城保持静帧，请先完成或取消任务。");
        if (detection) {
          if (!sessionId || command.sessionId !== sessionId || !command.toolCallId) throw new Error("检测请求会话不匹配。");
          await releaseMitigationRef.current();
          signal.throwIfAborted();
          const currentTask = congestionStore.get(sessionId);
          if (currentTask?.id !== command.toolCallId && !congestionStore.start(sessionId, command.toolCallId)) throw new Error("已有其他任务正在执行，请先完成或取消。");
          congestionStore.scope(sessionId, command.toolCallId, runtime.scenarioId, runtime.runId);
          if (congestionStore.get(sessionId)?.status !== "running") throw new Error("检测请求已结束或取消，请重新发起检测。");
        }
        if ((detection || advancesCity) && (localSumoRef.current || lastClosedSumoRef.current)) closeLocalSumo();
        if (mitigationCommand && (!sessionId || command.sessionId !== sessionId)) throw new Error("治理任务会话不匹配。");
        if (detection || mitigationCommand) {
          setError("");
          while (abstreetRuntime.get().status !== "ready") {
            signal.throwIfAborted();
            if (abstreetRuntime.get().status === "failed") throw new Error(abstreetRuntime.get().error);
            if (Date.now() - command.createdAt >= 180000) throw new Error("准备画面超过 180 秒：A/B Street 接口尚未就绪，请检查场景加载。");
            await new Promise(resolve => setTimeout(resolve, 250));
          }
        }
        const doc = viewport.current?.querySelector("iframe")?.contentDocument;
        if (!doc) throw new Error("当前仿真尚未加载。");
        const request = async (action: string, params?: Record<string, unknown>) => {
          if (!abstreetRuntime.matches(command)) throw new Error("运行批次已更换。");
          const startedAt = Date.now();
          if (detection) congestionStore.recordCall(sessionId!, command.toolCallId!, action, startedAt);
          try {
            const value = await controlCurrentSimulation(doc, action, cameraParams.current(action, params), signal);
            if (detection) congestionStore.recordCall(sessionId!, command.toolCallId!, action, startedAt, Date.now());
            return value;
          } catch (error) {
            if (detection) congestionStore.recordCall(sessionId!, command.toolCallId!, action, startedAt, Date.now(), String(error));
            throw error;
          }
        };
        if (detection && !ui.current.supported) {
          const state = await request("get_simulation_state") as SimulationState;
          if (!state.capabilities?.includes("traffic-pi-ui-v1")) throw new Error("当前仿真包尚未提供新版地图交互接口，请更新仿真包后重新打开。");
        }
        const detectionResult = congestionStore.get(sessionId)?.result;
        const linkedSource = command.action === "analyze_congestion_cause" ? mitigationStore.takeSource(sessionId!) : undefined;
        result = command.action === "analyze_congestion_cause" && (command.params.presetScenario === true)
          ? await scenario.current!.start(sessionId!, linkedSource?.roadId ?? command.params.roadId as number|undefined, command.toolCallId!, signal,
              linkedSource?.result ?? congestionStore.get(sessionId)?.result)
          : mitigationCommand ? await taskExecutor.execute(command.action,{ ...command.params, ...(diagnose && linkedSource ? { roadId: linkedSource.roadId } : {}) },sessionId!,command.toolCallId!,signal,linkedSource?.result ?? (detectionResult && abstreetRuntime.matches(detectionResult) ? detectionResult : undefined)) : detection ? await executeCongestion(request, (stage, text) => {
          if (stage === 3) setSelectedRoad(null);
          congestionStore.progress(sessionId!, command.toolCallId!, stage, text);
        }, signal, { showRoads: async roadIds => {
          if (cameraStart !== cameraVersion.current) return false;
          const startedAt = Date.now();
          congestionStore.recordCall(sessionId!, command.toolCallId!, "地图范围与道路聚焦", startedAt);
          try { const focused = await camera.current(roadIds, signal); congestionStore.recordCall(sessionId!, command.toolCallId!, "地图范围与道路聚焦", startedAt, Date.now()); return focused; }
          catch (error) { congestionStore.recordCall(sessionId!, command.toolCallId!, "地图范围与道路聚焦", startedAt, Date.now(), String(error)); throw error; }
        } }) : await request(command.action, command.params);
        if (!detection && command.action === "focus_on_road") { setSelectedRoad(command.params.roadId as number); setFollowing(true); }
        signal.throwIfAborted();
        if (!abstreetRuntime.matches(command)) throw new Error("运行批次已更换，已忽略旧结果。");
        if (result && typeof result === "object") result = { ...result, scenarioId: runtime.scenarioId, runId: runtime.runId, ...(detection ? { detectionId: command.toolCallId } : {}) };
        setError(""); ok = true;
      } catch (error) { message = error instanceof Error ? error.message : String(error); if (!stopped) setError(message); }
      finally { clearTimeout(deadline); executingId = ""; }
      if (stopped || signal.aborted) {
        if (detection && sessionId) congestionStore.cancel(sessionId, message || "检测已中止。");
        return;
      }
      try {
        const response = await fetch("/api/simulation-demo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ack", id: command.id, viewer: receiver, scenarioId: runtime.scenarioId, runId: runtime.runId, ok, result, error: message }) });
        if (!response.ok) throw new Error("检测确认失败或请求已过期，请重新检测。");
        if (detection) {
          if (ok) {
            congestionStore.result(sessionId!, command.toolCallId!, result as CongestionResult);
            congestionStore.progress(sessionId!, command.toolCallId!, 4, "地图标注完成，正在确认工具结果…");
          } else congestionStore.finish(sessionId!, command.toolCallId!, message);
        }
      } catch (error) {
        if (detection) congestionStore.finish(sessionId!, command.toolCallId!, String(error));
        if (mitigationCommand) {
          if (mitigationStore.get(sessionId)?.preset) await scenario.current?.cancel();
          else await taskExecutor.cancel("任务结果确认失败，已取消治理任务。");
        }
      }
    }
    async function poll() {
      try {
        if (document.visibilityState === "visible" || (sessionId && congestionStore.get(sessionId)?.status === "running") || mitigationStore.busy()) {
          const response = await fetch(`/api/simulation-demo?viewer=${receiver}&sessionId=${encodeURIComponent(sessionId ?? "")}&scenarioId=${encodeURIComponent(runtime.scenarioId)}&runId=${runtime.runId}`);
          if (response.ok) {
            const { command } = await response.json();
            if (!command && executingId) active.current?.abort(new Error("请求已取消或接收租约已失效。"));
            if (!stopped && command && pending.current !== command.id && pendingStart.current !== command.id) {
              pending.current = command.id;
              if (command.action === "start") {
                const reason = switchReasonRef.current(true);
                if (reason || !window.confirm("重新加载城市交通？当前场景进度将重置。")) {
                  void fetch("/api/simulation-demo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ack", id: command.id, viewer: receiver, scenarioId: runtime.scenarioId, runId: runtime.runId, ok: false, error: reason || "用户取消了场景重置。" }) });
                } else { pendingStart.current = command.id; void loadSceneRef.current(abstreetScenarios[0], true); }
              }
              else void execute(command);
            }
          }
        }
      } finally { if (!stopped) timer = setTimeout(() => { void poll().catch(() => {}); }, 1000); }
    }
    void poll().catch(() => {});
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener("pagehide", unregister); unregister(); };
  }, [receiving, started, sessionId, runtime.runId, runtime.scenarioId, closeLocalSumo]);
  useEffect(() => {
    const focusRoad = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; roadId: number; result?: CongestionResult }>).detail;
      if (detail.sessionId !== sessionId) return;
      if (!detail.result || !abstreetRuntime.matches(detail.result)) { setError("该道路结果属于其他场景或旧批次，请在当前场景重新检测。"); return; }
      if (task?.status === "running") { setError("正在检测，请等待检测结束后定位历史结果。"); return; }
      const doc = viewport.current?.querySelector("iframe")?.contentDocument;
      if (!doc) { setError("仿真尚未就绪，请等待加载后再次定位。"); return; }
      cameraVersion.current++;
      setViewResult(detail.result ?? null);
      setSelectedRoad(detail.roadId); setFollowing(true);
      void controlCurrentSimulation(doc, "focus_on_road", cameraParams.current("focus_on_road", { roadId: detail.roadId, smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches })).then(() => setError("")).catch(error => setError(String(error)));
    };
    window.addEventListener("traffic-focus-road", focusRoad);
    return () => window.removeEventListener("traffic-focus-road", focusRoad);
  }, [sessionId, task?.status, runtime.runId]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let resizeTimer: ReturnType<typeof setTimeout>;
    const observer = new ResizeObserver(([entry]) => {
      clearTimeout(resizeTimer);
      if (entry.contentRect.width && entry.contentRect.height) {
        const { width, height } = entry.contentRect;
        resizeTimer = setTimeout(() => setSize({ width, height }), 100);
      }
    });
    observer.observe(element);
    return () => { clearTimeout(resizeTimer); observer.disconnect(); };
  }, []);
  useEffect(() => {
    const element = hud.current;
    if (!element) { setSafeTop(12); return; }
    const observer = new ResizeObserver(() => setSafeTop(element.offsetTop + element.offsetHeight + 12));
    observer.observe(element);
    return () => observer.disconnect();
  }, [nativeUi]);
  useEffect(() => { if (open) setStarted(true); }, [open]);

  const notice = error && <div className={styles.error} role={temporaryNotice ? "status" : "alert"}><span>{error}</span><button type="button" onClick={() => setError("")} aria-label="关闭提示">×</button></div>;
  const standaloneUrl = abstreetUrl(sceneConfig, true) + (sessionId ? `&session=${encodeURIComponent(sessionId)}` : "");

  return <>
    <section inert={!open} aria-hidden={!open} className={styles.workspace} data-highway-analysis={showHighwayAnalysis || undefined} aria-label="交通仿真工作台">
      <div className={styles.scenarioBar}>
        <div className={styles.scenarioSwitch} role="group" aria-label="交通场景切换">{abstreetScenarios.map(item => <button key={item.id} type="button" aria-pressed={runtime.scenarioId === item.id} disabled={runtime.status === "loading"} onClick={() => { if (item.id !== runtime.scenarioId) selectScene(item); }}><span aria-hidden="true">{item.category === "urban" ? "▦" : "⇄"}</span>{item.label}</button>)}</div>
        {!showHighwayAnalysis && <>
          <div className={styles.scenarioStatus}>
            <strong>{sceneConfig.name}</strong>
            <div className={styles.scenarioStatusLine}>
              {mitigationStore.switchBlocked() ? <>
                <span className={styles.mitigationStatus} role="status">{mitigationStore.recoveryRequired() ? "恢复待确认" : "治理中"}</span>
                <button type="button" aria-label="查看治理详情" onClick={() => { if (sessionId) mitigationStore.panel(sessionId, true); if (!mitigation?.preset) onViewResults(); }}>查看</button>
                <button type="button" aria-label="取消治理任务" onClick={cancelMitigation}>取消</button>
                {mitigationStore.recoveryRequired() && <button type="button" disabled={agentBusy || controlBusy || runtime.status === "loading"} onClick={() => { if (window.confirm("无法确认原状态已恢复。是否丢弃当前状态并重新初始化本场景？这不是恢复原状态。")) void loadSceneRef.current(sceneConfig, false, true).catch(error => setError(String(error))); }}>重新初始化</button>}
              </> : <span role="status">{runtime.status === "ready" ? simulation?.paused ? "已暂停" : "运行中" : runtime.status === "ended" ? "本轮演示已结束" : runtime.status === "failed" ? "加载失败" : "正在加载地图与车辆需求…"} · 批次 {runtime.runId.slice(0,8) || "准备中"}</span>}
            </div>
          </div>
          <button type="button" disabled={runtime.status === "loading"} onClick={() => selectScene(sceneConfig)}>{runtime.status === "ended" ? "重新播放当前场景" : "重新加载"}</button>
          {city && (
            <button
              type="button"
              aria-pressed={paramsDrawerOpen}
              onClick={() => setParamsDrawerOpen((v) => !v)}
              title="唤起 SUMO 参数调优控制台（非阻塞，不遮挡查看地图）"
            >
              ⚙ SUMO 参数配置
            </button>
          )}
          <TrafficReportButton key={`${sessionId}:${runtime.runId}`} sessionId={sessionId} scenario={sceneConfig} runId={runtime.runId} active={open} />
        </>}
      </div>
      <div ref={viewport} className={styles.viewport} inert={showHighwayAnalysis} aria-hidden={showHighwayAnalysis || undefined}>
        {!showHighwayAnalysis && notice}
        {runtime.status === "failed" && <div className={styles.loadNotice} role="alert"><strong>场景加载失败</strong><p>{runtime.error}</p><button type="button" onClick={() => selectScene(sceneConfig)}>重试</button><button type="button" onClick={() => selectScene(abstreetScenarios[0])}>重新加载城市交通</button></div>}
        {runtime.status === "failed" && sceneConfig.snapshot && !fullInitialization && <button type="button" className={styles.fullInitialization} onClick={()=>{setFullInitialization(true);void loadSceneRef.current(sceneConfig).catch(error=>setError(String(error)));}}>使用较慢的完整初始化（仍从08:00开始）</button>}
        {started && !!runtime.runId && resourceRun === runtime.runId && runtime.status !== "failed" && <iframe key={runtime.runId} title="本地交通仿真" src={simulationUrl} allow="fullscreen" style={{ visibility:bridgeReady?"visible":"hidden", width: size.width / scale, height: size.height / scale, transform: `scale(${scale})`, transformOrigin: "top left" }} />}
        {bridgeReady && city && !nativeUi && (showSignalMarkers || !!subnetworkIntersections?.length) && (
          <AbstreetSignalMarkers
            camera={mapCamera}
            viewport={size}
            markers={surfaceSignalMarkers}
            liveStopBars={liveStopBars}
            subnetworkIntersections={subnetworkIntersections}
            selectedIntersectionId={selectedObject?.kind === "intersection" ? selectedObject.id : null}
            onSelectIntersection={(intersectionId) => {
              showObject("intersection", intersectionId);
            }}
          />
        )}
        {city && (
          <SumoParamsDrawer
            open={paramsDrawerOpen}
            params={paramsStore.params}
            activePresetId={paramsStore.activePresetId}
            customPresets={paramsStore.customPresets}
            entryRoads={localSumo?.entryRoads ?? []}
            subnetworkRoads={lastSubnetworkRoads}
            previousRun={previousRunSnap}
            currentRun={currentRunSnap}
            busy={localSumoBusy}
            canRerun={Boolean(bridgeReady && (lastSumoTarget.current || selectedObject))}
            mcpNotice={mcpParamNotice}
            onClose={() => setParamsDrawerOpen(false)}
            onApplyAndRerun={handleApplyParamsAndRerun}
            onSavePreset={handleSaveCustomPreset}
            onDeletePreset={handleDeleteCustomPreset}
          />
        )}
        {!nativeUi && <>
          <div ref={hud} className={styles.mapHud} data-twin={twinVisible}>
          {twinVisible && sumoSubnetwork && <section className={styles.twinCapsule} aria-label="数字孪生接管胶囊">
            <div><strong><i aria-hidden="true" />{twinStep}</strong>
              <div className={styles.twinBadges}>
                <span>SUMO {sumoSubnetwork.hops}跳子网</span>
                <span>{sumoSubnetwork.nodes.length} 路口 / {sumoSubnetwork.roads.length} 路段</span>
                {twinMeta ? <><span>{twinMeta.models.join(" × ")} 双模沙盒（{twinMeta.runCount}轮 · 等效 {twinMeta.equivalentSimSeconds}s）</span>
                  <span>{twinMeta.autoWidenedFromHops ? `⚡ 自动扩圈 ${twinMeta.autoWidenedFromHops}→${twinMeta.hops}跳` : twinMeta.constrainedExitCount ? "含下游回溢门控" : "下游门控 · 无受约束出口"}</span></> : <span>{localSumo ? "同起点双轮回放" : "正在执行反事实快筛"}</span>}
              </div>
            </div>
            {onInspectTwin && <button type="button" onClick={() => { setSumoPlaying(false); onInspectTwin({ subnetwork: sumoSubnetwork, result: localSumo, round: sumoRound, tSec: sumoClockRef.current, taskId: localSumo ? replayTaskId.current : mitigation?.id }); }}>↗ 2.5D 画布</button>}
          </section>}
          <section className={styles.sceneControls} data-compact={twinVisible} aria-label="场景与时间控制">
            <small>A/B Street · 本地仿真实例</small><strong>{sceneConfig.name}</strong>
            <div className={styles.clock}><time>{clockSeconds!==undefined ? new Date(clockSeconds * 1000).toISOString().slice(11, 19) : "--:--:--"}</time><span>{twinVisible ? "已暂停" : mitigation?.observationPaused ? "已暂停观察" : simulation ? simulation.busy ? "任务推进中 · 5×" : scenePaused ? "已暂停" : "运行中" : "场景加载中"}</span></div>
            <div className={styles.controlRow}><button type="button" disabled={!bridgeReady || controlBusy || mitigationBusy || localSumoBusy} onClick={() => void control(scenePaused ? "resume" : "pause")}>{scenePaused ? "▶ 继续" : "Ⅱ 暂停"}</button>
              <label>速度<select aria-label="仿真速度" disabled={!bridgeReady || controlBusy || mitigationBusy} value={simulation?.speedMultiplier ?? 1} onChange={event => void control("set_speed", { speedMultiplier: Number(event.target.value) })}>{[1,5,30,3600].map(speed => <option key={speed} value={speed}>{speed}×</option>)}</select></label></div>
            <small>{bridgeReady ? "控制已就绪" : "等待仿真接口就绪"}</small>
          </section>
          {city ? (
            !hideMapTaskHud && (
              <TrafficWorkflow task={latestTask} onStart={startAnalysis} onView={()=>{if(sessionId)mitigationStore.panel(sessionId,true);if(!mitigation?.preset)onViewResults();}} onCancel={latestTask === mitigation ? cancelMitigation : () => { if (sessionId) congestionStore.cancel(sessionId, "用户已取消检测。"); }} />
            )
          ) : <section className={styles.sceneControls} aria-label="高速演示说明"><small>典型高速演示 · 合成路网与需求</small><strong>双向三车道 · 匝道汇入与驶出</strong><p>车辆由 A/B Street 实际运行。08:00 起以 1× 播放，需求持续至 08:32；不提供城市信号优化。</p></section>}
          {!hideMapTaskHud && (
          <section className={styles.overview} aria-label="当前任务概览">{!city ? <><small>高速运行概览</small><strong>{runtime.status === "ended" ? "本轮演示已结束" : simulation?.paused ? "已暂停" : bridgeReady ? "车辆运行中" : "准备高速场景"}</strong><span>主线直行 · 匝道汇入 · 驶出</span><span>固定需求 · 种子 42</span><small>本轮 {runtime.runId.slice(0,8)}</small></> : <><small>当前任务概览</small>{latestTask===mitigation && mitigation ? <><strong>{mitigation.round??(mitigation.kind==="reroute"?"路径诱导":mitigation.kind==="departure_delay"?"需求管控":mitigation.kind==="entrance_metering"?"入口控流":"拥堵溯源与治理")}</strong><span>目标道路 {mitigation.targetRoadId??"待确定"} · 路口 {mitigation.context?.intersectionId??"待确定"}</span><span>{mitigation.preset?mitigation.message:!mitigationBusy?"本轮采集已结束":mitigation.kind==="entrance_metering"?mitigation.meteringError??(mitigation.meteringStatus?`${mitigation.meteringStatus.state} · 放行 ${mitigation.meteringStatus.admittedVehicles} · 豁免 ${mitigation.meteringStatus.exemptVehicles} · 上游排队 ${mitigation.meteringStatus.upstreamQueue} · 保护${mitigation.meteringStatus.protection?"中":"关闭"} · 采样 ${mitigation.meteringStatus.simulationTime.toFixed(1)}s`:"等待控流状态"):mitigation.kind && mitigation.kind!=="signal_timing"?`实际改道 ${mitigation.demandStatus?.reroutedVehicles??0} 辆 · 延后 ${mitigation.demandStatus?.postponedVehicles??0} 辆 · 仍等待 ${mitigation.demandStatus?.pendingVehicles??0} 辆`:mitigation.status==="awaiting_selection"?"已暂停，等待选择治理方案":mitigation.signalError??(mitigation.liveSignal?`相位 ${mitigation.liveSignal.currentStage+1} · 剩余 ${mitigation.liveSignal.stageRemainingSeconds?.toFixed(1)??"未提供"}s`:"等待信号状态")}</span>{!mitigation.preset && mitigation.planApplied && <small>{mitigation.engineMode === "sumo" ? "已保存本地 SUMO 配置 · 全城未改动" : "新方案已生效 · 已核对"}</small>}{mitigation.observations.at(-1) && <span>{mitigation.preset?"模型排队":"当前排队"} {mitigation.observations.at(-1)?.approaches.find(a=>a.roadId===mitigation.targetRoadId)?.queueVehicles??"未提供"} 辆 · {!mitigation.preset && mitigation.round && `${mitigation.round}通过 ${Math.max(0,(mitigation.observations.at(-1)?.approaches.find(a=>a.roadId===mitigation.targetRoadId)?.passedVehicles??0)-(mitigation.observations[0]?.approaches.find(a=>a.roadId===mitigation.targetRoadId)?.passedVehicles??0))} 辆 · `}{mitigation.preset?"模型时刻":"采样"} {mitigation.observations.at(-1)!.simulationTime.toFixed(0)}s</span>}<button type="button" onClick={()=>{if(sessionId)mitigationStore.panel(sessionId,true);if(!mitigation?.preset)onViewResults();}}>查看治理详情</button><button type="button" disabled={!mitigation.targetRoadId} onClick={()=>{taskAutoFollow.current=true;setFollowing(true);void (mitigation.preset || mitigation.kind && mitigation.kind!=="signal_timing"?focus(mitigation.targetRoadId!):focusSignal()).catch(error=>setError(String(error)));}}>定位目标道路</button></> : <><strong>{result ? `${result.roads.length} 处排队道路` : task?.status === "running" ? "正在采集与分析" : "暂无检测结果"}</strong>
            {result ? <><span>道路 {roadIndex >= 0 ? roadIndex + 1 : "—"} / {result.roads.length} · 样本 {result.sampledRoadCount} 条</span><small>采集于 {new Date(result.metricsCollectedAt).toLocaleTimeString()}</small>{viewResult && viewResult.metricsCollectedAt !== task?.result?.metricsCollectedAt && <button type="button" onClick={() => { setViewResult(null); setSelectedRoad(null); }}>历史检测 · 返回最新</button>}{!result.roads.length && <span>当前未发现符合筛选条件的道路</span>}{result.roads.length > 0 && <button type="button" onClick={() => { setFollowing(true); void focus(road?.roadId ?? result.roads[0].roadId).catch(error => setError(String(error))); }}>定位当前道路</button>}</> : <span>通过对话或技能卡片开始分析</span>}
            {result && <div className={styles.overviewActions}><button type="button" onClick={onViewResults}>查看分析结果</button></div>}</>}
          </>}</section>
          )}
          </div>
          {latestTask===mitigation && mitigationApproach && anchor ? <ObjectDetails label="溯源道路详情" title={mitigationApproach.name && mitigationApproach.name!=="???"?mitigationApproach.name:`道路 ${mitigationApproach.roadId}`} subtitle={`道路 ${mitigationApproach.roadId} → 路口 ${mitigationApproach.toIntersectionId}`} anchor={{x:anchor.x*size.width,y:anchor.y*size.height}} bounds={size} safeTop={safeTop} onClose={()=>setSelectedRoad(null)}>
            <p>{mitigation?.preset?"推演排队":"采集排队"} {mitigationApproach.queueVehicles} 辆 · 路口等待 {mitigationApproach.waitingAtIntersection} 辆</p>
            <p>当前累计等待 {mitigationApproach.currentWaitingSeconds.toFixed(1)} 车辆秒 · 下游最大占用 {(mitigationApproach.downstreamOccupancy*100).toFixed(0)}%</p>
            <p>{mitigation?.preset?"模型时刻":"采集仿真时刻"} {mitigation!.context!.simulationTime.toFixed(0)} 秒</p><p>{mitigation!.evidence || mitigation!.message}</p>
            <button type="button" onClick={()=>{if(sessionId)mitigationStore.panel(sessionId,true);if(!mitigation?.preset)onViewResults();}}>查看溯源与方案</button>
          </ObjectDetails> : road && anchor && <ObjectDetails label="道路详情" title={road.name && road.name !== "???" ? road.name : `道路 ${road.roadId}`} subtitle={`道路 ${road.roadId} · ${roadIndex + 1} / ${result!.roads.length}`} anchor={{ x: anchor.x * size.width, y: anchor.y * size.height }} bounds={size} safeTop={safeTop} onClose={() => setSelectedRoad(null)}>
            <span className={styles.severity} data-level={road.level}>{road.level === "critical" ? "红色" : road.level === "severe" ? "橙色" : "黄色"} · {congestionCategory(road)}</span>
            <dl><div><dt>排队车辆</dt><dd>{road.queueVehicles} 辆</dd></div><div><dt>平均车速</dt><dd>{road.meanVehicleSpeedKph.toFixed(1)} km/h</dd></div><div><dt>平均累计延误</dt><dd>{Number.isFinite(road.meanVehicleDelaySeconds) ? `${road.meanVehicleDelaySeconds!.toFixed(1)} 秒` : "未提供"}</dd></div><div><dt>车辆流量</dt><dd>{Number.isFinite((road as {flowVehiclesPerHour?: number}).flowVehiclesPerHour) ? `${(road as {flowVehiclesPerHour?: number}).flowVehiclesPerHour} 辆/小时` : "未提供"}</dd></div></dl>
            <small>采集于 {new Date(result!.metricsCollectedAt).toLocaleTimeString()} · 历史行程平均车速，非瞬时测速 · 接口样本 {result!.sampledRoadCount} 条道路</small>
            <button type="button" disabled={mitigationBusy || localSumoBusy || task?.status==="running"} onClick={()=>{if(!startMitigation(sessionId,road.roadId,undefined,result))setError("Agent 正忙，请等待当前任务结束后重试。");}}>⚡ SUMO 拥堵溯源与方案推演</button>
            <details><summary>更多推演方式</summary>
              <button type="button" disabled={!bridgeReady || !city || mitigationBusy || localSumoBusy || task?.status==="running"} onClick={() => void runLocalSumo({ roadId: road.roadId, strategy: "auto" })}>{localSumoBusy ? "SUMO 求解中…" : "单策略极速试跑（跳过多模快筛）"}</button>
              <small>预设参数模型；不修改真实配时。</small><button type="button" disabled={mitigationBusy || task?.status==="running"} onClick={()=>{if(!startMitigation(sessionId,road.roadId,undefined,result,true))setError("Agent 正忙，请等待后重试。");}}>预设模型推演</button>
            </details>
            <div className={styles.roadNavigation}><button type="button" disabled={roadIndex <= 0 || task?.status === "running"} onClick={() => { setFollowing(true); void focus(result!.roads[roadIndex - 1].roadId).catch(error => setError(String(error))); }}>← 上一处</button><button type="button" disabled={roadIndex >= result!.roads.length - 1 || task?.status === "running"} onClick={() => { setFollowing(true); void focus(result!.roads[roadIndex + 1].roadId).catch(error => setError(String(error))); }}>下一处 →</button></div>
          </ObjectDetails>}
        </>}
        {showMitigation && mitigation && <MitigationPanel agentBusy={agentBusy} task={mitigation} replayRound={localSumo && replayTaskId.current === mitigation.id ? sumoRound : undefined} replayClock={sumoClockSec} onRestoreReplay={canRestoreReplay ? restoreSumoPlayback : undefined} targets={mitigation.preset?undefined:result?.roads.map(r=>({roadId:r.roadId,name:r.name}))} onTarget={async roadId=>{
          if (mitigation.engineMode === "sumo") await sumoExecutor.current?.cancel();
          else await executor.current?.cancel("已改选目标，旧候选已作废并恢复任务起点。");
          if (mitigationStore.recoveryRequired()) throw new Error("恢复未确认，不能更换目标。");
          if(!startMitigation(sessionId,roadId,undefined,mitigation.sourceDetection ?? result,mitigation.preset === true))throw new Error("Agent 正忙，请等待回答结束后重新选择目标。");
        }} onEntry={async entryId=>{if(!sessionId || !executor.current)throw new Error("当前会话不可用。");await executor.current.selectEntry(sessionId,entryId);}} onDemandPreview={candidateId=>{
          if(!sessionId || mitigation.preset || mitigation.engineMode === "sumo" || !mitigationBusy)return;
          void (async()=>{
            const candidate=mitigation.candidates.find(c=>c.id===candidateId);
            if(mitigation.meteringEntries)await request("mitigation_metering_preview",{leaseId:mitigation.id});
            if(mitigation.candidates.some(c=>c.kind==="reroute" || c.kind==="departure_delay"))await request("mitigation_demand_preview",{leaseId:mitigation.id});
            if(candidate)await request(candidate.kind==="entrance_metering"?"mitigation_metering_preview":"mitigation_demand_preview",{candidateId,leaseId:mitigation.id});
            if(mitigationStore.get(sessionId)?.id!==mitigation.id || mitigationStore.get(sessionId)?.status!=="awaiting_selection")return;
            mitigationStore.update(sessionId,mitigation.id,{demandPreviewId:candidateId});
            const roads=[...new Set([...(candidate?.kind==="entrance_metering"?candidate.affectedRoadIds??[]:[]),...(candidate?.originalRoadIds??[]),...(candidate?.alternativeRoadIds??[]),...(mitigation.targetRoadId===undefined?[]:[mitigation.targetRoadId])])];
            if(candidate && roads.length){interruptCamera();await request("fit_roads",{roadIds:roads,smooth:!window.matchMedia("(prefers-reduced-motion: reduce)").matches});}
          })().catch(error=>setError(String(error)));
        }} onPreview={stage=>{
          if(!sessionId || mitigation.preset || mitigation.engineMode === "sumo" || !mitigationBusy || !mitigation.context?.signal)return;
          mitigationStore.update(sessionId,mitigation.id,{previewStage:stage});
          void request("set_signal_visualization",{enabled:true,intersectionId:mitigation.context.intersectionId,previewStage:stage,leaseId:mitigation.id}).catch(error=>setError(String(error)));
          const road=stage===undefined?undefined:mitigation.originalPlan?.stages[stage]?.movements.find(movement=>!movement.crosswalk)?.fromRoadId;
          if(road!==undefined){interruptCamera();void focus(road).catch(error=>setError(String(error)));}
        }} onFocus={roadId=>{interruptCamera();void focus(roadId).catch(error=>setError(String(error)));}} onPause={()=>{
          if(sessionId)mitigationStore.update(sessionId,mitigation.id,{pauseRequested:!mitigation.pauseRequested});
        }} onClose={()=>sessionId&&mitigationStore.panel(sessionId,false)} onChoose={chooseMitigation} onCancel={cancelMitigation} />}
        {open && localSumo && (
          <LocalSumoPlaybackBar
            result={localSumo}
            loading={localSumoBusy}
            round={sumoRound}
            clockSec={sumoClockSec}
            playing={sumoPlaying}
            loop={sumoLoop}
            speed={sumoSpeed}
            onRoundChange={setSumoRound}
            onClockChange={(sec) => {
              setSumoPlaying(false);
              sumoClockRef.current = sec;
              setSumoClockSec(sec);
              pushSumoOverlayAt(localSumo, sumoRound, sec, true);
            }}
            onTogglePlay={() => {
              const dur = localSumo.playback.durationSeconds || 300;
              if (!sumoPlaying && sumoClockRef.current >= dur - 0.05) {
                sumoClockRef.current = 0;
                setSumoClockSec(0);
              }
              setSumoPlaying((v) => !v);
            }}
            onToggleLoop={setSumoLoop}
            onSpeedChange={setSumoSpeed}
            onRerunStrategy={(strategy) => {
              const target = lastSumoTarget.current ?? { roadId: localSumo.targetRoadId ?? undefined, intersectionId: localSumo.centerIntersectionId, hops: localSumo.hops as 1 | 2 | 3 };
              void runLocalSumo({ ...target, strategy });
            }}
            onHopsChange={(nextHops) => {
              const target = lastSumoTarget.current ?? { roadId: localSumo.targetRoadId ?? undefined, intersectionId: localSumo.centerIntersectionId };
              void runLocalSumo({ ...target, hops: nextHops, strategy: localSumo.strategy });
            }}
            autoGuessSignals={signalStore.autoGuessEnabled}
            onToggleAutoGuess={mitigationBusy ? undefined : (enabled) => {
              void handleToggleAutoGuess(enabled).catch((err) => setError(err instanceof Error ? err.message : String(err)));
            }}
            onSelectIntersection={(intersectionId) => {
              interruptCamera();
              void rawRequest.current("focus_on_intersection", { intersectionId, smooth: true }).catch(() => {});
              showObject("intersection", intersectionId);
            }}
            onOpenGovernancePanel={() => {
              if (sessionId) mitigationStore.panel(sessionId, true);
              onViewResults();
            }}
            onFocusSubnetwork={() => {
              if (localSumo.subnetworkRoadIds.length) {
                interruptCamera();
                void rawRequest.current("fit_roads", { roadIds: localSumo.subnetworkRoadIds, smooth: true }).catch(() => {});
              }
            }}
            onClose={dismissSumoPlayback}
          />
        )}
        <div className={styles.viewActions} aria-label="地图操作">
          {nativeUi ? <button type="button" onClick={() => { void control("set_native_ui", { enabled: false }).then(ok => { if (ok) setNativeUi(false); }); }}>返回统一界面</button> : <>
            <button type="button" disabled={!bridgeReady} onClick={() => { interruptCamera(); void control("zoom_view", { factor: 1.4 }); }} aria-label="放大地图">＋</button>
            <button type="button" disabled={!bridgeReady} onClick={() => { interruptCamera(); void control("zoom_view", { factor: 1 / 1.4 }); }} aria-label="缩小地图">−</button>
            <button type="button" disabled={!bridgeReady} onClick={() => { interruptCamera(); highwayOverview.current = true; void (async () => {
              if (city) await control("global_view", { smooth: !window.matchMedia("(prefers-reduced-motion: reduce)").matches });
              else try { const data = await request("get_road_metrics") as {roads:{roadId:number}[]}; await control("fit_roads", {roadIds:data.roads.map(road=>road.roadId)}); } catch(error) {setError(String(error));}
            })(); }}>全局</button>
            <button type="button" aria-pressed={following} disabled={!bridgeReady || (!result?.roads.length && !mitigation?.targetRoadId)} onClick={() => { taskAutoFollow.current=true; setFollowing(true); void (latestTask===mitigation && mitigation?.context?.signal && !mitigation.preset && (!mitigation.kind || mitigation.kind==="signal_timing") ? focusSignal() : focus(latestTask===mitigation && mitigation?.targetRoadId!==undefined ? mitigation.targetRoadId : road?.roadId ?? result!.roads[0].roadId)).catch(error => setError(String(error))); }}>跟随任务</button>
            {city && (
              <button
                type="button"
                aria-pressed={showSignalMarkers}
                disabled={!bridgeReady}
                onClick={() => setShowSignalMarkers((v) => !v)}
                title="在地图表面显示/隐藏红绿灯标识（含 OSM 原生、自动补灯与自定义信号灯）"
              >
                🚦 灯标
              </button>
            )}
          </>}
        </div>
        <div className={styles.moreActions}>
          <a href={standaloneUrl} target="_blank" rel="noopener noreferrer">独立打开</a>
          <button type="button" onClick={async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { setError("当前浏览器无法切换全屏，可使用独立打开。"); } }}>切换全屏</button>
        </div>
      </div>
      {showHighwayAnalysis && <HighwayAnalysisWorkspace notice={notice} />}
      <footer className={styles.footer}>
        <span>{city ? "轻量需求 · 80,004人 / 160,008行程 · 30%人员完整行程链 · 种子42 · 公交计划不变" : "Traffic Pi 合成路网与需求 · A/B Street v0.3.49 · 车辆供给至 08:32"}</span>
        {showHighwayAnalysis && <a className={styles.standaloneLink} href={standaloneUrl} target="_blank" rel="noopener noreferrer">独立打开仿真</a>}
        <span>无任务时离开自动暂停 · 返回恢复</span>
      </footer>
    </section>
    {open && !showHighwayAnalysis && selectedObject && !mitigationBusy && (
      <SimulationObjectPanel
        object={selectedObject}
        request={objectRequest}
        onSelect={showObject}
        onLocalSumo={city ? (target) => void runLocalSumo(target) : undefined}
        localSumoBusy={localSumoBusy}
        signalOverride={
          selectedObject.kind === "intersection"
            ? signalStore.junctions[String(selectedObject.id)] ?? null
            : null
        }
        solvedSignalConfig={
          selectedObject.kind === "intersection"
            ? localSumo?.signalConfigs?.find((c) => c.intersectionId === selectedObject.id) ?? null
            : null
        }
        autoGuessSignals={signalStore.autoGuessEnabled}
        liveSignalCountdown={
          selectedObject.kind === "intersection" && localSumo
            ? getAllTlsCountdowns(localSumo, sumoRound, sumoClockSec).find(
                (t) => t.intersectionId === selectedObject.id,
              ) ?? null
            : null
        }
        onSaveSignal={city ? handleSaveSignal : undefined}
        onResetSignal={city ? handleResetSignal : undefined}
        onClose={() => {
          objectVersion.current++;
          setSelectedObject(null);
          window.dispatchEvent(new Event("traffic-close-object"));
        }}
      />
    )}
  </>;
}
