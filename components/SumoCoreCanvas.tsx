"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GeoJSONSource, IControl, Map as MapLibreMap } from "maplibre-gl";
import type { MapboxOverlay } from "@deck.gl/mapbox";
import { PathLayer, PolygonLayer, ScatterplotLayer } from "@deck.gl/layers";
import "maplibre-gl/dist/maplibre-gl.css";
import { SUMO_BASEMAPS, SUMO_BASEMAP_LIST, type SumoBasemapId } from "@/lib/sumo-basemaps";
import styles from "./SumoCoreCanvas.module.css";

interface SignalPhase {
  index: number;
  duration: number;
  state: string;
  minDur: number;
  maxDur: number;
}

interface SignalInfo {
  tlsId: string;
  programId: string;
  currentPhase: number;
  cycleLength: number;
  phases: SignalPhase[];
}

type RawVehicle = [string, number, number, number, number, string];

interface SumoFrame {
  t: number;
  vehicleCount: number;
  haltingCount: number;
  meanSpeedKph: number;
  vehicles: RawVehicle[];
  congestedEdges?: string[];
  slowEdges?: string[];
  tlsStates: Record<string, { phase: number; state: string }>;
}

interface EdgePathItem {
  edgeId: string;
  name: string;
  roadClass: string;
  lanes: number;
  widthM: number;
  path: [number, number][];
}

interface LaneItem {
  edgeId: string;
  laneId: string;
  width: number;
  roadClass: string;
  path: [number, number][];
}

interface NetworkGeometry {
  edges: GeoJSON.FeatureCollection;
  lanes?: LaneItem[];
  dividers?: [number, number][][];
  junctions?: [number, number][][];
  signalPoints: { tlsId: string; lng: number; lat: number }[];
}

interface CongestionEdge {
  edgeId: string;
  haltingVehicles: number;
  vehicleCount: number;
  waitingTimeSec: number;
  meanSpeedKph: number;
  occupancyPct: number;
  severity: "congested" | "light_queue";
}

interface CompareResult {
  tlsId: string;
  originTime: number;
  baseline: { meanHaltingVehicles: number; meanTotalWaitingSec: number; meanSpeedKph: number; arrivedVehicles: number };
  candidate: { meanHaltingVehicles: number; meanTotalWaitingSec: number; meanSpeedKph: number; arrivedVehicles: number };
  deltas: { meanHaltingDeltaPct: number; meanWaitingDeltaPct: number; arrivedDelta: number };
}

interface StaggerResult {
  participationRatePct: number;
  shiftMinutes: number;
  totalTrips: number;
  shiftedTrips: number;
  baseline: { meanHaltingVehicles: number; meanSpeedKph: number; arrivedVehicles: number };
  staggered: { meanHaltingVehicles: number; meanSpeedKph: number; arrivedVehicles: number };
  deltas: { meanHaltingDeltaPct: number; arrivedDelta: number };
}

interface RenderVehicle {
  id: string;
  lng: number;
  lat: number;
  angle: number;
  speedKph: number;
  vtype: string;
  color: [number, number, number, number];
  bodyPolygon: [number, number][];
  windshieldPolygon: [number, number][];
}

type ScenarioChoice = "wuxi-xishan" | "chongqing-yuzhong" | "arterial-grid" | "xinlian-highway";

interface Props {
  active: boolean;
  onSwitchToAbstreet?: () => void;
}

const STEP_INTERVAL_MS = 400;

const ROAD_LAYER_REGEX = /(road|highway|motorway|trunk|primary|secondary|tertiary|street|bridge|tunnel|link|path|track|service|pedestrian|footway|cycleway|ferry|rail|aeroway)/i;

const UNIFIED_ROAD_PALETTES = {
  liberty: {
    macroCasing: "#cdc6b6",
    macroExpress: "#f7d47c",
    macroArterial: "#ffffff",
    macroSecondary: "#fdfcf8",
    macroLocal: "#f7f4ec",
    microCasing: "#3b4454",
    microAsphalt: "#525e70",
    microJunction: "#525e70",
    microDivider: "rgba(255, 255, 255, 0.78)",
  },
  positron: {
    macroCasing: "#cdd5e0",
    macroExpress: "#ffffff",
    macroArterial: "#ffffff",
    macroSecondary: "#f8fafc",
    macroLocal: "#f1f5f9",
    microCasing: "#475569",
    microAsphalt: "#64748b",
    microJunction: "#64748b",
    microDivider: "rgba(255, 255, 255, 0.8)",
  },
  dark: {
    macroCasing: "#0f172a",
    macroExpress: "#334155",
    macroArterial: "#263244",
    macroSecondary: "#1e293b",
    macroLocal: "#172030",
    microCasing: "#111827",
    microAsphalt: "#222d3d",
    microJunction: "#222d3d",
    microDivider: "rgba(226, 232, 240, 0.45)",
  },
} as const;

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return (a + diff * t + 360) % 360;
}

function speedToRgb(speedKph: number): [number, number, number, number] {
  if (speedKph < 8) return [239, 68, 68, 245];
  if (speedKph < 28) return [245, 158, 11, 245];
  return [16, 185, 129, 245];
}

function signalStateToRgb(state: string): [number, number, number, number] {
  if (!state) return [16, 185, 129, 255];
  if (state.includes("y") || state.includes("Y")) return [245, 158, 11, 255];
  if (state.includes("G") || state.includes("g")) return [16, 185, 129, 255];
  return [239, 68, 68, 255];
}

