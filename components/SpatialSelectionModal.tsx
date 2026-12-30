"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  MapMouseEvent,
  Marker as MapLibreMarker,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  getActivityChainMapStyleUrl,
  type ActivityChainBasemap,
} from "@/lib/activity-chain-map-style";
import styles from "./SpatialSelectionModal.module.css";

type SelectionMode = "point" | "polygon";

interface SavedSelection {
  id: string;
  label: string;
  text: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onInsert: (text: string) => void;
}

const STORAGE_KEY = "pi-spatial-selections-v1";
const DEFAULT_CENTER: [number, number] = [120.408, 31.590];

const PRESET_ZONES: { name: string; polygon: [number, number][] }[] = [
  {
    name: "锡山经开区-东亭核心片区",
    polygon: [
      [120.355, 31.596],
      [120.408, 31.596],
      [120.408, 31.572],
      [120.355, 31.572],
    ],
  },
  {
    name: "锡东新城-无锡东站商务区",
    polygon: [
      [120.422, 31.604],
      [120.468, 31.604],
      [120.468, 31.582],
      [120.422, 31.582],
    ],
  },
];

function computePolygonAreaKm2(points: [number, number][]): number {
  if (points.length < 3) return 0;
  const avgLatRad =
    (points.reduce((sum, p) => sum + p[1], 0) / points.length) * (Math.PI / 180);
  const kmPerDegLat = 110.574;
  const kmPerDegLng = 111.32 * Math.cos(avgLatRad);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [lng1, lat1] = points[i];
    const [lng2, lat2] = points[(i + 1) % points.length];
    const x1 = lng1 * kmPerDegLng;
    const y1 = lat1 * kmPerDegLat;
    const x2 = lng2 * kmPerDegLng;
    const y2 = lat2 * kmPerDegLat;
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

function loadRecentSelections(): SavedSelection[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedSelection =>
        Boolean(item && typeof item.id === "string" && typeof item.label === "string" && typeof item.text === "string"),
    );
  } catch {
    return [];
  }
}

function saveRecentSelection(entry: SavedSelection): SavedSelection[] {
  const prev = loadRecentSelections().filter((item) => item.text !== entry.text);
  const next = [entry, ...prev].slice(0, 5);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  return next;
}

