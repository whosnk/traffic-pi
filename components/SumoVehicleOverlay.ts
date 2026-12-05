import type { Map as MapLibreMap } from "maplibre-gl";
import type {
  InterpolatedVehicle,
  SumoCanvasFrame,
  SumoCanvasTheme,
  SumoMicroGeometry,
} from "@/lib/sumo-canvas-types";

const STATUS_COLORS: Record<InterpolatedVehicle["status"], string> = {
  free: "#34d399",
  slow: "#fbbf24",
  queued: "#f97316",
  metered: "#facc15",
};

const SIGNAL_COLORS: Record<string, string> = {
  G: "#22c55e",
  g: "#4ade80",
  y: "#facc15",
  Y: "#facc15",
  r: "#ef4444",
  R: "#ef4444",
  s: "#ef4444",
  o: "#94a3b8",
  O: "#94a3b8",
};

export type OverlayDrawInput = {
  map: MapLibreMap;
  canvas: HTMLCanvasElement;
  theme: SumoCanvasTheme;
  microGeometry: SumoMicroGeometry | null;
  frame: SumoCanvasFrame | null;
  vehicles: InterpolatedVehicle[];
  pulsePhase: number; // 0..1 continuous animation phase
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function estimatePixelsPerMeter(map: MapLibreMap, lon: number, lat: number): number {
  const dLat = 0.0001; // ~11.132 meters
  const p0 = map.project([lon, lat]);
  const p1 = map.project([lon, lat + dLat]);
  const distPx = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  return Math.max(0.05, distPx / 11.132);
}

function drawLaneGuideArrows(
  ctx: CanvasRenderingContext2D,
  map: MapLibreMap,
  micro: SumoMicroGeometry,
  pxPerMeter: number,
  theme: SumoCanvasTheme,
) {
  if (pxPerMeter < 0.3) return;
  ctx.save();
  ctx.strokeStyle =
    theme === "dark" ? "rgba(226, 238, 255, 0.55)" : "rgba(255, 255, 255, 0.85)";
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = Math.max(1.1, Math.min(2.4, pxPerMeter * 0.22));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const arrowScale = Math.max(2.5, Math.min(12, pxPerMeter * 1.45));

  for (const lane of micro.lanes) {
    if (!lane.arrows.length || lane.coords.length < 2) continue;
    const end = lane.coords[lane.coords.length - 1];
    const prev = lane.coords[lane.coords.length - 2];
    const pEnd = map.project(end);
    const pPrev = map.project(prev);
    const dx = pEnd.x - pPrev.x;
    const dy = pEnd.y - pPrev.y;
    const segPx = Math.hypot(dx, dy);
    if (segPx < arrowScale * 2.2) continue;

    // Place guide arrow ~7m upstream from stop line
    const backPx = Math.min(segPx * 0.45, pxPerMeter * 7.5);
    const ux = dx / segPx;
    const uy = dy / segPx;
    const cx = pEnd.x - ux * backPx;
    const cy = pEnd.y - uy * backPx;
    const angle = Math.atan2(dy, dx);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    const hasStraight = lane.arrows.some((a) => a === "s");
    const hasLeft = lane.arrows.some((a) => a === "l" || a === "L");
    const hasRight = lane.arrows.some((a) => a === "r" || a === "R");

    // Stem
    ctx.beginPath();
    ctx.moveTo(-arrowScale * 0.9, 0);
    ctx.lineTo(arrowScale * 0.7, 0);
    ctx.stroke();

    if (hasStraight || (!hasLeft && !hasRight)) {
      ctx.beginPath();
      ctx.moveTo(arrowScale * 0.25, -arrowScale * 0.38);
      ctx.lineTo(arrowScale * 0.85, 0);
      ctx.lineTo(arrowScale * 0.25, arrowScale * 0.38);
      ctx.stroke();
    }
    if (hasLeft) {
      ctx.beginPath();
      ctx.moveTo(-arrowScale * 0.1, 0);
      ctx.quadraticCurveTo(arrowScale * 0.2, -arrowScale * 0.05, arrowScale * 0.2, -arrowScale * 0.65);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-arrowScale * 0.05, -arrowScale * 0.45);
      ctx.lineTo(arrowScale * 0.2, -arrowScale * 0.75);
      ctx.lineTo(arrowScale * 0.45, -arrowScale * 0.45);
      ctx.stroke();
    }
    if (hasRight) {
      ctx.beginPath();
      ctx.moveTo(-arrowScale * 0.1, 0);
      ctx.quadraticCurveTo(arrowScale * 0.2, arrowScale * 0.05, arrowScale * 0.2, arrowScale * 0.65);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-arrowScale * 0.05, arrowScale * 0.45);
      ctx.lineTo(arrowScale * 0.2, arrowScale * 0.75);
      ctx.lineTo(arrowScale * 0.45, arrowScale * 0.45);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawStopLinesAndSignals(
  ctx: CanvasRenderingContext2D,
  map: MapLibreMap,
  micro: SumoMicroGeometry,
  frame: SumoCanvasFrame | null,
  zoom: number,
  pxPerMeter: number,
) {
  if (!micro.stopLines.length || zoom < 14.5) return;
  const sigStr = frame?.s ?? "";

  // Group stop lines by laneId so multi-link lanes draw split color segments cleanly
  const byLane = new Map<string, { idx: number; line: SumoMicroGeometry["stopLines"][number] }[]>();
  micro.stopLines.forEach((line, idx) => {
    const bucket = byLane.get(line.laneId);
    if (bucket) bucket.push({ idx, line });
    else byLane.set(line.laneId, [{ idx, line }]);
  });

  ctx.save();
  const barWidth = Math.max(2.6, Math.min(6.2, pxPerMeter * 0.68));
  ctx.lineCap = "round";

  for (const entries of byLane.values()) {
    const first = entries[0].line;
    const p1 = map.project(first.p1);
    const p2 = map.project(first.p2);
    const count = entries.length;

    entries.forEach((entry, k) => {
      const stateChar = sigStr[entry.idx] ?? "r";
      const color = SIGNAL_COLORS[stateChar] ?? "#ef4444";
      const t0 = k / count;
      const t1 = (k + 1) / count;
      const sx1 = p1.x + (p2.x - p1.x) * t0;
      const sy1 = p1.y + (p2.y - p1.y) * t0;
      const sx2 = p1.x + (p2.x - p1.x) * t1;
      const sy2 = p1.y + (p2.y - p1.y) * t1;

      // Subtle glow
      ctx.strokeStyle = color;
      ctx.lineWidth = barWidth + 3.2;
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();

      // Solid light bar
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = barWidth;
      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();
    });
  }
  ctx.restore();
}

function drawJunctionPulsesAndCountdowns(
  ctx: CanvasRenderingContext2D,
  map: MapLibreMap,
  micro: SumoMicroGeometry,
  frame: SumoCanvasFrame | null,
  zoom: number,
  pulsePhase: number,
  theme: SumoCanvasTheme,
) {
  if (!frame) return;

  // Macro / Meso pulsing congestion rings around busy junctions
  if (zoom < 16.2 && frame.e.length > 0) {
    const totalQueue = frame.e.reduce((sum, item) => sum + item[1], 0);
    if (totalQueue > 0) {
      const centerPt = map.project(micro.center);
      const radius = 14 + pulsePhase * 26;
      ctx.save();
      ctx.strokeStyle = totalQueue >= 12 ? "#f97316" : "#38bdf8";
      ctx.globalAlpha = Math.max(0, (1 - pulsePhase) * 0.65);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(centerPt.x, centerPt.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Micro junction signal countdown badges
  if (zoom >= 15.2 && frame.tlsCountdown.length > 0) {
    const jMap = new Map(micro.junctionPolygons.map((j) => [j.id, j]));
    ctx.save();
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const [tlsId, phaseIdx, remainingSec] of frame.tlsCountdown) {
      const j = jMap.get(tlsId);
      if (!j) continue;
      const pt = map.project([j.lon, j.lat]);
      const text = `P${phaseIdx + 1} · ${Math.max(0, Math.ceil(remainingSec))}s`;
      const tw = ctx.measureText(text).width + 12;
      const th = 19;

      ctx.fillStyle =
        theme === "dark" ? "rgba(8, 16, 29, 0.86)" : "rgba(255, 255, 255, 0.92)";
      ctx.strokeStyle = remainingSec <= 3 ? "#facc15" : "#22d3ee";
      ctx.lineWidth = 1.25;
      drawRoundedRect(ctx, pt.x - tw * 0.5, pt.y - th * 0.5, tw, th, 9);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = theme === "dark" ? "#e2f2ff" : "#0f172a";
      ctx.fillText(text, pt.x, pt.y + 0.5);
    }
    ctx.restore();
  }
}

function drawDetailedVehicle(
  ctx: CanvasRenderingContext2D,
  v: InterpolatedVehicle,
  x: number,
  y: number,
  rotRad: number,
  pxPerMeter: number,
  zoom: number,
  theme: SumoCanvasTheme,
) {
  const fill = STATUS_COLORS[v.status];

  // Macro LOD: glowing streamlined dot
  if (zoom < 15.2) {
    const r = Math.max(2.3, Math.min(4.8, (zoom - 11.5) * 1.1));
    ctx.save();
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (v.braking) {
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Real dimensions in meters by vehicle class (0=car, 1=bus, 2=truck)
  const lengthM = v.vClass === 1 ? 10.8 : v.vClass === 2 ? 7.6 : 4.4;
  const widthM = v.vClass === 1 ? 2.45 : v.vClass === 2 ? 2.3 : 1.85;
  const minScale = zoom < 16.6 ? 1.55 : 2.1;
  const scale = Math.max(minScale, pxPerMeter);
  const lenPx = Math.max(7.5, lengthM * scale);
  const widPx = Math.max(3.8, widthM * scale);
  const halfL = lenPx * 0.5;
  const halfW = widPx * 0.5;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotRad);

  // Soft drop shadow
  ctx.fillStyle = theme === "dark" ? "rgba(0, 0, 0, 0.42)" : "rgba(15, 23, 42, 0.28)";
  drawRoundedRect(ctx, -halfL + 1.2, -halfW + 1.4, lenPx, widPx, widPx * 0.34);
  ctx.fill();

  // Wheels at high zoom
  if (zoom >= 17.0 && widPx >= 6.5) {
    ctx.fillStyle = "#0b111b";
    const wheelL = Math.max(2.2, lenPx * 0.19);
    const wheelW = Math.max(1.2, widPx * 0.14);
    const frontX = halfL * 0.42;
    const rearX = -halfL * 0.55;
    ctx.fillRect(frontX, -halfW - wheelW * 0.4, wheelL, wheelW);
    ctx.fillRect(frontX, halfW - wheelW * 0.6, wheelL, wheelW);
    ctx.fillRect(rearX, -halfW - wheelW * 0.4, wheelL, wheelW);
    ctx.fillRect(rearX, halfW - wheelW * 0.6, wheelL, wheelW);
  }

  // Main streamlined chassis (+X is front of vehicle)
  ctx.fillStyle = fill;
  ctx.strokeStyle = v.gpsReal
    ? "#38bdf8"
    : v.metered
      ? "#fef08a"
      : theme === "dark"
        ? "rgba(8, 15, 28, 0.85)"
        : "rgba(15, 23, 42, 0.55)";
  ctx.lineWidth = v.gpsReal || v.metered ? 1.5 : 1.0;
  drawRoundedRect(ctx, -halfL, -halfW, lenPx, widPx, widPx * 0.34);
  ctx.fill();
  ctx.stroke();

  // Class-specific cabin/roof details at micro zoom
  if (zoom >= 16.5 && widPx >= 5.2) {
    if (v.vClass === 1) {
      // Bus: full cabin stripe + roof AC modules
      ctx.fillStyle = "rgba(15, 23, 42, 0.62)";
      drawRoundedRect(ctx, halfL * 0.56, -halfW * 0.78, halfL * 0.34, widPx * 0.78, 1.5);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx.fillRect(-halfL * 0.55, -halfW * 0.52, lenPx * 0.52, widPx * 0.52);
    } else if (v.vClass === 2) {
      // Truck: distinct cargo box + cab windshield
      ctx.fillStyle = "rgba(255, 255, 255, 0.32)";
      ctx.fillRect(-halfL * 0.92, -halfW * 0.82, lenPx * 0.62, widPx * 0.82);
      ctx.fillStyle = "rgba(15, 23, 42, 0.68)";
      drawRoundedRect(ctx, halfL * 0.35, -halfW * 0.72, halfL * 0.38, widPx * 0.72, 1.5);
      ctx.fill();
    } else {
      // Car: front windshield + subtle rear glass
      ctx.fillStyle = "rgba(12, 22, 36, 0.68)";
      drawRoundedRect(ctx, halfL * 0.08, -halfW * 0.72, halfL * 0.42, widPx * 0.72, 1.6);
      ctx.fill();
      ctx.fillStyle = "rgba(12, 22, 36, 0.48)";
      drawRoundedRect(ctx, -halfL * 0.62, -halfW * 0.66, halfL * 0.26, widPx * 0.66, 1.2);
      ctx.fill();
    }

    // Subtle warm headlights
    const lightH = Math.max(1.3, widPx * 0.2);
    ctx.fillStyle = "rgba(254, 249, 195, 0.88)";
    ctx.fillRect(halfL - 1.4, -halfW * 0.75, 1.4, lightH);
    ctx.fillRect(halfL - 1.4, halfW * 0.75 - lightH, 1.4, lightH);
  }

  // Deceleration / Stop red glowing brake lights at rear (-X)
  if (v.braking) {
    const brakeH = Math.max(1.6, widPx * 0.26);
    ctx.fillStyle = "#ff2d3d";
    ctx.shadowColor = "#ff2d3d";
    ctx.shadowBlur = zoom >= 17 ? 7 : 4;
    ctx.fillRect(-halfL - 0.8, -halfW * 0.78, Math.max(1.8, lenPx * 0.1), brakeH);
    ctx.fillRect(-halfL - 0.8, halfW * 0.78 - brakeH, Math.max(1.8, lenPx * 0.1), brakeH);
    ctx.shadowBlur = 0;
  }

  ctx.restore();
}

/**
 * Synchronized 60 FPS overlay renderer. Uses map.project([lon, lat]) directly
 * on every frame so vehicles, stop lights, arrows, and countdowns stay pixel-locked
 * with zero drift during pan, zoom, pitch, and rotate.
 */
export function drawSumoVehicleOverlay({
  map,
  canvas,
  theme,
  microGeometry,
  frame,
  vehicles,
  pulsePhase,
}: OverlayDrawInput): void {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!microGeometry) return;

  const zoom = map.getZoom();
  const pxPerMeter = estimatePixelsPerMeter(
    map,
    microGeometry.center[0],
    microGeometry.center[1],
  );

  // 1. Microscopic lane directional arrows
  if (zoom >= 15.2) {
    drawLaneGuideArrows(ctx, map, microGeometry, pxPerMeter, theme);
  }

  // 2. Stop-line signal light bars
  drawStopLinesAndSignals(ctx, map, microGeometry, frame, zoom, pxPerMeter);

  // 3. Interpolated 60 FPS vehicles
  const pad = 40;
  for (const v of vehicles) {
    const pt = map.project([v.lon, v.lat]);
    if (
      pt.x < -pad ||
      pt.y < -pad ||
      pt.x > rect.width + pad ||
      pt.y > rect.height + pad
    ) {
      continue;
    }
    // Project both points so the vehicle also follows the road under pitch and bearing.
    const heading = v.headingDeg * Math.PI / 180;
    const ahead = map.project([v.lon + Math.sin(heading) * 0.00003 / Math.cos(v.lat * Math.PI / 180),
      v.lat + Math.cos(heading) * 0.00003]);
    const rotRad = Math.atan2(ahead.y - pt.y, ahead.x - pt.x);
    drawDetailedVehicle(ctx, v, pt.x, pt.y, rotRad, pxPerMeter, zoom, theme);
  }

  // 4. Congestion pulse rings (macro) & junction phase countdown badges (micro)
  drawJunctionPulsesAndCountdowns(
    ctx,
    map,
    microGeometry,
    frame,
    zoom,
    pulsePhase,
    theme,
  );
}
