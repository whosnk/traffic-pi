import type {
  InterpolatedVehicle,
  SumoCanvasFrame,
  SumoMicroGeometry,
  SumoVehicleTuple,
} from "./sumo-canvas-types";

const FLAG_BRAKING = 1;
const FLAG_METERED = 2;
const FLAG_GPS_REAL = 4;
const FLAG_REROUTED = 8;

export type PolylineIndex = {
  coords: [number, number][];
  cumDist: number[];
  totalDist: number;
};

/**
 * Shortest-path angular interpolation in degrees [0, 360).
 */
export function lerpAngleDeg(fromDeg: number, toDeg: number, alpha: number): number {
  const a = ((fromDeg % 360) + 360) % 360;
  const b = ((toDeg % 360) + 360) % 360;
  let diff = b - a;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  const result = a + diff * alpha;
  return ((result % 360) + 360) % 360;
}

/**
 * Build a fast lookup map of lane/via-lane polylines for smooth curve-guided interpolation.
 */
export function buildLanePolylineMap(geometry: SumoMicroGeometry | null): Map<string, PolylineIndex> {
  const map = new Map<string, PolylineIndex>();
  if (!geometry) return map;

  const register = (id: string, coords: [number, number][]) => {
    if (!id || coords.length < 2) return;
    const cumDist: number[] = [0];
    let total = 0;
    for (let i = 1; i < coords.length; i++) {
      const dx = coords[i][0] - coords[i - 1][0];
      const dy = coords[i][1] - coords[i - 1][1];
      total += Math.hypot(dx, dy);
      cumDist.push(total);
    }
    if (total > 1e-10) {
      map.set(id, { coords, cumDist, totalDist: total });
    }
  };

  for (const lane of geometry.lanes) {
    register(lane.id, lane.coords);
  }
  for (const arc of geometry.turnArcs) {
    register(arc.viaLaneId, arc.coords);
  }
  return map;
}

/**
 * Sample a point and compass bearing along a WGS84 polyline at fraction t in [0, 1].
 */
export function samplePolyline(
  poly: PolylineIndex,
  fraction: number,
): { lon: number; lat: number; headingDeg: number } {
  const f = Math.max(0, Math.min(1, fraction));
  const target = f * poly.totalDist;
  const { coords, cumDist } = poly;

  let seg = 0;
  for (let i = 1; i < cumDist.length; i++) {
    if (cumDist[i] >= target) {
      seg = i - 1;
      break;
    }
    seg = i - 1;
  }

  const d0 = cumDist[seg];
  const d1 = cumDist[seg + 1] ?? d0;
  const segLen = d1 - d0;
  const localT = segLen > 1e-12 ? (target - d0) / segLen : 0;
  const p0 = coords[seg];
  const p1 = coords[seg + 1] ?? p0;

  const lon = p0[0] + (p1[0] - p0[0]) * localT;
  const lat = p0[1] + (p1[1] - p0[1]) * localT;

  // Compute compass heading (0=North, 90=East), accounting for cos(lat) longitude scaling
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const dx = (p1[0] - p0[0]) * cosLat;
  const dy = p1[1] - p0[1];
  const headingRad = Math.atan2(dx, dy);
  const headingDeg = (((headingRad * 180) / Math.PI) + 360) % 360;

  return { lon, lat, headingDeg };
}

export function classifyVehicleStatus(
  speedMps: number,
  metered: boolean,
): InterpolatedVehicle["status"] {
  if (metered) return "metered";
  if (speedMps < 1.2) return "queued";
  if (speedMps < 5.5) return "slow";
  return "free";
}

function toSingleVehicle(v: SumoVehicleTuple): InterpolatedVehicle {
  const flags = v[6] ?? 0;
  const metered = (flags & FLAG_METERED) !== 0;
  const speed = v[4];
  return {
    id: v[0],
    lon: v[1],
    lat: v[2],
    headingDeg: ((v[3] % 360) + 360) % 360,
    speedMps: speed,
    vClass: v[5] === 1 ? 1 : v[5] === 2 ? 2 : 0,
    braking: (flags & FLAG_BRAKING) !== 0 || speed < 0.4,
    metered,
    gpsReal: (flags & FLAG_GPS_REAL) !== 0,
    rerouted: (flags & FLAG_REROUTED) !== 0,
    status: classifyVehicleStatus(speed, metered),
    laneId: v[7] ?? "",
  };
}

/**
 * Interpolate vehicles smoothly at 60 FPS between two adjacent SUMO frames.
 * Uses lane/turn-arc polyline guidance when a vehicle stays on the same curved lane/arc
 * and falls back to Hermite/linear WGS84 + shortest-angle interpolation across lane transitions.
 */