/**
 * Build real-world meter-scale oriented vehicle polygons aligned to SUMO's exact
 * FRONT BUMPER coordinate (vehicle.getPosition returns front bumper center).
 * Body extends from 0 (front) back to -length so every car sits dead-center in its 3.2m lane.
 */
function buildVehiclePolygons(
  lng: number,
  lat: number,
  angleDeg: number,
  vtype: string,
): { body: [number, number][]; windshield: [number, number][] } {
  const isHeavy = vtype === "bus" || vtype === "truck";
  const length = isHeavy ? 10.6 : 4.5;
  const halfW = isHeavy ? 1.18 : 0.92;
  const rad = (angleDeg * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fy = Math.cos(rad);
  const rx = Math.cos(rad);
  const ry = -Math.sin(rad);
  const mPerDegLat = 110574;
  const mPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180);

  const toGeo = (localForward: number, localRight: number): [number, number] => {
    const dx = localForward * fx + localRight * rx;
    const dy = localForward * fy + localRight * ry;
    return [lng + dx / mPerDegLng, lat + dy / mPerDegLat];
  };

  // Sleek rounded-front car/bus footprint from front bumper (0) to rear (-length)
  const body: [number, number][] = [
    toGeo(0, halfW * 0.52),
    toGeo(-0.45, halfW),
    toGeo(-length + 0.35, halfW),
    toGeo(-length, halfW * 0.72),
    toGeo(-length, -halfW * 0.72),
    toGeo(-length + 0.35, -halfW),
    toGeo(-0.45, -halfW),
    toGeo(0, -halfW * 0.52),
  ];

  // Dark tinted front windshield
  const wsFront = isHeavy ? -0.55 : -1.05;
  const wsRear = isHeavy ? -1.7 : -2.15;
  const wsW = halfW * 0.74;
  const windshield: [number, number][] = [
    toGeo(wsFront, wsW),
    toGeo(wsRear, wsW * 0.94),
    toGeo(wsRear, -wsW * 0.94),
    toGeo(wsFront, -wsW),
  ];

  return { body, windshield };
}

function interpolateVehicles(
  prevMap: Map<string, RawVehicle>,
  nextVehicles: RawVehicle[],
  alpha: number,
  includePolygons: boolean,
): RenderVehicle[] {
  const clamped = Math.max(0, Math.min(1, alpha));
  return nextVehicles.map((cur) => {
    const [id, lng2, lat2, ang2, speedKph, vtype] = cur;
    const prev = prevMap.get(id);
    let lng = lng2;
    let lat = lat2;
    let angle = ang2;
    if (prev && clamped < 1) {
      const [, lng1, lat1, ang1] = prev;
      if (Math.abs(lng2 - lng1) < 0.005 && Math.abs(lat2 - lat1) < 0.005) {
        lng = lng1 + (lng2 - lng1) * clamped;
        lat = lat1 + (lat2 - lat1) * clamped;
        angle = lerpAngle(ang1, ang2, clamped);
      }
    }
    const polys = includePolygons ? buildVehiclePolygons(lng, lat, angle, vtype) : null;
    return {
      id,
      lng,
      lat,
      angle,
      speedKph,
      vtype,
      color: speedToRgb(speedKph),
      bodyPolygon: polys ? polys.body : [],
      windshieldPolygon: polys ? polys.windshield : [],
    };
  });
}

function buildGeometryGeoJson(geometry: NetworkGeometry | null) {
  const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  if (!geometry) {
    return { lanesFc: empty, dividersFc: empty, junctionsFc: empty };
  }
  const lanesFc: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: (geometry.lanes ?? []).map((l) => ({
      type: "Feature",
      properties: { edgeId: l.edgeId, roadClass: l.roadClass, width: l.width },
      geometry: { type: "LineString", coordinates: l.path },
    })),
  };
  const dividersFc: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: (geometry.dividers ?? []).map((coords) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: coords },
    })),
  };
  const junctionsFc: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: (geometry.junctions ?? []).map((ring) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring] },
    })),
  };
  return { lanesFc, dividersFc, junctionsFc };
}

/**
 * Strip the basemap's own stylized road lines while keeping continuous land,
 * rivers, parks, buildings, and crisp auto-decluttered Chinese street/place labels.
 * Then inject SUMO's single-source physical roadbed & junctions right BELOW symbol labels!
 */
