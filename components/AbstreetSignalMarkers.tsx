"use client";

import { useEffect, useRef } from "react";
import type { SubnetworkIntersectionOverlay } from "@/lib/local-sumo";
import type { SumoSignalSource } from "@/lib/sumo-signals";
import styles from "./AbstreetSignalMarkers.module.css";

export type AbstreetCamera = {
  x: number;
  y: number;
  zoom: number;
  width: number;
  height: number;
  moving?: boolean;
};

export type AbstreetSurfaceNode = {
  id: number;
  x: number;
  y: number;
  osmSignalized: boolean;
  roadCount: number;
  incomingLanes: number;
};

export type AbstreetStopBarItem = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  state: string;
};

export type AbstreetSignalMarkerItem = {
  id: number;
  x: number;
  y: number;
  source: SumoSignalSource;
  livePhaseIdx?: number;
  liveRemainingSec?: number;
  liveCycleSec?: number;
  liveLight?: "G" | "y" | "r";
};

export function projectAbstreetPoint(
  pt: { x: number; y: number },
  camera: AbstreetCamera,
  viewport: { width: number; height: number },
): { left: number; top: number } | null {
  if (
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    camera.width <= 0 ||
    camera.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }
  const screenX = pt.x * camera.zoom - camera.x;
  const screenY = pt.y * camera.zoom - camera.y;
  return {
    left: (screenX / camera.width) * viewport.width,
    top: (screenY / camera.height) * viewport.height,
  };
}

function stopBarStyle(state: string): { core: string; glow: string } {
  if (state === "G" || state === "g") {
    return { core: "#10b981", glow: "rgba(16, 185, 129, 0.34)" };
  }
  if (state === "y" || state === "Y") {
    return { core: "#f59e0b", glow: "rgba(245, 158, 11, 0.38)" };
  }
  if (state === "r" || state === "R") {
    return { core: "#ef4444", glow: "rgba(239, 68, 68, 0.32)" };
  }
  return { core: "#64748b", glow: "rgba(100, 116, 139, 0.32)" };
}

function ringArcColor(light: AbstreetSignalMarkerItem["liveLight"]): string {
  if (light === "y") return "#d97706";
  if (light === "r") return "#dc2626";
  return light === "G" ? "#059669" : "#64748b";
}

/**
 * Pure High-DPI Canvas overlay synchronized to A/B Street's 2D orthographic camera.
 * - Zero DOM <button> elements -> immune to global/workspace CSS button boxes.
 * - Draws SUMO junctions below live signal indicators and the selection halo.
 */
