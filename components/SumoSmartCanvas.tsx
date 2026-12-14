"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import {
  fetchSumoMacroNetwork,
  sendSumoLiveCommand,
  solveSumoCanvasSubnetwork,
  startSumoLiveSession,
} from "@/lib/sumo-canvas-client";
import {
  buildLanePolylineMap,
  interpolateVehicles,
  resolveFramePair,
} from "@/lib/sumo-interpolator";
import {
  buildGroundGrid,
  buildJunctionsGeoJson,
  buildMicroGeoJsons,
  createBaseMapStyle,
  THEME_PALETTES,
} from "@/lib/sumo-map-style";
import { buildRoadSurfaces } from "@/lib/sumo-road-surfaces";
import type {
  InterpolatedVehicle,
  SumoCanvasFrame,
  SumoCanvasSolveResult,
  SumoCanvasStrategy,
  SumoCanvasTheme,
  SumoMacroNetwork,
  SumoMicroGeometry,
} from "@/lib/sumo-canvas-types";
import { projectLocalSumoCanvasFrame } from "@/lib/local-sumo";
import type { LocalSumoFrame, LocalSumoResult, LocalSumoSubnetwork, SumoReplayJump, SumoTwinInspection } from "@/lib/local-sumo";
import { mitigationStore, useMitigationTask } from "@/lib/mitigation-store";
import { trafficResultStore } from "@/lib/traffic-results";
import { summarizeComparisonKpis } from "@/lib/traffic-visuals";
import type { TrafficScenario } from "@/lib/traffic-scenarios";
import { drawSumoVehicleOverlay, hitVehicle, vehicleStatus, VEHICLE_STATUS, type OverlayDrawInput, type VehicleHitTarget } from "./SumoVehicleOverlay";
import { MitigationPanel } from "./MitigationPanel";
import { TrafficReportButton } from "./TrafficReportButton";
import styles from "./SumoSmartCanvas.module.css";

const SCENARIO_OPTIONS = [
  { id: "nanjing_south_ride_hailing", label: "南京南站 · 真实 OSM 路网" },
  { id: "four_intersections", label: "四交叉口 · 经典微观路网" },
] as const;

type CanvasSolve = Omit<SumoCanvasSolveResult, "strategy"> & { strategy: LocalSumoResult["strategy"] };

function projectTwin(subnetwork: LocalSumoSubnetwork, result: LocalSumoResult | null) {
  const [x0, y0, x1, y1] = subnetwork.bounds;
  // shortcut: the bridge exports local XY; use a schematic 渝中 anchor until the export supplies GPS bounds.
  const [west, south, east, north] = subnetwork.gpsBounds ?? [106.514, 29.535, 106.591, 29.579];
  const lat = (south + north) / 2, lon = (west + east) / 2;
  let dy = 1 / 111320, dx = dy / Math.cos(lat * Math.PI / 180);
  if (subnetwork.gpsBounds) {
    dx = (east - west) / Math.max(1, x1 - x0);
    dy = (north - south) / Math.max(1, y1 - y0);
  } else {
    const scale = Math.min(1, (east - west) / Math.max(dx * (x1 - x0), 1e-12), (north - south) / Math.max(dy * (y1 - y0), 1e-12));
    dx *= scale; dy *= scale;
  }
  const p = result?.canvasProjection ?? { x0: (x0 + x1) / 2, y0: (y0 + y1) / 2, lon, lat, dx, dy };
  const project = (x: number, y: number): [number, number] => [p.lon + (x - p.x0) * p.dx, p.lat + (p.y0 - y) * p.dy];
  const [w, n] = project(x0, y0), [e, s] = project(x1, y1);
  const centerNode = subnetwork.nodes.find(node => node.id === subnetwork.centerIntersectionId);
  const micro = result?.canvasMicroGeometry;
  const center = result?.canvasCenter ?? micro?.center ?? (centerNode ? project(centerNode.x, centerNode.y) : [p.lon, p.lat]);
  const scenarioId = "abstreet_chongqing";
  const networkFingerprint = `${subnetwork.map}:${subnetwork.centerIntersectionId}:${subnetwork.hops}`;
  const centerJunctionId = `n_${subnetwork.centerIntersectionId}`;
  const lengths = new Map(micro?.lanes.map(lane => [lane.id, lane.length]));
  const edgeCoords = new Map(micro?.lanes.map(lane => [lane.edgeId, lane.coords]));
  const compiledEdges = new Set(micro?.subnetworkEdgeIds);
  const junctions = new Map(micro?.junctionPolygons.map(junction => [junction.id, junction]));
  const macro: SumoMacroNetwork = {
    ok: true, scenarioId, networkFingerprint, center,
    scenarioName: "重庆渝中 · A/B Street 数字孪生", defaultCenterJunctionId: centerJunctionId,
    crs: "WGS84", synthetic: !subnetwork.gpsBounds, zoom: 16, bounds: micro?.bounds ?? [w, s, e, n],
    roads: { type: "FeatureCollection", features: subnetwork.roads.filter(road => road.centerPoints.length > 1).flatMap(road => {
      const coords = road.centerPoints.map(([x, y]) => project(x, y));
      return (["f", "b"] as const).flatMap(dir => {
        const forward = dir === "f";
        const edgeId = `r_${road.id}_${dir}`;
        const lanes = forward ? road.fwdLanes : road.backLanes;
        if (!lanes || (micro && !compiledEdges.has(edgeId))) return [];
        return [{
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates: edgeCoords.get(edgeId) ?? (forward ? coords : [...coords].reverse()) },
          properties: { edgeId, roadId: road.id, name: road.name, lanes, speedLimitMps: road.speedLimitMps, oneWay: !road.fwdLanes || !road.backLanes, roadType: "local", lengthMeters: road.lengthMeters, fromJunction: `n_${forward ? road.srcI : road.dstI}`, toJunction: `n_${forward ? road.dstI : road.srcI}`, congestion: Math.min(1, (forward ? road.fwdQueue : road.backQueue) / 20) },
        }];
      });
    }) },
    junctions: subnetwork.nodes.map(node => {
      const id = `n_${node.id}`;
      const junction = junctions.get(id);
      const [lon, lat] = junction ? [junction.lon, junction.lat] : project(node.x, node.y);
      return { id, lon, lat, signalized: junction?.signalized ?? node.signalized, degree: 0, name: `路口 ${node.id}` };
    }),
    buildings: result?.canvasBuildings ?? { type: "FeatureCollection", features: [] },
  };
  if (!result) return { macro, solve: null };
  const projectFrame = (frame: LocalSumoFrame) => projectLocalSumoCanvasFrame(frame, project, lengths, result.canvasStopLineStateIndices);
  const solve: CanvasSolve = {
    ...result, schemaVersion: 2, scenarioId, networkFingerprint, centerJunctionId,
    targetEdgeId: macro.roads.features.find(road => road.properties.roadId === result.targetRoadId
      && road.properties.toJunction === centerJunctionId)?.properties.edgeId
      ?? macro.roads.features.find(road => road.properties.roadId === result.targetRoadId)?.properties.edgeId ?? null,
    availableStrategies: [], signalsMeta: result.canvasSignalsMeta ?? [],
    subnetworkStats: { ...result.subnetworkStats, edgeCount: result.subnetworkStats.roadCount },
    microGeometry: micro ?? { center, bounds: macro.bounds, subnetworkEdgeIds: [], junctionPolygons: [], lanes: [], turnArcs: [], stopLines: [] },
    playback: { ...result.playback, baselineFrames: result.playback.baselineFrames.map(projectFrame), candidateFrames: result.playback.candidateFrames.map(projectFrame) },
  };
  return { macro, solve };
}

type PlaybackMode = "batch" | "live";

type Props = {
  active: boolean;
  twin?: SumoTwinInspection | null;
  sessionId: string | null;
  onViewResults: () => void;
  onBrowseScenarios: () => void;
};