function installUnifiedSumoRoadLayers(
  map: MapLibreMap,
  basemapId: SumoBasemapId,
  geometry: NetworkGeometry | null,
) {
  if (!geometry) return;
  const style = map.getStyle();
  if (!style || !Array.isArray(style.layers)) return;

  let firstSymbolId: string | undefined;
  for (const layer of style.layers) {
    if (layer.id.startsWith("sumo-unified-")) continue;
    if (!firstSymbolId && layer.type === "symbol") {
      firstSymbolId = layer.id;
    }
    const sourceLayer = "source-layer" in layer ? String(layer["source-layer"] ?? "") : "";
    const isRoadStroke =
      (layer.type === "line" || layer.type === "fill") &&
      (sourceLayer === "transportation" ||
        sourceLayer === "road" ||
        ROAD_LAYER_REGEX.test(layer.id));
    if (isRoadStroke) {
      try {
        map.setLayoutProperty(layer.id, "visibility", "none");
      } catch {
        // Ignore immutable layers
      }
    }
  }

  const { lanesFc, dividersFc, junctionsFc } = buildGeometryGeoJson(geometry);
  const p = UNIFIED_ROAD_PALETTES[basemapId];

  if (!map.getSource("sumo-unified-lanes")) {
    map.addSource("sumo-unified-lanes", { type: "geojson", data: lanesFc });
  } else {
    (map.getSource("sumo-unified-lanes") as GeoJSONSource).setData(lanesFc);
  }
  if (!map.getSource("sumo-unified-dividers")) {
    map.addSource("sumo-unified-dividers", { type: "geojson", data: dividersFc });
  } else {
    (map.getSource("sumo-unified-dividers") as GeoJSONSource).setData(dividersFc);
  }
  if (!map.getSource("sumo-unified-junctions")) {
    map.addSource("sumo-unified-junctions", { type: "geojson", data: junctionsFc });
  } else {
    (map.getSource("sumo-unified-junctions") as GeoJSONSource).setData(junctionsFc);
  }

  const addIfMissing = (layerDef: Parameters<MapLibreMap["addLayer"]>[0]) => {
    if (!map.getLayer(layerDef.id)) {
      map.addLayer(layerDef, firstSymbolId);
    }
  };

  // 1. Macro road casing (clean continuous map hierarchy, fades out smoothly into micro asphalt)
  addIfMissing({
    id: "sumo-unified-macro-casing",
    type: "line",
    source: "sumo-unified-lanes",
    maxzoom: 15.4,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": p.macroCasing,
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 14.4, 1, 15.2, 0],
      "line-width": [
        "interpolate",
        ["linear"],
        ["zoom"],
        11.5,
        ["match", ["get", "roadClass"], "express", 3.4, "arterial", 2.3, "secondary", 1.5, 0.9],
        14.8,
        ["match", ["get", "roadClass"], "express", 6.2, "arterial", 4.6, "secondary", 3.4, 2.4],
      ],
    },
  });

  // 2. Macro road surface (colored cleanly by roadClass, matching Liberty/Positron/Dark palette)
  addIfMissing({
    id: "sumo-unified-macro-surface",
    type: "line",
    source: "sumo-unified-lanes",
    maxzoom: 15.4,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": [
        "match",
        ["get", "roadClass"],
        "express",
        p.macroExpress,
        "arterial",
        p.macroArterial,
        "secondary",
        p.macroSecondary,
        p.macroLocal,
      ],
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 14.4, 1, 15.2, 0],
      "line-width": [
        "interpolate",
        ["linear"],
        ["zoom"],
        11.5,
        ["match", ["get", "roadClass"], "express", 2.4, "arterial", 1.5, "secondary", 1.0, 0.55],
        14.8,
        ["match", ["get", "roadClass"], "express", 4.8, "arterial", 3.4, "secondary", 2.4, 1.6],
      ],
    },
  });

  // 3. Micro 1:1 physical meter-calibrated road curb casing (3.2m lane at 29.56°N: z15=1.54px, z17=6.16px, z19=24.6px)
  addIfMissing({
    id: "sumo-unified-micro-casing",
    type: "line",
    source: "sumo-unified-lanes",
    minzoom: 14.2,
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": p.microCasing,
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 14.4, 0, 15.1, 1],
      "line-width": [
        "interpolate",
        ["exponential", 2],
        ["zoom"],
        15,
        2.1,
        17,
        8.2,
        19,
        32.5,
        21,
        130,
      ],
    },
  });

  // 4. Seamless physical junction polygons (fills intersections cleanly where SUMO lanes meet)
  addIfMissing({
    id: "sumo-unified-junctions-fill",
    type: "fill",
    source: "sumo-unified-junctions",
    minzoom: 14.2,
    paint: {
      "fill-color": p.microJunction,
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14.4, 0, 15.1, 1],
    },
  });

  // 5. Micro 1:1 physical per-lane asphalt surface (exact 3.2m physical lane width -> 1.84m cars sit dead-center!)
  addIfMissing({
    id: "sumo-unified-micro-surface",
    type: "line",
    source: "sumo-unified-lanes",
    minzoom: 14.2,
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": p.microAsphalt,
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 14.4, 0, 15.1, 1],
      "line-width": [
        "interpolate",
        ["exponential", 2],
        ["zoom"],
        15,
        1.65,
        17,
        6.5,
        19,
        25.8,
        21,
        103,
      ],
    },
  });

  // 6. Crisp dashed white lane dividers between adjacent physical SUMO lanes (micro zoom)
  addIfMissing({
    id: "sumo-unified-dividers",
    type: "line",
    source: "sumo-unified-dividers",
    minzoom: 15.2,
    paint: {
      "line-color": p.microDivider,
      "line-width": ["interpolate", ["linear"], ["zoom"], 15.2, 0.7, 18, 1.5, 20, 2.4],
      "line-dasharray": [3.5, 3.5],
    },
  });
}