export function AbstreetSignalMarkers({
  camera,
  viewport,
  markers,
  liveStopBars = [],
  subnetworkIntersections,
  selectedIntersectionId,
}: {
  camera: AbstreetCamera | null;
  viewport: { width: number; height: number };
  markers: AbstreetSignalMarkerItem[];
  liveStopBars?: AbstreetStopBarItem[];
  subnetworkIntersections?: SubnetworkIntersectionOverlay[];
  selectedIntersectionId: number | null;
  onSelectIntersection?: (id: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(viewport.width));
    const h = Math.max(1, Math.round(viewport.height));
    const pixelWidth = Math.round(w * dpr), pixelHeight = Math.round(h * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!camera) return;

    if (subnetworkIntersections?.length) {
      const liveRingIds = new Set(markers.filter(marker => marker.livePhaseIdx !== undefined).map(marker => marker.id));
      const tracePath = (points: [number, number][]) => points.forEach(([x, y], i) => {
        const p = projectAbstreetPoint({ x, y }, camera, viewport);
        if (!p) return;
        if (i === 0) ctx.moveTo(p.left, p.top);
        else ctx.lineTo(p.left, p.top);
      });

      ctx.save();
      ctx.font = "9.5px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const { id, center: [x, y], polygon, turningArcs, control } of subnetworkIntersections) {
        const p = projectAbstreetPoint({ x, y }, camera, viewport);
        if (!p) continue;
        const inset = polygon.map(([px, py]): [number, number] => [x + (px - x) * 0.88, y + (py - y) * 0.88]);
        const radius = Math.max(1, Math.min(...inset.map(([px, py]) => Math.hypot(px - x, py - y))) * camera.zoom * 0.75);
        const feather = ctx.createRadialGradient(p.left, p.top, 0, p.left, p.top, radius);
        feather.addColorStop(0, "rgba(15, 23, 42, 0.24)");
        feather.addColorStop(1, "rgba(15, 23, 42, 0)");
        ctx.beginPath();
        tracePath(inset);
        ctx.closePath();
        ctx.fillStyle = feather;
        ctx.fill();

        if (camera.zoom >= 1.3 && turningArcs.length) {
          ctx.save();
          ctx.beginPath();
          turningArcs.forEach(tracePath);
          ctx.strokeStyle = "rgba(226, 232, 240, 0.44)";
          ctx.setLineDash([3.5, 4]);
          ctx.lineWidth = 1.15;
          ctx.lineCap = "round";
          ctx.stroke();
          ctx.restore();
        }

        if (control === "signal" && camera.zoom >= 1.7 && !liveRingIds.has(id)) {
          ctx.beginPath();
          ctx.roundRect(p.left - 13, p.top - 6, 26, 12, 6);
          ctx.fillStyle = "rgba(6, 47, 36, 0.78)";
          ctx.fill();
          ctx.fillStyle = "#a7f3d0";
          ctx.fillText("信控", p.left, p.top + 0.5);
        }
      }
      ctx.restore();
    }

    // 1. Crisp single-layer rounded stop-line light bars during SUMO playback
    if (liveStopBars.length > 0 && camera.zoom >= 0.65) {
      const barPx = Math.max(2.4, Math.min(5.4, camera.zoom * 1.25));
      ctx.save();
      ctx.lineCap = "round";
      for (const bar of liveStopBars) {
        const p1 = projectAbstreetPoint({ x: bar.x1, y: bar.y1 }, camera, viewport);
        const p2 = projectAbstreetPoint({ x: bar.x2, y: bar.y2 }, camera, viewport);
        if (!p1 || !p2) continue;
        if (
          (p1.left < -30 && p2.left < -30) ||
          (p1.top < -30 && p2.top < -30) ||
          (p1.left > w + 30 && p2.left > w + 30) ||
          (p1.top > h + 30 && p2.top > h + 30)
        ) {
          continue;
        }
        const { core, glow } = stopBarStyle(bar.state);

        // Soft halo
        ctx.strokeStyle = glow;
        ctx.lineWidth = barPx + 3.6;
        ctx.beginPath();
        ctx.moveTo(p1.left, p1.top);
        ctx.lineTo(p2.left, p2.top);
        ctx.stroke();

        // Crisp core bar
        ctx.strokeStyle = core;
        ctx.lineWidth = barPx;
        ctx.beginPath();
        ctx.moveTo(p1.left, p1.top);
        ctx.lineTo(p2.left, p2.top);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Render ONLY live SUMO countdown gauges OR the single currently-selected intersection ring
    for (const m of markers) {
      const isLive = m.livePhaseIdx !== undefined;
      const isSelected = selectedIntersectionId === m.id;
      if (!isLive && !isSelected) continue;

      const pos = projectAbstreetPoint(m, camera, viewport);
      if (!pos) continue;
      if (pos.left < -32 || pos.top < -32 || pos.left > w + 32 || pos.top > h + 32) continue;

      if (isSelected && !isLive) {
        ctx.save();
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(pos.left, pos.top, Math.max(12, Math.min(24, camera.zoom * 7)), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (isLive && camera.zoom >= 0.7) {
        const remaining = Math.max(0, m.liveRemainingSec ?? 0);
        const radius = camera.zoom >= 2.0 ? 11.5 : 9.5;
        const estMax = Math.max(remaining, (m.liveCycleSec ?? 60) * 0.45, 12);
        const frac = Math.max(0.08, Math.min(1, remaining / estMax));
        const arcColor = ringArcColor(m.liveLight);

        ctx.save();
        // Clean translucent white disc
        ctx.shadowColor = "rgba(15, 23, 42, 0.22)";
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 1.5;
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.beginPath();
        ctx.arc(pos.left, pos.top, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        // Track ring
        ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(pos.left, pos.top, radius - 1.5, 0, Math.PI * 2);
        ctx.stroke();

        // Active draining arc
        ctx.strokeStyle = arcColor;
        ctx.lineWidth = 2.4;
        ctx.lineCap = "round";
        const startRad = -Math.PI / 2;
        ctx.beginPath();
        ctx.arc(pos.left, pos.top, radius - 1.5, startRad, startRad + Math.PI * 2 * frac);
        ctx.stroke();

        // Crisp countdown number
        ctx.fillStyle = "#0f172a";
        ctx.font = `700 ${camera.zoom >= 2.0 ? 10 : 9}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(Math.ceil(remaining)), pos.left, pos.top + 0.5);
        ctx.restore();
      }
    }
  }, [camera, viewport, markers, liveStopBars, subnetworkIntersections, selectedIntersectionId]);

  return <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />;
}