export function SumoSmartCanvas({ active, sessionId, onViewResults, onBrowseScenarios, twin }: Props) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const savedCamera = useRef<{ center: [number, number]; zoom: number; pitch: number; bearing: number } | null>(null);
  const pendingOverlay = useRef<OverlayDrawInput | null>(null);
  const pointerIds = useRef(new Set<number>());
  const wheelUntil = useRef(0);
  const layersRef = useRef<HTMLDivElement>(null);
  const layersButtonRef = useRef<HTMLButtonElement>(null);
  const layersPanelId = useId();
  const hitTargets = useRef<VehicleHitTarget[]>([]);
  const followedVehicleId = useRef<string | null>(null);
  const orbitRef = useRef(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [orbiting, setOrbiting] = useState(false);
  const [telemetry, setTelemetry] = useState<{ vehicle: InterpolatedVehicle; present: boolean } | null>(null);

  const stopOrbit = useCallback(() => {
    if (!orbitRef.current) return;
    orbitRef.current = false;
    setOrbiting(false);
  }, []);

  const stopFollowing = useCallback(() => {
    followedVehicleId.current = null;
    setTelemetry(null);
  }, []);

  useEffect(() => {
    if (!active) return;
    const closeOutside = (event: PointerEvent) => {
      if (!layersRef.current?.contains(event.target as Node)) setLayersOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (layersOpen) layersButtonRef.current?.focus();
      setLayersOpen(false);
      stopOrbit();
      stopFollowing();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [active, layersOpen, stopFollowing, stopOrbit]);

  const [scenarioId, setScenarioId] = useState<string>("nanjing_south_ride_hailing");
  const [theme, setTheme] = useState<SumoCanvasTheme>("dark");
  const [pitch25d, setPitch25d] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const [fineRoads, setFineRoads] = useState(false);
  const [showOsmUnderlay, setShowOsmUnderlay] = useState(false);
  const [hops, setHops] = useState<1 | 2 | 3>(2);
  const [strategy, setStrategy] = useState<SumoCanvasStrategy>("auto");
  const [boxSelectMode, setBoxSelectMode] = useState(false);
  const [boxDrag, setBoxDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);

  const [scenarioMacro, setMacro] = useState<SumoMacroNetwork | null>(null);
  const twinSubnetwork = twin?.subnetwork, twinResult = twin?.result;
  const projectedTwin = useMemo(() => twinSubnetwork ? projectTwin(twinSubnetwork, twinResult ?? null) : null, [twinSubnetwork, twinResult]);
  const macro = projectedTwin?.macro ?? scenarioMacro;
  const osmUnderlay = showOsmUnderlay && !(twin ? macro?.synthetic : scenarioId === "four_intersections");
  const [macroLoading, setMacroLoading] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const autoSolvedScenarioRef = useRef<string>("");

  const [scenarioSolve, setSolveResult] = useState<SumoCanvasSolveResult | null>(null);
  const solveResult = projectedTwin ? projectedTwin.solve : scenarioSolve;
  const [solving, setSolving] = useState(false);
  const [error, setError] = useState("");

  // Dual playback state: batch (fast solve 0->300s) vs live (libsumo stepping)
  const [mode, setMode] = useState<PlaybackMode>("batch");
  const [round, setRound] = useState<"baseline" | "candidate">("candidate");
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [clockSec, setClockSec] = useState(0);

  // Live mode state
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [liveGeometry, setLiveGeometry] = useState<SumoMicroGeometry | null>(null);
  const [livePrevFrame, setLivePrevFrame] = useState<SumoCanvasFrame | null>(null);
  const [liveCurrFrame, setLiveCurrFrame] = useState<SumoCanvasFrame | null>(null);
  const liveFrameReceivedAtRef = useRef<number>(0);
  const liveSseRef = useRef<EventSource | null>(null);
  const liveSessionIdRef = useRef<string | null>(null);
  liveSessionIdRef.current = liveSessionId;

  // Refs for 60 FPS loop without React re-render overhead
  const clockRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef(2);
  const modeRef = useRef<PlaybackMode>("batch");
  const roundRef = useRef<"baseline" | "candidate">("candidate");
  const themeRef = useRef<SumoCanvasTheme>("dark");
  const solveResultRef = useRef<CanvasSolve | null>(null);
  const liveGeomRef = useRef<SumoMicroGeometry | null>(null);
  const livePrevRef = useRef<SumoCanvasFrame | null>(null);
  const liveCurrRef = useRef<SumoCanvasFrame | null>(null);
  const lastHeatIndexRef = useRef<string>("");

  playingRef.current = playing;
  speedRef.current = speed;
  modeRef.current = mode;
  roundRef.current = round;
  themeRef.current = theme;
  solveResultRef.current = solveResult;
  liveGeomRef.current = liveGeometry;
  livePrevRef.current = livePrevFrame;
  liveCurrRef.current = liveCurrFrame;

  const activeMicroGeometry = mode === "live" ? liveGeometry : solveResult?.microGeometry ?? null;
  const roadSurfaces = useMemo(() => {
    if (!fineRoads || !activeMicroGeometry) return null;
    const roads = buildRoadSurfaces(activeMicroGeometry);
    const count = roads.surfaces.features.length;
    return count > 0 && count === activeMicroGeometry.lanes.length ? roads : null;
  }, [fineRoads, activeMicroGeometry]);

  const { lanePolylines, laneLengths } = useMemo(() => {
    const polylines = buildLanePolylineMap(activeMicroGeometry);
    const lengths = new Map<string, number>();
    for (const lane of activeMicroGeometry?.lanes ?? []) {
      lengths.set(lane.id, lane.length);
    }
    return { lanePolylines: polylines, laneLengths: lengths };
  }, [activeMicroGeometry]);

  const lanePolylinesRef = useRef(lanePolylines);
  const laneLengthsRef = useRef(laneLengths);
  lanePolylinesRef.current = lanePolylines;
  laneLengthsRef.current = laneLengths;

  const stopLiveSession = useCallback(async () => {
    if (liveSseRef.current) {
      liveSseRef.current.close();
      liveSseRef.current = null;
    }
    const sid = liveSessionIdRef.current;
    setLiveSessionId(null);
    if (sid) {
      await sendSumoLiveCommand(sid, { action: "stop" }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!twin) return;
    void stopLiveSession();
    setMode("batch");
    setBoxSelectMode(false);
    setPlaying(false);
    setRound(twin.round);
    clockRef.current = twin.tSec;
    setClockSec(twin.tSec);
  }, [twin, stopLiveSession]);

  useEffect(() => {
    const duration = twin?.result?.playback.durationSeconds;
    if (!active || duration === undefined) return;
    const jump = (event: Event) => {
      const detail = (event as CustomEvent<SumoReplayJump>).detail;
      if (!detail || (detail.taskId && detail.taskId !== twin?.taskId) || (detail.round !== "candidate" && detail.round !== "baseline")) return;
      if (detail.tSec === undefined) {
        detail.focus = false;
        detail.tSec = clockRef.current;
      }
      const sec = detail.tSec;
      if (!Number.isFinite(sec)) return;
      clockRef.current = Math.max(0, Math.min(sec, duration));
      setClockSec(clockRef.current);
      setRound(detail.round);
      setPlaying(false);
      if (detail.focus !== false && projectedTwin) {
        stopOrbit();
        stopFollowing();
        mapRef.current?.flyTo({ center: projectedTwin.macro.center, zoom: 18, duration: 450 });
      }
    };
    // Resolve a round-only jump against the visible playhead before the background map receives it.
    window.addEventListener("traffic-sumo-replay-jump", jump, true);
    return () => window.removeEventListener("traffic-sumo-replay-jump", jump, true);
  }, [active, twin, projectedTwin, stopFollowing, stopOrbit]);

  useEffect(() => {
    if (active && twin?.result) window.dispatchEvent(new CustomEvent<SumoReplayJump>("traffic-sumo-replay-position", {
      detail: { round, tSec: clockRef.current, taskId: twin.taskId },
    }));
  }, [active, twin, round, clockSec]);

  // Load macro network when scenario changes
  useEffect(() => {
    if (twin) { setMacroLoading(false); return; }
    let cancelled = false;
    const controller = new AbortController();
    autoSolvedScenarioRef.current = "";
    setMacro(null);
    setMacroLoading(true);
    setError("");
    void stopLiveSession();
    setMode("batch");
    setSolveResult(null);
    setPlaying(false);
    setClockSec(0);
    clockRef.current = 0;

    void fetchSumoMacroNetwork(scenarioId, controller.signal)
      .then((data) => {
        if (cancelled) return;
        setMacro(data);
      })
      .catch((err) => {
        if (!cancelled && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setMacroLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [scenarioId, stopLiveSession, twin]);

  // Helper to apply/refresh all vector layers onto MapLibre instance
  const syncMapLayers = useCallback(
    (
      map: MapLibreMap,
      macroData: SumoMacroNetwork | null,
      microData: SumoMicroGeometry | null,
      activeTheme: SumoCanvasTheme,
      buildingsVisible: boolean,
    ) => {
      const palette = THEME_PALETTES[activeTheme];
      const emptyFc = { type: "FeatureCollection" as const, features: [] };

      const upsertSource = (id: string, data: unknown, attribution?: string) => {
        const existing = map.getSource(id) as GeoJSONSource | undefined;
        if (existing) {
          existing.setData(data as GeoJSON.GeoJSON);
        } else {
          map.addSource(id, {
            type: "geojson",
            data: data as GeoJSON.GeoJSON,
            ...(attribution ? { attribution } : {}),
          });
        }
      };

      const roadsData = macroData?.roads ?? emptyFc;
      const junctionsData = buildJunctionsGeoJson(macroData);
      const buildingsData = macroData?.buildings ?? emptyFc;
      const microJsons = buildMicroGeoJsons(microData);
      const latitude = microData?.center[1] ?? macroData?.center[1] ?? 0;
      const pixelsPerMeterAt18 = 512 * 2 ** 18 / (40075017 * Math.cos(latitude * Math.PI / 180));
      const widthAt = (zoom: number): ExpressionSpecification =>
        ["*", ["get", "width"], pixelsPerMeterAt18 * 2 ** (zoom - 18)];
      const laneWidth = (extra: number): ExpressionSpecification => ["interpolate", ["exponential", 2], ["zoom"],
        13.8, ["+", ["max", 1.1, widthAt(13.8)], extra], 15, ["+", widthAt(15), extra], 20.5, ["+", widthAt(20.5), extra]];

      upsertSource("canvas-ground-grid", buildGroundGrid(macroData?.bounds ?? microData?.bounds));
      if (!map.getLayer("canvas-ground-grid")) {
        map.addLayer({ id: "canvas-ground-grid", type: "line", source: "canvas-ground-grid",
          paint: { "line-color": palette.landGrid, "line-opacity": palette.landGridOpacity, "line-width": 1 } });
      }

      const osmAttr = macroData && !macroData.synthetic && macroData.scenarioId !== "abstreet_chongqing" ? "© OpenStreetMap contributors" : undefined;
      upsertSource("macro-roads", roadsData, osmAttr);
      upsertSource("macro-junctions", junctionsData);
      upsertSource("city-buildings", buildingsData, osmAttr);
      upsertSource("micro-subzone-box", microJsons.subzoneBox);
      upsertSource("micro-junctions", microJsons.junctionPolygons);
      upsertSource("micro-lanes", microJsons.lanes);
      upsertSource("micro-road-surfaces", roadSurfaces?.surfaces ?? emptyFc);
      upsertSource("micro-lane-dividers", roadSurfaces?.dividers ?? microJsons.laneDividers);
      upsertSource("micro-lane-edges", roadSurfaces?.edges ?? microJsons.laneEdges);
      upsertSource("micro-center-medians", microJsons.centerMedians);
      upsertSource("micro-turn-arcs", microJsons.turnArcs);

      // 1. 2.5D translucent building white-model extrusions
      if (!map.getLayer("city-buildings-3d")) {
        map.addLayer({ id: "city-buildings-outline", type: "line", source: "city-buildings", minzoom: 14,
          layout: { visibility: buildingsVisible ? "visible" : "none" },
          paint: { "line-color": palette.buildingRoofLine, "line-width": 0.7 } });
        map.addLayer({
          id: "city-buildings-3d",
          type: "fill-extrusion",
          source: "city-buildings",
          minzoom: 12.5,
          layout: { visibility: buildingsVisible ? "visible" : "none" },
          paint: {
            "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "height"], 18],
              10, palette.buildingLow, 50, palette.buildingHigh],
            "fill-extrusion-height": ["coalesce", ["get", "height"], 18],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": palette.buildingOpacity,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }

      // 2. Macro/Meso road casing
      if (!map.getLayer("macro-roads-casing")) {
        map.addLayer({
          id: "macro-roads-casing",
          type: "line",
          source: "macro-roads",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.roadCasing,
            "line-width": [
              "interpolate",
              ["exponential", 1.7],
              ["zoom"],
              12,
              3,
              15,
              ["*", ["coalesce", ["get", "lanes"], 2], 3.4],
              18,
              ["*", ["coalesce", ["get", "lanes"], 2], 14],
            ],
          },
        });
      }

      // 3. Macro/Meso congestion gradient thermal ribbon
      if (!map.getLayer("macro-roads-heat")) {
        map.addLayer({
          id: "macro-roads-heat",
          type: "line",
          source: "macro-roads",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": [
              "interpolate",
              ["linear"],
              ["coalesce", ["get", "congestion"], 0.15],
              0.0,
              "#4e8075",
              0.35,
              "#567e9c",
              0.6,
              "#b9874a",
              0.85,
              "#bc5965",
            ],
            "line-width": [
              "interpolate",
              ["exponential", 1.7],
              ["zoom"],
              12,
              2.2,
              15,
              ["*", ["coalesce", ["get", "lanes"], 2], 2.5],
              17.5,
              ["*", ["coalesce", ["get", "lanes"], 2], 7],
            ],
          },
        });
      }

      const hasAsphalt: ExpressionSpecification = ["in", ["get", "edgeId"], ["literal", microData?.subnetworkEdgeIds ?? []]];
      map.setPaintProperty("macro-roads-casing", "line-opacity", ["interpolate", ["linear"], ["zoom"],
        13.8, 0.9, 15.4, ["case", hasAsphalt, 0.06, 0.9], 17, ["case", hasAsphalt, 0, 0.9]]);
      map.setPaintProperty("macro-roads-heat", "line-opacity", ["interpolate", ["linear"], ["zoom"],
        13.8, 0.92, 15.4, ["case", hasAsphalt, 0.12, 0.92], 17, ["case", hasAsphalt, 0, 0.92]]);

      // 4. Hit target for clicking any road
      if (!map.getLayer("macro-roads-hit")) {
        map.addLayer({
          id: "macro-roads-hit",
          type: "line",
          source: "macro-roads",
          paint: {
            "line-color": "#38bdf8",
            "line-width": 16,
            "line-opacity": 0.01,
          },
        });
      }

      // 5. Meso subnetwork highlight box
      if (!map.getLayer("micro-subzone-outline")) {
        map.addLayer({
          id: "micro-subzone-outline",
          type: "line",
          source: "micro-subzone-box",
          paint: {
            "line-color": palette.subnetworkHalo,
            "line-width": 1.4,
            "line-opacity": 0.38,
          },
        });
      }

      // 6. Micro junction asphalt polygons (Zoom 15.5–20)
      if (!map.getLayer("micro-junctions-asphalt")) {
        map.addLayer({ id: "micro-junctions-sidewalk", type: "line", source: "micro-junctions", minzoom: 13.8,
          layout: { "line-join": "round" },
          paint: { "line-color": palette.sidewalk, "line-width": ["interpolate", ["linear"], ["zoom"], 13.8, 3, 19, 11] } });
        map.addLayer({
          id: "micro-junctions-asphalt",
          type: "fill",
          source: "micro-junctions",
          minzoom: 13.8,
          paint: {
            "fill-color": palette.asphalt,
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13.8, 0.74, 15.4, 1],
          },
        });
      }

      // 7. Micro individual lanes with real width scaling
      if (!map.getLayer("micro-lanes-asphalt")) {
        map.addLayer({ id: "micro-lanes-sidewalk", type: "line", source: "micro-lanes", minzoom: 13.8,
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: { "line-color": palette.sidewalk, "line-width": laneWidth(4) } }, "micro-junctions-sidewalk");
        map.addLayer({ id: "micro-lanes-curb", type: "line", source: "micro-lanes", minzoom: 13.8,
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: { "line-color": palette.roadCasing, "line-width": laneWidth(1.7), "line-opacity": 0.85 } }, "micro-junctions-asphalt");
        map.addLayer({
          id: "micro-lanes-asphalt",
          type: "line",
          source: "micro-lanes",
          minzoom: 13.8,
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-color": palette.asphalt,
            "line-width": laneWidth(0.25),
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.8, 0.74, 15.4, 1],
          },
        });
      }
      map.setPaintProperty("micro-lanes-sidewalk", "line-width", laneWidth(4));
      map.setPaintProperty("micro-lanes-curb", "line-width", laneWidth(1.7));
      map.setPaintProperty("micro-lanes-asphalt", "line-width", laneWidth(0.25));
      if (!map.getLayer("micro-road-surfaces")) {
        map.addLayer({ id: "micro-road-surfaces", type: "fill", source: "micro-road-surfaces", minzoom: 13.8,
          paint: { "fill-color": palette.asphalt, "fill-antialias": false,
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13.8, 0.74, 15.4, 1] } });
      }

      // 8. Micro internal turn connection arcs
      if (!map.getLayer("micro-turn-arcs-line")) {
        map.addLayer({
          id: "micro-turn-arcs-line",
          type: "line",
          source: "micro-turn-arcs",
          minzoom: 16.5,
          paint: {
            "line-color": palette.turnArc,
            "line-width": 1.3,
            "line-dasharray": [2, 2],
          },
        });
      }

      for (const id of ["micro-lanes-asphalt", "micro-turn-arcs-line", "canvas-ground-grid"]) {
        map.setLayoutProperty(id, "visibility", roadSurfaces ? "none" : "visible");
      }

      // 9. Micro crisp white dashed lane dividers
      if (!map.getLayer("micro-lane-dividers-line")) {
        map.addLayer({
          id: "micro-lane-dividers-line",
          type: "line",
          source: "micro-lane-dividers",
          minzoom: 14.8,
          paint: {
            "line-color": palette.laneDivider,
            "line-width": ["interpolate", ["linear"], ["zoom"], 14.8, 0.55, 19, 1.4],
            "line-dasharray": [4, 4],
          },
        });
      }
      if (!map.getLayer("micro-lane-edges-line")) {
        map.addLayer({ id: "micro-lane-edges-line", type: "line", source: "micro-lane-edges", minzoom: 14.8,
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: { "line-color": palette.laneDivider,
            "line-width": ["interpolate", ["linear"], ["zoom"], 14.8, 0.55, 19, 1.25] } });
      }
      map.setPaintProperty("micro-lane-edges-line", "line-offset", roadSurfaces ? 0 : ["interpolate", ["exponential", 2], ["zoom"],
        14.8, ["*", ["get", "side"], 0.46, widthAt(14.8)], 20.5, ["*", ["get", "side"], 0.46, widthAt(20.5)]]);

      for (const [side, sign] of [["l", -1], ["r", 1]] as const) {
        const id = `micro-center-yellow-${side}`;
        if (!map.getLayer(id)) {
          map.addLayer({ id, type: "line", source: "micro-center-medians", minzoom: 15,
            layout: { "line-join": "round" },
            paint: { "line-color": palette.centerYellow,
              "line-width": ["interpolate", ["exponential", 2], ["zoom"], 15, 0.6, 20.5, 2.6],
              "line-offset": ["interpolate", ["exponential", 2], ["zoom"], 15, sign * 0.65, 20.5, sign * 2.8] } });
        }
      }

      // 10. Macro/Meso junction & signal nodes
      if (!map.getLayer("macro-junctions-dots")) {
        map.addLayer({
          id: "macro-junctions-dots",
          type: "circle",
          source: "macro-junctions",
          paint: {
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              12,
              ["case", ["==", ["get", "signalized"], 1], 4.5, 2.2],
              16,
              ["case", ["==", ["get", "signalized"], 1], 7.5, 4.5],
              18,
              ["case", ["==", ["get", "signalized"], 1], 4, 2.5],
            ],
            "circle-color": [
              "case",
              ["==", ["get", "signalized"], 1],
              palette.signalDot,
              palette.junctionDot,
            ],
            "circle-stroke-color": palette.bg,
            "circle-stroke-width": 1.5,
            "circle-opacity": ["interpolate", ["linear"], ["zoom"], 16.5, 0.95, 17.5, 0.25],
          },
        });
      }
    },
    [roadSurfaces],
  );

  // Trigger a fast 1-3s dual-round solve
  const runSolve = useCallback(
    async (opts: {
      centerJunctionId?: string;
      targetEdgeId?: string;
      bbox?: [number, number, number, number];
      overrideStrategy?: SumoCanvasStrategy;
      overrideHops?: 1 | 2 | 3;
    }) => {
      if (twin) return;
      stopOrbit();
      stopFollowing();
      await stopLiveSession();
      setMode("batch");
      setSolving(true);
      setError("");
      setPlaying(false);

      const usedHops = opts.overrideHops ?? hops;
      const usedStrategy = opts.overrideStrategy ?? strategy;

      try {
        const res = await solveSumoCanvasSubnetwork({
          source: {
            kind: "sumo_scenario",
            scenarioId,
            ...(opts.centerJunctionId ? { centerJunctionId: opts.centerJunctionId } : {}),
            ...(opts.targetEdgeId ? { targetEdgeId: opts.targetEdgeId } : {}),
            ...(opts.bbox ? { bbox: opts.bbox } : {}),
          },
          params: {
            scope: {
              hops: usedHops,
              durationSeconds: 300,
              sampleStepSeconds: 5,
              frameStepSeconds: 1,
              seed: 42,
            },
            mitigation: {
              strategy: usedStrategy,
            },
          },
        });

        setSolveResult(res);
        setRound("candidate");
        clockRef.current = 0;
        setClockSec(0);
        setPlaying(true);

        // Smoothly fly into Meso/Micro subzone view
        const map = mapRef.current;
        if (map && res.microGeometry.bounds.length === 4) {
          const [w, s, e, n] = res.microGeometry.bounds;
          map.fitBounds(
            [
              [w, s],
              [e, n],
            ],
            { padding: 70, maxZoom: 17.6, pitch: pitch25d ? 48 : 0, duration: 750 },
          );
        }

        // Seamless integration with existing right-hand MitigationPanel, SignalControlDetails & TrafficReportButton
        if (sessionId) {
          const taskId = `sumo-canvas-${Date.now()}`;
          const completedTask = {
            sessionId,
            id: taskId,
            scenarioId: `sumo-canvas:${res.scenarioId}`,
            runId: taskId,
            definition: {
              kind: "mitigation" as const,
              title: `SUMO ${res.hops}跳智慧画布验证`,
              steps: ["确认目标", "拥堵溯源", "选择方案", "原状态验证", "治理方案验证", "效果对比"],
            },
            status: "completed" as const,
            stage: 5,
            startedAt: Date.now() - Math.round(res.elapsedMs),
            endedAt: Date.now(),
            stageTimes: { 0: Date.now() },
            calls: [
              {
                id: taskId,
                name: "sumo_canvas_solve",
                kind: "internal" as const,
                startedAt: Date.now() - Math.round(res.elapsedMs),
                endedAt: Date.now(),
              },
            ],
            kind: res.strategy,
            targetRoadId: res.targetRoadId ?? undefined,
            context: {
              roadId: res.targetRoadId ?? 0,
              roadName: res.targetRoadName,
              intersectionId:
                res.signalPlan?.intersectionId ??
                res.comparison.selected.intersectionId ??
                1,
              targetStages: [0],
              endpoints: [],
              approaches: res.comparison.baselineSamples[0]?.approaches ?? [],
              signal: res.signalPlan ?? null,
              simulationTime: res.comparison.startTime,
              map: res.scenarioId,
              scene: `sumo-${res.hops}hop`,
              randomSeed: 42,
            },
            originalPlan: res.signalPlan ?? null,
            liveSignal: res.signalPlan ?? null,
            candidates: [res.comparison.selected],
            selectedId: res.comparison.selected.id,
            decision: "keep" as const,
            evidence: res.strategyDescription,
            message: res.comparison.message,
            observations: res.comparison.baselineSamples,
            baselineSamples: res.comparison.baselineSamples,
            candidateSamples: res.comparison.candidateSamples,
            comparison: res.comparison,
            panelOpen: true,
            approvalVersion: 1,
          };

          mitigationStore.publishExternal(sessionId, completedTask);

          trafficResultStore.add(sessionId, {
            id: taskId,
            scenarioId: `sumo-canvas:${res.scenarioId}`,
            runId: taskId,
            type: "evaluate_mitigation_plan",
            title: `SUMO ${res.hops}跳精仿 · ${res.targetRoadName}`,
            receivedAt: Date.now(),
            toolName: "sumo_canvas_solve",
            simulationTime: res.comparison.startTime,
            unread: true,
            data: {
              type: "traffic-pi-mitigation",
              taskId,
              status: "completed",
              kind: res.strategy,
              roadId: res.targetRoadId,
              simulationTime: res.comparison.startTime,
              message: res.comparison.message,
              evidence: res.strategyDescription,
              comparison: res.comparison,
            },
          });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSolving(false);
      }
    },
    [hops, pitch25d, scenarioId, sessionId, stopFollowing, stopLiveSession, stopOrbit, strategy, twin],
  );

  const runSolveRef = useRef(runSolve);
  runSolveRef.current = runSolve;
  const boxSelectModeRef = useRef(boxSelectMode);
  boxSelectModeRef.current = boxSelectMode;

  // Initialize / recreate MapLibre instance when theme or OSM underlay changes
  useEffect(() => {
    let disposed = false;
    let removeCameraListeners: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    setMapReady(false);

    void import("maplibre-gl").then((maplibre) => {
      if (disposed || !mapContainerRef.current) return;
      maplibre.setWorkerUrl("/api/maplibre/maplibre-gl-worker.mjs");

      const camera = savedCamera.current;

      mapRef.current?.remove();

      const map = new maplibre.Map({
        container: mapContainerRef.current,
        center: camera?.center ?? macro?.center ?? [118.7985, 31.9688],
        zoom: camera?.zoom ?? macro?.zoom ?? 14.2,
        pitch: camera?.pitch ?? (pitch25d ? 48 : 0),
        bearing: camera?.bearing ?? 0,
        maxZoom: 20.5,
        minZoom: 11,
        style: createBaseMapStyle(theme, { showOsmUnderlay: osmUnderlay }),
      });
      mapRef.current = map;
      map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");

      observer = new ResizeObserver(() => map.resize());
      observer.observe(mapContainerRef.current);

      const mapElement = map.getContainer();
      const mapCanvas = map.getCanvas();
      mapCanvas.setAttribute("aria-label", "智慧交通仿真地图：按 Enter 跟随画面中心的车辆");
      const followAt = (x: number, y: number) => {
        const picked = hitVehicle(hitTargets.current, x, y);
        if (!picked) return false;
        stopOrbit();
        map.stop();
        followedVehicleId.current = picked.id;
        setTelemetry({ vehicle: picked.vehicle, present: true });
        return true;
      };
      const onMapKey = (event: KeyboardEvent) => {
        if (event.key === "Enter" && !boxSelectModeRef.current && followAt(mapCanvas.clientWidth / 2, mapCanvas.clientHeight / 2)) {
          event.preventDefault();
        } else if (event.key.startsWith("Arrow")) {
          stopOrbit();
          stopFollowing();
        }
      };
      mapCanvas.addEventListener("keydown", onMapKey);
      const onWheel = () => {
        wheelUntil.current = performance.now() + 150;
        stopOrbit();
      };
      const onPointerDown = (event: PointerEvent) => {
        pointerIds.current.add(event.pointerId);
        stopOrbit();
      };
      const onPointerEnd = (event: PointerEvent) => pointerIds.current.delete(event.pointerId);
      const clearPointers = () => pointerIds.current.clear();
      mapElement.addEventListener("wheel", onWheel, { capture: true, passive: true });
      mapElement.addEventListener("touchstart", stopOrbit, { capture: true, passive: true });
      mapElement.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("pointerup", onPointerEnd, true);
      window.addEventListener("pointercancel", onPointerEnd, true);
      window.addEventListener("blur", clearPointers);
      const onNavigation = (event: Event) => {
        if (event.target instanceof Element && event.target.closest(".maplibregl-ctrl-group")) {
          stopOrbit();
          stopFollowing();
        }
      };
      mapElement.addEventListener("click", onNavigation, true);
      removeCameraListeners = () => {
        mapCanvas.removeEventListener("keydown", onMapKey);
        mapElement.removeEventListener("wheel", onWheel, true);
        mapElement.removeEventListener("touchstart", stopOrbit, true);
        mapElement.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("pointerup", onPointerEnd, true);
        window.removeEventListener("pointercancel", onPointerEnd, true);
        window.removeEventListener("blur", clearPointers);
        clearPointers();
        mapElement.removeEventListener("click", onNavigation, true);
      };
      map.on("dragstart", () => {
        stopOrbit();
        stopFollowing();
      });
      map.on("rotate", (event) => {
        if (event.originalEvent) stopOrbit();
      });
      map.on("pitch", (event) => {
        if (event.originalEvent) setPitch25d(map.getPitch() > 0);
      });

      map.on("load", () => {
        if (disposed) return;
        map.setLight({ anchor: "viewport", color: theme === "dark" ? "#dbeafe" : "#ffffff",
          intensity: theme === "dark" ? 0.55 : 0.45, position: [1.25, 210, 42] });
        syncMapLayers(map, macro, activeMicroGeometry, theme, showBuildings);
        if (!camera && macro?.bounds && !twin) {
          map.fitBounds(
            [
              [macro.bounds[0], macro.bounds[1]],
              [macro.bounds[2], macro.bounds[3]],
            ],
            { padding: 36, pitch: pitch25d ? 48 : 0, duration: 0 },
          );
        }
        setMapReady(true);
      });

      map.on("render", () => {
        const input = pendingOverlay.current;
        if (input?.map === map) {
          pendingOverlay.current = null;
          hitTargets.current = drawSumoVehicleOverlay(input);
        }
      });

      map.on("mousemove", (e) => {
        if (boxSelectModeRef.current) {
          map.getCanvas().style.cursor = "crosshair";
          return;
        }
        if (hitVehicle(hitTargets.current, e.point.x, e.point.y)) {
          map.getCanvas().style.cursor = "pointer";
          return;
        }
        const layers = ["macro-junctions-dots", "macro-roads-hit"].filter((id) =>
          Boolean(map.getLayer(id)),
        );
        if (!layers.length) return;
        const hits = map.queryRenderedFeatures(e.point, { layers });
        map.getCanvas().style.cursor = hits.length ? "pointer" : "";
      });

      map.on("click", (e) => {
        if (boxSelectModeRef.current) return;
        if (followAt(e.point.x, e.point.y)) return;
        const layers = ["macro-junctions-dots", "macro-roads-hit"].filter((id) =>
          Boolean(map.getLayer(id)),
        );
        if (!layers.length) return;
        const hits = map.queryRenderedFeatures(e.point, { layers });
        const hit = hits[0];
        if (!hit?.properties) return;
        if (hit.layer.id === "macro-junctions-dots") {
          const jid = String(hit.properties.id ?? "");
          if (jid) void runSolveRef.current({ centerJunctionId: jid });
        } else if (hit.layer.id === "macro-roads-hit") {
          const edgeId = String(hit.properties.edgeId ?? "");
          const toJunction = String(hit.properties.toJunction ?? "");
          if (edgeId) {
            void runSolveRef.current({
              targetEdgeId: edgeId,
              ...(toJunction ? { centerJunctionId: toJunction } : {}),
            });
          }
        }
      });
    });

    return () => {
      disposed = true;
      observer?.disconnect();
      removeCameraListeners?.();
      hitTargets.current = [];
      pendingOverlay.current = null;
      const map = mapRef.current;
      if (map) {
        const center = map.getCenter();
        savedCamera.current = { center: [center.lng, center.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
        map.remove();
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, osmUnderlay, stopFollowing, stopOrbit]);

  // Sync macro/micro data onto existing map instance without rebuilding map
  const framedBounds = useRef<SumoMacroNetwork["bounds"] | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    syncMapLayers(map, macro, activeMicroGeometry, theme, showBuildings);
    if (macro?.bounds && !projectedTwin && !activeMicroGeometry && framedBounds.current !== macro.bounds) {
      framedBounds.current = macro.bounds;
      map.fitBounds(
        [
          [macro.bounds[0], macro.bounds[1]],
          [macro.bounds[2], macro.bounds[3]],
        ],
        { padding: 36, pitch: pitch25d ? 48 : 0, duration: 500 },
      );
    }
    // Pitch controls work on the existing camera, not on the bounds/data sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [macro, activeMicroGeometry, mapReady, syncMapLayers, theme, showBuildings, projectedTwin]);

  const twinBounds = projectedTwin?.macro.bounds;
  useEffect(() => {
    const map = mapRef.current;
    if (!active || !mapReady || !map || !twinBounds || framedBounds.current === twinBounds) return;
    framedBounds.current = twinBounds;
    const [w, s, e, n] = twinBounds;
    map.resize();
    map.fitBounds([[w, s], [e, n]], { padding: 72, maxZoom: 18.2, pitch: pitch25d ? 48 : 0, bearing: -18, duration: 500 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, mapReady, twinBounds]);

  // Resize map when workspace pane becomes visible
  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => mapRef.current?.resize());
    }
  }, [active]);

  // Toggle 2.5D buildings visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer("city-buildings-3d")) return;
    for (const id of ["city-buildings-3d", "city-buildings-outline"]) {
      map.setLayoutProperty(id, "visibility", showBuildings ? "visible" : "none");
    }
  }, [showBuildings, mapReady]);

  // Auto-solve default junction once macro loads so user sees live vehicles immediately
  useEffect(() => {
    if (!active || !macro || !mapReady || projectedTwin || macro.scenarioId !== scenarioId) return;
    if (autoSolvedScenarioRef.current === macro.scenarioId) return;
    autoSolvedScenarioRef.current = macro.scenarioId;
    if (macro.defaultCenterJunctionId) {
      void runSolve({ centerJunctionId: macro.defaultCenterJunctionId });
    }
  }, [active, macro, mapReady, projectedTwin, scenarioId, runSolve]);

  // 60 FPS animation loop (drives smooth interpolation & macro road heat updates)
  useEffect(() => {
    if (!active) return;
    let rafId = 0;
    let lastTs = performance.now();
    let lastUiSync = 0;
    let lastTelemetrySync = 0;

    const tick = (now: number) => {
      const dtSec = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;

      const map = mapRef.current;
      const canvas = canvasRef.current;
      const m = modeRef.current;
      const sr = solveResultRef.current;

      if (m === "batch" && sr) {
        const duration = sr.playback.durationSeconds || 300;
        if (playingRef.current) {
          clockRef.current += dtSec * speedRef.current;
          if (clockRef.current > duration) {
            clockRef.current = 0;
          }
          if (now - lastUiSync > 90) {
            lastUiSync = now;
            setClockSec(clockRef.current);
          }
        }
      }

      if (map && canvas && map.getLayer("micro-lanes-asphalt")) {
        let moving = map.isMoving();
        if (orbitRef.current) {
          moving = true;
          map.jumpTo({ bearing: map.getBearing() + dtSec * 6 });
        }
        let frameA: SumoCanvasFrame | null = null;
        let frameB: SumoCanvasFrame | null = null;
        let alpha = 0;

        if (m === "live") {
          frameA = livePrevRef.current ?? liveCurrRef.current;
          frameB = liveCurrRef.current;
          const elapsed = now - liveFrameReceivedAtRef.current;
          const expectedMs = Math.max(120, 1000 / Math.max(1, speedRef.current));
          alpha = Math.max(0, Math.min(1, elapsed / expectedMs));
        } else if (sr) {
          const frames =
            roundRef.current === "baseline"
              ? sr.playback.baselineFrames
              : sr.playback.candidateFrames;
          const pair = resolveFramePair(frames, clockRef.current);
          frameA = pair.frameA;
          frameB = pair.frameB;
          alpha = pair.alpha;
        }

        const microGeom = m === "live" ? liveGeomRef.current : sr?.microGeometry ?? null;
        const vehicles = interpolateVehicles(
          frameA,
          frameB,
          alpha,
          lanePolylinesRef.current,
          laneLengthsRef.current,
        );

        const selected = followedVehicleId.current;
        if (selected) {
          const vehicle = vehicles.find((v) => v.id === selected);
          if (vehicle && !moving && !pointerIds.current.size && now > wheelUntil.current) {
            const center = map.getCenter();
            if (Math.abs(center.lng - vehicle.lon) > 1e-8 || Math.abs(center.lat - vehicle.lat) > 1e-8) {
              moving = true;
              map.jumpTo({ center: [vehicle.lon, vehicle.lat] });
            }
          }
          if (now - lastTelemetrySync > 120) {
            lastTelemetrySync = now;
            setTelemetry((previous) => vehicle ? { vehicle, present: true }
              : previous?.present ? { ...previous, present: false } : previous);
          }
        }

        const overlay = {
          map,
          canvas,
          theme: themeRef.current,
          microGeometry: microGeom,
          frame: frameA,
          vehicles,
          pulsePhase: (now % 1800) / 1800,
          selectedVehicleId: selected,
        };
        // Draw against the same camera transform that MapLibre paints during motion.
        pendingOverlay.current = moving ? overlay : null;
        if (moving) map.triggerRepaint();
        else hitTargets.current = drawSumoVehicleOverlay(overlay);

        // Update macro congestion heat at ~1 Hz (NEVER 60 Hz!) when integer frame changes
        if (frameA && macro && map.getSource("macro-roads")) {
          const heatKey = `${m}:${roundRef.current}:${frameA.t}`;
          if (heatKey !== lastHeatIndexRef.current && (frameA.e.length > 0 || macro.scenarioId === "abstreet_chongqing")) {
            lastHeatIndexRef.current = heatKey;
            const speedByEdge = new Map<string, { q: number; v: number }>();
            for (const [eid, q, v] of frameA.e) {
              speedByEdge.set(eid, { q, v });
            }
            const updated = {
              type: "FeatureCollection" as const,
              features: macro.roads.features.map((f) => {
                const stat = speedByEdge.get(f.properties.edgeId);
                if (!stat) return f;
                const freeSpeed = Math.max(5, f.properties.speedLimitMps || 13.9);
                const ratio = macro.scenarioId === "abstreet_chongqing" ? Math.min(1, stat.q * 0.08) : Math.max(
                  0,
                  Math.min(1, 1 - stat.v / freeSpeed + Math.min(0.4, stat.q * 0.04)),
                );
                return {
                  ...f,
                  properties: { ...f.properties, congestion: Number(ratio.toFixed(2)) },
                };
              }),
            };
            (map.getSource("macro-roads") as GeoJSONSource).setData(updated);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [active, macro]);

  useEffect(() => {
    stopFollowing();
    stopOrbit();
    hitTargets.current = [];
  }, [active, solveResult, mode, scenarioId, stopFollowing, stopOrbit]);

  // Clean up live worker on unmount
  useEffect(() => {
    return () => {
      void stopLiveSession();
    };
  }, [stopLiveSession]);

  // Start Live-Stepping Mode
  const handleStartLive = async () => {
    stopOrbit();
    stopFollowing();
    await stopLiveSession();
    setSolving(true);
    setError("");
    try {
      const init = await startSumoLiveSession({
        source: {
          kind: "sumo_scenario",
          scenarioId,
          centerJunctionId: solveResult?.centerJunctionId ?? macro?.defaultCenterJunctionId,
          ...(solveResult?.targetEdgeId ? { targetEdgeId: solveResult.targetEdgeId } : {}),
        },
        params: {
          scope: { hops, durationSeconds: 300, seed: 42 },
          mitigation: { strategy },
        },
        round,
      });

      setMode("live");
      setLiveSessionId(init.sessionId);
      setLiveGeometry(init.microGeometry);
      setLivePrevFrame(init.frame);
      setLiveCurrFrame(init.frame);
      liveFrameReceivedAtRef.current = performance.now();
      setClockSec(init.frame.t);

      const sse = new EventSource(`/api/sumo-canvas/live/${encodeURIComponent(init.sessionId)}`);
      liveSseRef.current = sse;
      sse.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as {
            type?: string;
            frame?: SumoCanvasFrame;
            done?: boolean;
          };
          if (msg.type === "frame" && msg.frame) {
            setLivePrevFrame(liveCurrRef.current ?? msg.frame);
            setLiveCurrFrame(msg.frame);
            liveFrameReceivedAtRef.current = performance.now();
            setClockSec(msg.frame.t);
            if (msg.done) setPlaying(false);
          } else if (msg.type === "stopped") {
            setPlaying(false);
          }
        } catch {
          // ignore
        }
      };

      await sendSumoLiveCommand(init.sessionId, { action: "set_speed", speed });
      await sendSumoLiveCommand(init.sessionId, { action: "play" });
      setPlaying(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSolving(false);
    }
  };

  const handleTogglePlay = async () => {
    if (mode === "live" && liveSessionId) {
      const next = !playing;
      setPlaying(next);
      await sendSumoLiveCommand(liveSessionId, { action: next ? "play" : "pause" }).catch(() => {});
      return;
    }
    setPlaying((p) => !p);
  };

  const handleLiveStep = async () => {
    if (mode !== "live" || !liveSessionId) return;
    setPlaying(false);
    await sendSumoLiveCommand(liveSessionId, { action: "pause" }).catch(() => {});
    await sendSumoLiveCommand(liveSessionId, { action: "step", steps: 1 }).catch((err) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  };

  const handleSpeedChange = async (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (mode === "live" && liveSessionId) {
      await sendSumoLiveCommand(liveSessionId, { action: "set_speed", speed: nextSpeed }).catch(
        () => {},
      );
    }
  };

  const flyToLod = (lod: "macro" | "meso" | "micro") => {
    stopOrbit();
    stopFollowing();
    const map = mapRef.current;
    if (!map) return;
    if (lod === "micro") {
      const centerId = solveResult?.centerJunctionId ?? macro?.defaultCenterJunctionId;
      const junction = activeMicroGeometry?.junctionPolygons.find((j) => j.id === centerId)
        ?? macro?.junctions.find((j) => j.id === centerId);
      const center = junction ? [junction.lon, junction.lat] as const : activeMicroGeometry?.center ?? macro?.center;
      if (center) {
        setPitch25d(true);
        map.flyTo({ center: [center[0], center[1]], zoom: 18.4, pitch: 56, duration: 650 });
      }
    } else {
      const bounds = lod === "meso" ? activeMicroGeometry?.bounds ?? macro?.bounds : macro?.bounds;
      if (!bounds) return;
      const [w, s, e, n] = bounds;
      setPitch25d(lod === "meso");
      map.fitBounds([[w, s], [e, n]], { padding: 72, maxZoom: 18.2, duration: 600,
        pitch: lod === "meso" ? 48 : 0, bearing: lod === "meso" ? -18 : 0 });
    }
  };

  const toggleOrbit = () => {
    if (orbitRef.current) {
      stopOrbit();
    } else if (mapRef.current) {
      stopFollowing();
      mapRef.current.stop();
      orbitRef.current = true;
      setOrbiting(true);
    }
  };

  // Box-select drag handlers
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!boxSelectMode || !mapContainerRef.current?.contains(e.target as Node)) return;
    stopOrbit();
    stopFollowing();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = mapContainerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setBoxDrag({ x0: x, y0: y, x1: x, y1: y });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!boxSelectMode || !boxDrag || !mapContainerRef.current) return;
    const rect = mapContainerRef.current.getBoundingClientRect();
    setBoxDrag((prev) =>
      prev ? { ...prev, x1: e.clientX - rect.left, y1: e.clientY - rect.top } : null,
    );
  };

  const handleStagePointerUp = () => {
    if (!boxSelectMode || !boxDrag || !mapRef.current) return;
    const map = mapRef.current;
    const dx = Math.abs(boxDrag.x1 - boxDrag.x0);
    const dy = Math.abs(boxDrag.y1 - boxDrag.y0);
    setBoxDrag(null);
    setBoxSelectMode(false);
    if (dx < 16 || dy < 16) return;

    const sw = map.unproject([Math.min(boxDrag.x0, boxDrag.x1), Math.max(boxDrag.y0, boxDrag.y1)]);
    const ne = map.unproject([Math.max(boxDrag.x0, boxDrag.x1), Math.min(boxDrag.y0, boxDrag.y1)]);
    void runSolve({ bbox: [sw.lng, sw.lat, ne.lng, ne.lat] });
  };

  const kpi = useMemo(() => {
    if (!solveResult) return null;
    return summarizeComparisonKpis(
      solveResult.comparison.baseline,
      solveResult.comparison.candidate,
      solveResult.targetRoadId ?? undefined,
    );
  }, [solveResult]);

  const activeFrame = useMemo(() => {
    if (mode === "live") return liveCurrFrame;
    if (!solveResult) return null;
    const frames =
      round === "baseline"
        ? solveResult.playback.baselineFrames
        : solveResult.playback.candidateFrames;
    return resolveFramePair(frames, clockSec).frameA;
  }, [mode, liveCurrFrame, solveResult, round, clockSec]);

  const reportScenario: TrafficScenario = useMemo(
    () => ({
      id: `sumo-canvas:${scenarioId}`,
      name: macro?.scenarioName ?? "SUMO 智慧交通画布",
      category: "urban",
      engine: "sumo",
      visualization: "sumo-native",
      description: macro?.description ?? "MapLibre + libsumo 局部精准仿真",
      source: `libsumo · ${hops}跳子网`,
      capabilities: ["MapLibre 60FPS", "1-3跳极速双轮", "实时步进"],
      availability: "implemented",
      availabilityNote: "已就绪",
      entryTarget: "sumo",
    }),
    [scenarioId, macro, hops],
  );

  const storedMitigation = useMitigationTask(sessionId);
  const canvasMitigation =
    storedMitigation && storedMitigation.scenarioId?.startsWith("sumo-canvas:")
      ? storedMitigation
      : null;

  return (
    <section
      className={styles.shell}
      data-theme={theme}
      aria-label="MapLibre SUMO 智慧交通画布"
    >
      <header className={styles.toolbar}>
        <div className={`${styles.group} ${styles.glass} ${styles.scenario}`}>
          {twin ? <>
            <strong>重庆渝中 · {twin.subnetwork.hops}跳孪生</strong>
            <button type="button" className={styles.btn} onClick={() => {
              setScenarioId(SCENARIO_OPTIONS[0].id);
              onBrowseScenarios();
            }}>切换到南京南站</button>
          </> : (
            <select
              className={styles.select}
              aria-label="选择 SUMO 场景"
              value={scenarioId}
              onChange={(e) => setScenarioId(e.target.value)}
              disabled={solving}
            >
              {SCENARIO_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className={`${styles.group} ${styles.glass} ${styles.viewControls}`} ref={layersRef}>
          <button type="button" className={styles.btn} aria-label="切换深色与纸白主题"
            onClick={() => setTheme((t) => (t === "dark" ? "paper" : "dark"))}>
            {theme === "dark" ? "深色" : "纸白"}
          </button>
          <button type="button" className={styles.btn} ref={layersButtonRef} aria-expanded={layersOpen} aria-controls={layersPanelId}
            onClick={() => setLayersOpen((open) => !open)}>
            视图与图层 ▾
          </button>
          <div className={`${styles.glass} ${styles.layersPanel}`} id={layersPanelId} hidden={!layersOpen} role="group" aria-label="视图与图层设置">
            <div className={styles.controlGroup}>
              <span className={styles.groupLabel}>图层</span>
              <div className={styles.group}>
                <button type="button" className={styles.btn} aria-pressed={pitch25d} onClick={() => {
                  const map = mapRef.current;
                  const tilted = !(map ? map.getPitch() > 0 : pitch25d);
                  stopOrbit();
                  stopFollowing();
                  setPitch25d(tilted);
                  map?.easeTo({ pitch: tilted ? 48 : 0, duration: 450 });
                }}>2.5D 倾斜</button>
                <button type="button" className={styles.btn} aria-pressed={showBuildings}
                  onClick={() => setShowBuildings((visible) => !visible)}>建筑白模</button>
                <button type="button" className={styles.btn} aria-pressed={fineRoads}
                  onClick={() => setFineRoads((visible) => !visible)}>精细路面</button>
                {!macro?.synthetic && (
                  <button type="button" className={styles.btn} aria-pressed={showOsmUnderlay}
                    onClick={() => setShowOsmUnderlay((visible) => !visible)}>OSM 底图</button>
                )}
              </div>
              {fineRoads && !roadSurfaces && (
                <span className={styles.groupLabel} role="status">
                  {activeMicroGeometry?.lanes.length ? "精细路面生成不全，已回退至原模式" : "未载入微观路网"}
                </span>
              )}
            </div>
            {!twin && <div className={styles.controlGroup}>
              <span className={styles.groupLabel}>仿真</span>
              <div className={styles.group}>
                <select
                  className={styles.select}
                  aria-label="局部跳数"
                  value={hops}
                  onChange={(e) => {
                    const nextHops = Number(e.target.value) as 1 | 2 | 3;
                    setHops(nextHops);
                    if (solveResult?.centerJunctionId) {
                      void runSolve({
                        centerJunctionId: solveResult.centerJunctionId,
                        overrideHops: nextHops,
                      });
                    }
                  }}
                  disabled={solving}
                >
                  <option value={1}>1 跳核心</option>
                  <option value={2}>2 跳子网</option>
                  <option value={3}>3 跳扩展</option>
                </select>

                <select
                  className={styles.select}
                  aria-label="治理策略"
                  value={strategy}
                  onChange={(e) => {
                    const nextStrat = e.target.value as SumoCanvasStrategy;
                    setStrategy(nextStrat);
                    if (solveResult?.centerJunctionId) {
                      void runSolve({
                        centerJunctionId: solveResult.centerJunctionId,
                        overrideStrategy: nextStrat,
                      });
                    }
                  }}
                  disabled={solving}
                >
                  <option value="auto">自动优选策略</option>
                  <option value="signal_timing">信号绿灯优化</option>
                  <option value="entrance_metering">上游入口控流</option>
                </select>

                <button
                  type="button"
                  className={styles.btn}
                  aria-pressed={boxSelectMode}
                  onClick={() => {
                    stopOrbit();
                    stopFollowing();
                    setLayersOpen(false);
                    setBoxSelectMode((v) => !v);
                  }}
                  title="按住鼠标左键在地图上拖拽框选局部子区"
                >
                  {boxSelectMode ? "取消框选" : "框选子区"}
                </button>
              </div>
              <div className={styles.group}>
                <button type="button" className={styles.btn} aria-pressed={mode === "batch"} onClick={async () => {
                  await stopLiveSession();
                  setMode("batch");
                }}>极速回放</button>
                <button type="button" className={styles.btn} aria-pressed={mode === "live"}
                  disabled={solving || mode === "live"} onClick={() => void handleStartLive()}>实时步进</button>
              </div>
            </div>}
            <div className={styles.controlGroup}>
              <span className={styles.groupLabel}>治理</span>
              <div className={styles.group}>
                <TrafficReportButton
                  sessionId={sessionId}
                  scenario={reportScenario}
                  runId={canvasMitigation?.runId ?? `sumo-canvas:${scenarioId}`}
                  active={active}
                />
                <button
                  type="button"
                  className={styles.btn}
                  onClick={onViewResults}
                  title="打开右侧治理对比曲线与历史结果"
                >
                  治理详情
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Main MapLibre + 60 FPS Canvas Stage */}
      <div
        className={styles.stage}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={() => setBoxDrag(null)}
      >
        <div
          ref={mapContainerRef}
          className={styles.mapContainer}
          data-ready={mapReady}
          aria-label="MapLibre 智慧交通仿真地图"
        />
        <canvas ref={canvasRef} className={styles.vehicleCanvas} aria-hidden="true" />

        {boxDrag && (
          <div
            className={styles.boxSelectRect}
            style={{
              left: Math.min(boxDrag.x0, boxDrag.x1),
              top: Math.min(boxDrag.y0, boxDrag.y1),
              width: Math.abs(boxDrag.x1 - boxDrag.x0),
              height: Math.abs(boxDrag.y1 - boxDrag.y0),
            }}
          />
        )}

        <div className={`${styles.glass} ${styles.camera}`} role="group" aria-label="镜头预设">
          <button type="button" className={styles.btn} onClick={() => flyToLod("macro")} disabled={!mapReady || !macro}>全览</button>
          <button type="button" className={styles.btn} onClick={() => flyToLod("meso")} disabled={!mapReady || !macro}>45° 2.5D</button>
          <button type="button" className={styles.btn} onClick={() => flyToLod("micro")} disabled={!mapReady || !macro}>路口特写</button>
          <button type="button" className={styles.btn} onClick={toggleOrbit} disabled={!mapReady}
            aria-pressed={orbiting}>环绕演示</button>
        </div>

        <div className={styles.hudTopLeft}>
          {telemetry && (
            <div className={`${styles.glass} ${styles.telemetry}`} aria-label="跟随车辆遥测">
              <div className={styles.telemetryHead}>
                <strong>{["小汽车", "公交车", "货车"][telemetry.vehicle.vClass]}</strong>
                <span className={styles.vehicleId} title={telemetry.vehicle.id}>{telemetry.vehicle.id}</span>
                <button type="button" className={styles.btn} onClick={stopFollowing}>退出跟随 ×</button>
              </div>
              <div className={styles.group}>
                <strong className={styles.reading}>{(telemetry.vehicle.speedMps * 3.6).toFixed(1)} <small>km/h</small></strong>
                <span className={styles.statusPill}>
                  <i className={styles.legendDot} style={{ background: vehicleStatus(telemetry.vehicle).color }} />
                  {vehicleStatus(telemetry.vehicle).label}
                </span>
                {telemetry.vehicle.braking && <span className={styles.braking}>制动</span>}
              </div>
              <span className={styles.vehicleId} title={telemetry.vehicle.laneId}>
                {telemetry.present ? `车道 ${telemetry.vehicle.laneId || "路口内"}` : "车辆暂不在当前帧"}
              </span>
            </div>
          )}
          {!telemetry && (boxSelectMode || (!solveResult && !macroLoading && !solving)) && (
            <div className={`${styles.glass} ${styles.hudPill}`}>
              {boxSelectMode ? "拖拽框选局部仿真子区" : twin ? "等待载入同源双轮回放" : "点击路口或道路启动局部仿真"}
            </div>
          )}
        </div>

        {(macroLoading || solving) && (
          <div className={styles.statusToast} role="status">
            {macroLoading
              ? "正在加载宏观路网与 2.5D 建筑底座…"
              : `正在以 libsumo 极速求解 ${hops} 跳局部双轮 300s…`}
          </div>
        )}
        {error && !solving && (
          <div className={`${styles.statusToast} ${styles.errorToast}`} role="alert">
            {error}
          </div>
        )}

        {(solveResult || mode === "live") && (
          <div className={`${styles.glass} ${styles.playbackDock}`} aria-label="SUMO 回放控制">
            <div className={styles.dockRow}>
              {mode === "batch" && !!solveResult?.playback.baselineFrames.length && !!solveResult.playback.candidateFrames.length && (
                <div className={styles.segmented} role="group" aria-label="切换原状态与治理方案">
                  <button type="button" className={styles.btn} aria-pressed={round === "baseline"}
                    onClick={() => setRound("baseline")}>
                    <i className={styles.legendDot} style={{ background: "#f43f5e" }} />原状态 <small>Baseline</small>
                  </button>
                  <button type="button" className={styles.btn} aria-pressed={round === "candidate"}
                    onClick={() => setRound("candidate")}>
                    <i className={styles.legendDot} style={{ background: "#2dd4bf" }} />治理方案 <small>Candidate</small>
                  </button>
                </div>
              )}
              {mode === "live" && <span className={styles.liveIndicator}><i className={styles.legendDot} /> LIVE</span>}
              {kpi?.waiting?.delta && (
                <span className={styles.delta} data-tone={kpi.waiting.delta.tone}
                  title={`${kpi.targetRoadLabel} · ${kpi.waiting.before.toFixed(0)} → ${kpi.waiting.after.toFixed(0)} 车·秒`}>
                  目标等待 {kpi.waiting.delta.label}
                </span>
              )}
            </div>
            <div className={styles.timelineRow}>
              <button type="button" className={styles.btn} onClick={() => void handleTogglePlay()}>
                {playing ? "Ⅱ 暂停" : "▶ 播放"}
              </button>
              {mode === "live" && (
                <button type="button" className={styles.btn} onClick={() => void handleLiveStep()}>
                  单步 +1s
                </button>
              )}
              <input
                type="range"
                className={styles.slider}
                min={0}
                max={solveResult?.playback.durationSeconds ?? 300}
                step={0.5}
                value={Math.min(solveResult?.playback.durationSeconds ?? 300, clockSec)}
                disabled={mode === "live"}
                aria-label="仿真时间轴"
                onChange={(e) => {
                  const nextT = Number(e.target.value);
                  clockRef.current = nextT;
                  setClockSec(nextT);
                }}
              />
              <span className={styles.clock}>
                t=+{clockSec.toFixed(1)}s / {solveResult?.playback.durationSeconds ?? 300}s
              </span>
              <select
                className={styles.select}
                aria-label="播放倍速"
                value={speed}
                onChange={(e) => void handleSpeedChange(Number(e.target.value))}
              >
                {[1, 2, 5, 10].map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.legend} aria-label="车辆状态图例" title={`当前帧 ${activeFrame?.v.length ?? 0} 辆`}>
              {Object.values(VEHICLE_STATUS).map(({ color, label }) => (
                <span key={label}><i className={styles.legendDot} style={{ background: color }} />{label}</span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Seamless portal into existing right-hand MitigationPanel + SignalControlDetails */}
      {active && !twin && canvasMitigation && (
        <MitigationPanel
          task={canvasMitigation}
          onTarget={async () => {}}
          onClose={() => sessionId && mitigationStore.panel(sessionId, false)}
          onChoose={async () => {}}
          onCancel={() => {}}
          onPreview={() => {}}
          onDemandPreview={() => {}}
          onEntry={async () => {}}
          onFocus={() => flyToLod("micro")}
          onPause={() => void handleTogglePlay()}
        />
      )}
    </section>
  );
}