export function SpatialSelectionModal({ open, onClose, onInsert }: Props) {
  const [mode, setMode] = useState<SelectionMode>("point");
  const [basemap, setBasemap] = useState<ActivityChainBasemap>("liberty");
  const [label, setLabel] = useState("选中地点");
  const [point, setPoint] = useState<[number, number] | null>(null);
  const [polygon, setPolygon] = useState<[number, number][]>([]);
  const [recent, setRecent] = useState<SavedSelection[]>([]);
  const [mapReady, setMapReady] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const markerRef = useRef<MapLibreMarker | null>(null);
  const modeRef = useRef<SelectionMode>(mode);
  modeRef.current = mode;

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentSelections());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const container = mapContainerRef.current;
    if (!container) return;

    let disposed = false;
    let observer: ResizeObserver | undefined;
    setMapReady(false);

    void import("maplibre-gl").then((maplibre) => {
      if (disposed || !mapContainerRef.current) return;
      maplibreRef.current = maplibre;
      maplibre.setWorkerUrl("/api/maplibre/maplibre-gl-worker.mjs");

      const isDark = document.documentElement.classList.contains("dark");
      const map = new maplibre.Map({
        container: mapContainerRef.current,
        style: getActivityChainMapStyleUrl(isDark, basemap),
        center: DEFAULT_CENTER,
        zoom: 12.8,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
      });
      mapRef.current = map;
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");

      observer = new ResizeObserver(() => map.resize());
      observer.observe(mapContainerRef.current);

      map.on("error", () => {
        // Ignore transient tile load errors so coordinate picking stays responsive.
      });

      const initLayers = () => {
        if (disposed || map.getSource("spatial-poly")) return;
        map.addSource("spatial-poly", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "spatial-poly-fill",
          type: "fill",
          source: "spatial-poly",
          paint: { "fill-color": "#2563eb", "fill-opacity": 0.18 },
        });
        map.addLayer({
          id: "spatial-poly-line",
          type: "line",
          source: "spatial-poly",
          paint: { "line-color": "#2563eb", "line-width": 2.5, "line-dasharray": [3, 2] },
        });
        map.addLayer({
          id: "spatial-poly-pts",
          type: "circle",
          source: "spatial-poly",
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-radius": 5,
            "circle-color": "#2563eb",
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 2,
          },
        });
        setMapReady(true);
      };

      if (map.isStyleLoaded()) {
        initLayers();
      } else {
        map.once("style.load", initLayers);
      }

      map.on("click", (event: MapMouseEvent) => {
        const coord: [number, number] = [event.lngLat.lng, event.lngLat.lat];
        if (modeRef.current === "point") {
          setPoint(coord);
        } else {
          setPolygon((prev) => [...prev, coord]);
        }
      });
    });

    return () => {
      disposed = true;
      observer?.disconnect();
      markerRef.current?.remove();
      markerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [open, basemap]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    if (mode === "point" && point) {
      if (!markerRef.current) {
        markerRef.current = new maplibre.Marker({ color: "#2563eb" })
          .setLngLat(point)
          .addTo(map);
      } else {
        markerRef.current.setLngLat(point);
      }
    } else {
      markerRef.current?.remove();
      markerRef.current = null;
    }

    const src = map.getSource("spatial-poly") as GeoJSONSource | undefined;
    if (!src) return;
    if (mode !== "polygon" || polygon.length === 0) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const features: GeoJSON.Feature[] = polygon.map((pt, index) => ({
      type: "Feature",
      properties: { index },
      geometry: { type: "Point", coordinates: pt },
    }));
    if (polygon.length >= 2) {
      const closed = polygon.length >= 3 ? [...polygon, polygon[0]] : polygon;
      features.push({
        type: "Feature",
        properties: {},
        geometry:
          polygon.length >= 3
            ? { type: "Polygon", coordinates: [closed] }
            : { type: "LineString", coordinates: closed },
      });
    }
    src.setData({ type: "FeatureCollection", features });
  }, [mode, point, polygon, mapReady]);

  const summary = useMemo(() => {
    const cleanLabel = label.trim() || (mode === "point" ? "选中地点" : "研究片区");
    if (mode === "point") {
      if (!point) return { ready: false, text: "", info: "请在地图上点击选择一个位置点" };
      const text = `【空间选区·选点：${cleanLabel}（${point[0].toFixed(5)}, ${point[1].toFixed(5)}）】`;
      return {
        ready: true,
        text,
        info: `经度: ${point[0].toFixed(5)}\n纬度: ${point[1].toFixed(5)}`,
      };
    }
    if (polygon.length < 3) {
      return {
        ready: false,
        text: "",
        info: `已选 ${polygon.length} 个顶点（至少需要 3 个顶点围成区域）`,
      };
    }
    const areaKm2 = computePolygonAreaKm2(polygon);
    const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length;
    const cy = polygon.reduce((s, p) => s + p[1], 0) / polygon.length;
    const text = `【空间选区·多边形：${cleanLabel}（面积约 ${areaKm2.toFixed(2)} km²，中心 ${cx.toFixed(5)}, ${cy.toFixed(5)}，${polygon.length} 顶点）】`;
    return {
      ready: true,
      text,
      info: `顶点数: ${polygon.length}\n面积: 约 ${areaKm2.toFixed(2)} km²\n中心: ${cx.toFixed(5)}, ${cy.toFixed(5)}`,
    };
  }, [mode, label, point, polygon]);

  if (!open || typeof document === "undefined") return null;

  const handleConfirm = () => {
    if (!summary.ready) return;
    const cleanLabel = label.trim() || (mode === "point" ? "选中地点" : "研究片区");
    setRecent(
      saveRecentSelection({
        id: String(Date.now()),
        label: cleanLabel,
        text: summary.text,
      }),
    );
    onInsert(summary.text);
    onClose();
  };

  return createPortal(
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="地图选区"
    >
      <div className={styles.modal}>
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <h2 className={styles.title}>地图选区</h2>
            <div className={styles.modeTabs}>
              <button
                type="button"
                className={`${styles.modeTab} ${mode === "point" ? styles.modeTabActive : ""}`}
                onClick={() => {
                  setMode("point");
                  if (label === "研究片区") setLabel("选中地点");
                }}
              >
                选点（活动节点）
              </button>
              <button
                type="button"
                className={`${styles.modeTab} ${mode === "polygon" ? styles.modeTabActive : ""}`}
                onClick={() => {
                  setMode("polygon");
                  if (label === "选中地点") setLabel("研究片区");
                }}
              >
                框选区域（片区/园区）
              </button>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className={styles.smallBtn}
              onClick={() =>
                setBasemap((prev) =>
                  prev === "liberty" ? "positron" : prev === "positron" ? "dark" : "liberty",
                )
              }
              title="切换矢量底图风格（标准彩绘 / 浅灰极简 / 暗夜大屏）"
            >
              {basemap === "liberty" ? "标准彩绘" : basemap === "positron" ? "浅灰极简" : "暗夜大屏"}
            </button>
            <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="关闭">
              ×
            </button>
          </div>
        </div>

        <div className={styles.main}>
          <div className={styles.mapWrap}>
            <div ref={mapContainerRef} className={styles.mapCanvas} />
            <div className={styles.mapHint}>
              {mode === "point"
                ? "点击地图任意位置放置活动节点坐标"
                : "依次点击地图添加多边形顶点（至少 3 点围成片区）"}
            </div>
          </div>

          <div className={styles.sidebar}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="spatial-label-input">
                地点/片区名称
              </label>
              <input
                id="spatial-label-input"
                type="text"
                className={styles.input}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={mode === "point" ? "如：东亭 / 荟聚中心 / 无锡东站" : "如：锡山经开区-东亭核心片区"}
              />
            </div>

            <div className={styles.field}>
              <span className={styles.label}>选区信息</span>
              <div className={styles.infoBox} style={{ whiteSpace: "pre-line" }}>
                {summary.info}
              </div>
            </div>

            {mode === "polygon" && (
              <div className={styles.field}>
                <span className={styles.label}>多边形操作与快捷片区</span>
                <div className={styles.btnRow}>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    disabled={polygon.length === 0}
                    onClick={() => setPolygon((prev) => prev.slice(0, -1))}
                  >
                    撤销上一点
                  </button>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    disabled={polygon.length === 0}
                    onClick={() => setPolygon([])}
                  >
                    清空
                  </button>
                </div>
                <div className={styles.btnRow}>
                  {PRESET_ZONES.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className={styles.smallBtn}
                      onClick={() => {
                        setLabel(preset.name);
                        setPolygon(preset.polygon);
                      }}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {recent.length > 0 && (
              <div className={styles.field}>
                <span className={styles.label}>最近选区（点击直接插入）</span>
                <div className={styles.recentList}>
                  {recent.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={styles.recentItem}
                      title={item.text}
                      onClick={() => {
                        onInsert(item.text);
                        onClose();
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className={styles.footer}>
          <span className={styles.previewText} title={summary.text}>
            {summary.ready ? summary.text : "完成地图选点或框选后，可插入到提问框"}
          </span>
          <button
            type="button"
            className={styles.confirmBtn}
            disabled={!summary.ready}
            onClick={handleConfirm}
          >
            插入到提问
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