export function interpolateVehicles(
  frameA: SumoCanvasFrame | null | undefined,
  frameB: SumoCanvasFrame | null | undefined,
  alphaRaw: number,
  lanePolylines?: Map<string, PolylineIndex>,
  laneLengths?: Map<string, number>,
): InterpolatedVehicle[] {
  if (!frameA) return [];
  const alpha = Math.max(0, Math.min(1, alphaRaw));
  if (!frameB || alpha <= 0.001 || frameA === frameB) {
    return frameA.v.map(toSingleVehicle);
  }
  if (alpha >= 0.999) {
    return frameB.v.map(toSingleVehicle);
  }

  const nextById = new Map<string, SumoVehicleTuple>();
  for (const vb of frameB.v) {
    nextById.set(vb[0], vb);
  }

  const out: InterpolatedVehicle[] = [];
  const seen = new Set<string>();

  for (const va of frameA.v) {
    const id = va[0];
    seen.add(id);
    const vb = nextById.get(id);
    if (!vb) {
      // Vehicle exited during this step — smoothly keep visible until mid-step
      if (alpha < 0.5) out.push(toSingleVehicle(va));
      continue;
    }

    const speedA = va[4];
    const speedB = vb[4];
    const speed = speedA + (speedB - speedA) * alpha;
    const accel = speedB - speedA;
    const flags = (alpha < 0.5 ? va[6] : vb[6]) ?? 0;
    const braking = (flags & FLAG_BRAKING) !== 0 || accel < -0.65 || speed < 0.4;
    const metered = (flags & FLAG_METERED) !== 0;

    let lon = va[1] + (vb[1] - va[1]) * alpha;
    let lat = va[2] + (vb[2] - va[2]) * alpha;
    let headingDeg = lerpAngleDeg(va[3], vb[3], alpha);

    // If vehicle remains on the same curved lane/via-arc, sample along the exact lane polyline!
    const laneA = va[7];
    const laneB = vb[7];
    if (laneA && laneA === laneB && lanePolylines && laneLengths) {
      const poly = lanePolylines.get(laneA);
      const len = laneLengths.get(laneA);
      if (poly && poly.coords.length > 2 && len && len > 0.5) {
        const sA = va[8];
        const sB = vb[8];
        if (sB >= sA && sB <= len * 1.05) {
          const sInterp = sA + (sB - sA) * alpha;
          const sampled = samplePolyline(poly, sInterp / len);
          const start = samplePolyline(poly, sA / len);
          const end = samplePolyline(poly, sB / len);
          // SUMO lane position can measure the bumper while frame XY measures the vehicle center.
          lon += sampled.lon - (start.lon + (end.lon - start.lon) * alpha);
          lat += sampled.lat - (start.lat + (end.lat - start.lat) * alpha);
          headingDeg = sampled.headingDeg;
        }
      }
    }

    out.push({
      id,
      lon,
      lat,
      headingDeg,
      speedMps: speed,
      vClass: va[5] === 1 ? 1 : va[5] === 2 ? 2 : 0,
      braking,
      metered,
      gpsReal: (flags & FLAG_GPS_REAL) !== 0,
      rerouted: (flags & FLAG_REROUTED) !== 0,
      status: classifyVehicleStatus(speed, metered),
      laneId: alpha < 0.5 ? laneA : laneB,
    });
  }

  // Vehicles newly spawned in frameB appear in the second half of the interval
  if (alpha > 0.45) {
    for (const vb of frameB.v) {
      if (!seen.has(vb[0])) {
        out.push(toSingleVehicle(vb));
      }
    }
  }

  return out;
}

/**
 * Resolve the fractional playback clock (in seconds) to adjacent frames + alpha.
 */
export function resolveFramePair(
  frames: SumoCanvasFrame[],
  clockSeconds: number,
): {
  frameA: SumoCanvasFrame | null;
  frameB: SumoCanvasFrame | null;
  alpha: number;
  indexA: number;
} {
  if (!frames.length) {
    return { frameA: null, frameB: null, alpha: 0, indexA: 0 };
  }
  if (frames.length === 1 || clockSeconds <= frames[0].t) {
    return { frameA: frames[0], frameB: frames[0], alpha: 0, indexA: 0 };
  }
  const lastIdx = frames.length - 1;
  if (clockSeconds >= frames[lastIdx].t) {
    return { frameA: frames[lastIdx], frameB: frames[lastIdx], alpha: 0, indexA: lastIdx };
  }

  // Binary search for largest i with frames[i].t <= clockSeconds
  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= clockSeconds) lo = mid;
    else hi = mid;
  }

  const frameA = frames[lo];
  const frameB = frames[lo + 1];
  const dt = frameB.t - frameA.t;
  const alpha = dt > 1e-6 ? (clockSeconds - frameA.t) / dt : 0;
  return { frameA, frameB, alpha, indexA: lo };
}
