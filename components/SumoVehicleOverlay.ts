import type { Map as MapLibreMap } from "maplibre-gl";
import type {
  InterpolatedVehicle,
  SumoCanvasFrame,
  SumoCanvasTheme,
  SumoMicroGeometry,
} from "@/lib/sumo-canvas-types";

import { THEME_PALETTES } from "@/lib/sumo-map-style";

export const VEHICLE_STATUS = {
  free: { color: "#2dd4bf", label: "畅通" },
  slow: { color: "#f59e0b", label: "缓行" },
  queued: { color: "#f43f5e", label: "排队" },
  metered: { color: "#eab308", label: "控流" },
  guided: { color: "#38bdf8", label: "诱导" },
} as const;

export function vehicleStatus(v: InterpolatedVehicle) {
  return VEHICLE_STATUS[v.rerouted || v.gpsReal ? "guided" : v.status];
}

export type VehicleHitTarget = { id: string; x: number; y: number; radiusPx: number; vehicle: InterpolatedVehicle };

export function hitVehicle(targets: VehicleHitTarget[], x: number, y: number) {
  for (let i = targets.length - 1; i >= 0; i--) {
    const target = targets[i];
    if ((x - target.x) ** 2 + (y - target.y) ** 2 <= target.radiusPx ** 2) return target;
  }
}

function polygon(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
  ctx.closePath();
  ctx.fill();
}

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
  selectedVehicleId: string | null;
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

function drawCrosswalks(ctx: CanvasRenderingContext2D, map: MapLibreMap, micro: SumoMicroGeometry, theme: SumoCanvasTheme, widthPx: number, heightPx: number) {
  ctx.fillStyle = theme === "dark" ? "rgba(241, 245, 249, 0.72)" : "rgba(255, 255, 255, 0.88)";
  for (const { p1, p2, dirX, dirY, depthM } of micro.crosswalks ?? []) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const width = 111320 * Math.hypot(dx * Math.cos(p1[1] * Math.PI / 180), dy);
    const bars = Math.max(2, Math.round(width / 0.95));
    const project = (t: number, depth: number) => {
      const p = map.project([p1[0] + dx * t + dirX * depth, p1[1] + dy * t + dirY * depth]);
      return [p.x, p.y] as const;
    };
    const corners = [project(0, 0), project(1, 0), project(1, depthM), project(0, depthM)];
    if (corners.every(([x]) => x < 0) || corners.every(([x]) => x > widthPx)
      || corners.every(([, y]) => y < 0) || corners.every(([, y]) => y > heightPx)) continue;
    for (let i = 0; i < bars; i++) {
      const a = (i + 0.2) / bars, b = (i + 0.75) / bars;
      polygon(ctx, [project(a, 0), project(b, 0), project(b, depthM), project(a, depthM)]);
    }
  }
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
  ctx.fillStyle = theme === "dark" ? "rgba(226, 238, 255, 0.6)" : "rgba(255, 255, 255, 0.85)";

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
    ctx.scale(arrowScale, arrowScale);

    const hasStraight = lane.arrows.some((a) => a === "s");
    const hasLeft = lane.arrows.some((a) => a === "l" || a === "L");
    const hasRight = lane.arrows.some((a) => a === "r" || a === "R");

    if (hasStraight || (!hasLeft && !hasRight)) {
      polygon(ctx, [[-0.9, -0.12], [0.35, -0.12], [0.35, -0.32], [0.92, 0],
        [0.35, 0.32], [0.35, 0.12], [-0.9, 0.12]]);
    } else {
      ctx.fillRect(-0.9, -0.12, 0.8, 0.24);
    }
    for (const side of [hasLeft && -1, hasRight && 1]) {
      if (!side) continue;
      polygon(ctx, [[-0.18, 0], [-0.06, 0.12 * side], [0.32, 0.22 * side], [0.32, 0.45 * side],
        [0.5, 0.45 * side], [0.2, 0.82 * side], [-0.1, 0.45 * side],
        [0.08, 0.45 * side], [0.08, 0.29 * side], [-0.18, 0.12 * side]]);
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
  const barWidth = Math.max(1.4, Math.min(4.0, pxPerMeter * 0.4));
  ctx.lineCap = "butt";

  for (const entries of byLane.values()) {
    const first = entries[0].line;
    const p1 = map.project(first.p1);
    const p2 = map.project(first.p2);
    const count = entries.length;
    const lonScale = Math.cos(first.p1[1] * Math.PI / 180);
    const dx = (first.p2[0] - first.p1[0]) * lonScale;
    const dy = first.p2[1] - first.p1[1];
    const shift = 1 / (111320 * (Math.hypot(dx, dy) || 1));
    const stopA = map.project([first.p1[0] + dy * shift / lonScale, first.p1[1] - dx * shift]);
    const stopB = map.project([first.p2[0] + dy * shift / lonScale, first.p2[1] - dx * shift]);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
    ctx.lineWidth = Math.max(0.8, Math.min(2.8, pxPerMeter * 0.28));
    ctx.beginPath();
    ctx.moveTo(stopA.x, stopA.y);
    ctx.lineTo(stopB.x, stopB.y);
    ctx.stroke();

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
      ctx.lineWidth = barWidth + 2.4;
      ctx.globalAlpha = 0.18;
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
      ctx.strokeStyle = totalQueue >= 12 ? "#bd816b" : "#6d8aa6";
      ctx.globalAlpha = (1 - pulsePhase) * 0.4;
      ctx.lineWidth = 1.5;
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
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const [tlsId, phaseIdx, remainingSec] of frame.tlsCountdown) {
      const j = jMap.get(tlsId);
      if (!j) continue;
      const pt = map.project([j.lon, j.lat]);
      const text = `P${phaseIdx + 1} · ${Math.max(0, Math.ceil(remainingSec))}s`;
      const tw = ctx.measureText(text).width + 12;
      const th = 17;

      ctx.fillStyle =
        theme === "dark" ? "rgba(8, 16, 29, 0.86)" : "rgba(255, 255, 255, 0.92)";
      ctx.strokeStyle = remainingSec <= 3 ? "#b9874a" : THEME_PALETTES[theme].buildingRoofLine;
      ctx.lineWidth = 0.9;
      drawRoundedRect(ctx, pt.x - tw * 0.5, pt.y - th * 0.5, tw, th, 9);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = theme === "dark" ? "#e2f2ff" : "#0f172a";
      ctx.fillText(text, pt.x, pt.y + 0.5);
    }
    ctx.restore();
  }
}