export function SumoCoreCanvas({ active }: Props) {
  const [scenarioId, setScenarioId] = useState<ScenarioChoice>("wuxi-xishan");
  const [basemapId, setBasemapId] = useState<SumoBasemapId>("liberty");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [stepSpeed, setStepSpeed] = useState(2);
  const [frame, setFrame] = useState<SumoFrame | null>(null);
  const [geometry, setGeometry] = useState<NetworkGeometry | null>(null);
  const [edgeCount, setEdgeCount] = useState<number>(0);
  const [bounds, setBounds] = useState<[[number, number], [number, number]] | null>(null);
  const [signals, setSignals] = useState<SignalInfo[]>([]);
  const [selectedTlsId, setSelectedTlsId] = useState<string | null>(null);
  const [phaseDraft, setPhaseDraft] = useState<number[]>([]);
  const [sideTab, setSideTab] = useState<"congestion" | "signals" | "stagger">("congestion");
  const [congestionEdges, setCongestionEdges] = useState<CongestionEdge[]>([]);
  const [focusedEdgeId, setFocusedEdgeId] = useState<string | null>(null);
  const [compareResult, setCompareResult] = useState<CompareResult | null>(null);
  const [staggerPct, setStaggerPct] = useState(20);
  const [staggerShift, setStaggerShift] = useState(15);
  const [staggerResult, setStaggerResult] = useState<StaggerResult | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(13.0);
  const [mapReady, setMapReady] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleLoadedRef = useRef(false);
  const deckOverlayRef = useRef<MapboxOverlay | null>(null);
  const steppingRef = useRef(false);

  const geometryRef = useRef<NetworkGeometry | null>(null);
  geometryRef.current = geometry;
  const basemapIdRef = useRef<SumoBasemapId>(basemapId);
  basemapIdRef.current = basemapId;

  const prevVehiclesRef = useRef<Map<string, RawVehicle>>(new Map());
  const nextVehiclesRef = useRef<RawVehicle[]>([]);
  const frameReceivedAtRef = useRef<number>(0);
  const zoomRef = useRef<number>(13.0);
  zoomRef.current = zoom;

  const edgePathMap = useMemo(() => {
    const m = new Map<string, EdgePathItem>();
    if (!geometry) return m;
    for (const f of geometry.edges.features) {
      if (f.geometry.type !== "LineString") continue;
      const item: EdgePathItem = {
        edgeId: String(f.properties?.edgeId ?? ""),
        name: String(f.properties?.name ?? ""),
        roadClass: String(f.properties?.roadClass ?? "local"),
        lanes: Number(f.properties?.lanes ?? 1),
        widthM: Number(f.properties?.widthM ?? 3.2),
        path: f.geometry.coordinates as [number, number][],
      };
      m.set(item.edgeId, item);
    }
    return m;
  }, [geometry]);

  const callApi = useCallback(async (action: string, params: Record<string, unknown> = {}) => {
    const res = await fetch("/api/sumo-core", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...params }),
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }, []);

  const pushFrame = useCallback((incoming: SumoFrame, immediate = false) => {
    if (immediate) {
      prevVehiclesRef.current = new Map(incoming.vehicles.map((v) => [v[0], v]));
    } else {
      prevVehiclesRef.current = new Map(nextVehiclesRef.current.map((v) => [v[0], v]));
    }
    nextVehiclesRef.current = incoming.vehicles;
    frameReceivedAtRef.current = performance.now();
    setFrame(incoming);
  }, []);

  const loadScenario = useCallback(async (targetId: ScenarioChoice) => {
    setPlaying(false);
    setLoading(true);
    setError(null);
    setCompareResult(null);
    setStaggerResult(null);
    setFocusedEdgeId(null);
    try {
      const data = await callApi("load_scenario", { scenarioId: targetId });
      setGeometry(data.networkGeometry ?? null);
      setEdgeCount(data.networkSummary?.edgeCount ?? 0);
      setBounds(data.networkSummary?.bounds ?? null);
      setSignals(data.signals ?? []);
      if (data.frame) pushFrame(data.frame, true);
      if (data.signals?.length > 0) {
        setSelectedTlsId(data.signals[0].tlsId);
        setPhaseDraft(data.signals[0].phases.map((p: SignalPhase) => p.duration));
      } else {
        setSelectedTlsId(null);
        setPhaseDraft([]);
      }
      const cong = await callApi("detect_congestion", { topK: 8 });
      setCongestionEdges(cong.topEdges ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [callApi, pushFrame]);

  const initializedRef = useRef(false);
  useEffect(() => {
    if (!active || initializedRef.current) return;
    initializedRef.current = true;
    void loadScenario(scenarioId);
  }, [active, loadScenario, scenarioId]);

  // Initialize MapLibre (environment + labels only; basemap roads hidden!) + Deck.gl MapboxOverlay
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;
    let disposed = false;
    let observer: ResizeObserver | undefined;

    void Promise.all([import("maplibre-gl"), import("@deck.gl/mapbox")]).then(([maplibre, deckMapbox]) => {
      if (disposed || !mapContainerRef.current) return;
      maplibre.setWorkerUrl("/api/maplibre/maplibre-gl-worker.mjs");

      const map = new maplibre.Map({
        container: mapContainerRef.current,
        style: SUMO_BASEMAPS[basemapIdRef.current].styleUrl,
        center: [120.408, 31.590],
        zoom: 12.8,
        pitch: 0,
        bearing: 0,
        dragRotate: false,
        pitchWithRotate: false,
        attributionControl: false,
      });
      mapRef.current = map;
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");

      const overlay = new deckMapbox.MapboxOverlay({
        interleaved: false,
        layers: [],
        getTooltip: ({ object }: { object?: Record<string, unknown> }) => {
          if (!object) return null;
          if (typeof object.tlsId === "string") {
            return {
              text: `信号路口 ${object.tlsId}\n点击在右侧编辑配时`,
              style: {
                backgroundColor: "rgba(15, 23, 42, 0.92)",
                color: "#f8fafc",
                fontSize: "12px",
                borderRadius: "8px",
                padding: "6px 10px",
              },
            };
          }
          if (typeof object.speedKph === "number" && typeof object.id === "string") {
            return {
              text: `车辆 ${object.id} (${object.vtype})\n实时车速: ${object.speedKph} km/h`,
              style: {
                backgroundColor: "rgba(15, 23, 42, 0.92)",
                color: "#f8fafc",
                fontSize: "12px",
                borderRadius: "8px",
                padding: "6px 10px",
              },
            };
          }
          return null;
        },
      });
      map.addControl(overlay as unknown as IControl);
      deckOverlayRef.current = overlay;

      styleLoadedRef.current = false;
      map.on("style.load", () => {
        if (disposed) return;
        styleLoadedRef.current = true;
        installUnifiedSumoRoadLayers(map, basemapIdRef.current, geometryRef.current);
      });
      map.on("zoom", () => setZoom(map.getZoom()));
      map.on("error", () => {
        // Keep simulation running smoothly on transient style fetches
      });

      observer = new ResizeObserver(() => map.resize());
      observer.observe(mapContainerRef.current);
      setMapReady(true);
    });

    return () => {
      disposed = true;
      styleLoadedRef.current = false;
      observer?.disconnect();
      deckOverlayRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Re-apply unified SUMO road layers whenever geometry loads or updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !geometry) return;
    const apply = () => installUnifiedSumoRoadLayers(map, basemapId, geometry);
    if (styleLoadedRef.current || map.isStyleLoaded()) {
      apply();
    } else {
      map.once("style.load", apply);
      return () => {
        map.off("style.load", apply);
      };
    }
  }, [geometry, basemapId, mapReady]);

  // Switch open-source environment basemap cleanly
  const prevBasemapRef = useRef<SumoBasemapId>(basemapId);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || prevBasemapRef.current === basemapId) return;
    prevBasemapRef.current = basemapId;
    styleLoadedRef.current = false;
    map.setStyle(SUMO_BASEMAPS[basemapId].styleUrl);
  }, [basemapId, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !bounds) return;
    map.fitBounds(bounds, { padding: 32, maxZoom: 15.8, duration: 0 });
  }, [bounds, mapReady]);

  useEffect(() => {
    if (!selectedTlsId) return;
    const found = signals.find((s) => s.tlsId === selectedTlsId);
    if (found) setPhaseDraft(found.phases.map((p) => p.duration));
  }, [selectedTlsId, signals]);

  // Build & push Deck.gl GPU layers (congestion ribbons + front-bumper aligned cars + windshields + signals)
  const updateDeckLayers = useCallback(
    (alpha: number) => {
      const overlay = deckOverlayRef.current;
      if (!overlay) return;

      const curZoom = zoomRef.current;
      const isMicro = curZoom >= 14.5;
      const isDarkBasemap = SUMO_BASEMAPS[basemapId].isDark;

      const slowSet = new Set(frame?.slowEdges ?? []);
      const congSet = new Set(frame?.congestedEdges ?? []);
      const ribbonItems: { edgeId: string; path: [number, number][]; color: [number, number, number, number]; width: number }[] = [];

      for (const eid of slowSet) {
        const ep = edgePathMap.get(eid);
        if (ep) ribbonItems.push({ edgeId: eid, path: ep.path, color: [245, 158, 11, 175], width: Math.max(4, ep.widthM) });
      }
      for (const eid of congSet) {
        const ep = edgePathMap.get(eid);
        if (ep) ribbonItems.push({ edgeId: eid, path: ep.path, color: [239, 68, 68, 200], width: Math.max(5, ep.widthM) });
      }
      if (focusedEdgeId) {
        const ep = edgePathMap.get(focusedEdgeId);
        if (ep) ribbonItems.push({ edgeId: focusedEdgeId, path: ep.path, color: [225, 29, 72, 235], width: Math.max(6, ep.widthM + 1.5) });
      }

      const signalData = (geometry?.signalPoints ?? []).map((pt) => {
        const st = frame?.tlsStates[pt.tlsId];
        return {
          ...pt,
          color: signalStateToRgb(st?.state ?? ""),
          selected: pt.tlsId === selectedTlsId,
        };
      });

      const vehicles = interpolateVehicles(
        prevVehiclesRef.current,
        nextVehiclesRef.current,
        alpha,
        isMicro,
      );

      const layers = [
        // Live congestion ribbons (butt caps -> clean aligned edges)
        new PathLayer({
          id: "sumo-congestion-ribbons",
          data: ribbonItems,
          getPath: (d) => d.path,
          getColor: (d) => d.color,
          getWidth: (d) => d.width,
          widthUnits: "meters",
          widthMinPixels: 2.5,
          capRounded: false,
          jointRounded: true,
        }),
        // Macro zoom: glowing GPU vehicle stream dots
        new ScatterplotLayer<RenderVehicle>({
          id: "sumo-vehicles-macro",
          data: isMicro ? [] : vehicles,
          pickable: true,
          getPosition: (d) => [d.lng, d.lat],
          getFillColor: (d) => d.color,
          getLineColor: isDarkBasemap ? [15, 23, 42, 210] : [255, 255, 255, 230],
          stroked: true,
          lineWidthMinPixels: 1,
          getRadius: 11,
          radiusUnits: "meters",
          radiusMinPixels: 3,
          radiusMaxPixels: 6,
        }),
        // Micro zoom: sleek front-bumper aligned car/bus bodies sitting dead-center inside physical 3.2m lanes
        new PolygonLayer<RenderVehicle>({
          id: "sumo-vehicles-micro-body",
          data: isMicro ? vehicles : [],
          pickable: true,
          stroked: true,
          filled: true,
          getPolygon: (d) => d.bodyPolygon,
          getFillColor: (d) => d.color,
          getLineColor: [255, 255, 255, 210],
          lineWidthUnits: "meters",
          getLineWidth: 0.14,
          lineWidthMinPixels: 0.7,
        }),
        // Micro zoom: dark tinted windshields for realistic miniature car look
        new PolygonLayer<RenderVehicle>({
          id: "sumo-vehicles-micro-glass",
          data: isMicro ? vehicles : [],
          pickable: false,
          stroked: false,
          filled: true,
          getPolygon: (d) => d.windshieldPolygon,
          getFillColor: [15, 23, 42, 185],
        }),
        // Sleek clickable SUMO signalized intersections (shown cleanly at micro zoom or when selected)
        new ScatterplotLayer({
          id: "sumo-signals",
          data: isMicro ? signalData : signalData.filter((s) => s.selected),
          pickable: true,
          stroked: true,
          filled: true,
          getPosition: (d) => [d.lng, d.lat],
          getFillColor: (d) => d.color,
          getLineColor: (d) => (d.selected ? [37, 99, 235, 255] : [255, 255, 255, 240]),
          lineWidthMinPixels: 2,
          getRadius: (d) => (d.selected ? 18 : 11),
          radiusUnits: "meters",
          radiusMinPixels: 5,
          radiusMaxPixels: 11,
          onClick: ({ object }) => {
            if (object && typeof object.tlsId === "string") {
              setSideTab("signals");
              setSelectedTlsId(object.tlsId);
            }
          },
        }),
      ];

      overlay.setProps({ layers });
    },
    [basemapId, edgePathMap, focusedEdgeId, frame, geometry, selectedTlsId],
  );

  useEffect(() => {
    if (!mapReady || playing) return;
    updateDeckLayers(1);
  }, [mapReady, playing, updateDeckLayers, zoom]);

  useEffect(() => {
    if (!playing || !mapReady || !active) return;
    let rafId = 0;
    const renderLoop = (now: number) => {
      const alpha = Math.min(1, (now - frameReceivedAtRef.current) / STEP_INTERVAL_MS);
      updateDeckLayers(alpha);
      rafId = requestAnimationFrame(renderLoop);
    };
    rafId = requestAnimationFrame(renderLoop);
    return () => cancelAnimationFrame(rafId);
  }, [playing, mapReady, active, updateDeckLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !focusedEdgeId) return;
    const ep = edgePathMap.get(focusedEdgeId);
    if (ep && ep.path.length > 0) {
      const mid = ep.path[Math.floor(ep.path.length / 2)];
      map.easeTo({ center: mid, zoom: Math.max(map.getZoom(), 16.0), duration: 480 });
    }
  }, [focusedEdgeId, edgePathMap, mapReady]);

  useEffect(() => {
    if (!playing || !active) return;
    const timer = window.setInterval(async () => {
      if (steppingRef.current) return;
      steppingRef.current = true;
      try {
        const map = mapRef.current;
        let bbox: number[] | undefined;
        if (map && map.getZoom() >= 14.5) {
          const b = map.getBounds();
          bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        }
        const data = await callApi("step", { steps: stepSpeed, bbox });
        if (data.frame) pushFrame(data.frame, false);
      } catch (err) {
        setPlaying(false);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        steppingRef.current = false;
      }
    }, STEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [playing, active, stepSpeed, callApi, pushFrame]);

  const handleStepOnce = async () => {
    setError(null);
    try {
      const data = await callApi("step", { steps: 5 });
      if (data.frame) pushFrame(data.frame, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDetectCongestion = async () => {
    setError(null);
    try {
      const data = await callApi("detect_congestion", { topK: 8 });
      setCongestionEdges(data.topEdges ?? []);
      setSideTab("congestion");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSnapshot = async () => {
    setError(null);
    try {
      const data = await callApi("save_snapshot", { name: "baseline" });
      setSnapshotNotice(`已保存快照 (t=${data.t}s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadSnapshot = async () => {
    setPlaying(false);
    setError(null);
    try {
      const data = await callApi("load_snapshot", { name: "baseline" });
      if (data.frame) pushFrame(data.frame, true);
      setSnapshotNotice(`已回滚至快照 (t=${data.frame?.t ?? 0}s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplySignal = async () => {
    if (!selectedTlsId || phaseDraft.length === 0) return;
    setError(null);
    try {
      const data = await callApi("update_signal_plan", {
        tlsId: selectedTlsId,
        phaseDurations: phaseDraft,
      });
      if (data.updated) {
        setSignals((prev) => prev.map((s) => (s.tlsId === selectedTlsId ? data.updated : s)));
        setSnapshotNotice(`已热更新路口 ${selectedTlsId} 配时`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCompareSignal = async () => {
    if (!selectedTlsId || phaseDraft.length === 0) return;
    setPlaying(false);
    setLoading(true);
    setError(null);
    try {
      const data = await callApi("compare_scenarios", {
        tlsId: selectedTlsId,
        phaseDurations: phaseDraft,
        horizonSec: 90,
      });
      setCompareResult(data as CompareResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRunStagger = async () => {
    setPlaying(false);
    setLoading(true);
    setError(null);
    try {
      const data = await callApi("apply_stagger_scenario", {
        scenarioId,
        participationRatePct: staggerPct,
        shiftMinutes: staggerShift,
        horizonSec: 240,
      });
      setStaggerResult(data as StaggerResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const activeSignal = signals.find((s) => s.tlsId === selectedTlsId) ?? null;

  return (
    <div className={styles.root} aria-label="城市级一体化实时路网推演画布">
      <div className={styles.toolbar}>
        <div className={styles.toolbarGroup}>
          <select
            className={styles.select}
            aria-label="选择推演场景"
            value={scenarioId}
            disabled={loading}
            onChange={(e) => {
              const next = e.target.value as ScenarioChoice;
              setScenarioId(next);
              void loadScenario(next);
            }}
          >
            <option value="wuxi-xishan">无锡锡山区（城市级路网）</option>
            <option value="chongqing-yuzhong">重庆渝中半岛（备选城市路网）</option>
            <option value="arterial-grid">城市信控干道示范场景</option>
            <option value="xinlian-highway">新联高速示范场景</option>
          </select>

          <button
            type="button"
            className={`${styles.btn} ${playing ? styles.btnPrimary : ""}`}
            disabled={loading || !frame}
            onClick={() => setPlaying((v) => !v)}
          >
            {playing ? "⏸ 暂停" : "▶ 播放"}
          </button>

          <button type="button" className={styles.btn} disabled={loading || playing || !frame} onClick={handleStepOnce}>
            +5s
          </button>

          <select
            className={styles.select}
            aria-label="仿真步进倍速"
            value={stepSpeed}
            onChange={(e) => setStepSpeed(Number(e.target.value))}
          >
            <option value={1}>1×</option>
            <option value={2}>2×</option>
            <option value={5}>5×</option>
          </select>

          <div role="tablist" aria-label="开源环境风格" style={{ display: "inline-flex", gap: 3 }}>
            {SUMO_BASEMAP_LIST.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={basemapId === opt.id}
                className={`${styles.btn} ${basemapId === opt.id ? styles.btnPrimary : ""}`}
                onClick={() => setBasemapId(opt.id)}
                title={opt.label}
              >
                {opt.shortLabel}
              </button>
            ))}
          </div>

          <button type="button" className={styles.btn} disabled={loading} onClick={() => void loadScenario(scenarioId)}>
            {loading ? "加载中…" : "重置"}
          </button>
        </div>

        <div className={styles.toolbarGroup}>
          {frame && (
            <>
              <span className={styles.kpiPill}>
                t = <strong>{frame.t.toFixed(0)}s</strong>
              </span>
              <span className={styles.kpiPill}>
                在途 <strong>{frame.vehicleCount}</strong> · 排队 <strong>{frame.haltingCount}</strong>
              </span>
              <span className={styles.kpiPill}>
                均速 <strong>{frame.meanSpeedKph} km/h</strong>
              </span>
            </>
          )}
          <button type="button" className={styles.btn} disabled={loading || !frame} onClick={handleSaveSnapshot}>
            保存快照
          </button>
          <button type="button" className={styles.btn} disabled={loading || !frame} onClick={handleLoadSnapshot}>
            回滚快照
          </button>
        </div>
      </div>

      <div className={styles.body}>
        <div className={styles.mapStage}>
          <div ref={mapContainerRef} className={styles.mapCanvas} />
          <div className={styles.mapOverlayTop}>
            <span className={styles.engineBadge}>
              一体化实时路网引擎 ({edgeCount > 0 ? `${edgeCount} 路段` : "加载中"})
            </span>
            {snapshotNotice && <span className={styles.kpiPill}>{snapshotNotice}</span>}
          </div>
          <div className={styles.mapLegend}>
            <span className={styles.legendItem}>
              <span className={styles.dot} style={{ background: "#10b981" }} />
              畅通 (&gt;28 km/h)
            </span>
            <span className={styles.legendItem}>
              <span className={styles.dot} style={{ background: "#f59e0b" }} />
              缓行 (8–28 km/h)
            </span>
            <span className={styles.legendItem}>
              <span className={styles.dot} style={{ background: "#ef4444" }} />
              排队 (&lt;8 km/h)
            </span>
            <span className={styles.legendItem}>放大后自动展开真实多车道沥青路面与车道虚线 · {SUMO_BASEMAPS[basemapId].attribution}</span>
          </div>
        </div>

        <aside className={styles.sidePanel} aria-label="实时推演控制与分析面板">
          <div className={styles.sideTabs} role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === "congestion"}
              className={`${styles.sideTab} ${sideTab === "congestion" ? styles.sideTabActive : ""}`}
              onClick={() => setSideTab("congestion")}
            >
              拥堵检测
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === "signals"}
              className={`${styles.sideTab} ${sideTab === "signals" ? styles.sideTabActive : ""}`}
              onClick={() => setSideTab("signals")}
            >
              信号配时 ({signals.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === "stagger"}
              className={`${styles.sideTab} ${sideTab === "stagger" ? styles.sideTabActive : ""}`}
              onClick={() => setSideTab("stagger")}
            >
              错峰实证
            </button>
          </div>

          <div className={styles.sideContent}>
            {error && <div className={styles.errorBox}>{error}</div>}

            {sideTab === "congestion" && (
              <>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={loading || !frame}
                  onClick={handleDetectCongestion}
                >
                  执行全城拥堵检测
                </button>
                {congestionEdges.length === 0 ? (
                  <div className={styles.metaText}>当前时刻暂无显著排队路段，可点击播放或 +5s 推进仿真。</div>
                ) : (
                  congestionEdges.map((edge) => (
                    <button
                      key={edge.edgeId}
                      type="button"
                      className={`${styles.listCard} ${focusedEdgeId === edge.edgeId ? styles.listCardActive : ""}`}
                      onClick={() => setFocusedEdgeId((prev) => (prev === edge.edgeId ? null : edge.edgeId))}
                    >
                      <div className={styles.rowBetween}>
                        <span className={styles.cardTitle}>路段 {edge.edgeId}</span>
                        <span className={edge.severity === "congested" ? styles.badgeDanger : styles.badgeWarn}>
                          {edge.severity === "congested" ? "拥堵" : "轻度排队"}
                        </span>
                      </div>
                      <div className={styles.metaText}>
                        排队 {edge.haltingVehicles} 辆 · 等待 {edge.waitingTimeSec}s · 均速 {edge.meanSpeedKph} km/h
                      </div>
                    </button>
                  ))
                )}
              </>
            )}

            {sideTab === "signals" && (
              <>
                {signals.length === 0 ? (
                  <div className={styles.metaText}>当前场景无信号灯路口。</div>
                ) : (
                  <>
                    <select
                      className={styles.select}
                      value={selectedTlsId ?? ""}
                      onChange={(e) => setSelectedTlsId(e.target.value)}
                    >
                      {signals.map((s) => (
                        <option key={s.tlsId} value={s.tlsId}>
                          路口 {s.tlsId}（周期 {s.cycleLength}s · {s.phases.length} 相位）
                        </option>
                      ))}
                    </select>

                    {activeSignal && (
                      <>
                        {activeSignal.phases.map((ph, idx) => (
                          <div key={ph.index} className={styles.phaseRow}>
                            <span>P{ph.index + 1}</span>
                            <code style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{ph.state}</code>
                            <input
                              type="number"
                              min={3}
                              max={180}
                              className={styles.phaseInput}
                              value={phaseDraft[idx] ?? ph.duration}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setPhaseDraft((prev) => prev.map((v, i) => (i === idx ? val : v)));
                              }}
                            />
                          </div>
                        ))}

                        <div className={styles.rowBetween}>
                          <button type="button" className={styles.btn} disabled={loading} onClick={handleApplySignal}>
                            热更新配时
                          </button>
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnPrimary}`}
                            disabled={loading}
                            onClick={handleCompareSignal}
                          >
                            同起点对照 (90s)
                          </button>
                        </div>
                      </>
                    )}

                    {compareResult && (
                      <div className={styles.resultBox}>
                        <strong>路口 {compareResult.tlsId} 同起点配对对照（t={compareResult.originTime}s）</strong>
                        <span>
                          平均排队：{compareResult.baseline.meanHaltingVehicles} →{" "}
                          <strong>{compareResult.candidate.meanHaltingVehicles}</strong> 辆（
                          {compareResult.deltas.meanHaltingDeltaPct > 0 ? "+" : ""}
                          {compareResult.deltas.meanHaltingDeltaPct}%）
                        </span>
                        <span>
                          累计等待：{compareResult.baseline.meanTotalWaitingSec} →{" "}
                          <strong>{compareResult.candidate.meanTotalWaitingSec}</strong> s（
                          {compareResult.deltas.meanWaitingDeltaPct > 0 ? "+" : ""}
                          {compareResult.deltas.meanWaitingDeltaPct}%）
                        </span>
                        <span>
                          通过车辆：{compareResult.baseline.arrivedVehicles} →{" "}
                          <strong>{compareResult.candidate.arrivedVehicles}</strong> 辆
                        </span>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {sideTab === "stagger" && (
              <>
                <label className={styles.sliderItem}>
                  <span className={styles.rowBetween}>
                    <span>错峰参与率</span>
                    <strong>{staggerPct}%</strong>
                  </span>
                  <input
                    type="range"
                    className={styles.sliderInput}
                    min={0}
                    max={40}
                    step={5}
                    value={staggerPct}
                    onChange={(e) => setStaggerPct(Number(e.target.value))}
                  />
                </label>

                <label className={styles.sliderItem}>
                  <span className={styles.rowBetween}>
                    <span>延后出发时长</span>
                    <strong>{staggerShift} 分钟</strong>
                  </span>
                  <input
                    type="range"
                    className={styles.sliderInput}
                    min={5}
                    max={30}
                    step={5}
                    value={staggerShift}
                    onChange={(e) => setStaggerShift(Number(e.target.value))}
                  />
                </label>

                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={loading}
                  onClick={handleRunStagger}
                >
                  {loading ? "微观错峰实证运行中…" : "运行全城错峰实证"}
                </button>

                {staggerResult && (
                  <div className={styles.resultBox}>
                    <strong>微观推演实证结果（配对种子）</strong>
                    <span>
                      错峰车辆：{staggerResult.shiftedTrips} / {staggerResult.totalTrips} 辆（
                      {staggerResult.participationRatePct}% · +{staggerResult.shiftMinutes}m）
                    </span>
                    <span>
                      平均排队：{staggerResult.baseline.meanHaltingVehicles} →{" "}
                      <strong>{staggerResult.staggered.meanHaltingVehicles}</strong> 辆（
                      <span className={staggerResult.deltas.meanHaltingDeltaPct <= 0 ? styles.badgeOk : styles.badgeDanger}>
                        {staggerResult.deltas.meanHaltingDeltaPct}%
                      </span>
                      ）
                    </span>
                    <span>
                      平均车速：{staggerResult.baseline.meanSpeedKph} →{" "}
                      <strong>{staggerResult.staggered.meanSpeedKph}</strong> km/h
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
