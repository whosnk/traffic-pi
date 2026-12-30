"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, Marker as MapLibreMarker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  getActivityChainMapStyleUrl,
  type ActivityChainBasemap,
} from "@/lib/activity-chain-map-style";
import type { ActivityChainToolResult } from "@/lib/activity-chain-engine";
import styles from "./ActivityChainDrawer.module.css";

interface Props {
  result: ActivityChainToolResult;
  isDark: boolean;
  onClose: () => void;
}

const BASEMAP_ORDER: ActivityChainBasemap[] = ["liberty", "positron", "dark"];
const BASEMAP_LABEL: Record<ActivityChainBasemap, string> = {
  liberty: "标准彩绘",
  positron: "浅灰极简",
  dark: "暗夜大屏",
};

export function ActivityChainDrawer({ result, isDark, onClose }: Props) {
  const [fullscreen, setFullscreen] = useState(false);
  const [basemap, setBasemap] = useState<ActivityChainBasemap>(isDark ? "dark" : "liberty");
  const [mapNotice, setMapNotice] = useState<string | null>(null);
  const [focusedStopIndex, setFocusedStopIndex] = useState<number | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string>(() =>
    result.type === "activity-chain-personal"
      ? result.recommendedPlanId || result.plans[0]?.id || ""
      : "",
  );
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  useEffect(() => {
    setFocusedStopIndex(null);
    if (result.type === "activity-chain-personal") {
      setSelectedPlanId(result.recommendedPlanId || result.plans[0]?.id || "");
    }
  }, [result]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    let disposed = false;
    let observer: ResizeObserver | undefined;
    const markers: MapLibreMarker[] = [];
    setMapNotice(null);

    void import("maplibre-gl").then((maplibre) => {
      if (disposed || !mapContainerRef.current) return;
      maplibre.setWorkerUrl("/api/maplibre/maplibre-gl-worker.mjs");

      const map = new maplibre.Map({
        container: mapContainerRef.current,
        style: getActivityChainMapStyleUrl(isDark, basemap),
        center: result.map.center,
        zoom: result.map.zoom,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
      });
      mapRef.current = map;
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");

      observer = new ResizeObserver(() => map.resize());
      observer.observe(mapContainerRef.current);

      map.on("error", () => {
        setMapNotice("在线矢量底图加载受限，路径与活动节点仍正常展示。");
      });

      const addOverlayLayers = () => {
        if (disposed) return;

        if (result.map.mode === "route") {
          const primaryCoords = result.map.routeCoordinates;
          const altCoords = result.map.altRouteCoordinates;

          if (primaryCoords.length >= 2 && !map.getSource("ac-primary-route")) {
            map.addSource("ac-primary-route", {
              type: "geojson",
              data: {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: primaryCoords },
              },
            });
            map.addLayer({
              id: "ac-primary-route-line",
              type: "line",
              source: "ac-primary-route",
              layout: { "line-cap": "round", "line-join": "round" },
              paint: { "line-color": "#2563eb", "line-width": 4.5, "line-opacity": 0.92 },
            });
          }

          if (altCoords.length >= 2 && !map.getSource("ac-alt-route")) {
            map.addSource("ac-alt-route", {
              type: "geojson",
              data: {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: altCoords },
              },
            });
            map.addLayer({
              id: "ac-alt-route-line",
              type: "line",
              source: "ac-alt-route",
              layout: { "line-cap": "round", "line-join": "round" },
              paint: {
                "line-color": "#10b981",
                "line-width": 3.5,
                "line-dasharray": [2, 2],
                "line-opacity": 0.85,
              },
            });
          }

          const bounds = new maplibre.LngLatBounds();
          markerElsRef.current.clear();
          for (const stop of result.map.stops) {
            bounds.extend([stop.lng, stop.lat]);
            const el = document.createElement("div");
            el.style.width = "26px";
            el.style.height = "26px";
            el.style.borderRadius = "999px";
            el.style.background = stop.status === "conflict" ? "#ef4444" : "#2563eb";
            el.style.color = "#ffffff";
            el.style.fontSize = "12px";
            el.style.fontWeight = "700";
            el.style.display = "flex";
            el.style.alignItems = "center";
            el.style.justifyContent = "center";
            el.style.border = "2px solid #ffffff";
            el.style.boxShadow = "0 2px 8px rgba(15, 23, 42, 0.35)";
            el.style.cursor = "pointer";
            el.style.transition = "transform 0.16s ease, box-shadow 0.16s ease";
            el.textContent = String(stop.index);
            el.addEventListener("click", () => {
              setFocusedStopIndex(stop.index);
            });
            markerElsRef.current.set(stop.index, el);

            const popupHtml = `<div style="font-size:12px;line-height:1.5;color:#0f172a">
              <strong>${stop.index}. ${stop.name}</strong><br/>
              活动：${stop.activity}<br/>
              时间：${stop.time}${stop.deadline ? `（截止 ${stop.deadline}）` : ""}
            </div>`;
            const marker = new maplibre.Marker({ element: el })
              .setLngLat([stop.lng, stop.lat])
              .setPopup(new maplibre.Popup({ offset: 14 }).setHTML(popupHtml))
              .addTo(map);
            markers.push(marker);
          }
          for (const pt of primaryCoords) bounds.extend(pt);
          if (!bounds.isEmpty()) {
            map.fitBounds(bounds, { padding: 48, maxZoom: 14.5, duration: 0 });
          }
        } else {
          const ring = result.map.polygon;
          if (ring.length >= 3 && !map.getSource("ac-zone")) {
            map.addSource("ac-zone", {
              type: "geojson",
              data: {
                type: "Feature",
                properties: { name: result.map.areaName },
                geometry: { type: "Polygon", coordinates: [ring] },
              },
            });
            map.addLayer({
              id: "ac-zone-fill",
              type: "fill",
              source: "ac-zone",
              paint: { "fill-color": "#2563eb", "fill-opacity": 0.18 },
            });
            map.addLayer({
              id: "ac-zone-outline",
              type: "line",
              source: "ac-zone",
              paint: {
                "line-color": "#2563eb",
                "line-width": 2.5,
                "line-dasharray": [3, 2],
              },
            });

            const bounds = new maplibre.LngLatBounds();
            for (const pt of ring) bounds.extend(pt);
            if (!bounds.isEmpty()) {
              map.fitBounds(bounds, { padding: 48, maxZoom: 14.2, duration: 0 });
            }

            const labelEl = document.createElement("div");
            labelEl.style.padding = "4px 10px";
            labelEl.style.borderRadius = "999px";
            labelEl.style.background = "#1d4ed8";
            labelEl.style.color = "#ffffff";
            labelEl.style.fontSize = "11px";
            labelEl.style.fontWeight = "600";
            labelEl.style.boxShadow = "0 2px 8px rgba(15, 23, 42, 0.3)";
            labelEl.textContent = result.map.areaName;
            const marker = new maplibre.Marker({ element: labelEl })
              .setLngLat(result.map.center)
              .addTo(map);
            markers.push(marker);
          }
        }
      };

      if (map.isStyleLoaded()) {
        addOverlayLayers();
      } else {
        map.once("style.load", addOverlayLayers);
      }
    }).catch(() => {
      if (!disposed) setMapNotice("地图组件初始化失败，请刷新页面重试。");
    });

    const markerEls = markerElsRef.current;
    return () => {
      disposed = true;
      observer?.disconnect();
      markerEls.clear();
      for (const m of markers) m.remove();
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [result, isDark, basemap]);

  // Sync focused stop & active plan highlight on map
  useEffect(() => {
    const map = mapRef.current;
    for (const [idx, el] of markerElsRef.current.entries()) {
      const isFocused = focusedStopIndex === idx;
      el.style.transform = isFocused ? "scale(1.28)" : "scale(1)";
      el.style.boxShadow = isFocused
        ? "0 0 0 5px rgba(37, 99, 235, 0.32), 0 4px 12px rgba(15, 23, 42, 0.4)"
        : "0 2px 8px rgba(15, 23, 42, 0.35)";
    }
    if (map && result.map.mode === "route") {
      if (focusedStopIndex !== null) {
        const target = result.map.stops.find((s) => s.index === focusedStopIndex);
        if (target) {
          map.easeTo({ center: [target.lng, target.lat], zoom: Math.max(map.getZoom(), 14), duration: 360 });
        }
      }
      if (
        result.type === "activity-chain-personal" &&
        map.getLayer("ac-primary-route-line") &&
        map.getLayer("ac-alt-route-line")
      ) {
        const isOriginal = selectedPlanId === "original";
        map.setPaintProperty("ac-primary-route-line", "line-opacity", isOriginal ? 0.95 : 0.32);
        map.setPaintProperty("ac-alt-route-line", "line-opacity", isOriginal ? 0.35 : 0.95);
      }
    }
  }, [focusedStopIndex, selectedPlanId, result]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      mapRef.current?.resize();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [fullscreen]);

  const activePlan =
    result.type === "activity-chain-personal"
      ? result.plans.find((p) => p.id === selectedPlanId) ?? result.plans[0]
      : null;

  const cycleBasemap = () => {
    setBasemap((prev) => BASEMAP_ORDER[(BASEMAP_ORDER.indexOf(prev) + 1) % BASEMAP_ORDER.length]);
  };

  return (
    <aside
      className={`${styles.drawer} ${fullscreen ? styles.drawerFullscreen : ""}`}
      aria-label="活动链地图与时间轴预览"
    >
      <div className={styles.header}>
        <div className={styles.headerTitleWrap}>
          <h2 className={styles.headerTitle}>{result.title}</h2>
          <span className={styles.headerSub}>地图与详情</span>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={cycleBasemap}
            title="切换矢量底图风格（标准彩绘 / 浅灰极简 / 暗夜大屏）"
          >
            {BASEMAP_LABEL[basemap]}
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={() => setFullscreen((v) => !v)}
          >
            {fullscreen ? "还原分屏" : "全屏"}
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onClose}
            aria-label="关闭地图预览"
          >
            ×
          </button>
        </div>
      </div>

      <div className={styles.mapStage}>
        <div ref={mapContainerRef} className={styles.mapCanvas} />
        {mapNotice && (
          <div
            role="status"
            style={{
              position: "absolute",
              top: 10,
              left: 10,
              zIndex: 4,
              padding: "5px 9px",
              borderRadius: 7,
              background: "color-mix(in srgb, var(--bg) 90%, transparent)",
              border: "1px solid var(--border)",
              fontSize: 11,
              color: "var(--text-muted)",
            }}
          >
            {mapNotice}
          </div>
        )}
        <div className={styles.mapLegend}>
          {result.map.mode === "route" ? (
            result.type === "activity-chain-sequence" ? (
              <>
                <span className={styles.legendItem}>
                  <span className={styles.legendLinePrimary} />
                  最优顺路路径
                </span>
                <span className={styles.legendItem}>
                  <span className={styles.legendLineAlt} />
                  原顺序绕行路径
                </span>
              </>
            ) : result.type === "activity-chain-personal" ? (
              <>
                <span className={styles.legendItem}>
                  <span className={styles.legendLinePrimary} />
                  原计划链路径
                </span>
                <span className={styles.legendItem}>
                  <span className={styles.legendLineAlt} />
                  直达/备选路径
                </span>
              </>
            ) : (
              <span className={styles.legendItem}>
                <span className={styles.legendLinePrimary} />
                {result.map.routeSource === "osrm" ? "真实路网路径" : "起讫点参考路径"}
              </span>
            )
          ) : (
            <span className={styles.legendItem}>
              <span className={styles.legendZone} />
              研究片区：{result.map.areaName}
            </span>
          )}
        </div>
      </div>

      <div className={styles.detailBody}>
        <p className={styles.headline}>{result.headline}</p>

        {result.type === "activity-chain-personal" && activePlan ? (
          <>
            <div className={styles.planTabs}>
              {result.plans.map((plan) => (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => setSelectedPlanId(plan.id)}
                  className={`${styles.planTab} ${
                    plan.id === activePlan.id ? styles.planTabActive : ""
                  }`}
                >
                  {plan.title} · {plan.tag}
                </button>
              ))}
            </div>

            <div className={styles.stepList}>
              {activePlan.segments.map((seg, idx) => {
                const isStepFocused = seg.stopIndex !== undefined && focusedStopIndex === seg.stopIndex;
                return (
                  <button
                    key={`${seg.label}-${idx}`}
                    type="button"
                    onClick={() => setFocusedStopIndex(seg.stopIndex ?? null)}
                    onMouseEnter={() => {
                      if (seg.stopIndex !== undefined) setFocusedStopIndex(seg.stopIndex);
                    }}
                    className={`${styles.stepItem} ${
                      seg.status === "conflict" ? styles.stepConflict : ""
                    } ${isStepFocused ? styles.stepActive : ""}`}
                  >
                    <span className={styles.stepClock}>
                      {seg.startClock}–{seg.endClock}
                    </span>
                    <div className={styles.stepMain}>
                      <span className={styles.stepLabel}>{seg.label}</span>
                      <span className={styles.stepDetail}>{seg.detail}</span>
                    </div>
                    <span className={styles.stepDur}>{seg.durationMinutes} 分钟</span>
                  </button>
                );
              })}
            </div>

            {result.assumptionsNote && (
              <div className={styles.noteBox}>{result.assumptionsNote}</div>
            )}
          </>
        ) : result.type === "activity-chain-population" ? (
          <>
            <div className={styles.groupGrid}>
              {result.groups.map((g) => (
                <div key={g.id} className={styles.groupCard}>
                  <div className={styles.groupTop}>
                    <span className={styles.groupName}>{g.name}</span>
                    <span className={styles.groupDelta}>
                      {g.queueDeltaPct === 0 ? "基准" : `${g.queueDeltaPct}%`}
                    </span>
                  </div>
                  <div className={styles.groupMetrics}>
                    <span>平均排队：{g.meanExitQueue} 辆</span>
                    <span>平均延误：{g.meanDelayMin} 分</span>
                    <span>迟到率：{g.latenessRatePct}%</span>
                    <span>完成率：{g.completionRatePct}%</span>
                  </div>
                  <div className={styles.groupNote}>{g.note}</div>
                </div>
              ))}
            </div>
            {result.tradeoffWarning && (
              <div className={styles.noteBox}>{result.tradeoffWarning}</div>
            )}
          </>
        ) : result.type === "activity-chain-modes" ? (
          <div className={styles.groupGrid}>
            {result.modes.map((m) => (
              <div key={m.id} className={styles.groupCard}>
                <div className={styles.groupTop}>
                  <span className={styles.groupName}>{m.name}</span>
                  <span className={styles.groupDelta}>准点 {m.onTimeProbabilityPct}%</span>
                </div>
                <div className={styles.groupMetrics}>
                  <span>P50：{m.p50Minutes} 分钟</span>
                  <span>P85：{m.p85Minutes} 分钟</span>
                  <span>费用：¥{m.costYuan}</span>
                  <span>碳排：{m.co2Kg} kg</span>
                </div>
                <div className={styles.groupNote}>{m.riskNote}</div>
              </div>
            ))}
          </div>
        ) : result.type === "activity-chain-departure-window" ? (
          <div className={styles.stepList}>
            {result.slots.map((s) => (
              <div
                key={s.departureClock}
                className={`${styles.stepItem} ${s.status === "late" ? styles.stepConflict : ""}`}
              >
                <span className={styles.stepClock}>{s.departureClock}</span>
                <div className={styles.stepMain}>
                  <span className={styles.stepLabel}>
                    预计到达 {s.arrivalClock}（准点率 {s.onTimeProbabilityPct}%）
                  </span>
                  <span className={styles.stepDetail}>
                    估算车程 {s.estimatedDriveMin} 分钟 · {s.bufferMinutes >= 0 ? `富余 ${s.bufferMinutes} 分钟` : `迟到 ${Math.abs(s.bufferMinutes)} 分钟`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : result.type === "activity-chain-profile" ? (
          <div className={styles.groupGrid}>
            {result.chainPatterns.map((p) => (
              <div key={p.id} className={styles.groupCard}>
                <div className={styles.groupTop}>
                  <span className={styles.groupName}>{p.pattern}</span>
                  <span className={styles.groupDelta}>{p.sharePct}%</span>
                </div>
                <div className={styles.groupMetrics}>
                  <span>人数：{p.count.toLocaleString()}</span>
                  <span>均耗时：{p.avgDurationMin} 分</span>
                </div>
                <div className={styles.groupNote}>{p.example}</div>
              </div>
            ))}
          </div>
        ) : result.type === "activity-chain-sequence" ? (
          <div className={styles.stepList}>
            {result.map.stops.map((stop) => (
              <button
                key={stop.index}
                type="button"
                onClick={() => setFocusedStopIndex(stop.index)}
                className={`${styles.stepItem} ${focusedStopIndex === stop.index ? styles.stepActive : ""}`}
              >
                <span className={styles.stepClock}>{stop.time}</span>
                <div className={styles.stepMain}>
                  <span className={styles.stepLabel}>{stop.index}. {stop.name}</span>
                  <span className={styles.stepDetail}>{stop.activity}</span>
                </div>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