function drawFocus(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, phase: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = `rgba(125, 211, 252, ${0.5 - phase * 0.35})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(0, 0, radius + 4 + 4 * phase, radius * 0.68 + 2 * phase, 0, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.strokeStyle = "#7dd3fc";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      ctx.moveTo(i * (radius - 4), j * radius * 0.7);
      ctx.lineTo(i * radius, j * radius * 0.7);
      ctx.lineTo(i * radius, j * (radius * 0.7 - 4));
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawDetailedVehicle(
  ctx: CanvasRenderingContext2D,
  v: InterpolatedVehicle,
  x: number,
  y: number,
  rotRad: number,
  scale: number,
  acrossScale: number,
  pitchRad: number,
  zoom: number,
  theme: SumoCanvasTheme,
  focusPhase: number | null,
): VehicleHitTarget {
  const fill = vehicleStatus(v).color;
  if (zoom < 15.2) {
    const r = Math.max(2.2, Math.min(4, (zoom - 11.5) * 1.1));
    if (focusPhase !== null) drawFocus(ctx, x, y, 8, focusPhase);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (v.braking) {
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    return { id: v.id, x, y, radiusPx: r + 2, vehicle: v };
  }

  const lengthM = v.vClass === 1 ? 10.8 : v.vClass === 2 ? 7.6 : 4.4;
  const widthM = v.vClass === 1 ? 2.45 : v.vClass === 2 ? 2.3 : 1.85;
  const heightM = v.vClass === 1 ? 3.1 : v.vClass === 2 ? 3 : 1.55;
  const lenPx = Math.max(7.5, lengthM * scale);
  const widPx = Math.max(3.5, widthM * acrossScale);
  const halfL = lenPx * 0.5, halfW = widPx * 0.5;
  const liftPx = Math.min(18, Math.sin(pitchRad) * heightM * scale * 0.78);
  const radiusPx = Math.max(6, Math.hypot(halfL, halfW));
  const radius = widPx * 0.34;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotRad);
  ctx.fillStyle = theme === "dark" ? "rgba(0,0,0,0.44)" : "rgba(15,23,42,0.22)";
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 2.5;
  drawRoundedRect(ctx, -halfL + 0.7, -halfW + 1, lenPx, widPx, radius);
  ctx.fill();
  ctx.shadowBlur = 0;

  if (theme === "dark" && zoom >= 16.4 && (v.speedMps > 0.3 || v.braking)) {
    const far = halfL + 1.4 * lenPx;
    const light = ctx.createLinearGradient(halfL, 0, far, 0);
    light.addColorStop(0, "rgba(254,249,195,0.22)");
    light.addColorStop(1, "rgba(254,249,195,0)");
    ctx.fillStyle = light;
    polygon(ctx, [[halfL - 0.5, -halfW * 0.65], [far, -halfW * 2.3], [far, halfW * 2.3], [halfL - 0.5, halfW * 0.65]]);
  }
  ctx.restore();

  if (focusPhase !== null) drawFocus(ctx, x, y, radiusPx + 2, focusPhase);
  if (liftPx >= 1.2) {
    const rgb = parseInt(fill.slice(1), 16);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotRad);
    ctx.fillStyle = `rgb(${(rgb >> 16) * 0.54}, ${((rgb >> 8) & 255) * 0.54}, ${(rgb & 255) * 0.58})`;
    const dx = -Math.sin(rotRad) * 1.5, dy = -Math.cos(rotRad) * 1.5;
    for (let rise = 0; rise < liftPx; rise += 1.5) {
      drawRoundedRect(ctx, -halfL, -halfW, lenPx, widPx, radius);
      ctx.fill();
      ctx.translate(dx, dy);
    }
    ctx.restore();
  }

  ctx.save();
  ctx.translate(x, y - liftPx);
  ctx.rotate(rotRad);
  ctx.fillStyle = fill;
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 0.9;
  drawRoundedRect(ctx, -halfL, -halfW, lenPx, widPx, radius);
  ctx.fill();
  ctx.stroke();

  if (widPx >= 4.25) {
    const detail = (left: number, top: number, width: number, height: number, color: string) => {
      ctx.fillStyle = color;
      drawRoundedRect(ctx, left * halfL, top * halfW, width * lenPx, height * widPx, 1.2);
      ctx.fill();
    };
    const glass = "rgba(10,22,36,0.68)";
    const sheen = "rgba(255,255,255,0.28)";
    if (v.vClass === 1) {
      detail(0.65, -0.8, 0.12, 0.8, glass);
      detail(-0.65, -0.48, 0.17, 0.48, sheen);
      detail(-0.16, -0.48, 0.17, 0.48, sheen);
    } else if (v.vClass === 2) {
      detail(-0.92, -0.83, 0.58, 0.83, "rgba(255,255,255,0.43)");
      detail(0.33, -0.82, 0.28, 0.82, sheen);
      detail(0.66, -0.72, 0.12, 0.72, glass);
    } else {
      detail(0.18, -0.75, 0.22, 0.75, glass);
      detail(-0.68, -0.68, 0.12, 0.68, glass);
      detail(-0.35, -0.62, 0.24, 0.62, sheen);
    }
    ctx.fillStyle = "rgba(254,249,195,0.88)";
    ctx.fillRect(halfL - 1.3, -halfW * 0.66, 1.25, widPx * 0.16);
    ctx.fillRect(halfL - 1.3, halfW * 0.34, 1.25, widPx * 0.16);
  }
  if (v.braking) {
    ctx.fillStyle = "#ff4557";
    ctx.shadowColor = "#ff2d3d";
    ctx.shadowBlur = zoom >= 17 ? 7 : 4;
    const h = Math.max(1, widPx * 0.21);
    ctx.fillRect(-halfL - 0.4, -halfW * 0.8, 1.7, h);
    ctx.fillRect(-halfL - 0.4, halfW * 0.8 - h, 1.7, h);
  }
  ctx.restore();
  return { id: v.id, x, y: y - liftPx * 0.5, radiusPx: radiusPx + liftPx * 0.5, vehicle: v };
}

function drawRoadLabels(
  ctx: CanvasRenderingContext2D,
  map: MapLibreMap,
  micro: SumoMicroGeometry,
  theme: SumoCanvasTheme,
  targets: VehicleHitTarget[],
  width: number,
  height: number,
) {
  const palette = THEME_PALETTES[theme];
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  ctx.save();
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = palette.labelHalo;
  ctx.fillStyle = palette.labelText;
  ctx.globalAlpha = 0.88;
  for (const { coords: [lon, lat], angleDeg, name } of micro.roadLabels ?? []) {
    const p = map.project([lon, lat]);
    if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) continue;
    const a = angleDeg * Math.PI / 180;
    const ahead = map.project([lon + Math.cos(a) * 0.00003 / Math.cos(lat * Math.PI / 180), lat + Math.sin(a) * 0.00003]);
    let rot = Math.atan2(ahead.y - p.y, ahead.x - p.x);
    if (Math.abs(rot) > Math.PI / 2) rot -= Math.sign(rot) * Math.PI;
    const x = p.x + Math.sin(rot) * 11, y = p.y - Math.cos(rot) * 11;
    const half = ctx.measureText(name).width / 2 + 4;
    const w = half * Math.abs(Math.cos(rot)) + 9 * Math.abs(Math.sin(rot));
    const h = half * Math.abs(Math.sin(rot)) + 9 * Math.abs(Math.cos(rot));
    if (x < w || x > width - w || y < h || y > height - h) continue;
    if (placed.some((b) => Math.abs(x - b.x) < w + b.w && Math.abs(y - b.y) < h + b.h)) continue;
    if (targets.some((v) => Math.abs(x - v.x) < w + v.radiusPx && Math.abs(y - v.y) < h + v.radiusPx)) continue;
    placed.push({ x, y, w, h });
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.strokeText(name, 0, 0);
    ctx.fillText(name, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

export function drawSumoVehicleOverlay({
  map,
  canvas,
  theme,
  microGeometry,
  frame,
  vehicles,
  pulsePhase,
  selectedVehicleId,
}: OverlayDrawInput): VehicleHitTarget[] {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return [];

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!microGeometry) return [];

  const zoom = map.getZoom();
  const pxPerMeter = estimatePixelsPerMeter(
    map,
    microGeometry.center[0],
    microGeometry.center[1],
  );

  if (zoom >= 15.8) drawCrosswalks(ctx, map, microGeometry, theme, rect.width, rect.height);
  if (zoom >= 15.2) drawLaneGuideArrows(ctx, map, microGeometry, pxPerMeter, theme);
  drawStopLinesAndSignals(ctx, map, microGeometry, frame, zoom, pxPerMeter);

  const pad = 45 + pxPerMeter * 6;
  const projected = vehicles.map((v) => ({ v, pt: map.project([v.lon, v.lat]) }))
    .filter(({ pt }) => pt.x >= -pad && pt.y >= -pad && pt.x <= rect.width + pad && pt.y <= rect.height + pad)
    .sort((a, b) => a.pt.y - b.pt.y);
  const pitchRad = map.getPitch() * Math.PI / 180;
  const targets = projected.map(({ v, pt }) => {
    const heading = v.headingDeg * Math.PI / 180;
    const sin = Math.sin(heading), cos = Math.cos(heading);
    const dy = 3 / 111320, dx = dy / Math.cos(v.lat * Math.PI / 180);
    const ahead = map.project([v.lon + sin * dx, v.lat + cos * dy]);
    const across = map.project([v.lon + cos * dx, v.lat - sin * dy]);
    const fx = ahead.x - pt.x, fy = ahead.y - pt.y;
    const forward = Math.hypot(fx, fy) || 1;
    const acrossScale = Math.abs(fx * (across.y - pt.y) - fy * (across.x - pt.x)) / (3 * forward);
    return drawDetailedVehicle(ctx, v, pt.x, pt.y, Math.atan2(fy, fx), forward / 3, acrossScale, pitchRad, zoom, theme,
      v.id === selectedVehicleId ? pulsePhase : null);
  });
  if (zoom >= 16) drawRoadLabels(ctx, map, microGeometry, theme, targets, rect.width, rect.height);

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
  return targets;
}
