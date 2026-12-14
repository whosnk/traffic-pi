"use client";

import { useEffect, useRef, useState } from "react";
import type { FeatureCollection, LineString } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap, MapGeoJSONFeature, MapSourceDataEvent, Point } from "maplibre-gl";
import { geographicDistance, type GisRoad } from "@/lib/highway-gis";
import { contextNames, contextNameSource, contextSource, createHighwayGisStyle, directionArrow, roadHitLayers, selectedFeature } from "@/lib/highway-gis-style";
import { HighwayRoadDetails } from "./HighwayRoadDetails";
import styles from "./HighwayGisMap.module.css";

type MapStats = { roads: number; widthKm: string; heightKm: string };
type MapContext = FeatureCollection & {
  land_cover?: { bounds: [number, number, number, number] | null; url: string } | null;
};
const worldCoverCredit = '<a href="https://esa-worldcover.org/en/data-access" title="© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium · CC BY 4.0">ESA WorldCover 2021</a>';

async function loadGeoJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/highway/xinlian/${path}`, { signal });
  if (!response.ok) throw new Error(`Map data ${path}: ${response.status}`);
  return await response.json() as T;
}

function hitDistance(map: MapLibreMap, feature: MapGeoJSONFeature, point: Point) {
  const geometry = feature.geometry;
  const lines = geometry.type === "LineString" ? [geometry.coordinates]
    : geometry.type === "MultiLineString" ? geometry.coordinates : [];
  let nearest = Infinity;
  for (const line of lines) {
    let start: Point | undefined;
    for (const [lon, lat] of line) {
      const end = map.project([lon, lat]);
      if (start) {
        const dx = end.x - start.x, dy = end.y - start.y;
        const length = dx * dx + dy * dy;
        const along = length ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / length)) : 0;
        nearest = Math.min(nearest, Math.hypot(point.x - start.x - along * dx, point.y - start.y - along * dy));
      }
      start = end;
    }
  }
  return nearest;
}

export function HighwayGisMap() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap>(null);
  const resetView = useRef<() => void>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [contextReady, setContextReady] = useState(false);
  const [contextRoadCount, setContextRoadCount] = useState(0);
  const [stats, setStats] = useState<MapStats>();
  const [selected, setSelected] = useState<GisRoad>();

  useEffect(() => {
    const element = container.current;
    if (!element) return;

    const controller = new AbortController();
    let observer: ResizeObserver | undefined;
    const context = loadGeoJson<MapContext>("context", controller.signal).catch(() => null);

    void Promise.all([
      import("maplibre-gl"),
      loadGeoJson<FeatureCollection<LineString, GisRoad>>("roads", controller.signal),
    ]).then(([maplibre, roads]) => {
      if (controller.signal.aborted) return;

      const bounds = new maplibre.LngLatBounds();
      for (const feature of roads.features) {
        for (const [lon, lat] of feature.geometry.coordinates) bounds.extend([lon, lat]);
      }
      if (bounds.isEmpty()) throw new Error("Empty Xinlian road network");
      const center = bounds.getCenter();
      setStats({
        roads: roads.features.length,
        widthKm: (geographicDistance([bounds.getWest(), center.lat], [bounds.getEast(), center.lat]) / 1000).toFixed(1),
        heightKm: (geographicDistance([center.lng, bounds.getSouth()], [center.lng, bounds.getNorth()]) / 1000).toFixed(1),
      });

      maplibre.setWorkerUrl("/api/maplibre/maplibre-gl-worker.mjs");
      const map = new maplibre.Map({
        container: element,
        center,
        trackResize: false,
        attributionControl: false,
        renderWorldCopies: false,
        dragRotate: false,
        touchPitch: false,
        localIdeographFontFamily: "Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif",
        locale: {
          "NavigationControl.ZoomIn": "放大",
          "NavigationControl.ZoomOut": "缩小",
          "NavigationControl.ResetBearing": "指北针 · 重置北向",
          "AttributionControl.ToggleAttribution": "数据来源",
          "ScaleControl.Meters": "米",
          "ScaleControl.Kilometers": "公里",
        },
        style: createHighwayGisStyle(roads),
      });
      mapRef.current = map;
      map.touchZoomRotate.disableRotation();
      map.addControl(new maplibre.NavigationControl(), "top-right");
      map.addControl(new maplibre.ScaleControl({ maxWidth: 82, unit: "metric" }), "bottom-left");
      const attribution = new maplibre.AttributionControl({ compact: false });
      map.addControl(attribution, "bottom-right");

      const features = new Map(roads.features.map(feature => [feature.properties.gis_feature_id, feature.properties]));
      map.on("styleimagemissing", ({ id }) => {
        if (id !== directionArrow || map.hasImage(id)) return;
        const canvas = document.createElement("canvas");
        canvas.width = 24;
        canvas.height = 14;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.beginPath();
        ctx.moveTo(8, 2);
        ctx.lineTo(17, 7);
        ctx.lineTo(8, 12);
        ctx.lineWidth = 5;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = "#3b5970";
        ctx.stroke();
        ctx.lineWidth = 2.8;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        map.addImage(id, ctx.getImageData(0, 0, 24, 14), { pixelRatio: 1.5 });
      });
      map.once("load", () => {
        setStatus("ready");
        void context.then(background => {
          if (controller.signal.aborted || !background) return;
          let roadCount = 0;
          for (const feature of background.features) {
            if (feature.properties?.road_type) {
              const road = feature.properties as GisRoad;
              features.set(road.gis_feature_id, road);
              roadCount++;
            }
          }
          map.getSource<GeoJSONSource>(contextSource)?.setData(background);
          map.getSource<GeoJSONSource>(contextNameSource)?.setData(contextNames(background));
          if (background.land_cover?.bounds) {
            const [west, south, east, north] = background.land_cover.bounds;
            const addCredit = (event: MapSourceDataEvent) => {
              if (event.sourceId !== "xinlian-land-cover" || event.sourceDataType !== "metadata") return;
              map.off("sourcedata", addCredit);
              map.removeControl(attribution);
              map.addControl(new maplibre.AttributionControl({ compact: false, customAttribution: worldCoverCredit }), "bottom-right");
            };
            map.on("sourcedata", addCredit);
            map.addSource("xinlian-land-cover", {
              type: "image", url: background.land_cover.url,
              coordinates: [[west, north], [east, north], [east, south], [west, south]],
            });
            map.addLayer({
              id: "xinlian-land-cover", source: "xinlian-land-cover", type: "raster",
              paint: { "raster-opacity": 0.84, "raster-fade-duration": 0 },
            }, "context-agricultural");
          }
          setContextRoadCount(roadCount);
          setContextReady(true);
        });
      });
      map.on("error", event => {
        // The optional context cannot take the foreground road network offline.
        if (!map.loaded() && !("sourceId" in event && event.sourceId === contextSource)) {
          setStatus(previous => previous === "ready" ? previous : "error");
        }
      });
      const hitOptions = { layers: roadHitLayers };
      const search = (point: Point) => map.queryRenderedFeatures(
        [[point.x - 5, point.y - 5], [point.x + 5, point.y + 5]], hitOptions,
      );
      map.on("click", ({ point }) => {
        if (!map.getLayer(roadHitLayers[0])) return;
        let nearest = 5;
        let id: string | undefined;
        for (const hit of search(point)) {
          const distance = hitDistance(map, hit, point);
          if (distance >= nearest) continue;
          nearest = distance;
          id = hit.properties.gis_feature_id;
        }
        setSelected(id ? features.get(id) : undefined);
      });
      map.on("mousemove", ({ point }) => {
        if (!map.getLayer(roadHitLayers[0])) return;
        map.getCanvas().style.cursor = search(point).length ? "pointer" : "";
      });

      let userMoved = false;
      map.on("movestart", event => { if (event.originalEvent) userMoved = true; });
      let width = 0;
      let height = 0;
      const fitNetwork = () => {
        if (!width || !height) return;
        const pad = Math.min(21, Math.round(Math.min(width, height) * 0.15));
        map.fitBounds(bounds, {
          padding: { top: height < 180 ? Math.max(pad, 25) : pad, bottom: pad, left: pad, right: pad },
          maxZoom: 16,
          duration: 0,
        });
      };
      resetView.current = () => {
        userMoved = false;
        map.stop();
        fitNetwork();
      };
      const syncSize = () => {
        if (width === element.clientWidth && height === element.clientHeight) return;
        width = element.clientWidth;
        height = element.clientHeight;
        if (!width || !height) return;
        map.resize();
        if (!userMoved) fitNetwork();
      };
      observer = new ResizeObserver(syncSize);
      observer.observe(element);
      syncSize();
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("error");
    });

    return () => {
      controller.abort();
      observer?.disconnect();
      mapRef.current?.remove();
      mapRef.current = null;
      resetView.current = null;
    };
  }, []);

  useEffect(() => {
    if (status !== "ready") return;
    const filter = selectedFeature(selected?.gis_feature_id);
    mapRef.current?.setFilter("highway-selected", filter);
    mapRef.current?.setFilter("context-selected", filter);
  }, [selected, status]);

  return (
    <div className={styles.frame} data-map-status={status} data-context-ready={contextReady}
      onKeyDown={event => {
        if (event.key !== "Escape" || !selected) return;
        event.stopPropagation();
        setSelected(undefined);
      }}>
      <div ref={container} className={styles.map} role="region" aria-label="新联枢纽 GIS 实际路网地图" />
      {status === "ready" && (
        <button type="button" className={styles.reset} aria-label="重置全域视野" title="重置全域视野"
          onClick={() => resetView.current?.()}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M6 2.5H2.5V6m7.5-3.5h3.5V6m0 4v3.5H10m-4 0H2.5V10" />
            <circle cx="8" cy="8" r="2" />
          </svg>
        </button>
      )}
      {status === "ready" && stats && (
        <div className={styles.legend}>
          <strong>南通新联枢纽</strong>
          <p>研究区 {stats.widthKm} × {stats.heightKm} km<br />
            {stats.roads} 个高速要素{contextReady ? ` · ${contextRoadCount} 条背景道路` : ""}
          </p>
          <div aria-label="道路图例">
            <span className={styles.mainline}>G15 / S19 主线</span>
            <span className={styles.ramp}>互通匝道</span>
            {contextReady && <span className={styles.local}>周边道路</span>}
            {selected && <span className={styles.selectedSwatch}>选中道路</span>}
          </div>
        </div>
      )}
      {selected && <HighwayRoadDetails key={selected.gis_feature_id} road={selected} onClose={() => setSelected(undefined)} />}
      {status === "loading" && <p className={styles.notice} role="status">正在加载新联枢纽路网…</p>}
      {status === "error" && <p className={styles.notice} role="alert">路网地图暂不可用，请刷新后重试。</p>}
    </div>
  );
}
